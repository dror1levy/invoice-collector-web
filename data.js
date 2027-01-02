// Reads the app's database (the phone's Drive backup, opened with sql.js) into plain objects.
import { EXCLUDED, PRODUCTS, beforeVat, buildCatalog, checklist, groupFor, linesIncludeVat, normalizeName, normalizeTaxId, parseEntry, parsePeriod, productKey, splitApproved, vatRateFor } from './logic.js?v=220';

const SEPARATOR = '\n';
/** A delivery note the goods came with: not an order email, a quote, or a file not read as a note (as the phone's InvoiceService). */
const GOODS_NOTE = `(sha256 NOT LIKE 'order:%' AND mime_type != 'text/plain' AND COALESCE(raw_extraction, '') LIKE '%"is_delivery_note":true%' AND raw_extraction NOT LIKE '%"is_quote":true%')`;

function rows(db, sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const out = [];
  while (stmt.step()) out.push(stmt.getAsObject());
  stmt.free();
  return out;
}

function columns(db, table) {
  return new Set(rows(db, `PRAGMA table_info(${table})`).map((r) => r.name));
}

export class Data {
  constructor(db) {
    this.db = db;
    this.invoiceCols = columns(db, 'invoices');
    this.hasSource = columns(db, 'documents').has('source');
    this.groupCols = columns(db, 'recurring_items');
    this.hasNotes = rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='delivery_notes'").length > 0;
    this.groups = this.loadGroups();
  }

  col(name, fallback = 'NULL') {
    return this.invoiceCols.has(name) ? `i.${name}` : fallback;
  }

  loadGroups() {
    const g = this.groupCols;
    const extra = [g.has('on_account') ? 'on_account' : '0 AS on_account', g.has('delivery_note_lines') ? 'delivery_note_lines' : '0 AS delivery_note_lines'];
    // Since the phone's v18 (owner, 2026-12-14) a group holds its suppliers from the supplier names
    // (group_suppliers) and keywords; matchers / tax_ids then only repeat them. An older backup: as before.
    const members = this.hasMembers ? this.loadMembers() : null;
    const lines = (s) => String(s ?? '').split(SEPARATOR).filter((x) => x.trim());
    return rows(this.db, `SELECT id, title, expected_count, matchers, tax_ids, ${members ? 'keywords' : "'' AS keywords"}, kind, ${extra.join(', ')} FROM recurring_items ORDER BY sort, id`).map((r) => {
      const keywords = lines(r.keywords);
      return {
        id: r.id, title: r.title, expectedPerPeriod: r.expected_count, kind: r.kind,
        matchers: members ? keywords.filter((k) => !parseEntry(k).isTaxId) : lines(r.matchers),
        taxIds: members ? keywords.filter((k) => parseEntry(k).isTaxId) : lines(r.tax_ids),
        members: members?.get(r.id) ?? [],
        onAccount: !!r.on_account, deliveryNoteLines: !!r.delivery_note_lines,
      };
    });
  }

  get hasMembers() {
    return this.groupCols.has('keywords') && rows(this.db, "SELECT name FROM sqlite_master WHERE type='table' AND name='group_suppliers'").length > 0;
  }

  /**
   * Every supplier by category (phone's v22; owner, 2026-12-18): [{name, suppliers: [name]}] in the
   * categories' order, those with none last (name null); empty when the backup has no categories.
   */
  supplierCategories() {
    if (!rows(this.db, "SELECT name FROM sqlite_master WHERE type='table' AND name='supplier_categories'").length) return [];
    const cats = rows(this.db, 'SELECT id, name FROM supplier_categories ORDER BY sort, id');
    const names = rows(this.db, 'SELECT name, category_id FROM supplier_names ORDER BY name');
    const known = new Set(cats.map((c) => c.id));
    const out = cats.map((c) => ({ name: c.name, suppliers: names.filter((n) => n.category_id === c.id).map((n) => n.name) }));
    out.push({ name: null, suppliers: names.filter((n) => !known.has(n.category_id)).map((n) => n.name) });
    return out.filter((c) => c.suppliers.length);
  }

  /** The owner's supplier names: {id, name, reads: [{name, taxId}]}. */
  supplierNames() {
    if (!this.hasMembers) return [];
    const reads = new Map();
    for (const r of rows(this.db, 'SELECT name_id, read_name, tax_id FROM supplier_name_reads ORDER BY id')) {
      if (!reads.has(r.name_id)) reads.set(r.name_id, []);
      reads.get(r.name_id).push({ name: r.read_name, taxId: r.tax_id });
    }
    return rows(this.db, 'SELECT id, name FROM supplier_names ORDER BY name').map((r) => ({ id: r.id, name: r.name, reads: reads.get(r.id) ?? [] }));
  }

  /** The owner's name for a supplier read as name / taxId (SupplierNameMap.nameFor), or null. */
  ownerName(name, taxId) {
    this.names ??= this.supplierNames();
    const t = normalizeTaxId(taxId);
    const byTax = t && this.names.find((e) => e.reads.some((r) => r.taxId && normalizeTaxId(r.taxId) === t));
    if (byTax) return byTax.name;
    const key = name ? normalizeName(name) : '';
    return (key && this.names.find((e) => e.reads.some((r) => normalizeName(r.name) === key))?.name) || null;
  }

  /** group id -> its members (GroupStore.member on the phone). */
  loadMembers() {
    const byId = new Map(this.supplierNames().map((e) => [e.id, e]));
    const out = new Map();
    for (const r of rows(this.db, 'SELECT group_id, name_id, words FROM group_suppliers')) {
      const e = byId.get(r.name_id);
      if (!e) continue;
      const names = [];
      for (const n of [e.name, ...e.reads.map((x) => x.name)]) if (!names.some((x) => normalizeName(x) === normalizeName(n))) names.push(n);
      const member = {
        id: e.id, name: e.name, names,
        taxIds: [...new Set(e.reads.map((x) => x.taxId).filter(Boolean))],
        words: String(r.words ?? '').split(',').map((w) => w.trim()).filter(Boolean),
      };
      if (!out.has(r.group_id)) out.set(r.group_id, []);
      out.get(r.group_id).push(member);
    }
    for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'he'));
    return out;
  }

  /** Every document with its reading, for one period or all. */
  documents(periodId = null) {
    const where = periodId == null ? '' : 'WHERE d.period_id = ?';
    return rows(this.db, `
      SELECT d.id, d.period_id, d.drive_file_id, d.file_name, d.mime_type, d.status, d.error, p.folder_name,
             ${this.hasSource ? 'd.source' : 'NULL'} AS source,
             i.id AS invoice_id, i.doc_type, i.invoice_number, i.invoice_date, i.amount_before_vat, i.vat_amount, i.total,
             i.issues, i.confirmed_at, i.raw_extraction, s.name AS supplier_name, s.tax_id AS supplier_tax_id,
             ${this.col('billing_start')} AS billing_start, ${this.col('billing_end')} AS billing_end,
             ${this.col('description')} AS description, ${this.col('group_id')} AS group_id,
             ${this.col('read_supplier_name')} AS read_supplier_name
      FROM documents d JOIN periods p ON p.id = d.period_id
      LEFT JOIN invoices i ON i.document_id = d.id LEFT JOIN suppliers s ON s.id = i.supplier_id
      ${where} ORDER BY d.file_name`, periodId == null ? [] : [periodId]).map((r) => {
      const ref = { supplierName: r.supplier_name, supplierTaxId: r.supplier_tax_id, description: r.description, groupId: r.group_id, id: r.id,
        outsidePeriod: String(r.issues ?? '').includes('date_outside_period') };
      const group = r.invoice_id != null ? groupFor(this.groups, ref) : null;
      return { ...r, ref, group, issues: String(r.issues ?? '').split(',').filter(Boolean) };
    });
  }

  /** Periods, newest first, with totals and what needs attention. */
  periods() {
    const docs = this.documents();
    return rows(this.db, 'SELECT id, folder_name, drive_folder_id, summary_sheet_id FROM periods').map((p) => {
      const mine = docs.filter((d) => d.period_id === p.id);
      const invoices = mine.filter((d) => d.invoice_id != null && !EXCLUDED.includes(d.status));
      const fixed = checklist(this.groups, mine.filter((d) => d.invoice_id != null && !['not_invoice', 'duplicate', 'failed'].includes(d.status)).map((d) => d.ref));
      return {
        ...p, period: parsePeriod(p.folder_name), documents: mine,
        count: invoices.length,
        total: invoices.reduce((s, d) => s + (d.total ?? 0), 0),
        beforeVat: invoices.reduce((s, d) => s + (d.amount_before_vat ?? 0), 0),
        vat: invoices.reduce((s, d) => s + (d.vat_amount ?? 0), 0),
        review: mine.filter((d) => d.status === 'needs_review' || d.status === 'failed').length,
        pending: mine.filter((d) => d.status === 'pending').length,
        unassigned: invoices.filter((d) => !d.group).length,
        checklist: fixed,
        missingFixed: fixed.reduce((s, c) => s + c.missing, 0),
      };
    }).sort((a, b) => b.folder_name.localeCompare(a.folder_name));
  }

  /** Content hashes of every file the app ever took in (duplicates and non-invoices too). */
  knownHashes() {
    // Removed as not the business's (phone): never taken in again either.
    const removed = rows(this.db, "SELECT name FROM sqlite_master WHERE type='table' AND name='removed_files'").length
      ? rows(this.db, 'SELECT sha256 FROM removed_files').map((r) => r.sha256) : [];
    return new Set([...rows(this.db, 'SELECT sha256 FROM documents WHERE sha256 IS NOT NULL').map((r) => r.sha256), ...removed]);
  }

  document(id) {
    const d = rows(this.db, 'SELECT period_id FROM documents WHERE id = ?', [id])[0];
    if (!d) return null;
    const doc = this.documents(d.period_id).find((x) => x.id === id);
    if (doc?.invoice_id != null) {
      doc.lines = rows(this.db, `SELECT line_no, description, sku, quantity, unit, unit_price_before_vat, line_total_before_vat, kind
                                FROM invoice_lines WHERE invoice_id = ? ORDER BY line_no`, [doc.invoice_id]);
      doc.notes = this.invoiceNotes(doc);
    }
    return doc;
  }

  /**
   * An invoice's delivery notes with the lines read from them, for its screen (owner, 2026-12-28), as
   * the phone's InvoiceService.invoiceNotes; null when its supplier's items don't come from notes.
   * [driveFileId]: a note taken in as a document (from WhatsApp, shared); [emailId]: one from Gmail.
   * [sha]: finds the copy the phone keeps in Drive of any other note (InvoiceService.sendNoteFiles).
   */
  invoiceNotes(doc) {
    if (!this.hasNotes || !doc.group?.deliveryNoteLines || EXCLUDED.includes(doc.status) || !['tax_invoice', 'tax_invoice_receipt'].includes(doc.doc_type)) return null;
    return rows(this.db, `SELECT n.note_number, n.note_date, n.email_date, n.total, n.mime_type, n.email_id, n.sha256, n.raw_extraction, d.drive_file_id
      FROM delivery_notes n LEFT JOIN documents d ON d.sha256 = n.sha256 WHERE n.invoice_id = ? ORDER BY n.note_date, n.id`, [doc.invoice_id]).map((n) => {
      let lines = [];
      try { lines = JSON.parse(n.raw_extraction).lines ?? []; } catch { /* not read */ }
      return { number: n.note_number, date: n.note_date ?? n.email_date, total: n.total, mimeType: n.mime_type, emailId: n.email_id, sha: n.sha256, driveFileId: n.drive_file_id, lines };
    });
  }

  /** The product lines of a supplier's other invoices (not of [documentId]), for its price rises. */
  priceHistory(groupId, documentId) {
    this.catalog();
    return this._productLines.filter((l) => l.groupId === groupId && l.documentId > 0 && l.documentId !== documentId)
      .map((l) => ({ description: l.description, sku: l.sku, unitPrice: l.unitPrice, date: l.invoiceDate }));
  }

  /** Product suppliers with products, purchases and invoices (as on the phone's second tab). */
  catalog() {
    if (this._catalog) return this._catalog;
    const lines = [];
    const invoices = [];
    const lineRows = rows(this.db, `
      SELECT d.id, s.name, s.tax_id, ${this.col('description')} AS idesc, ${this.col('group_id')} AS gid, i.invoice_date, i.invoice_number,
             l.description, l.sku, l.quantity, l.unit_price_before_vat, l.line_total_before_vat
      FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN documents d ON d.id = i.document_id
      LEFT JOIN suppliers s ON s.id = i.supplier_id
      WHERE l.kind = 'product' AND d.status NOT IN ('not_invoice', 'duplicate', 'failed', 'pending')`);
    for (const r of lineRows) {
      const g = groupFor(this.groups, { supplierName: r.name, supplierTaxId: r.tax_id, description: r.idesc, groupId: r.gid });
      if (g?.kind !== PRODUCTS) continue;
      lines.push({
        groupId: g.id, groupTitle: g.title, documentId: r.id, invoiceDate: r.invoice_date, invoiceNumber: r.invoice_number,
        description: r.description, sku: r.sku, quantity: r.quantity, unitPrice: r.unit_price_before_vat, lineTotal: r.line_total_before_vat,
      });
    }
    for (const d of this.documents()) {
      if (d.invoice_id == null || EXCLUDED.includes(d.status) || d.group?.kind !== PRODUCTS) continue;
      invoices.push({
        groupId: d.group.id, groupTitle: d.group.title, documentId: d.id, date: d.invoice_date, number: d.invoice_number,
        amountBeforeVat: d.amount_before_vat, total: d.total,
      });
    }
    // Order emails whose tax invoice isn't in the app: their prices and quantities count in the
    // product's history (marked), their amounts don't (as on the phone).
    if (this.hasNotes) {
      for (const g of this.groups.filter((x) => x.deliveryNoteLines && x.kind === PRODUCTS)) {
        for (const n of rows(this.db, `SELECT id, sha256, raw_extraction, note_date, email_date FROM delivery_notes
             WHERE group_id = ? AND status = 'read' AND invoice_id IS NULL AND sha256 LIKE 'order:%' AND total > 0`, [g.id])) {
          let e;
          try { e = JSON.parse(n.raw_extraction); } catch { continue; }
          const date = n.note_date ?? n.email_date, rate = vatRateFor(date);
          const incl = linesIncludeVat(e) ?? !!e.line_prices_include_vat;
          for (const l of (e.lines ?? []).filter((x) => x.kind === 'product' && x.description?.trim())) {
            lines.push({ groupId: g.id, groupTitle: g.title, documentId: -n.id, invoiceDate: date, invoiceNumber: null, description: l.description,
              sku: l.sku, quantity: l.quantity, unitPrice: beforeVat(l.unit_price, incl, rate), lineTotal: beforeVat(l.line_total, incl, rate),
              orderNumber: n.sha256.split(':').pop() });
          }
        }
      }
    }
    this._productLines = lines;
    // New products wait for the owner's approval (owner, 2026-12-03), as on the phone: left out of
    // the products, kept aside as [pending].
    const catalog = splitApproved(buildCatalog(lines, invoices, this.productPacks()), this.keysByGroup('approved_products', 'product_key'), this.keysByGroup('product_merges', 'alias_key'));
    const notesOf = this.notesByDocument();
    for (const s of catalog) {
      s.notes = this.noteStats(s.groupId);
      for (const inv of s.invoices) inv.notes = notesOf.get(inv.documentId) ?? [];
      s.waiting = this.waitingNotes(s.groupId, s.title);
    }
    return (this._catalog = catalog);
  }

  /**
   * A supplier's delivery notes with no invoice yet, to count the goods by (owner, 2026-12-28; the phone's
   * InvoiceService.waitingNotes): {notes, products}, told apart from the invoices and the products, so that no
   * sum, price or product is of them. A note's document is its own number, negative.
   */
  waitingNotes(groupId, title) {
    if (!this.hasNotes || !this.groups.find((g) => g.id === groupId)?.deliveryNoteLines) return null;
    const notes = [], lines = [];
    for (const n of rows(this.db, `SELECT id, note_number, COALESCE(note_date, email_date) AS date, total, raw_extraction FROM delivery_notes
         WHERE group_id = ? AND status = 'read' AND invoice_id IS NULL AND ${GOODS_NOTE} ORDER BY id`, [groupId])) {
      let e;
      try { e = JSON.parse(n.raw_extraction); } catch { continue; }
      const own = (e.lines ?? []).filter((l) => l.kind === 'product' && l.description?.trim() && !l.description.includes('זיכוי'));
      if (!own.length) continue;
      notes.push({ groupId, groupTitle: title, documentId: -n.id, date: n.date, number: n.note_number, amountBeforeVat: null, total: null, notes: [{ id: n.id, number: n.note_number, date: n.date, total: n.total, goods: true }] });
      for (const l of own) lines.push({ groupId, groupTitle: title, documentId: -n.id, invoiceDate: n.date, invoiceNumber: n.note_number, description: l.description, sku: l.sku, quantity: l.quantity, unitPrice: l.unit_price, lineTotal: l.line_total });
    }
    return notes.length ? { notes, products: buildCatalog(lines, [], this.productPacks())[0].products } : null;
  }

  /** How each product is sold, as the owner chose (phone's v21; owner, 2026-12-18): group -> key -> {units, byUnit, whole}. */
  productPacks() {
    const out = new Map();
    if (!rows(this.db, "SELECT name FROM sqlite_master WHERE type='table' AND name='product_packs'").length) return out;
    // by_unit and whole: from the phone's v25.
    for (const r of rows(this.db, 'SELECT * FROM product_packs')) {
      if (!out.has(r.group_id)) out.set(r.group_id, new Map());
      out.get(r.group_id).set(r.product_key, { units: r.pack, byUnit: r.by_unit === 1, whole: r.whole === 1 });
    }
    return out;
  }

  /** The keys merged into a product: group id -> merged key -> the product's key. */
  mergeTargets() {
    const out = new Map();
    if (!rows(this.db, "SELECT name FROM sqlite_master WHERE type='table' AND name='product_merges'").length) return out;
    for (const r of rows(this.db, 'SELECT group_id, alias_key, target_key FROM product_merges WHERE alias_key != target_key')) {
      if (!out.has(r.group_id)) out.set(r.group_id, new Map());
      out.get(r.group_id).set(r.alias_key, r.target_key);
    }
    return out;
  }

  /** A table's keys by group id (group id -> Set), when the backup has it. */
  keysByGroup(table, column) {
    const out = new Map();
    if (!rows(this.db, `SELECT name FROM sqlite_master WHERE type='table' AND name='${table}'`).length) return out;
    for (const r of rows(this.db, `SELECT group_id, ${column} AS k FROM ${table}`)) {
      if (!out.has(r.group_id)) out.set(r.group_id, new Set());
      out.get(r.group_id).add(r.k);
    }
    return out;
  }

  /** Each invoice's delivery notes (by its document), to show beside it as on the phone; the files stay on the phone. */
  notesByDocument() {
    const out = new Map();
    if (!this.hasNotes) return out;
    for (const r of rows(this.db, `SELECT i.document_id, n.id, n.note_number, n.note_date, n.total, n.id IN (SELECT id FROM delivery_notes WHERE ${GOODS_NOTE}) AS goods FROM delivery_notes n
         JOIN invoices i ON i.id = n.invoice_id WHERE n.invoice_id IS NOT NULL ORDER BY n.note_date, n.id`)) {
      if (!out.has(r.document_id)) out.set(r.document_id, []);
      out.get(r.document_id).push({ id: r.id, number: r.note_number, date: r.note_date, total: r.total, goods: !!r.goods });
    }
    return out;
  }

  /** The names merged into a supplier's product, newest first (as the phone's InvoiceService.mergesInto). */
  mergesInto(groupId, targetKey) {
    if (!rows(this.db, "SELECT name FROM sqlite_master WHERE type='table' AND name='product_merges'").length) return [];
    const cols = columns(this.db, 'product_merges');
    const raw = rows(this.db, `SELECT alias_key, ${cols.has('alias_name') ? 'alias_name' : 'NULL AS alias_name'}, ${cols.has('merged_at') ? 'merged_at' : 'NULL AS merged_at'}
      FROM product_merges WHERE group_id = ? AND target_key = ? AND alias_key != target_key`, [groupId, targetKey]);
    if (!raw.length) return [];
    // Names not kept (older merges): as on the latest invoice line with that key.
    const missing = new Set(raw.filter((r) => r.alias_name == null).map((r) => r.alias_key));
    const fromLines = new Map();
    if (missing.size) {
      for (const l of rows(this.db, "SELECT description, sku FROM invoice_lines WHERE kind = 'product' ORDER BY id DESC")) {
        const k = productKey(l.description, l.sku);
        if (missing.has(k) && !fromLines.has(k)) fromLines.set(k, String(l.description).trim());
      }
    }
    return raw.map((r) => ({ aliasKey: r.alias_key, name: r.alias_name ?? fromLines.get(r.alias_key) ?? r.alias_key.slice(r.alias_key.indexOf(':') + 1), mergedAt: r.merged_at }))
      .sort((a, b) => (b.mergedAt ?? 0) - (a.mergedAt ?? 0));
  }

  noteStats(groupId) {
    const group = this.groups.find((g) => g.id === groupId);
    if (!this.hasNotes || !group?.deliveryNoteLines) return null;
    const r = rows(this.db, `SELECT SUM(status = 'read') AS read, SUM(status = 'pending') AS pending,
                             COUNT(DISTINCT invoice_id) AS matched FROM delivery_notes WHERE group_id = ?`, [groupId])[0];
    return { notes: r.read ?? 0, pending: r.pending ?? 0, matchedInvoices: r.matched ?? 0 };
  }
}
