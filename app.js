// The desktop web view of the app: reads the phone's database backup from Google Drive (view
// only) and shows the periods, invoices and the suppliers & products dashboard.
import { CONFIG } from './config.js?v=54';
import { Data } from './data.js?v=54';
import { timeChart } from './charts.js?v=54';
import * as M from './money.js?v=54';
import { account, matchAll, merge, parseStatement } from './card.js?v=54';
import { EXTRA_DAYS, GMAIL_SCOPE, findInvoices, periodEnd } from './gmail.js?v=54';
import {
  ALL_KINDS, EXCLUDED, FIXED, OCCASIONAL, PRODUCTS, RUNNING, displayDate, displayPeriod, parsePeriod,
  groupFor, normalizeTaxId, quantityByMonth, sameDayTogether, sameName, withVat,
} from './logic.js?v=54';

const SQL_JS = 'https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

const state = { data: null, token: null, backupTime: null, source: null, vat: localGet('vat') === '1', fileCache: new Map() };

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

// --- tiny DOM helper -------------------------------------------------------------------------
function h(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
}
const ltr = (t) => h('bdi', { dir: 'ltr' }, t);
const billing = (d) => { const t = displayPeriod(d.billing_start, d.billing_end); return t && ltr(t); };
const money = (v) => (v == null ? '—' : (v < 0 ? '-₪' : '₪') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const qty = (q) => (Number.isInteger(q) ? q.toLocaleString('en-US') : q.toLocaleString('en-US', { maximumFractionDigits: 2 }));
const pct = (p) => (p > 0 ? '+' : '') + p.toFixed(1) + '%';

const KIND_LABEL = { [FIXED]: 'הוצאה קבועה', [PRODUCTS]: 'ספקים', [RUNNING]: 'דלק / שוטפות', [OCCASIONAL]: 'ארעי' };
const KIND_TONE = { [FIXED]: 'info', [PRODUCTS]: 'success', [RUNNING]: 'primary', [OCCASIONAL]: 'neutral' };
const STATUS = { pending: 'ממתין', extracted: 'נקרא', needs_review: 'לבדיקה', confirmed: 'אושר', not_invoice: 'לא חשבונית מס', failed: 'נכשל', duplicate: 'כפולה (נמחקה)' };
const DOC_TYPE = { tax_invoice: 'חשבונית מס', tax_invoice_receipt: 'חשבונית מס קבלה', receipt: 'קבלה', credit_note: 'חשבונית זיכוי', other: 'אחר' };

const ISSUE = {
  missing_supplier: 'חסר ספק', missing_date: 'חסר תאריך', missing_total: 'חסר סכום', vat_sum_mismatch: 'הסכומים לא מסתדרים עם המע״מ',
  vat_rate_unexpected: 'שיעור מע״מ לא צפוי', lines_sum_mismatch: 'סכום השורות לא תואם לסה״כ', tax_id_invalid: 'מספר עוסק לא תקין',
  date_outside_period: 'התאריך לא בתוך התקופה', duplicate_invoice: 'חשבונית עם אותו מספר מאותו ספק כבר קיימת', foreign_currency: 'מטבע חוץ',
  not_reported_before: 'חשבונית מתקופה אחרת שלא דווחה בתקופות קודמות',
  not_tax_document: 'זו לא חשבונית מס (למשל חשבון ארנונה), אבל של הוצאה קבועה. אשר אותה כדי שתיכנס לדיווח, או סמן "לא חשבונית".',
  date_year_corrected: 'השנה בתאריך תוקנה (נקראה כנראה לא נכון מהצילום)',
};
const issueText = (code) => code.startsWith('reported_in:')
  ? `כבר דווחה בתקופה ${parsePeriod(code.slice(12))?.label ?? code.slice(12)} ${parsePeriod(code.slice(12))?.year ?? ''}, ולכן לא נכללת בדוח הזה`
  : ISSUE[code] ?? code;
const pill = (text, tone = 'neutral') => h('span', { class: `pill ${tone}` }, text);
const kindPill = (g) => pill(g ? KIND_LABEL[g.kind] ?? g.kind : 'לא משויך', g ? KIND_TONE[g.kind] : 'warning');
const card = (title, ...body) => h('section', { class: 'card' }, title ? h('h2', {}, title) : null, ...body);
// Headline numbers (as Android's StatTile): [label, value, note?]; the note is a small line under the value.
const kpis = (items) => h('div', { class: 'kpis' }, items.filter(Boolean).map(([label, value, note]) => h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, label), h('div', { class: 'kpi-value' }, value), note ? h('div', { class: 'kpi-note' }, note) : null)));

function changePill(p) {
  if (p == null) return null;
  if (Math.abs(p) < 0.05) return pill('ללא שינוי');
  return p > 0 ? h('span', { class: 'pill danger' }, '▲ ', ltr(pct(p))) : h('span', { class: 'pill success' }, '▼ ', ltr(pct(p)));
}

// VAT display: amounts are stored before VAT; with the switch on they are shown with VAT of their date.
const shown = (beforeVat, date) => (beforeVat == null ? null : state.vat ? withVat(beforeVat, date) : beforeVat);
const vatNote = () => h('p', { class: 'note' }, state.vat ? 'המחירים כולל מע״מ (לפי שיעור המע״מ בתאריך הקנייה).' : 'המחירים לפני מע״מ.');

function vatSwitch() {
  const opt = (on, label) => h('button', { class: 'seg' + (state.vat === on ? ' on' : ''), onclick: () => { state.vat = on; localSet('vat', on ? '1' : '0'); render(); } }, label);
  return h('div', { class: 'segmented', role: 'group', 'aria-label': 'מע״מ' }, opt(false, 'לפני מע״מ'), opt(true, 'כולל מע״מ'));
}

function modes(options, selected, onSelect) {
  return h('div', { class: 'segmented' }, options.map((label, i) => h('button', { class: 'seg' + (i === selected ? ' on' : ''), onclick: () => onSelect(i) }, label)));
}

// --- Google sign-in and the backup ----------------------------------------------------------
// Signed in once, the page stays signed in until "התנתק": Google's access token (valid about an
// hour) is kept in this browser, and so is the last copy of the data, so a refresh shows it at
// once. After the hour, "רענן" gets a new token without asking again (the access was already granted).
let tokenClient;
const AUTH_KEY = 'auth', SIGNED_IN_KEY = 'signedIn';

function savedToken() {
  try {
    const a = JSON.parse(localGet(AUTH_KEY) ?? 'null');
    if (!(a && a.expires > Date.now() + 60000)) return null;
    state.scopes = a.scopes ?? '';
    return a.token;
  } catch { return null; }
}

function signIn(extraScope) {
  if (!CONFIG.clientId) { show(errorView('חסר מזהה OAuth לאתר (config.js). אפשר בינתיים לפתוח קובץ גיבוי מהמחשב.')); return; }
  tokenClient ??= google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.clientId, scope: SCOPE, include_granted_scopes: true,
    callback: (resp) => {
      if (resp.error) { show(errorView('ההתחברות נכשלה: ' + resp.error)); return; }
      state.token = resp.access_token;
      state.scopes = resp.scope ?? '';
      localSet(AUTH_KEY, JSON.stringify({ token: resp.access_token, scopes: state.scopes, expires: Date.now() + (+resp.expires_in || 3600) * 1000 }));
      localSet(SIGNED_IN_KEY, '1');
      if (state.data && state.afterSignIn) { const next = state.afterSignIn; state.afterSignIn = null; render(); next(); }
      else loadFromDrive();
    },
  });
  // A returning user already granted access: Google's window only flashes, no questions.
  const scope = extraScope ? `${SCOPE} ${extraScope}` : undefined;
  tokenClient.requestAccessToken({ ...(localGet(SIGNED_IN_KEY) === '1' && !extraScope ? { prompt: '' } : {}), ...(scope ? { scope } : {}) });
}

function signOut() {
  if (state.token) { try { google.accounts.oauth2.revoke(state.token, () => {}); } catch { /* offline */ } }
  state.token = null;
  state.data = null;
  try { localStorage.removeItem(AUTH_KEY); localStorage.removeItem(SIGNED_IN_KEY); } catch { /* */ }
  cache.clear();
  history.replaceState(null, '', location.pathname);
  render();
}

// The last data downloaded, kept in this browser (IndexedDB) so a refresh doesn't need Google.
const cache = {
  db() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('invoice-collector', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('backup');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  async run(mode, fn) {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('backup', mode);
      const req = fn(tx.objectStore('backup'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  },
  async get() { try { return await this.run('readonly', (s) => s.get('last')); } catch { return null; } },
  async put(bytes, time) { try { await this.run('readwrite', (s) => s.put({ bytes, time }, 'last')); } catch { /* private mode */ } },
  async clear() { try { await this.run('readwrite', (s) => s.clear()); } catch { /* */ } },
};

async function drive(url) {
  const r = await fetch(url, { headers: { Authorization: 'Bearer ' + state.token } });
  if (r.status === 401) {
    // The token ran out: forget it; "רענן" / "התחבר" gets a new one.
    state.token = null;
    try { localStorage.removeItem(AUTH_KEY); } catch { /* */ }
    throw new Error('החיבור ל-Google פג. לחץ "רענן" כדי להתחבר שוב.');
  }
  if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r;
}

async function loadFromDrive() {
  show(loadingView('טוען את הנתונים מ-Drive…'));
  try {
    const q = encodeURIComponent("appProperties has { key='role' and value='database-backup' } and trashed=false");
    const list = await (await drive(`${DRIVE}?q=${q}&fields=files(id,modifiedTime,size)&spaces=drive`)).json();
    const file = list.files?.[0];
    if (!file) { show(errorView('לא נמצא גיבוי של האפליקציה ב-Drive. פתח את האפליקציה בטלפון, והגיבוי ייווצר אחרי הקריאה הבאה.')); return; }
    const bytes = new Uint8Array(await (await drive(`${DRIVE}/${file.id}?alt=media`)).arrayBuffer());
    await cache.put(bytes, file.modifiedTime);
    await open(bytes, 'drive', file.modifiedTime);
    loadPending();
  } catch (e) {
    show(errorView(String(e.message ?? e)));
  }
}

async function openFile(file) {
  show(loadingView('פותח את הקובץ…'));
  await open(new Uint8Array(await file.arrayBuffer()), 'file', new Date(file.lastModified).toISOString());
}

let SQL;
async function open(bytes, source, time) {
  SQL ??= await window.initSqlJs({ locateFile: (f) => SQL_JS + f });
  state.data = new Data(new SQL.Database(bytes));
  state.source = source;
  state.backupTime = time;
  render();
}

// --- screens -------------------------------------------------------------------------------
const root = () => document.getElementById('app');
function show(...nodes) { root().replaceChildren(...nodes); }

function loadingView(text) { return h('div', { class: 'center' }, h('div', { class: 'spinner' }), h('p', {}, text)); }
function errorView(text) { return h('div', { class: 'center' }, card(null, h('p', { class: 'error' }, text)), welcomeActions()); }

function welcomeActions() {
  const input = h('input', { type: 'file', accept: '.db,application/x-sqlite3,application/octet-stream', hidden: true, onchange: (e) => e.target.files[0] && openFile(e.target.files[0]) });
  return h('div', { class: 'actions' },
    h('button', { class: 'primary', onclick: () => signIn() }, 'התחבר עם Google'),
    h('button', { class: 'text', onclick: () => input.click() }, 'פתח קובץ גיבוי מהמחשב'), input);
}

function welcome() {
  return h('div', { class: 'center welcome' },
    h('h1', {}, 'איסוף חשבוניות'),
    h('p', {}, 'צפייה במחשב בנתונים של האפליקציה: תקופות, חשבוניות, ספקים ומוצרים. הנתונים נקראים מהגיבוי של האפליקציה ב-Google Drive שלך, ונשארים רק בדפדפן הזה.'),
    welcomeActions());
}

function topBar(active, alerts = null) {
  const fresh = state.backupTime ? `${state.source === 'dev' ? 'עותק בדיקה מקומי, ' : ''}נתונים מ-${new Date(state.backupTime).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}` : '';
  return h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('a', { href: '#/' }, 'איסוף חשבוניות'), h('span', { class: 'fresh' }, fresh)),
    h('nav', {}, h('a', { href: '#/', class: active === 'invoices' ? 'on' : '' }, 'חשבוניות'), h('a', { href: '#/products', class: active === 'products' ? 'on' : '' }, 'ספקים ומוצרים'),
      h('a', { href: '#/card', class: active === 'card' ? 'on' : '' }, 'כרטיס אשראי'),
      h('a', { href: '#/money', class: active === 'money' ? 'on' : '' }, 'כסף')),
    h('div', { class: 'top-actions' }, alerts,
      ...(['drive', 'cache'].includes(state.source) ? [
        h('button', { class: 'text', onclick: () => (state.token ? loadFromDrive() : signIn()), title: 'טען שוב את הגיבוי מ-Drive' }, 'רענן'),
        h('button', { class: 'text', onclick: signOut, title: 'התנתק ומחק את הנתונים מהדפדפן הזה' }, 'התנתק')] : [])));
}

// The bell of the page being drawn (set by the page that has one; used once by page()).
let pageAlerts = null;
function page(active, title, subtitle, sticky, ...body) {
  const alerts = pageAlerts;
  pageAlerts = null;
  return [h('div', { class: 'head' }, topBar(active, alerts), sticky ? h('div', { class: 'sticky' }, sticky) : null),
    h('main', {}, title ? h('div', { class: 'title' }, h('h1', {}, title), subtitle ? h('p', {}, subtitle) : null) : null, ...body)];
}

// Home, as on the phone (owner, 2026-12-10): the newest report, with its alerts behind the bell at
// the top. The other reports are one tap away in the tabs at the top of the report.
function homeView() {
  const periods = state.data.periods();
  if (!periods.length) return page('invoices', 'תקופות דיווח', null, null, card(null, h('p', {}, 'עדיין אין תקופות דיווח.')), newPendingPeriods(periods));
  return periodView(periods[0].folder_name, newPendingPeriods(periods));
}

// The bimonthly period that holds today: it starts in an odd month (2026-11-12 is Nov–Dec).
const isCurrentPeriod = (p) => {
  const now = new Date();
  const start = now.getMonth() % 2 === 0 ? now.getMonth() : now.getMonth() - 1;
  return p.year === now.getFullYear() && p.start === start + 1;
};

// The alerts behind the bell at the top (as on the phone): a number for the documents to check, a
// dot for a period still to send (by the 7th of the month after it); tapped, the list of them.
function alertsBell(periods) {
  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const due = now.getDate() <= 7
    ? periods.find((p) => p.period && p.period.year === last.getFullYear() && p.period.end === last.getMonth() + 1 && p.review + p.pending > 0)
    : null;
  const review = periods.filter((p) => p.review > 0 && p !== due);
  const toCheck = periods.reduce((n, p) => n + p.review, 0);
  const row = (folder, title, sub) => h('a', { class: 'row', href: `#/period/${folder}`, onclick: () => dlg.close() },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, title), sub ? h('div', { class: 'muted' }, sub) : null));
  const dlg = h('dialog', { class: 'alerts' }, h('h2', {}, 'התראות'),
    due ? row(due.folder_name, `תקופה ${due.period.label}: לשלוח עד ה-7`, `נשארו ${due.review + due.pending} מסמכים לבדיקה או בקריאה`) : null,
    review.map((p) => row(p.folder_name, `${p.review} לבדיקה בתקופה ${p.period?.label ?? p.folder_name}`)),
    !due && !review.length ? h('p', { class: 'muted' }, 'אין התראות.') : null,
    h('div', { class: 'actions' }, h('button', { class: 'text', onclick: () => dlg.close() }, 'סגור')));
  return h('span', { class: 'bell-wrap' },
    h('button', { class: 'bell', 'aria-label': 'התראות', title: 'התראות', onclick: () => dlg.showModal() }, '🔔',
      toCheck ? h('span', { class: 'badge' }, String(toCheck)) : due ? h('span', { class: 'badge dot' }) : null),
    dlg);
}

/** An invoice dated outside its period, and whether an earlier report of this year has it. */
function outsidePill(d) {
  if (!d.issues?.includes('date_outside_period') || ['duplicate', 'not_invoice'].includes(d.status)) return null;
  return pill(d.issues.includes('not_reported_before') ? 'מחוץ לתקופה · לא דווחה קודם' : 'מחוץ לתקופה', 'warning');
}

// Where a document came from, as a small icon (same as the phone); nothing when unknown.
const SOURCE_ICON = {
  camera: ['צולם באפליקציה', 'M12,15.2A3.2,3.2 0,1 0,12 8.8A3.2,3.2 0,1 0,12 15.2zM9,2L7.17,4H4C2.9,4 2,4.9 2,6v12c0,1.1 0.9,2 2,2h16c1.1,0 2,-0.9 2,-2V6c0,-1.1 -0.9,-2 -2,-2h-3.17L15,2H9zM12,17c-2.76,0 -5,-2.24 -5,-5s2.24,-5 5,-5 5,2.24 5,5 -2.24,5 -5,5z'],
  file: ['קובץ מהטלפון', 'M6,2c-1.1,0 -1.99,0.9 -1.99,2L4,20c0,1.1 0.89,2 1.99,2H18c1.1,0 2,-0.9 2,-2V8l-6,-6H6zM13,9V3.5L18.5,9H13z'],
  share: ['שותף מאפליקציה אחרת', 'M18,16.08c-0.76,0 -1.44,0.3 -1.96,0.77L8.91,12.7c0.05,-0.23 0.09,-0.46 0.09,-0.7s-0.04,-0.47 -0.09,-0.7l7.05,-4.11c0.54,0.5 1.25,0.81 2.04,0.81 1.66,0 3,-1.34 3,-3s-1.34,-3 -3,-3 -3,1.34 -3,3c0,0.24 0.04,0.47 0.09,0.7L8.04,9.81C7.5,9.31 6.79,9 6,9c-1.66,0 -3,1.34 -3,3s1.34,3 3,3c0.79,0 1.5,-0.31 2.04,-0.81l7.12,4.16c-0.05,0.21 -0.08,0.43 -0.08,0.65 0,1.61 1.31,2.92 2.92,2.92s2.92,-1.31 2.92,-2.92 -1.31,-2.92 -2.92,-2.92z'],
  whatsapp: ['מוואטסאפ', 'M20,2H4c-1.1,0 -1.99,0.9 -1.99,2L2,22l4,-4h14c1.1,0 2,-0.9 2,-2V4c0,-1.1 -0.9,-2 -2,-2zM6,9h12v2H6V9zM14,14H6v-2h8v2zM18,8H6V6h12v2z', '#1FA855'],
  gmail: ['מהמייל', 'M20,4H4c-1.1,0 -1.99,0.9 -1.99,2L2,18c0,1.1 0.9,2 2,2h16c1.1,0 2,-0.9 2,-2V6c0,-1.1 -0.9,-2 -2,-2zM20,8l-8,5 -8,-5V6l8,5 8,-5v2z', '#D93025'],
  web: ['הועלה מהאתר', 'M20,18c1.1,0 1.99,-0.9 1.99,-2L22,6c0,-1.1 -0.9,-2 -2,-2H4c-1.1,0 -2,0.9 -2,2v10c0,1.1 0.9,2 2,2H0v2h24v-2h-4zM4,6h16v10H4V6z'],
};
function sourceIcon(source) {
  const s = SOURCE_ICON[source];
  if (!s) return null;
  const span = document.createElement('span');
  span.className = 'source-icon';
  span.title = s[0];
  span.setAttribute('aria-label', s[0]);
  span.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="${s[2] ?? 'currentColor'}" d="${s[1]}"/></svg>`;
  return span;
}

/** A duplicate's original: {id (when known), folder}, from what the phone wrote on it. */
function originOf(d) {
  if (d.status !== 'duplicate' || !d.error) return null;
  const reported = /reported in (\S+)/.exec(d.error);
  if (reported) return { id: null, folder: reported[1] };
  const id = +(/#(\d+)/.exec(d.error)?.[1] ?? 0);
  const folder = id ? state.data.document(id)?.folder_name : null;
  return folder ? { id, folder } : null;
}
const originText = (o) => `המקור בדיווח ${parsePeriod(o.folder)?.label ?? o.folder}`;
function originCard(d) {
  const o = originOf(d);
  if (!o) return null;
  return card('חשבונית כפולה', h('p', {}, `${originText(o)}. העותק הזה לא נספר.`),
    h('a', { class: 'button tonal', href: o.id ? `#/doc/${o.id}` : `#/period/${o.folder}` }, o.id ? 'פתח את המקור' : 'פתח את הדיווח'));
}

// One period.
function periodView(folder, ...extra) {
  const p = state.data.periods().find((x) => x.folder_name === folder);
  if (!p) {
    const waiting = pendingCard(folder);
    return waiting ? page('invoices', `תקופה ${parsePeriod(folder)?.label ?? folder}`, String(parsePeriod(folder)?.year ?? ''), null, waiting) : page('invoices', 'התקופה לא נמצאה', null, null);
  }
  const docs = p.documents;
  const row = (d) => h('a', { class: 'row', href: `#/doc/${d.id}` },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, d.supplier_name ?? ltr(d.file_name)),
      h('div', { class: 'muted' }, [d.invoice_date ? displayDate(d.invoice_date) : null, d.invoice_number ? '#' + d.invoice_number : null,
        originOf(d) ? originText(originOf(d)) : null].filter(Boolean).join(' · '))),
    h('div', { class: 'row-end' }, h('div', { class: 'amount' }, sourceIcon(d.source), money(d.total)), outsidePill(d),
      commandPill(d.drive_file_id) ?? (d.invoice_id != null && !['not_invoice', 'duplicate'].includes(d.status) ? kindPill(d.group) : pill(STATUS[d.status] ?? d.status))));
  const section = (title, list, tone, bySupplier) => list.length ? h('details', { class: 'card section', open: tone === 'danger' },
    h('summary', {}, h('span', {}, title), pill(String(list.length), tone ?? 'neutral')),
    bySupplier
      ? list.sort((a, b) => (a.supplier_name ?? a.file_name).localeCompare(b.supplier_name ?? b.file_name, 'he') || (a.invoice_date ?? '').localeCompare(b.invoice_date ?? '')).map(row)
      : list.sort((a, b) => (a.invoice_date ?? a.file_name).localeCompare(b.invoice_date ?? b.file_name)).map(row)) : null;

  const inChecklist = new Set(p.checklist.flatMap((c) => [...c.ids, ...c.outsideIds]));
  const approved = docs.filter((d) => d.status === 'confirmed' && !inChecklist.has(d.id));
  const outsideCount = p.checklist.reduce((n, c) => n + c.outsideIds.length, 0);
  const fixed = card(null, h('div', { class: 'period-head' }, h('h2', {}, 'הוצאות קבועות'), outsideCount ? pill(`+${outsideCount} מחוץ לתקופה`, 'info') : null),
    h('div', { class: 'list' }, p.checklist.map((c) => {
    const mine = [...c.ids, ...c.outsideIds].map((id) => docs.find((d) => d.id === id)).filter(Boolean);
    return h('details', { class: 'fixed' },
      h('summary', {}, h('span', { class: 'row-title' }, c.item.title),
        c.outsideIds.length ? pill(`+${c.outsideIds.length} מחוץ לתקופה`, 'info') : null,
        !c.linked ? pill('לא משויך ספק', 'warning') : c.complete ? pill(`${c.found} מתוך ${c.item.expectedPerPeriod}`, 'success') : pill(`${c.found} מתוך ${c.item.expectedPerPeriod}`, 'danger')),
      mine.map((d) => h('a', { class: 'row sub', href: `#/doc/${d.id}` },
        h('div', { class: 'row-main' }, ltr(displayPeriod(d.billing_start, d.billing_end) ?? displayDate(d.invoice_date) ?? d.file_name),
          h('div', { class: 'muted' }, displayPeriod(d.billing_start, d.billing_end) ? 'תקופת חשבון' : 'תאריך חשבונית'), outsidePill(d)),
        h('div', { class: 'amount' }, sourceIcon(d.source), money(d.total)))));
  })));

  // Paid in the period: the invoices that count (not pending, failed, not invoices, duplicates).
  const counted = docs.filter((d) => d.invoice_id != null && !EXCLUDED.includes(d.status) && !['pending', 'failed'].includes(d.status)).length;
  pageAlerts = alertsBell(state.data.periods());
  return page('invoices', `תקופה ${p.period?.label ?? folder}`, p.period ? `${p.period.year}${isCurrentPeriod(p.period) ? ' · התקופה הנוכחית' : ''}` : null, null,
    // Every report as a button: one click switches to it.
    h('nav', { class: 'period-tabs' }, state.data.periods().map((x) => h('a', { class: 'period-tab' + (x.folder_name === folder ? ' current' : ''), href: `#/period/${x.folder_name}` },
      ltr(`${x.period?.label ?? x.folder_name}/${String(x.period?.year ?? '').slice(2)}`)))),
    // The paid sum, large, with the invoices' count beside its label (the VAT split is on the money screen).
    h('section', { class: 'card hero' },
      h('div', { class: 'hero-head' }, h('span', { class: 'hero-label' }, 'שולם בתקופה'), h('span', { class: 'pill neutral' }, `${counted} חשבוניות`)),
      h('div', { class: 'big' }, money(p.total))),
    // One main action (upload), then the three quick ones as in the phone.
    h('div', { class: 'hero-action' }, h('a', { class: 'button primary', href: `#/upload?period=${folder}` }, '⬆ העלאת חשבוניות')),
    h('div', { class: 'toolbar quick' },
      h('a', { class: 'button tonal', href: `#/gmail?period=${folder}` }, '✉ ייבוא מהמייל'),
      h('a', { class: 'button tonal', href: `#/card/${folder}` }, 'הצלבה מול כרטיס אשראי'),
      h('button', { class: 'button tonal', onclick: () => exportPeriod(p) }, '⬇ ייצוא לאקסל')),
    pendingCard(folder),
    fixed,
    section('לבדיקה', docs.filter((d) => d.status === 'needs_review' || d.status === 'failed'), 'danger'),
    section('ממתינות לאישור שלך', docs.filter((d) => d.status === 'extracted'), 'warning'),
    // Approved invoices by expense category; the fixed-expenses card above already holds its own.
    [...ALL_KINDS, null].map((kind) => section(kind ? KIND_LABEL[kind] : 'לא משויך',
      approved.filter((d) => (kind == null ? !d.group || !ALL_KINDS.includes(d.group.kind) : d.group?.kind === kind)), kind ? KIND_TONE[kind] : 'warning', true)),
    section('ממתינות לקריאה', docs.filter((d) => d.status === 'pending'), 'info'),
    section('לא חשבוניות מס', docs.filter((d) => d.status === 'not_invoice')),
    section('כפולות', docs.filter((d) => d.status === 'duplicate')),
    ...extra);
}

// One document: the file next to what was read from it.
function docView(id) {
  const d = state.data.document(id);
  if (!d) return page('invoices', 'המסמך לא נמצא', null, null);
  const preview = h('div', { class: 'preview' }, h('p', { class: 'muted' }, 'טוען את הקובץ…'));
  loadPreview(d, preview);
  const field = (label, value) => value == null || value === '' ? null : h('div', { class: 'field' }, h('div', { class: 'muted' }, label), h('div', {}, value));
  const lines = d.lines?.length ? card('שורות', h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'תיאור'), h('th', {}, 'כמות'), h('th', {}, 'מחיר ליח׳ (לפני מע״מ)'), h('th', {}, 'סה״כ (לפני מע״מ)'))),
    h('tbody', {}, d.lines.map((l) => h('tr', {}, h('td', {}, l.description), h('td', {}, l.quantity == null ? '' : qty(l.quantity)), h('td', {}, money(l.unit_price_before_vat)), h('td', {}, money(l.line_total_before_vat))))))) : null;
  return page('invoices', d.supplier_name ?? d.file_name, [STATUS[d.status], d.folder_name ? `תקופה ${parsePeriod(d.folder_name)?.label ?? d.folder_name}` : null].filter(Boolean).join(' · '), null,
    h('div', { class: 'split' }, preview, h('div', {},
      originCard(d),
      card('פרטי החשבונית',
        field('ספק', d.supplier_name), field('ח.פ / עוסק', d.supplier_tax_id && ltr(d.supplier_tax_id)), field('סוג מסמך', DOC_TYPE[d.doc_type] ?? d.doc_type),
        field('מספר', d.invoice_number && ltr(d.invoice_number)), field('תאריך', displayDate(d.invoice_date)), field('תקופת חשבון', billing(d)),
        field('תיאור', d.description), field('לפני מע״מ', d.amount_before_vat != null ? money(d.amount_before_vat) : null), field('מע״מ', d.vat_amount != null ? money(d.vat_amount) : null),
        field('סה״כ', d.total != null ? money(d.total) : null), field('קבוצה', d.group ? `${d.group.title} (${KIND_LABEL[d.group.kind]})` : d.invoice_id != null ? 'לא משויך' : null),
        d.issues.length ? field('הערות', d.issues.map(issueText).join(' · ')) : null, field('קובץ', ltr(d.file_name)),
        h('a', { class: 'text', href: `https://drive.google.com/file/d/${d.drive_file_id}/view`, target: '_blank', rel: 'noopener' }, 'פתח ב-Drive ↗')),
      reviewCard(d.drive_file_id, storedExtraction(d), d.group_id ?? null, ['needs_review', 'failed'].includes(d.status)),
      lines)));
}

/** The reading as stored, with the fields as they are now (the owner may have corrected them). */
function storedExtraction(d) {
  let raw = {};
  try { raw = JSON.parse(d.raw_extraction ?? '{}') ?? {}; } catch { /* none */ }
  return { ...raw, is_invoice: d.status !== 'not_invoice', supplier_name: d.supplier_name ?? raw.supplier_name ?? null, supplier_tax_id: d.supplier_tax_id ?? raw.supplier_tax_id ?? null,
    doc_type: d.doc_type ?? raw.doc_type ?? 'tax_invoice', invoice_number: d.invoice_number ?? raw.invoice_number ?? null, invoice_date: d.invoice_date ?? raw.invoice_date ?? null,
    amount_before_vat: d.amount_before_vat ?? raw.amount_before_vat ?? null, vat_amount: d.vat_amount ?? raw.vat_amount ?? null, total: d.total ?? raw.total ?? null };
}

// --- approving from the web page: requests left in Drive, applied by the phone ---------------
state.commands = new Map(); // drive file id -> {id, action}
const ACTION_LABEL = { confirm: 'אושרה', not_invoice: 'סומנה כלא חשבונית מס', duplicate: 'סומנה ככפולה' };

function commandPill(fileId) {
  const c = state.commands.get(fileId);
  return c ? pill(`${ACTION_LABEL[c.action] ?? c.action}, ממתין לטלפון`, 'info') : null;
}

async function sendCommand(fileId, action, fields, group) {
  const old = state.commands.get(fileId);
  if (old) await fetch(`${DRIVE}/${old.id}`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
  const target = await folder('פקודות', await folder('גיבוי', await folder('חשבוניות', 'root')));
  const command = { file: fileId, action, createdAt: new Date().toISOString(), ...(fields ? { fields } : {}), ...(group !== undefined ? { group } : {}) };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name: `${fileId}.json`, parents: [target], appProperties: { role: 'command', file: fileId } })], { type: 'application/json' }));
  form.append('file', new Blob([JSON.stringify(command)], { type: 'application/json' }));
  const r = await fetch(`${UPLOAD_API}?uploadType=multipart&fields=id`, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token }, body: form });
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  state.commands.set(fileId, { id: (await r.json()).id, action });
  render();
}

async function cancelCommand(fileId) {
  const c = state.commands.get(fileId);
  if (!c) return;
  await fetch(`${DRIVE}/${c.id}`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
  state.commands.delete(fileId);
  render();
}

/** The review form: the fields the phone's review screen edits, the group, and the three decisions. */
function reviewCard(fileId, e, groupId, open) {
  if (!state.token) return card('בדיקה ואישור', h('p', { class: 'muted' }, 'כדי לאשר מכאן צריך להתחבר עם Google (כפתור "רענן" למעלה).'));
  const pending = state.commands.get(fileId);
  const input = (label, key, type = 'text', extra = {}) => h('label', { class: 'form-row' }, h('span', { class: 'muted' }, label),
    h('input', { class: 'search', type, name: key, value: e[key] ?? '', ...extra }));
  const docType = h('label', { class: 'form-row' }, h('span', { class: 'muted' }, 'סוג מסמך'),
    h('select', { class: 'select', name: 'doc_type' }, Object.entries(DOC_TYPE).map(([k, v]) => h('option', { value: k, selected: (e.doc_type ?? 'tax_invoice') === k || null }, v))));
  const group = h('label', { class: 'form-row' }, h('span', { class: 'muted' }, 'קבוצה'),
    h('select', { class: 'select', name: 'group' }, h('option', { value: '' }, 'לפי הכללים (אוטומטי)'),
      state.data.groups.map((g) => h('option', { value: g.id, selected: groupId === g.id || null }, `${g.title} (${KIND_LABEL[g.kind] ?? g.kind})`))));
  const form = h('form', { class: 'review-form', onsubmit: (ev) => ev.preventDefault() },
    input('ספק', 'supplier_name'), input('ח.פ / עוסק', 'supplier_tax_id', 'text', { dir: 'ltr' }), docType, input('מספר חשבונית', 'invoice_number', 'text', { dir: 'ltr' }),
    input('תאריך', 'invoice_date', 'date'), input('לפני מע״מ', 'amount_before_vat', 'number', { step: '0.01', dir: 'ltr' }),
    input('מע״מ', 'vat_amount', 'number', { step: '0.01', dir: 'ltr' }), input('סה״כ', 'total', 'number', { step: '0.01', dir: 'ltr' }), group);
  const values = () => {
    const f = new FormData(form), num = (k) => (f.get(k) === '' ? null : Number(f.get(k))), txt = (k) => String(f.get(k) ?? '').trim() || null;
    return { is_invoice: true, supplier_name: txt('supplier_name'), supplier_tax_id: txt('supplier_tax_id'), doc_type: f.get('doc_type'), invoice_number: txt('invoice_number'),
      invoice_date: txt('invoice_date'), amount_before_vat: num('amount_before_vat'), vat_amount: num('vat_amount'), total: num('total') };
  };
  const msg = h('p', { class: 'note' });
  const act = (action) => async () => {
    msg.textContent = 'שומר…';
    try {
      const groupValue = form.querySelector('[name=group]').value;
      const changedGroup = String(groupId ?? '') !== groupValue;
      await sendCommand(fileId, action, action === 'confirm' ? values() : null, action === 'confirm' && changedGroup ? (groupValue ? +groupValue : null) : undefined);
    } catch (err) { msg.textContent = 'השמירה נכשלה: ' + err.message; }
  };
  return h('details', { class: 'card section', open: open || pending || null },
    h('summary', {}, h('span', {}, 'בדיקה ואישור'), pending ? commandPill(fileId) : null),
    pending ? h('div', { class: 'toolbar' }, h('span', { class: 'muted' }, 'ההחלטה תבוצע כשהאפליקציה בטלפון תיפתח.'),
      h('button', { class: 'text', onclick: () => cancelCommand(fileId) }, 'בטל')) : null,
    form,
    h('div', { class: 'toolbar' },
      h('button', { class: 'primary', onclick: act('confirm') }, 'אשר ושמור'),
      h('button', { class: 'button tonal', onclick: act('not_invoice') }, 'לא חשבונית מס'),
      h('button', { class: 'button tonal', onclick: act('duplicate') }, 'כפולה')),
    h('p', { class: 'note' }, 'הבדיקות של הטלפון רצות גם כאן: חשבונית שכבר קיימת עם אותו ספק, מספר וסכום תסומן ככפולה גם אם תאשר.'), msg);
}

/** A file uploaded from the web page that the phone hasn't taken yet: its server reading, to approve. */
function pendingFileView(fileId) {
  const f = state.pending?.files.find((x) => x.id === fileId);
  if (!f) return page('invoices', 'הקובץ לא נמצא', 'ייתכן שהטלפון כבר קרא אותו: חפש אותו בתקופה.', null);
  const e = state.pending.readings.get(fileId)?.extraction;
  const preview = h('div', { class: 'preview' }, h('p', { class: 'muted' }, 'טוען את הקובץ…'));
  loadPreview({ drive_file_id: f.id, mime_type: f.mimeType, file_name: f.name }, preview);
  return page('invoices', e?.supplier_name ?? f.name, `ממתין לטלפון · תקופה ${parsePeriod(f.appProperties?.period)?.label ?? ''}`, null,
    h('div', { class: 'split' }, preview, h('div', {},
      e ? reviewCard(f.id, e, null, true) : card(null, h('p', { class: 'muted' }, 'הקובץ עוד לא נקרא.'), readingLine(f.id)))));
}

async function loadPreview(d, box) {
  if (!state.token) {
    box.replaceChildren(h('p', { class: 'muted' }, 'תצוגת הקובץ זמינה אחרי התחברות עם Google. '), h('a', { href: `https://drive.google.com/file/d/${d.drive_file_id}/view`, target: '_blank', rel: 'noopener' }, 'פתח ב-Drive ↗'));
    return;
  }
  try {
    let url = state.fileCache.get(d.drive_file_id);
    if (!url) {
      const blob = await (await drive(`${DRIVE}/${d.drive_file_id}?alt=media`)).blob();
      url = URL.createObjectURL(new Blob([blob], { type: d.mime_type }));
      state.fileCache.set(d.drive_file_id, url);
    }
    box.replaceChildren(d.mime_type === 'application/pdf' ? h('iframe', { src: url, title: d.file_name }) : h('img', { src: url, alt: d.file_name }));
  } catch (e) {
    box.replaceChildren(h('p', { class: 'error' }, 'לא הצלחתי לטעון את הקובץ: ' + e.message));
  }
}

// --- suppliers & products -------------------------------------------------------------------
const matches = (p, q) => p.name.toLowerCase().includes(q.toLowerCase()) || (p.sku ?? '').includes(q);

// The barcode mark, as on the phone (owner, 2026-12-10): a catalog number that reads as a barcode.
// This page has no store scans, so only "מחשבונית" (the invoice's number) is shown here.
const barcodeMark = (sku) => (/^\d{6,}$/.test(String(sku ?? '').trim()) ? h('div', { class: 'barcode-mark' }, 'ברקוד · מחשבונית') : null);

function productRow(s, p) {
  return h('a', { class: 'row', href: `#/product/${s.groupId}/${encodeURIComponent(p.key)}` },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, p.name),
      h('div', { class: 'muted' }, `${p.purchaseCount} קניות · סה״כ ${qty(p.totalQuantity)} יח׳`), barcodeMark(p.sku)),
    h('div', { class: 'row-end' }, h('div', { class: 'amount' }, money(shown(p.lastPrice, p.lastDate))), changePill(p.lastChangePercent)));
}

// The starred suppliers, kept in this browser as on the phone (the stars first on the list).
const FAVORITES_KEY = 'favorite-suppliers';
function favoriteSuppliers() {
  try { return new Set(JSON.parse(localGet(FAVORITES_KEY) ?? '[]').map(String)); } catch { return new Set(); }
}
function toggleFavorite(groupId) {
  const set = favoriteSuppliers(), id = String(groupId);
  if (set.has(id)) set.delete(id); else set.add(id);
  localSet(FAVORITES_KEY, JSON.stringify([...set]));
}

// The time choice of the supplier and product pages, as on the phone (SupplierTime / productTime):
// a quick choice (the current reporting period, this year = the last 12 months, or ever), or a year
// and a month picked from menus. Each page keeps its own choice while the page is open.
const QUICK_NONE = -1, QUICK_PERIOD = 0, QUICK_YEAR = 1, QUICK_EVER = 2;
const supplierTime = { quick: QUICK_PERIOD, year: 0, month: 0 };
const productTime = { quick: QUICK_EVER, year: 0, month: 0 };

/** The months ('YYYY-MM') a time choice picks; null = ever. */
function timeMonths(t) {
  const now = new Date(), y = now.getFullYear(), ym = (year, month) => `${year}-${String(month).padStart(2, '0')}`;
  if (t.quick === QUICK_EVER) return null;
  if (t.quick === QUICK_PERIOD) {
    const start = now.getMonth() % 2 === 0 ? now.getMonth() : now.getMonth() - 1; // 0-based, odd month starts a period
    return [ym(y, start + 1), ym(y, start + 2)];
  }
  if (t.quick === QUICK_YEAR) return Array.from({ length: 12 }, (_, i) => { const d = new Date(y, now.getMonth() - i, 1); return ym(d.getFullYear(), d.getMonth() + 1); });
  const year = t.year || y;
  return t.month ? [ym(year, t.month)] : Array.from({ length: 12 }, (_, i) => ym(year, i + 1));
}

/** Whether a date ('YYYY-MM-DD…') is in the months picked (null = ever). */
const inMonths = (months, d) => !months || (!!d && months.includes(d.slice(0, 7)));

/** The years of some dates, for the year menu. */
const yearsOf = (dates) => [...new Set(dates.filter(Boolean).map((d) => +d.slice(0, 4)))];

/** The time choice: the three quick choices as one row, then a year and a month from menus. */
function timeChoice(t, years) {
  const set = (next) => { Object.assign(t, next); render(); };
  const quicks = [QUICK_PERIOD, QUICK_YEAR, QUICK_EVER];
  const now = new Date();
  const label = parsePeriod(periodOfDate(now))?.label ?? '';
  const all = [...new Set([...years, now.getFullYear()])].sort((a, b) => b - a);
  return card(null,
    modes([label, 'השנה', 'מאז ומעולם'], quicks.indexOf(t.quick), (i) => set({ quick: quicks[i], year: 0, month: 0 })),
    h('div', { class: 'time-menus' },
      h('select', { class: 'select', 'aria-label': 'שנה', onchange: (e) => set({ quick: QUICK_NONE, year: +e.target.value, month: t.month }) },
        [h('option', { value: 0, selected: t.year === 0 ? true : null }, 'שנה'), ...all.map((y) => h('option', { value: y, selected: y === t.year ? true : null }, String(y)))]),
      // A month alone is in this year.
      h('select', { class: 'select', 'aria-label': 'חודש', onchange: (e) => set({ quick: QUICK_NONE, year: t.year || now.getFullYear(), month: +e.target.value }) },
        [h('option', { value: 0, selected: t.month === 0 ? true : null }, 'כל השנה'), ...Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, selected: t.month === i + 1 ? true : null }, String(i + 1)))])));
}

// Spending over time: each purchase as a bar (as on the phone; no other mode).
function spendingCard(title, points) {
  const box = h('div', { class: 'chart' });
  const c = card(title, points.length ? [box, vatNote()] : h('p', { class: 'muted' }, 'אין סכומים להצגה.'));
  if (points.length) requestAnimationFrame(() => timeChart(box, points, { mark: 'bars', format: money }));
  return c;
}

// --- voice search ---------------------------------------------------------------------------
// The browser's speech recognition in Hebrew (Chrome on Android/desktop, Safari on iPhone). Of what
// it may have heard, the words that find the most products are typed into the search box.
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
const MIC = '<svg viewBox="0 0 24 24"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11h-2z"/></svg>';
let listening = null;

/** [input] with a microphone beside it (when the browser can listen); [hits] counts what a text finds. */
function withVoice(input, hits) {
  if (!Speech) return input;
  const btn = h('button', { type: 'button', class: 'mic', 'aria-label': 'חיפוש קולי', title: 'חיפוש קולי' });
  btn.innerHTML = MIC;
  btn.addEventListener('click', () => {
    if (listening) { listening.stop(); return; }
    const rec = new Speech();
    rec.lang = 'he-IL'; rec.interimResults = false; rec.maxAlternatives = 5;
    rec.onresult = (e) => {
      const heard = [...e.results[0]].map((a) => a.transcript.trim()).filter(Boolean);
      const best = heard.map((t) => [t, hits(t)]).sort((a, b) => b[1] - a[1])[0];
      if (!best) return;
      input.value = best[0];
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') alert('צריך לאשר גישה למיקרופון בדפדפן.'); };
    const done = () => { listening = null; btn.classList.remove('on'); clearTimeout(btn.timer); };
    rec.onend = done;
    listening = rec;
    btn.classList.add('on');
    // Safari sometimes never says it ended: stop listening after a while anyway.
    btn.timer = setTimeout(() => { try { rec.stop(); } catch {} done(); }, 12000);
    try { rec.start(); } catch { done(); }
  });
  return h('div', { class: 'search-row' }, input, btn);
}

function productsView(query = '') {
  const suppliers = state.data.catalog();
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש מוצר או ברקוד', value: query, oninput: (e) => { history.replaceState(null, '', `#/products?q=${encodeURIComponent(e.target.value)}`); renderResults(e.target.value); } });
  const results = h('div', { class: 'stack' });
  const renderResults = (q) => {
    q = q.trim();
    if (q) {
      const hits = suppliers.flatMap((s) => s.products.filter((p) => matches(p, q)).map((p) => [s, p])).sort((a, b) => b[1].purchaseCount - a[1].purchaseCount);
      results.replaceChildren(card(`תוצאות (${hits.length})`, hits.map(([s, p]) => [h('div', { class: 'supplier-tag' }, s.title), productRow(s, p)])));
    } else {
      results.replaceChildren(supplierTiles(suppliers));
    }
  };
  renderResults(query);
  // As on the phone: the search at the top, then the four numbers, then the suppliers (two to a row).
  return page('products', 'ספקים ומוצרים', null, null,
    withVoice(search, (t) => suppliers.reduce((n, s) => n + s.products.filter((p) => matches(p, t)).length, 0)),
    h('section', { class: 'card hero' }, kpis([
      ['ספקים', String(suppliers.length)], ['מוצרים', String(suppliers.reduce((s, x) => s + x.products.length, 0))],
      ['סה״כ רכישות מאז ומעולם', money(suppliers.reduce((s, x) => s + (state.vat ? x.totalWithVat : x.totalBeforeVat), 0))],
      ['חשבוניות', String(suppliers.reduce((s, x) => s + x.invoices.length, 0))]])),
    recentIncreases(suppliers),
    results,
    h('div', { class: 'toolbar' }, h('button', { class: 'button tonal', onclick: () => exportCatalog(suppliers) }, '⬇ ייצוא ספקים ומוצרים ל-Excel')),
    vatSwitch());
}

/** The suppliers as names, two to a row: starred first, then by how much was bought before VAT (as on the phone). */
function supplierTiles(suppliers) {
  const favorites = favoriteSuppliers();
  const starred = (s) => favorites.has(String(s.groupId));
  const ordered = [...suppliers].sort((a, b) => (starred(b) - starred(a)) || (b.totalBeforeVat - a.totalBeforeVat));
  return h('div', { class: 'tiles' }, ordered.map((s) => {
    const on = starred(s);
    return h('div', { class: 'supplier-tile', role: 'link', tabindex: 0, onclick: () => { location.hash = `#/supplier/${s.groupId}`; } },
      h('button', { class: 'star' + (on ? ' on' : ''), type: 'button', title: on ? 'הסר מהמועדפים' : 'הוסף למועדפים', 'aria-label': on ? 'הסר מהמועדפים' : 'הוסף למועדפים',
        onclick: (e) => { e.stopPropagation(); toggleFavorite(s.groupId); render(); } }, on ? '★' : '☆'),
      h('span', { class: 'supplier-tile-title' }, s.title));
  }));
}

/** Products whose last price rose at all (before VAT), bought in the last 90 days, newest first (as on the phone). */
function recentIncreases(suppliers) {
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const ups = suppliers.flatMap((s) => s.products.map((p) => [s, p]))
    .filter(([, p]) => (p.lastChangePercent ?? 0) >= 0.01 && p.lastChangeIsPrice && (p.lastDate ?? '') >= since)
    .sort((a, b) => (b[1].lastDate ?? '').localeCompare(a[1].lastDate ?? '') || b[1].lastChangePercent - a[1].lastChangePercent);
  if (!ups.length) return null;
  return h('details', { class: 'card section', open: true },
    h('summary', {}, h('span', {}, 'התייקרויות אחרונות'), pill(String(ups.length), 'danger')),
    h('p', { class: 'note' }, 'מוצרים שהמחיר האחרון שלהם עלה לעומת הקנייה הקודמת (כל עלייה), ונקנו ב-90 הימים האחרונים.'),
    ups.map(([s, p]) => [h('div', { class: 'supplier-tag' }, s.title), productRow(s, p)]));
}

// The supplier screen's tab: 0 the products (the default), 1 the purchases (as on the phone; kept while the app is open).
const supplierTab = { tab: 0 };

function tabRow(labels, selected, onSelect) {
  return h('nav', { class: 'tabs', role: 'tablist' }, labels.map((label, i) => h('button', {
    class: 'tab' + (i === selected ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': i === selected ? 'true' : 'false', onclick: () => onSelect(i),
  }, label)));
}

function supplierView(groupId) {
  const s = state.data.catalog().find((x) => x.groupId === groupId);
  if (!s) return page('products', 'הספק לא נמצא', null, null, vatSwitch());
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש מוצר או ברקוד' });
  const list = h('div', { class: 'stack' });
  // The products, whatever the time picked; most units bought first (as on the phone).
  const renderList = (q) => {
    const items = (q.trim() ? s.products.filter((p) => matches(p, q.trim())) : s.products).slice().sort((a, b) => b.totalQuantity - a.totalQuantity);
    list.replaceChildren(s.products.length
      ? card(`המוצרים של הספק (${items.length})`, items.map((p) => productRow(s, p)))
      : card(null, h('p', { class: 'muted' }, 'אין פירוט מוצרים: החשבוניות של הספק לא מפרטות פריטים.')));
  };
  search.addEventListener('input', (e) => renderList(e.target.value));
  renderList('');
  const tabs = tabRow(['מוצרים', 'רכישות'], supplierTab.tab, (i) => { supplierTab.tab = i; render(); });
  // As on the phone: the supplier's name, then the tabs, then the products' search, all staying at
  // the top while the list scrolls.
  const sticky = h('div', { class: 'stack' }, h('div', { class: 'title sticky-title' }, h('h1', {}, s.title)), tabs,
    supplierTab.tab === 0 && s.products.length ? withVoice(search, (t) => s.products.filter((p) => matches(p, t)).length) : null);
  return page('products', null, null, sticky, ...(supplierTab.tab === 0 ? [list] : purchasesTab(s)), vatSwitch());
}

/** The purchases tab: the time choice, the three numbers, the spending, the price changes and the invoices of the time. */
function purchasesTab(s) {
  const months = timeMonths(supplierTime);
  // The time picked: the invoices dated in it, and the products bought in it.
  const invoices = s.invoices.filter((i) => inMonths(months, i.date));
  const products = months ? s.products.filter((p) => p.purchases.some((b) => inMonths(months, b.date))) : s.products;
  // Invoices with no items of their own (only a general line, no delivery note found).
  const itemized = new Set(products.flatMap((p) => p.purchases.filter((b) => inMonths(months, b.date)).map((b) => b.documentId)));
  const missing = invoices.filter((i) => !itemized.has(i.documentId)).length;
  const total = invoices.reduce((t, i) => t + ((state.vat ? i.total : i.amountBeforeVat) ?? 0), 0);
  const points = sameDayTogether(invoices.filter((i) => i.date && (state.vat ? i.total : i.amountBeforeVat) != null)
    .map((i) => ({ date: i.date.slice(0, 10), value: state.vat ? i.total : i.amountBeforeVat, detail: i.number ? '#' + i.number : null })), (n) => `${n} חשבוניות`);
  const years = yearsOf(s.invoices.map((i) => i.date).concat(s.products.flatMap((p) => p.purchases.map((b) => b.date))));
  return [
    timeChoice(supplierTime, years),
    // Three numbers in one row: the total (as the VAT switch says), invoices and products.
    h('section', { class: 'card hero' }, kpis([
      [state.vat ? 'סה״כ כולל מע״מ' : 'סה״כ לפני מע״מ', money(total)],
      ['חשבוניות', String(invoices.length)],
      ['מוצרים', invoices.length && !products.length ? 'אין פירוט' : String(products.length), missing && products.length ? `חסר פירוט ב-${missing} חשבוניות` : null],
    ])),
    spendingCard('סכום כל רכישה לאורך זמן', points),
    s.notes ? card('פירוט מתעודות משלוח',
      h('p', { class: 'muted' }, 'החשבוניות של הספק לא מפרטות מוצרים; הפריטים נלקחים מתעודות המשלוח התואמות (נאספות בטלפון).'),
      kpis([['תעודות משלוח שנקראו', String(s.notes.notes)], ['חשבוניות עם פירוט', `${s.notes.matchedInvoices} מתוך ${s.invoices.length}`]])) : null,
    priceChangesCard(s, priceChanges(s, months)),
    invoicesCard(invoices),
  ];
}

/**
 * Each product's latest price change in the time (as the phone's ProductCatalog.priceChanges): walking
 * back from its newest purchase, the first change of a price between two purchases; a 30% swing on
 * single units is left out as a mistake, and changes under 0.01% are no change.
 */
function priceChanges(s, months) {
  return s.products.flatMap((p) => {
    const priced = p.purchases.filter((b) => b.unitPrice != null);
    for (let i = priced.length - 1; i > 0; i--) {
      const now = priced[i], before = priced[i - 1].unitPrice, after = now.unitPrice;
      if (months && !(now.date && months.includes(now.date.slice(0, 7)))) {
        if (now.date && months.every((m) => now.date.slice(0, 7) > m)) continue;
        break;
      }
      if (!(before > 0)) continue;
      const percent = (after - before) / before * 100;
      if (Math.abs(percent) < 0.01) continue;
      const single = (now.quantity ?? 1) <= 1 && (priced[i - 1].quantity ?? 1) <= 1;
      if (single && Math.abs(percent) > 30) continue;
      return [{ product: p, date: now.date, before, after, percent }];
    }
    return [];
  }).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || Math.abs(b.percent) - Math.abs(a.percent));
}

/** The price changes of the time: closed by default, five at first (as on the phone). */
function priceChangesCard(s, changes) {
  if (!changes.length) return null;
  const list = h('div', { class: 'stack' });
  let all = false;
  const draw = () => {
    const rows = (all ? changes : changes.slice(0, 5)).map((c) => h('a', { class: 'row', href: `#/product/${s.groupId}/${encodeURIComponent(c.product.key)}` },
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, c.product.name),
        h('div', { class: 'muted' }, [c.date ? displayDate(c.date) : null, `${money(shown(c.before, c.date))} → ${money(shown(c.after, c.date))}`].filter(Boolean).join(' · '))),
      h('div', { class: 'row-end' }, changePill(c.percent))));
    if (changes.length > 5) rows.push(h('button', { class: 'button tonal', type: 'button', onclick: () => { all = !all; draw(); } }, all ? 'הצג פחות' : `הצג את כל ${changes.length}`));
    list.replaceChildren(...rows);
  };
  draw();
  return h('details', { class: 'card section' }, h('summary', {}, h('span', {}, `שינויי מחיר (${changes.length})`)), list);
}

/** The time's invoices, newest first; an invoice opens its page. */
function invoicesCard(invoices) {
  if (!invoices.length) return null;
  return card(`החשבוניות בזמן (${invoices.length})`, [...invoices].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')).map((inv) =>
    h('a', { class: 'row', href: `#/doc/${inv.documentId}` },
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, 'חשבונית ', ltr(inv.number ? '#' + inv.number : '—')),
        h('div', { class: 'muted' }, displayDate(inv.date) ?? '')),
      h('div', { class: 'amount' }, money(state.vat ? inv.total : inv.amountBeforeVat)))));
}

function productView(groupId, key) {
  const s = state.data.catalog().find((x) => x.groupId === groupId);
  const whole = s?.products.find((x) => x.key === key || x.formerKeys?.includes(key));
  if (!whole) return page('products', 'המוצר לא נמצא', null, null, vatSwitch());
  const months = timeMonths(productTime);
  // The last price is the product's latest, whatever the time; the rest is of the time picked.
  const p = { ...whole, purchases: whole.purchases.filter((b) => inMonths(months, b.date)) };
  // Spending is by tax invoices; orders without one show in prices and quantities only.
  const spentOf = (list) => list.filter((b) => !b.orderNumber).reduce((t, b) => t + (b.amount != null ? shown(b.amount, b.date) : 0), 0);
  const spent = spentOf(p.purchases), wholeSpent = spentOf(whole.purchases);
  const totalQty = p.purchases.reduce((t, b) => t + (b.quantity ?? 0), 0);
  const count = new Set(p.purchases.map((b) => b.documentId)).size;
  const spending = sameDayTogether(p.purchases.filter((b) => b.date && b.amount != null && !b.orderNumber).map((b) => ({ date: b.date.slice(0, 10), value: shown(b.amount, b.date), detail: b.quantity != null ? `${qty(b.quantity)} יח׳` : null })), (n) => `${n} רכישות`);
  const prices = [...new Map(p.purchases.filter((b) => b.date && b.unitPrice != null).map((b) => [b.date.slice(0, 10),
    { date: b.date.slice(0, 10), value: shown(b.unitPrice, b.date), detail: b.orderNumber ? `מהזמנה #${b.orderNumber}` : null }])).values()];
  const monthsQty = quantityByMonth(p).map(([m, q]) => ({ date: m + '-01', value: q }));
  const priceBox = h('div', { class: 'chart' }), qtyBox = h('div', { class: 'chart' });
  requestAnimationFrame(() => {
    timeChart(priceBox, prices, { mark: 'line', format: money });
    timeChart(qtyBox, monthsQty, { mark: 'bars', format: (v) => `${qty(v)} יח׳` });
  });
  // With a time picked, each number also says its all-time one (as on the phone).
  const ever = (v) => (months ? `מאז ומעולם: ${v}` : null);
  const years = yearsOf(whole.purchases.map((b) => b.date));
  // As on the phone, one column: the time choice, the last price with its numbers, the spending, the
  // price and quantity charts, then every purchase. The product's name and its supplier stay at the
  // top while the page scrolls, as on the supplier page.
  return page('products', null, null, h('div', { class: 'title sticky-title' }, h('h1', {}, p.name), h('p', {}, s.title)),
    timeChoice(productTime, years),
    h('section', { class: 'card hero' },
      h('div', { class: 'muted' }, state.vat ? 'מחיר אחרון ליחידה (כולל מע״מ)' : 'מחיר אחרון ליחידה (לפני מע״מ)'),
      h('div', { class: 'big' }, money(shown(whole.lastPrice, whole.lastDate)), ' ', changePill(whole.lastChangePercent)),
      kpis([
        [state.vat ? 'סה״כ כולל מע״מ' : 'סה״כ לפני מע״מ', money(spent), months ? ever(money(wholeSpent)) : null],
        ['סה״כ הוזמנו', qty(totalQty), months ? ever(qty(whole.totalQuantity)) : null],
        ['קניות', String(count), months ? ever(String(whole.purchaseCount)) : null],
        whole.lastDate && ['קנייה אחרונה', displayDate(whole.lastDate)],
      ]),
      whole.sku ? h('p', { class: 'muted' }, 'ברקוד / מק״ט: ', ltr(whole.sku)) : null,
      barcodeMark(whole.sku)),
    spendingCard('סכום כל רכישה של המוצר', spending),
    card('מחיר ליחידה לאורך זמן', prices.length ? priceBox : h('p', { class: 'muted' }, 'אין מחירים בחשבוניות של המוצר.')),
    card('כמות שהוזמנה בכל חודש', monthsQty.length ? qtyBox : h('p', { class: 'muted' }, 'אין כמויות בחשבוניות של המוצר.')),
    historyCard(p),
    vatSwitch());
}

/** Every purchase, newest first: a row each, tapped to its invoice (an order without one has none to open). */
function historyCard(p) {
  return card('כל הקניות', p.purchases.length
    ? [...p.purchases].reverse().map((b) => {
      const sub = [b.orderNumber ? `הזמנה #${b.orderNumber} · בלי חשבונית` : (b.invoiceNumber ? '#' + b.invoiceNumber : null),
        b.quantity == null ? null : `${qty(b.quantity)} יח׳`,
        b.unitPrice == null ? null : `מחיר ליח׳ ${money(shown(b.unitPrice, b.date))}`].filter(Boolean).join(' · ');
      return h(b.orderNumber ? 'div' : 'a', { class: 'row', href: b.orderNumber ? null : `#/doc/${b.documentId}` },
        h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, displayDate(b.date) ?? '—'), h('div', { class: 'muted' }, sub)),
        h('div', { class: 'amount' }, money(shown(b.amount, b.date))));
    })
    : h('p', { class: 'muted' }, 'אין קניות בזמן הזה.'),
  vatNote());
}

// --- Excel (SheetJS, loaded only when needed) ------------------------------------------------
let xlsxLoading;
function loadXlsx() {
  xlsxLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => { xlsxLoading = null; reject(new Error('לא הצלחתי לטעון את רכיב ה-Excel')); };
    document.head.appendChild(s);
  });
  return xlsxLoading;
}

async function saveWorkbook(fileName, sheets) {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  for (const [name, rows] of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = rows[0].map((_, c) => ({ wch: Math.min(45, Math.max(8, ...rows.map((r) => String(r[c] ?? '').length + 2))) }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  XLSX.writeFile(wb, fileName);
}

function exportPeriod(p) {
  const docs = [...p.documents].sort((a, b) => (a.invoice_date ?? '').localeCompare(b.invoice_date ?? ''));
  const rows = [['סטטוס', 'ספק', 'ח.פ / עוסק', 'סוג מסמך', 'מספר', 'תאריך', 'תקופת חשבון', 'תיאור', 'קבוצה', 'סוג הוצאה', 'לפני מע״מ', 'מע״מ', 'סה״כ', 'קובץ', 'קישור']];
  for (const d of docs) {
    rows.push([STATUS[d.status] ?? d.status, d.supplier_name ?? '', d.supplier_tax_id ?? '', DOC_TYPE[d.doc_type] ?? d.doc_type ?? '', d.invoice_number ?? '',
      displayDate(d.invoice_date) ?? '', displayPeriod(d.billing_start, d.billing_end) ?? '', d.description ?? '', d.group?.title ?? '', d.group ? KIND_LABEL[d.group.kind] ?? '' : '',
      d.amount_before_vat ?? '', d.vat_amount ?? '', d.total ?? '', d.file_name, `https://drive.google.com/file/d/${d.drive_file_id}/view`]);
  }
  saveWorkbook(`חשבוניות ${p.period?.year ?? ''} ${p.period?.label ?? p.folder_name}.xlsx`, [['חשבוניות', rows]]).catch((e) => alertBox(e.message));
}

function exportCatalog(suppliers) {
  const sRows = [['ספק', 'חשבוניות', 'סה״כ לפני מע״מ', 'סה״כ כולל מע״מ', 'מוצרים', 'קנייה ראשונה', 'קנייה אחרונה']];
  const pRows = [['ספק', 'מוצר', 'ברקוד / מק״ט', 'קניות', 'סה״כ יחידות', 'מחיר אחרון ליח׳ (לפני מע״מ)', 'שינוי אחרון %', 'קנייה אחרונה', 'סה״כ רכישות (לפני מע״מ)']];
  for (const s of suppliers) {
    sRows.push([s.title, s.invoices.length, +s.totalBeforeVat.toFixed(2), +s.totalWithVat.toFixed(2), s.products.length, displayDate(s.firstPurchase) ?? '', displayDate(s.lastPurchase) ?? '']);
    for (const p of s.products) {
      const spent = p.purchases.reduce((t, b) => t + (b.amount ?? 0), 0);
      pRows.push([s.title, p.name, p.sku ?? '', p.purchaseCount, p.totalQuantity, p.lastPrice ?? '', p.lastChangePercent == null ? '' : +p.lastChangePercent.toFixed(1),
        displayDate(p.lastDate) ?? '', +spent.toFixed(2)]);
    }
  }
  saveWorkbook('ספקים ומוצרים.xlsx', [['ספקים', sRows], ['מוצרים', pRows]]).catch((e) => alertBox(e.message));
}

function alertBox(text) { root().prepend(h('div', { class: 'center' }, card(null, h('p', { class: 'error' }, text)))); }

// --- credit card check (the same matching as on the phone) -----------------------------------
const OUTCOME_ORDER = ['missing', 'matched', 'no_invoice', 'outside'];
state.card = { statements: [], error: null };

function invoicesForMatching() {
  return state.data.documents()
    .filter((d) => d.invoice_id != null && !EXCLUDED.includes(d.status))
    .map((d) => ({ documentId: d.id, supplierName: d.supplier_name, supplierTaxId: d.supplier_tax_id, date: d.invoice_date?.slice(0, 10) ?? null,
      total: d.total, groupId: d.group?.id ?? null, description: d.description, folder: d.folder_name }));
}

async function addStatements(files) {
  state.card.error = null;
  try {
    const XLSX = await loadXlsx();
    for (const f of files) {
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      const rows = wb.SheetNames.flatMap((n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' }));
      const txs = parseStatement(rows);
      if (!txs.length) { state.card.error = `בקובץ "${f.name}" לא זוהה פירוט עסקאות. כרגע נתמך הייצוא של ישראכרט (Excel).`; continue; }
      state.card.statements = state.card.statements.filter((s) => s.name !== f.name).concat([{ name: f.name, txs }]);
    }
  } catch (e) {
    state.card.error = 'לא הצלחתי לקרוא את הקובץ: ' + e.message;
  }
  render();
}

function cardView(folder) {
  const periods = state.data.periods();
  const p = periods.find((x) => x.folder_name === folder) ?? periods[0];
  if (!p) return page('card', 'הצלבה מול כרטיס אשראי', null, null, card(null, h('p', {}, 'אין עדיין תקופות.')));
  const input = h('input', { type: 'file', accept: '.xlsx,.xls,.csv', multiple: true, hidden: true, onchange: (e) => addStatements([...e.target.files]) });
  const drop = h('div', { class: 'dropzone', onclick: () => input.click(),
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
    ondragleave: (e) => e.currentTarget.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); addStatements([...e.dataTransfer.files]); } },
  h('strong', {}, state.card.statements.length ? 'הוסף קובץ נוסף (חודש חיוב נוסף)' : 'גרור לכאן את קובץ פירוט העסקאות, או לחץ לבחירה'),
  h('span', { class: 'muted' }, 'ייצוא Excel מאתר חברת האשראי. הקובץ נקרא בדפדפן בלבד ולא נשמר.'), input);
  const select = h('select', { class: 'select', onchange: (e) => { location.hash = `#/card/${e.target.value}`; } },
    periods.map((x) => h('option', { value: x.folder_name, selected: x === p ? true : null }, `תקופה ${x.period?.label ?? x.folder_name} ${x.period?.year ?? ''}`)));
  const files = state.card.statements.length ? h('div', { class: 'pills' }, state.card.statements.map((s) => h('span', { class: 'pill neutral' }, ltr(s.name), ` · ${s.txs.length} חיובים `,
    h('button', { class: 'pill-x', title: 'הסר', onclick: () => { state.card.statements = state.card.statements.filter((x) => x !== s); render(); } }, '✕')))) : null;
  const head = card(null, h('div', { class: 'toolbar' }, h('label', { class: 'muted' }, 'תקופה: '), select), drop, files,
    state.card.error ? h('p', { class: 'error' }, state.card.error) : null,
    state.card.statements.length === 1 ? h('p', { class: 'note' }, 'תקופה של חודשיים נפרסת בדרך כלל על שני דפי חיוב: הוסף גם את הקובץ של החודש השני.') : null);
  if (!state.card.statements.length) return page('card', 'הצלבה מול כרטיס אשראי', 'כל חיוב בכרטיס מול החשבונית שלו', null, head);

  const period = { year: p.period.year, start: p.period.start, end: p.period.end };
  const accounts = state.data.groups.filter((g) => g.onAccount).map(account);
  const m = matchAll(merge(state.card.statements.map((s) => s.txs)), invoicesForMatching(), period, accounts);
  const by = (o) => m.results.filter((r) => r.outcome === o).sort((a, b) => a.transaction.date.localeCompare(b.transaction.date));
  const [missing, matched, noInvoice, outside] = OUTCOME_ORDER.map(by);
  const inPeriodCount = m.results.length - outside.length;
  const sum = (list) => list.reduce((t, r) => t + r.transaction.amount, 0);
  const txRow = (r) => {
    const t = r.transaction, inv = r.invoice;
    const sub = [displayDate(t.date), t.details, inv ? `חשבונית: ${inv.supplierName ?? ''} · ${displayDate(inv.date) ?? ''}` : null].filter(Boolean).join(' · ');
    return h(inv ? 'a' : 'div', { class: 'row', href: inv ? `#/doc/${inv.documentId}` : null },
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, t.merchant), h('div', { class: 'muted' }, sub)), h('div', { class: 'amount' }, money(t.amount)));
  };
  const section = (title, list, tone, open, explain) => list.length ? h('details', { class: 'card section', open: open || null },
    h('summary', {}, h('span', {}, title), pill(String(list.length), tone)), explain ? h('p', { class: 'note' }, explain) : null, list.map(txRow)) : null;
  const pending = p.pending;

  return page('card', 'הצלבה מול כרטיס אשראי', `תקופה ${p.period.label} ${p.period.year}`, null, head,
    h('section', { class: 'card hero' },
      h('div', { class: 'big ' + (missing.length ? 'error' : '') }, missing.length ? `${missing.length} חיובים בלי חשבונית · ${money(sum(missing))}` : 'לכל החיובים בתקופה נמצאה חשבונית'),
      h('div', { class: 'muted' }, `${inPeriodCount} חיובים בתקופה · ${matched.length} מותאמים · ${noInvoice.length} לא צריכים חשבונית`),
      pending ? h('p', { class: 'error' }, `${pending} חשבוניות עוד לא נקראו בטלפון, וייתכן שחלק מהחיובים יתאימו אליהן אחרי הקריאה.`) : null),
    section('חיובים בלי חשבונית', missing, 'danger', true, 'לא נמצאה חשבונית באותו סכום, מ-45 יום לפני החיוב ועד 15 יום אחריו.'),
    m.accounts.map(accountCard),
    section('מותאמים', matched, 'success', false),
    section('לא צריך חשבונית', noInvoice, 'neutral', false, 'מסים, ביטוח לאומי, עמלות וחנויות חו״ל.'),
    section('מחוץ לתקופה', outside, 'neutral', false, 'חיובים בקובץ שהתאריך שלהם בתקופה אחרת.'));
}

/** A supplier on account: each card payment with the invoices that add up to it. */
function accountCard(b) {
  const uncovered = b.payments.filter((p) => !b.hints.get(p)).length;
  const name = b.payments[0]?.merchant || b.account.title;
  const invLine = (inv) => h('a', { class: 'row sub', href: `#/doc/${inv.documentId}` },
    h('div', { class: 'row-main' }, h('div', {}, inv.description ?? 'חשבונית'), h('div', { class: 'muted' }, displayDate(inv.date) ?? '')), h('div', { class: 'amount' }, money(inv.total)));
  return h('section', { class: 'card' },
    h('div', { class: 'period-head' }, h('h2', {}, `בהקפה: ${name}`), pill(uncovered ? 'חסרות חשבוניות' : 'מכוסה', uncovered ? 'danger' : 'success')),
    h('p', { class: 'muted' }, uncovered ? `ל-${uncovered} תשלומים לא נמצאו חשבוניות שמסתכמות בדיוק בסכום.` : 'לכל תשלום בכרטיס נמצאו החשבוניות שמסתכמות בו.'),
    b.payments.map((p) => {
      const covered = b.hints.get(p);
      return h('div', { class: 'payment' },
        h('div', { class: 'payment-head' }, h('div', {}, h('div', { class: 'amount big-amount' }, money(p.amount)), h('div', { class: 'muted' }, `שולם בכרטיס ב-${displayDate(p.date)}`)),
          pill(covered ? 'מכוסה' : 'חסרות חשבוניות', covered ? 'success' : 'danger')),
        covered ? covered.map(invLine) : h('p', { class: 'note' }, 'לא נמצאו חשבוניות שמסתכמות בדיוק בסכום הזה.'));
    }),
    b.unassigned.length ? h('details', { class: 'section' }, h('summary', {}, h('span', {}, `חשבוניות שלא שויכו לתשלום (${b.unassigned.length})`)),
      h('p', { class: 'note' }, 'עוד לא שולמו, או ששולמו בדף חיוב שלא הוספת.'), b.unassigned.map(invLine)) : null);
}

// --- uploading invoices from the computer (the phone reads them when the app opens) ----------
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const MAX_UPLOAD = 5 * 1024 * 1024;
const UPLOAD_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
state.uploads = [];

function periodOfDate(d) {
  const m = d.getMonth() + 1, start = m % 2 ? m : m - 1;
  return `${d.getFullYear()}-${String(start).padStart(2, '0')}-${String(start + 1).padStart(2, '0')}`;
}

function uploadView(chosen) {
  const known = state.data.periods().map((x) => x.folder_name);
  const now = periodOfDate(new Date());
  const options = [...new Set([now, ...known])].sort().reverse();
  const period = chosen && /^\d{4}-\d{2}-\d{2}$/.test(chosen) ? chosen : now;
  if (!options.includes(period)) options.unshift(period);
  const select = h('select', { class: 'select', onchange: (e) => history.replaceState(null, '', `#/upload?period=${e.target.value}`) },
    options.map((f) => h('option', { value: f, selected: f === period ? true : null }, `תקופה ${parsePeriod(f)?.label ?? f} ${parsePeriod(f)?.year ?? ''}`)));
  if (!state.token) {
    return page('invoices', 'העלאת חשבוניות', null, null, card(null, h('p', {}, 'כדי להעלות קבצים ל-Drive צריך להתחבר עם Google.'),
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => signIn() }, 'התחבר עם Google'))));
  }
  const input = h('input', { type: 'file', accept: UPLOAD_TYPES.join(','), multiple: true, hidden: true, onchange: (e) => uploadFiles([...e.target.files], select.value) });
  const drop = h('div', { class: 'dropzone', onclick: () => input.click(),
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
    ondragleave: (e) => e.currentTarget.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); uploadFiles([...e.dataTransfer.files], select.value); } },
  h('strong', {}, 'גרור לכאן חשבוניות (PDF או תמונה), או לחץ לבחירה'), h('span', { class: 'muted' }, 'הקבצים עולים לתיקיית התקופה ב-Drive.'), input);
  const list = state.uploads.length ? card('קבצים', state.uploads.map((u) => h('div', { class: 'row' },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, ltr(u.file.name)), u.name ? h('div', { class: 'muted' }, 'נשמר בשם ', ltr(u.name)) : null,
      u.fileId ? readingLine(u.fileId) : null),
    pill(u.status, u.tone)))) : null;
  return page('invoices', 'העלאת חשבוניות', null, null,
    card(null, h('div', { class: 'toolbar' }, h('label', { class: 'muted' }, 'לתקופה: '), select), drop,
      h('p', { class: 'note' }, 'הטלפון קורא את הקבצים החדשים בפעם הבאה שפותחים את האפליקציה (או בלחיצה על "קרא חשבוניות"), ואחרי הקריאה הם יופיעו גם כאן.')),
    list);
}

/**
 * Every file the app already has: in the database (also duplicates it removed) and in Drive,
 * trash included. A file found again (e.g. the same email attachment) is never uploaded and read twice.
 */
async function knownHashes() {
  const inDrive = (await driveList("appProperties has { key='app' and value='invoice-collector' }", 'appProperties'))
    .map((f) => f.appProperties?.sha256).filter(Boolean);
  return new Set([...state.data.knownHashes(), ...inDrive]);
}

async function sha256Hex(buf) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function driveList(q, fields) {
  const out = [];
  let pageToken = '';
  do {
    const r = await (await drive(`${DRIVE}?q=${encodeURIComponent(q)}&fields=nextPageToken,files(${fields})&pageSize=1000&spaces=drive${pageToken ? '&pageToken=' + pageToken : ''}`)).json();
    out.push(...(r.files ?? []));
    pageToken = r.nextPageToken ?? '';
  } while (pageToken);
  return out;
}

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
async function folder(name, parent) {
  const q = `mimeType='application/vnd.google-apps.folder' and name='${esc(name)}' and '${esc(parent)}' in parents and trashed=false`;
  const found = (await driveList(q, 'id'))[0];
  if (found) return found.id;
  const r = await fetch(DRIVE + '?fields=id', { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }) });
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  return (await r.json()).id;
}

// --- reading before uploading: an invoice the app already has (also as another file, e.g. a
// photo of it) is never uploaded, so it doesn't reach Drive and the phone at all --------------
const bytesToBase64 = (bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/** The reading server's error, said carefully when Google refused for billing. */
const BILLING_TEXT = 'גוגל לא מאשרת את הקריאה בגלל בעיית חיוב. כנראה נגמר הקרדיט של Gemini (אם יש יתרה, ייתכן שזה עיכוב בסנכרון אצל גוגל). בדיקת היתרה: console.cloud.google.com/billing';
const readerError = (body, r) => new Error(body.error === 'billing' ? BILLING_TEXT : body.error ?? `שגיאה ${r.status}`);

async function readBeforeUpload(name, type, bytes) {
  const r = await fetch(CONFIG.reader, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: type, data: bytesToBase64(bytes) }) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw readerError(body, r);
  return body;
}

const normNumber = (n) => String(n ?? '').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/^0+/, '') || null;

/**
 * Where the app already has this invoice (same supplier by tax id or name, same number, same
 * total): {folder, documentId} from the data, or {folder, pending: true} among files waiting
 * for the phone. Null when it is new.
 */
function alreadyHave(e) {
  const number = normNumber(e?.invoice_number);
  if (!number || e.is_invoice === false) return null;
  const taxId = normalizeTaxId(e.supplier_tax_id);
  const sameSupplier = (name, tax) => (taxId && normalizeTaxId(tax) === taxId) || (e.supplier_name && name && sameName(name, e.supplier_name));
  const sameTotal = (t) => e.total == null || t == null || Math.abs(t - e.total) < 0.01;
  const doc = state.data.documents().find((d) => d.invoice_id != null && !['duplicate', 'not_invoice'].includes(d.status)
    && normNumber(d.invoice_number) === number && sameTotal(d.total) && sameSupplier(d.supplier_name, d.supplier_tax_id));
  if (doc) return { folder: doc.folder_name, documentId: doc.id };
  for (const f of state.pending?.files ?? []) {
    const o = state.pending.readings.get(f.id)?.extraction;
    if (o && normNumber(o.invoice_number) === number && sameTotal(o.total) && sameSupplier(o.supplier_name, o.supplier_tax_id)) return { folder: f.appProperties?.period, pending: true };
  }
  return null;
}

/** The period an invoice belongs in: the chosen one, or its own when dated after it. */
function periodFor(e, chosen) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e?.invoice_date ?? '');
  if (!m || e.is_invoice === false) return chosen;
  const own = periodOfDate(new Date(+m[1], +m[2] - 1, +m[3]));
  return own > chosen ? own : chosen;
}

const isTaxDoc = (e) => e && e.is_invoice !== false && ['tax_invoice', 'tax_invoice_receipt', 'credit_note'].includes(e.doc_type);

/**
 * Uploads files to their period's Drive folder. entries: File, or {file, reading} when already
 * read. Each file is read first (unless given), and not uploaded when the app already has it.
 */
async function uploadFiles(entries, periodKey) {
  if (!parsePeriod(periodKey) || !entries.length) return;
  const items = entries.map((x) => (x instanceof File ? { file: x } : { ...x })).map((x) => ({ ...x, status: 'ממתין', tone: 'neutral' }));
  state.uploads = [...items, ...state.uploads];
  render();
  const set = (u, status, tone, name) => { u.status = status; u.tone = tone; if (name) u.name = name; render(); };
  const folders = new Map(); // period -> {id, taken}
  const folderOf = async (key) => {
    if (!folders.has(key)) {
      const p = parsePeriod(key);
      const id = await folder(p.label, await folder(String(p.year), await folder('חשבוניות', 'root')));
      folders.set(key, { id, taken: new Set((await driveList(`'${id}' in parents and trashed=false`, 'name')).map((f) => f.name.replace(/\.[^.]*$/, ''))) });
    }
    return folders.get(key);
  };
  try {
    const hashes = await knownHashes();
    const today = new Date();
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    for (const u of items) {
      const f = u.file;
      if (!UPLOAD_TYPES.includes(f.type)) { set(u, 'לא PDF או תמונה', 'warning'); continue; }
      if (f.size > MAX_UPLOAD) { set(u, 'גדול מ-5MB: העלה מהטלפון', 'warning'); continue; }
      const buf = new Uint8Array(await f.arrayBuffer());
      const hash = await sha256Hex(buf);
      if (hashes.has(hash)) { set(u, 'כבר קיים', 'neutral'); continue; }
      if (!u.reading && CONFIG.reader) {
        set(u, 'קורא ובודק כפולות…', 'info');
        try { u.reading = await readBeforeUpload(f.name, f.type, buf); } catch (e) { u.readError = e.message; }
      }
      const e = u.reading?.extraction;
      const have = e && alreadyHave(e);
      if (have) { set(u, `כבר קיימת בתקופה ${parsePeriod(have.folder)?.label ?? have.folder}`, 'neutral'); continue; }
      const key = periodFor(e, periodKey);
      const target = await folderOf(key);
      set(u, 'מעלה…', 'info');
      let n = 1, stem;
      do { stem = `${day}_${String(n++).padStart(3, '0')}`; } while (target.taken.has(stem));
      target.taken.add(stem);
      const ext = (f.name.match(/\.([^.]+)$/)?.[1] ?? (f.type === 'application/pdf' ? 'pdf' : 'jpg')).toLowerCase();
      const name = `${stem}.${ext}`;
      const meta = { name, parents: [target.id], description: `הועלה מהאתר: ${f.name}`, appProperties: { app: 'invoice-collector', sha256: hash, period: key, source: u.source ?? 'web' } };
      const body = new FormData();
      body.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
      body.append('file', new Blob([buf], { type: f.type }));
      const r = await fetch(`${UPLOAD_API}?uploadType=multipart&fields=id`, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token }, body });
      if (!r.ok) { set(u, `שגיאה (${r.status})`, 'danger'); continue; }
      hashes.add(hash);
      u.fileId = (await r.json()).id;
      if (u.reading) {
        // Saved for the phone, which then doesn't read the file again.
        await fetch(CONFIG.reader, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileId: u.fileId, reading: u.reading }) }).catch(() => {});
      }
      set(u, key === periodKey ? 'הועלה' : `הועלה לתקופה ${parsePeriod(key).label} (לפי התאריך)`, 'success', name);
    }
    await loadPending();
    const unread = items.filter((u) => u.fileId && !u.reading).map((u) => u.fileId);
    if (unread.length) readPending(unread);
  } catch (e) {
    items.filter((u) => ['ממתין', 'מעלה…', 'קורא ובודק כפולות…'].includes(u.status)).forEach((u) => { u.status = 'שגיאה'; u.tone = 'danger'; });
    alertBox('ההעלאה נכשלה: ' + e.message);
    render();
  }
}

// --- importing from Gmail (links downloaded by the server function) ---------------------------
state.gmail = { period: null, busy: false, progress: null, result: null, error: null, picked: new Set() };

async function fetchLinkThroughServer(links) {
  if (!CONFIG.linkFetcher) return null;
  const r = await fetch(CONFIG.linkFetcher, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ links }) });
  return r.ok ? r.json() : null;
}

async function searchGmail(periodKey) {
  const g = state.gmail;
  Object.assign(g, { period: periodKey, busy: true, progress: [0, 0], result: null, error: null });
  render();
  try {
    const period = parsePeriod(periodKey);
    const found = await findInvoices(state.token, period, fetchLinkThroughServer, (d, t) => { g.progress = [d, t]; g.waiting = null; render(); },
      (sec) => { g.waiting = sec; render(); });
    const hashes = await knownHashes();
    const seen = new Set();
    let repeats = 0;
    for (const it of found.items) {
      if (!it.bytes) continue;
      it.hash = await sha256Hex(it.bytes);
      it.exists = hashes.has(it.hash);
      if (seen.has(it.hash)) { it.repeat = true; repeats++; }
      seen.add(it.hash);
    }
    const end = Date.parse(periodEnd(period));
    found.items.forEach((i) => { i.late = i.received >= end; });
    const items = found.items.filter((i) => !i.repeat);
    // Read the new files now and compare them with what the app has (by supplier, number and
    // total): the same invoice as another file (e.g. a photo of it) is not offered again.
    const toRead = items.filter((i) => i.bytes && !i.exists && !i.locked);
    if (CONFIG.reader && toRead.length) {
      let done = 0;
      g.checking = [0, toRead.length];
      render();
      const queue = [...toRead];
      await Promise.all(Array.from({ length: 2 }, async () => {
        while (queue.length) {
          const i = queue.shift();
          try { i.reading = await readBeforeUpload(i.name, i.type, i.bytes); } catch (e) { i.readError = e.message; }
          const e = i.reading?.extraction;
          i.have = e ? alreadyHave(e) : null;
          // A bill that is not a tax invoice (a ארנונה bill) still goes in when it is a fixed expense's.
          i.notTax = e ? !isTaxDoc(e) && groupFor(state.data.groups, { supplierName: e.supplier_name, supplierTaxId: e.supplier_tax_id, description: e.description })?.kind !== FIXED : false;
          i.target = e ? periodFor(e, periodKey) : periodKey;
          g.checking = [++done, toRead.length];
          render();
        }
      }));
      g.checking = null;
    }
    g.result = { items, ignored: found.ignored + repeats };
    g.picked = new Set(items.filter((i) => i.bytes && !i.exists && !i.locked && !i.have && !i.notTax));
  } catch (e) {
    g.error = String(e.message ?? e);
  }
  g.busy = false;
  render();
}

function gmailView(chosen) {
  const g = state.gmail;
  const known = state.data.periods().map((x) => x.folder_name);
  const now = periodOfDate(new Date());
  const period = chosen && /^\d{4}-\d{2}-\d{2}$/.test(chosen) ? chosen : g.period ?? now;
  const options = [...new Set([now, period, ...known])].sort().reverse();
  const select = h('select', { class: 'select', disabled: g.busy || null, onchange: (e) => { location.hash = `#/gmail?period=${e.target.value}`; } },
    options.map((f) => h('option', { value: f, selected: f === period ? true : null }, `תקופה ${parsePeriod(f)?.label ?? f} ${parsePeriod(f)?.year ?? ''}`)));
  const canRead = state.token && (state.scopes ?? '').includes(GMAIL_SCOPE);
  const start = () => {
    if (canRead) { searchGmail(period); return; }
    state.afterSignIn = () => searchGmail(period);
    signIn(GMAIL_SCOPE);
  };
  const head = card(null, h('div', { class: 'toolbar' }, h('label', { class: 'muted' }, 'תקופה: '), select,
    h('button', { class: 'primary', disabled: g.busy || null, onclick: start }, g.result && g.period === period ? 'חפש שוב' : 'חפש חשבוניות במייל')),
  h('p', { class: 'note' }, `מיילים שמזכירים חשבונית, שהתקבלו מתחילת התקופה ועד ${EXTRA_DAYS} יום אחרי סופה: קבצים מצורפים, וגם חשבוניות שנשלחו כקישור להורדה. חשבונית שהתאריך שלה אחרי התקופה מועברת אחרי הקריאה לתקופה שלה. הגישה למייל היא לקריאה בלבד.`),
  !canRead ? h('p', { class: 'note' }, 'בפעם הראשונה Google תבקש לאשר לאתר לקרוא את המייל. אם יופיע מסך שהאפליקציה לא אומתה, זה תקין: לוחצים "המשך".') : null,
  g.busy ? h('div', { class: 'toolbar' }, h('div', { class: 'spinner small' }), h('span', {}, g.checking ? `קורא את החשבוניות ובודק אם כבר קיימות… ${g.checking[0]} מתוך ${g.checking[1]}`
    : g.progress?.[1] ? `קורא מיילים… ${g.progress[0]} מתוך ${g.progress[1]}` : 'מחפש במייל…'),
    g.waiting ? h('span', { class: 'muted' }, `Gmail ביקש להאט, ממשיך בעוד ${g.waiting} שניות`) : null) : null,
  g.error ? h('p', { class: 'error' }, g.error) : null);
  if (!g.result || g.period !== period) return page('invoices', 'ייבוא חשבוניות מהמייל', null, null, head);

  const items = g.result.items;
  const fresh = items.filter((i) => i.bytes && !i.exists && !i.locked && !i.have && !i.notTax);
  const already = items.filter((i) => i.have);
  const notTax = items.filter((i) => i.notTax && !i.have);
  const exists = items.filter((i) => i.exists);
  const locked = items.filter((i) => i.locked && !i.exists);
  const linkOnly = items.filter((i) => i.linkOnly);
  const row = (i, check) => h('label', { class: 'row pick' },
    check ? h('input', { type: 'checkbox', checked: g.picked.has(i) || null, onchange: (e) => { e.target.checked ? g.picked.add(i) : g.picked.delete(i); render(); } }) : null,
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, i.linkOnly ? i.name : ltr(i.name)),
      h('div', { class: 'muted' }, [new Date(i.received).toLocaleDateString('he-IL'), i.from.replace(/<.*>/, '').replace(/"/g, '').trim(), i.subject].filter(Boolean).join(' · ')),
      i.reading ? h('div', { class: 'reading' }, [i.reading.extraction?.supplier_name, displayDate(i.reading.extraction?.invoice_date),
        i.reading.extraction?.invoice_number ? '#' + i.reading.extraction.invoice_number : null, i.reading.extraction?.total != null ? money(i.reading.extraction.total) : null].filter(Boolean).join(' · ')) : null),
    i.have ? pill(`כבר קיימת בתקופה ${parsePeriod(i.have.folder)?.label ?? i.have.folder}${i.have.pending ? ' (ממתינה לטלפון)' : ''}`, 'neutral') : null,
    i.target && i.target !== g.period ? pill(`תעלה לתקופה ${parsePeriod(i.target)?.label} (לפי התאריך)`, 'info') : null,
    !i.target && i.late ? pill('התקבל אחרי סוף התקופה', 'neutral') : null,
    i.link && !i.linkOnly ? pill('מקישור', 'info') : null,
    i.linkOnly ? h('a', { class: 'text', href: i.link, target: '_blank', rel: 'noopener noreferrer' }, 'פתח קישור ↗') : null);
  const section = (title, list, tone, check, explain) => list.length ? card(null, h('div', { class: 'period-head' }, h('h2', {}, title), pill(String(list.length), tone)),
    explain ? h('p', { class: 'note' }, explain) : null, list.map((i) => row(i, check))) : null;
  const doImport = () => {
    const entries = [...g.picked].map((i) => ({ file: new File([i.bytes], i.name, { type: i.type }), reading: i.reading, source: 'gmail' }));
    g.result = null;
    location.hash = `#/upload?period=${period}`;
    uploadFiles(entries, period);
  };
  return page('invoices', 'ייבוא חשבוניות מהמייל', null, null, head,
    h('section', { class: 'card hero' },
      h('div', { class: 'big' }, fresh.length ? `${fresh.length} חשבוניות חדשות` : 'אין חשבוניות חדשות'),
      h('div', { class: 'muted' }, [already.length ? `${already.length} כבר קיימות (כקובץ אחר)` : null, `${exists.length} כבר ב-Drive`, notTax.length ? `${notTax.length} לא חשבוניות מס` : null, locked.length ? `${locked.length} מוגנות בסיסמה` : null, linkOnly.length ? `${linkOnly.length} קישורים שלא ירדו` : null,
        g.result.ignored ? `${g.result.ignored} קבצים אחרים דולגו (לוגו, כפולות, תעודות משלוח)` : null].filter(Boolean).join(' · ')),
      fresh.length ? h('div', { class: 'toolbar' }, h('button', { class: 'primary', disabled: !g.picked.size || null, onclick: doImport }, `העלה ${g.picked.size} חשבוניות לתקופה`)) : null),
    section('חדשות', fresh, 'success', true),
    section('לא חשבוניות מס', notTax, 'neutral', true, 'קבלות, תעודות משלוח ומסמכים אחרים שאינם חשבונית מס. לא מסומנות להעלאה; אפשר לסמן אם רוצים לשמור אותן.'),
    section('כבר קיימות', already, 'neutral', false, 'אותה חשבונית (אותו ספק, מספר וסכום) כבר נמצאת באפליקציה, למשל כצילום. לא תעלה שוב.'),
    section('מוגנות בסיסמה', locked, 'warning', false, 'קובץ PDF עם סיסמה: יש לייבא אותו מהטלפון, ששומר את הסיסמאות ופותח אותן.'),
    section('קישורים שלא הצלחתי להוריד', linkOnly, 'warning', false, 'המייל מפנה להורדה באתר של הספק, והקובץ לא ירד אוטומטית. פתח את הקישור, הורד את החשבונית והעלה אותה בהעלאה מהמחשב.'),
    section('כבר ב-Drive', exists, 'neutral', false));
}

// --- files uploaded but not yet read by the phone, and reading them on the server -------------
state.pending = null;          // {files, readings: Map(fileId -> reading)}
state.reading = new Map();     // fileId -> 'busy' | error text

async function loadPending() {
  if (!state.token || !state.data) return;
  try {
    const known = new Set(state.data.documents().map((d) => d.drive_file_id));
    const files = (await driveList("appProperties has { key='app' and value='invoice-collector' } and trashed=false", 'id,name,mimeType,appProperties,createdTime,parents'))
      .filter((f) => !known.has(f.id));
    const ids = new Set(files.map((f) => f.id));
    const sidecars = (await driveList("appProperties has { key='role' and value='reading' } and trashed=false", 'id,appProperties'))
      .filter((f) => ids.has(f.appProperties?.file));
    const readings = new Map(state.pending?.readings ?? []);
    await Promise.all(sidecars.filter((f) => !readings.has(f.appProperties.file)).map(async (f) => {
      try { readings.set(f.appProperties.file, await (await drive(`${DRIVE}/${f.id}?alt=media`)).json()); } catch { /* skip */ }
    }));
    state.pending = { files, readings };
    const commands = await driveList("appProperties has { key='role' and value='command' } and trashed=false", 'id,appProperties');
    state.commands = new Map();
    await Promise.all(commands.map(async (c) => {
      try { const o = await (await drive(`${DRIVE}/${c.id}?alt=media`)).json(); state.commands.set(o.file, { id: c.id, action: o.action }); } catch { /* skip */ }
    }));
    render();
  } catch (e) {
    console.warn('pending', e);
  }
}

const pendingIn = (folder) => (state.pending?.files ?? []).filter((f) => f.appProperties?.period === folder);

/** Periods that only exist in Drive so far (files uploaded for a new period). */
function newPendingPeriods(periods) {
  const known = new Set(periods.map((p) => p.folder_name));
  const extra = [...new Set((state.pending?.files ?? []).map((f) => f.appProperties?.period).filter((k) => k && !known.has(k)))];
  return extra.length ? h('div', { class: 'grid' }, extra.map((k) => h('a', { class: 'card link', href: `#/period/${k}` },
    h('div', { class: 'period-head' }, h('h2', {}, ltr(parsePeriod(k)?.label ?? k)), h('span', { class: 'muted' }, parsePeriod(k)?.year ?? '')),
    h('div', { class: 'pills' }, pill(`${pendingIn(k).length} הועלו, ממתינות לטלפון`, 'info'))))) : null;
}

async function readPending(ids) {
  if (!CONFIG.reader || !state.token) return;
  const queue = ids.filter((id) => !state.pending?.readings.has(id) && state.reading.get(id) !== 'busy');
  queue.forEach((id) => state.reading.set(id, 'busy'));
  render();
  const one = async (id) => {
    try {
      const r = await fetch(CONFIG.reader, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId: id }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw readerError(body, r);
      state.pending?.readings.set(id, body);
      state.reading.delete(id);
      await placeByDate(id, body).catch((e) => console.warn('move', e));
    } catch (e) {
      state.reading.set(id, 'הקריאה נכשלה: ' + e.message);
    }
    render();
  };
  await Promise.all(Array.from({ length: 2 }, async () => { while (queue.length) await one(queue.shift()); }));
}

/**
 * An invoice can't be reported before its date: one dated after the period it was put in (e.g.
 * emailed in the first days of the next period) moves to its own period, before the phone takes it.
 */
async function placeByDate(id, reading) {
  const f = state.pending?.files.find((x) => x.id === id);
  const e = reading.extraction ?? {};
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e.invoice_date ?? '');
  if (!f || e.is_invoice === false || !m) return;
  const target = periodOfDate(new Date(+m[1], +m[2] - 1, +m[3]));
  const current = f.appProperties?.period;
  if (!current || target <= current) return;
  const p = parsePeriod(target);
  const to = await folder(p.label, await folder(String(p.year), await folder('חשבוניות', 'root')));
  const from = (f.parents ?? []).join(',');
  const r = await fetch(`${DRIVE}/${id}?addParents=${to}${from ? '&removeParents=' + from : ''}&fields=id,parents,appProperties`, {
    method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ appProperties: { period: target } }) });
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  Object.assign(f, await r.json());
  f.movedFrom = current;
  render();
}

/** What the server read from a file, in one line; or its reading status. */
function readingLine(id) {
  const r = state.pending?.readings.get(id);
  const status = state.reading.get(id);
  if (!r) return status === 'busy' ? h('div', { class: 'muted' }, 'קורא עם Gemini…') : status ? h('div', { class: 'error' }, status) : null;
  const e = r.extraction ?? {};
  return h('div', { class: 'reading' },
    e.is_invoice === false ? pill('לא חשבונית מס', 'warning') : pill(DOC_TYPE[e.doc_type] ?? 'נקרא', 'success'),
    h('span', {}, [e.supplier_name, displayDate(e.invoice_date), e.total != null ? money(e.total) : null, e.description].filter(Boolean).join(' · ')),
    movedNote(id));
}

function movedNote(id) {
  const f = state.pending?.files.find((x) => x.id === id);
  return f?.movedFrom ? pill(`הועברה לתקופה ${parsePeriod(f.appProperties.period)?.label} לפי תאריך החשבונית`, 'info') : null;
}

function pendingCard(folder) {
  const files = pendingIn(folder);
  if (!files.length) return null;
  const unread = files.filter((f) => !state.pending.readings.has(f.id) && state.reading.get(f.id) !== 'busy');
  return h('section', { class: 'card' },
    h('div', { class: 'period-head' }, h('h2', {}, 'הועלו וממתינות לטלפון'), pill(String(files.length), 'info')),
    h('p', { class: 'note' }, 'הקבצים כבר ב-Drive. הקריאה כאן מוצגת מיד, והטלפון ישתמש בה כשהאפליקציה תיפתח (בלי לקרוא שוב). אישור של חשבונית לבדיקה נעשה בטלפון.'),
    unread.length && CONFIG.reader ? h('div', { class: 'toolbar' }, h('button', { class: 'button tonal', onclick: () => readPending(unread.map((f) => f.id)) }, `קרא עכשיו (${unread.length})`)) : null,
    files.map((f) => h('div', { class: 'row' },
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, ltr(f.name)), readingLine(f.id)),
      commandPill(f.id),
      h('a', { class: 'text', href: `#/pending/${f.id}` }, state.pending.readings.has(f.id) ? 'בדוק ואשר' : 'פתח'))));
}


// --- money: the day's takings and the balance (replaces the owner's Excel) -----------------
// Icons of the money screens (the same as the phone's drawables).
const MICON = {
  cash: 'M11.8,10.9c-2.27,-0.59 -3,-1.2 -3,-2.15 0,-1.09 1.01,-1.85 2.7,-1.85 1.78,0 2.44,0.85 2.5,2.1h2.21c-0.07,-1.72 -1.12,-3.3 -3.21,-3.81V3h-3v2.16c-1.94,0.42 -3.5,1.68 -3.5,3.61 0,2.31 1.91,3.46 4.7,4.13 2.5,0.6 3,1.48 3,2.41 0,0.69 -0.49,1.79 -2.7,1.79 -2.06,0 -2.87,-0.92 -2.98,-2.1h-2.2c0.12,2.19 1.76,3.42 3.68,3.83V21h3v-2.15c1.95,-0.37 3.5,-1.5 3.5,-3.55 0,-2.84 -2.43,-3.81 -4.7,-4.4z',
  wallet: 'M21,18v1c0,1.1 -0.9,2 -2,2H5c-1.11,0 -2,-0.9 -2,-2V5c0,-1.1 0.89,-2 2,-2h14c1.1,0 2,0.9 2,2v1h-9c-1.11,0 -2,0.9 -2,2v8c0,1.1 0.89,2 2,2h9zM12,16h10V8H12v8zM16,13.5c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5z',
  card: 'M20,4H4c-1.11,0 -1.99,0.89 -1.99,2L2,18c0,1.11 0.89,2 2,2h16c1.11,0 2,-0.89 2,-2V6c0,-1.11 -0.89,-2 -2,-2zM20,18H4v-6h16v6zM20,8H4V6h16v2z',
  store: 'M20,4H4v2h16V4zM21,14v-2l-1,-5H4l-1,5v2h1v6h10v-6h4v6h2v-6h1zM12,18H6v-4h6v4z',
  person: 'M12,12c2.21,0 4,-1.79 4,-4s-1.79,-4 -4,-4 -4,1.79 -4,4 1.79,4 4,4zM12,14c-2.67,0 -8,1.34 -8,4v2h16v-2c0,-2.66 -5.33,-4 -8,-4z',
  home: 'M10,20v-6h4v6h5v-8h3L12,3 2,12h3v8z',
  list: 'M3,13h2v-2H3v2zM3,17h2v-2H3v2zM3,9h2V7H3v2zM7,13h14v-2H7v2zM7,17h14v-2H7v2zM7,7v2h14V7H7z',
  edit: 'M3,17.25V21h3.75L17.81,9.94l-3.75,-3.75L3,17.25zM20.71,7.04c0.39,-0.39 0.39,-1.02 0,-1.41l-2.34,-2.34c-0.39,-0.39 -1.02,-0.39 -1.41,0l-1.83,1.83 3.75,3.75 1.83,-1.83z',
  calendar: 'M19,4h-1V2h-2v2H8V2H6v2H5C3.89,4 3.01,4.9 3.01,6L3,20c0,1.1 0.89,2 2,2h14c1.1,0 2,-0.9 2,-2V6c0,-1.1 -0.9,-2 -2,-2zM19,20H5V9h14v11z',
  chart: 'M5,9.2h3V19H5V9.2zM10.6,5h2.8v14h-2.8V5zM16.2,13H19v6h-2.8V13z',
  percent: 'M7.5,11C9.43,11 11,9.43 11,7.5S9.43,4 7.5,4 4,5.57 4,7.5 5.57,11 7.5,11zM7.5,6C8.33,6 9,6.67 9,7.5S8.33,9 7.5,9 6,8.33 6,7.5 6.67,6 7.5,6zM4.0,18.58l14.58,-14.58l1.41,1.41l-14.58,14.58zM16.5,13c-1.93,0 -3.5,1.57 -3.5,3.5s1.57,3.5 3.5,3.5 3.5,-1.57 3.5,-3.5 -1.57,-3.5 -3.5,-3.5zM16.5,18c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5z',
};
function micon(name, color) {
  const span = document.createElement('span');
  span.className = 'micon';
  span.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="${color ?? 'currentColor'}" d="${MICON[name]}"/></svg>`;
  return span;
}
const SECTION_ICON = { accounts: 'wallet', private_income: 'wallet', cards: 'card', private_expense: 'card', orders: 'store', employee: 'person', fixed: 'home' };
const DAY_LETTER = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
const HEB_MONTH = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const dayLetter = (s) => DAY_LETTER[new Date(s + 'T00:00:00Z').getUTCDay()];
const shortDate = (s) => `${+s.slice(8, 10)}.${+s.slice(5, 7)}`;
const monthName = (ym) => `${HEB_MONTH[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const num = (s) => { const t = String(s ?? '').replace(/[,₪\s]/g, ''); return t === '' ? null : Number.isFinite(+t) ? +t : NaN; };

/** Fixed expense title to its invoices' dates, from the app's data (a linked payment is paid when one is in its cycle). */
// Fixed expenses always count as still to pay until their charge day (owner, 2026-11-28): no
// invoice or card statement marks them paid; only the owner does (when paying early).
const invoicePaid = () => () => false;

/** The invoices of a VAT period's report (from = its first month, 'YYYY-MM'), for the computed VAT. */
function vatPurchases(from) {
  const m = +from.slice(5, 7);
  const folder = `${from}-${String(m + 1).padStart(2, '0')}`;
  return state.data.documents().filter((d) => d.folder_name === folder && d.invoice_id != null && !EXCLUDED.includes(d.status))
    .map((d) => ({ groupTitle: d.group?.title ?? null, kind: d.group?.kind ?? null, vat: d.vat_amount ?? 0 }));
}
/** A computed payment's amount for its charge on due (VAT), or null. */
const autoAmounts = (b, today) => (item, due) => (item.auto === M.AUTO_VAT ? M.vat(b, M.vatPeriodFor(due), vatPurchases(M.vatPeriodFor(due)), today).payable
  : item.auto === M.AUTO_INCOME_TAX ? M.advance(b, M.vatPeriodFor(due), today) : null);

async function loadMoney() {
  if (state.source === 'dev') {
    try { state.money = { book: M.fromJson(await (await fetch('dev-money.json', { cache: 'no-store' })).json()), id: null, dev: true }; } catch { state.money = { error: 'אין עותק בדיקה' }; }
    render(); return;
  }
  if (!state.token) { state.money = { error: 'צריך להתחבר כדי לראות ולעדכן' }; render(); return; }
  state.money = { ...(state.money ?? {}), loading: true };
  try {
    const f = (await driveList("appProperties has { key='role' and value='money' } and trashed=false", 'id'))[0];
    if (!f) { state.money = { error: 'עוד אין ספר כסף ב-Drive. פתח את לשונית "כסף" באפליקציה בטלפון, והוא ייווצר.' }; render(); return; }
    state.money = { book: M.fromJson(await (await drive(`${DRIVE}/${f.id}?alt=media`)).json()), id: f.id };
  } catch (e) { state.money = { error: e.message }; }
  render();
}

/** A change from the page: merged with the latest in Drive (the phone may have written meanwhile) and saved. */
async function saveMoney(change) {
  const m = state.money;
  if (!m?.book) return;
  m.book = change(m.book);
  m.saving = true; render();
  if (m.dev) { m.saving = false; render(); return; }
  try {
    const latest = M.fromJson(await (await drive(`${DRIVE}/${m.id}?alt=media`)).json());
    m.book = M.merge(latest, m.book);
    const r = await fetch(`${UPLOAD_API}/${m.id}?uploadType=media&fields=id`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify(M.toJson(m.book)) });
    if (!r.ok) throw new Error(`Drive ${r.status}`);
    m.error = null;
  } catch (e) { m.error = 'השמירה נכשלה: ' + e.message; }
  m.saving = false; render();
}

function moneyView(query) {
  const m = state.money;
  if (!m) { loadMoney(); return page('money', null, null, null, h('p', { class: 'muted' }, 'טוען…')); }
  if (!m.book) return page('money', null, null, null, m.loading ? h('p', { class: 'muted' }, 'טוען…') : h('p', { class: 'error' }, m.error ?? ''));
  const b = m.book, today = M.todayIso(), paid = invoicePaid(), auto = autoAmounts(b, today);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(query.get('d') ?? '') ? query.get('d') : today;
  const ym = /^\d{4}-\d{2}$/.test(query.get('m') ?? '') ? query.get('m') : today.slice(0, 7);
  const tab = query.get('tab') === 'history' ? 'history' : 'today';
  const go = (d) => { location.hash = `#/money?m=${ym}&d=${d}`; };

  // 1. The day: two big fields and save; the note on demand; the date opens a calendar.
  const ex = b.days[day] && !b.days[day].deleted ? b.days[day] : null;
  const field = (label, value) => {
    const input = h('input', { class: 'mn-input', inputmode: 'decimal', value: value ?? '', placeholder: '0' });
    return [input, h('label', { class: 'mn-field' }, h('span', { class: 'mn-eyebrow' }, label), h('div', { class: 'mn-input-wrap' }, h('span', { class: 'mn-cur' }, '₪'), input))];
  };
  const [reg, regBox] = field('קופה', ex?.register);
  const [debt, debtBox] = field('חובות', ex?.debts);
  const note = h('input', { class: 'search', value: ex?.note ?? '', placeholder: 'הערה: חג, מלחמה…' });
  const noteBox = h('div', { class: 'money-note', hidden: !ex?.note || null }, note);
  const noteToggle = ex?.note ? null : h('button', { class: 'text', onclick: () => { noteBox.hidden = false; noteToggle.remove(); note.focus(); } }, '+ הערה');
  const sum = h('span', { class: 'mn-sum' }, money(M.dayTotal(ex ?? {})));
  const upd = () => { sum.textContent = money((num(reg.value) || 0) + (num(debt.value) || 0)); };
  reg.oninput = upd; debt.oninput = upd;
  const err = h('span', { class: 'error' }, m.error ?? '');
  const save = () => {
    const r = num(reg.value), dd = num(debt.value);
    if (Number.isNaN(r) || Number.isNaN(dd)) { err.textContent = 'סכום לא תקין'; return; }
    const empty = r == null && dd == null && !note.value.trim();
    saveMoney((bk) => ({ ...bk, days: { ...bk.days, [day]: { date: day, register: r, debts: dd, note: note.value.trim() || null, at: Date.now(), ...(empty ? { deleted: true } : {}) } } }));
  };
  [reg, debt, note].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); }));
  // Overview: this week and this month (against the same days before), and the business balance.
  const pctDiff = (now, before) => (before > 0 ? (now - before) / before * 100 : null);
  const weekStart = M.weekStart(today), lastWeekStart = M.addDays(weekStart, -7);
  const sumRange = (from, to) => M.liveDays(b).filter((d) => d.date >= from && d.date <= to).reduce((x, d) => x + (d.register ?? 0) + (d.debts ?? 0), 0);
  const week = sumRange(weekStart, today), weekBefore = sumRange(lastWeekStart, M.addDays(today, -7));
  const monthStart = `${today.slice(0, 7)}-01`;
  const prevMonth = M.addDays(monthStart, -1).slice(0, 7);
  const month = sumRange(monthStart, today), monthBefore = sumRange(`${prevMonth}-01`, `${prevMonth}-${today.slice(8, 10)}`);
  const bus = M.balance(b, M.BUSINESS, today, paid, auto);
  const due = M.outgoing(b, M.BUSINESS, today, paid, auto).reduce((x, [, r]) => x + r, 0);
  const delta = (d, what) => d == null ? h('span', { class: 'mn-delta' }, '') : h('span', { class: 'mn-delta ' + (d >= 0 ? 'up' : 'down') }, `${d >= 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)}% ${what}`);
  const date = h('input', { type: 'date', class: 'mn-date', value: day, max: today, onchange: (e) => e.target.value && go(e.target.value) });
  // The day's entry: a title and the date on top, two large fields, then the note, the total and save.
  const entry = h('section', { class: 'mn-entry' },
    h('div', { class: 'mn-entry-top' },
      h('div', {}, h('div', { class: 'mn-entry-title' }, micon('cash'), day === today ? 'הקופה של היום' : `הקופה של יום ${dayLetter(day)}'`),
        ex ? h('span', { class: 'mn-saved' }, '✓ נרשם') : h('span', { class: 'mn-saved pending' }, 'עוד לא נרשם')),
      h('div', { class: 'mn-date-row' }, h('button', { class: 'mn-step', title: 'יום קודם', onclick: () => go(M.addDays(day, -1)) }, '›'), date,
        h('button', { class: 'mn-step', title: 'יום הבא', disabled: day >= today || null, onclick: () => go(M.addDays(day, 1)) }, '‹'))),
    h('div', { class: 'mn-fields' }, regBox, debtBox),
    h('div', { class: 'mn-entry-bottom' },
      h('div', { class: 'mn-entry-note' }, noteBox, noteToggle, err),
      h('div', { class: 'mn-total' }, h('span', { class: 'mn-eyebrow' }, 'סה"כ היום'), sum),
      h('button', { class: 'primary mn-save', disabled: m.saving || null, onclick: save }, m.saving ? 'שומר…' : 'שמור')),
    // The week and the month so far, smaller: today stays the main thing.
    h('div', { class: 'mn-wm' },
      h('div', {}, h('span', { class: 'mn-eyebrow' }, micon('chart'), 'השבוע'), h('strong', {}, money(week)), delta(pctDiff(week, weekBefore), 'מול השבוע שעבר')),
      h('div', {}, h('span', { class: 'mn-eyebrow' }, micon('calendar'), 'החודש'), h('strong', {}, money(month)), delta(pctDiff(month, monthBefore), 'מול החודש שעבר'))));

  // Quick update: the lines changed often, each an input in place (saved on Enter or leaving it).
  const quickItems = M.liveItems(b).filter((i) => i.quick);
  const quickName = (t) => (t.includes('סליקה') ? 'סליקה' : t.includes('2924') ? 'אשראי עסקי' : t.replace(/\s*\(.*\)/, '').trim());
  const quickTile = (i) => {
    const input = h('input', { class: 'mn-q-input' + (M.section(i.section)?.incoming ? '' : ' out'), inputmode: 'decimal', value: i.amount == null ? '' : i.amount.toLocaleString('en-US', { maximumFractionDigits: 2 }), placeholder: '—' });
    const commit = () => { const v = num(input.value); if (Number.isNaN(v) || v === (i.amount ?? null)) return; saveMoney((bk) => ({ ...bk, items: { ...bk.items, [i.id]: { ...bk.items[i.id], amount: v, at: Date.now() } } })); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    input.addEventListener('change', commit);
    return h('label', { class: 'mn-q' }, h('span', { class: 'mn-q-name' }, quickName(i.title)),
      h('div', { class: 'mn-q-row' }, h('span', { class: 'mn-cur' }, '₪'), input),
      h('span', { class: 'mn-q-when' }, i.at > 1 ? `עודכן ${shortDate(new Date(i.at).toISOString().slice(0, 10))}` : ' '));
  };
  // Business and private apart: two panels side by side, each two rows high.
  const quickPanel = (scope, label) => {
    const mine = quickItems.filter((i) => M.section(i.section)?.scope === scope);
    return mine.length ? h('div', { class: `mn-q-panel ${scope}` }, h('div', { class: 'mn-q-panel-title' }, micon(scope === M.BUSINESS ? 'store' : 'person'), label), h('div', { class: 'mn-q-grid' }, mine.map(quickTile))) : null;
  };
  const quick = quickItems.length ? [h('div', { class: 'mn-head' }, h('h2', {}, micon('edit'), 'עדכון מהיר'), h('span', { class: 'muted' }, 'לחץ על סכום, הקלד ו-Enter')),
    h('section', { class: 'mn-quick' }, quickPanel(M.BUSINESS, 'עסקי'), quickPanel(M.PRIVATE, 'פרטי'))] : null;

  const tiles = h('section', { class: 'mn-kpis single' },
    h('a', { class: 'mn-kpi link', href: '#/balances' }, h('span', { class: 'mn-eyebrow' }, micon('wallet'), 'מאזן עסק ‹'), h('strong', { class: bus < 0 ? 'neg' : '' }, money(bus)),
      h('span', { class: 'mn-delta' }, `נזיל ${money(M.incoming(b, M.BUSINESS))} · עוד ירד ${money(due)}`)));

  // 3. A small chart of the last 12 weeks.
  const box = h('div', { class: 'chart money-chart' });
  const weeks = M.recentWeeks(b, today, 12);
  queueMicrotask(() => timeChart(box, weeks.map((w) => ({ date: w.start, value: w.totals.total, detail: `שבוע ${shortDate(w.start)}–${shortDate(M.addDays(w.start, 6))}` })), { mark: 'bars', format: money }));

  // 4. History: the month as a table, as in the Excel: a row a day, the week's total in one cell
  //    beside its days (the whole week, Sunday to Saturday), the month's totals at the bottom.
  const t = M.month(b, ym);
  const pick = h('select', { class: 'select', onchange: (e) => { location.hash = `#/money?tab=history&m=${e.target.value}&d=${day}`; } },
    M.months(b, today).map((x) => h('option', { value: x, selected: x === ym || null }, monthName(x))));
  const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const weekTotals = new Map(M.weeksOf(b, ym).map((w) => [w.start, w.totals.total]));
  const rows = [];
  for (let n = 1; n <= last; n++) {
    const date = `${ym}-${String(n).padStart(2, '0')}`;
    if (date > today) break;
    const d = b.days[date] && !b.days[date].deleted ? b.days[date] : null;
    const ws = M.weekStart(date);
    const firstOfWeek = n === 1 || dayLetter(date) === 'א';
    let span = 0;
    if (firstOfWeek) for (let k = n; k <= last && `${ym}-${String(k).padStart(2, '0')}` <= today && (k === n || dayLetter(`${ym}-${String(k).padStart(2, '0')}`) !== 'א'); k++) span++;
    const cell = (v) => h('td', { class: 'num' }, v == null || v === 0 ? '' : money(v));
    rows.push(h('tr', { class: [dayLetter(date) === 'ש' ? 'sat' : '', date === day ? 'on' : '', firstOfWeek && n > 1 ? 'week-start' : ''].join(' '), onclick: () => go(date) },
      h('td', {}, n), h('td', {}, dayLetter(date)), cell(d?.register), cell(d?.debts), h('td', { class: 'num strong' }, d ? money(M.dayTotal(d)) : ''),
      firstOfWeek ? h('td', { class: 'num week', rowspan: span }, money(weekTotals.get(ws) ?? 0)) : null,
      h('td', { class: 'note' }, d?.note ?? '')));
  }
  const history = h('div', { class: 'mn-history' }, h('div', { class: 'mn-head' }, h('h2', {}, micon('list'), 'היסטוריה'), pick), h('section', { class: 'mn-card' },
    h('div', { class: 'table-wrap' }, h('table', { class: 'money-table' },
      h('thead', {}, h('tr', {}, ['תאריך', 'יום', 'קופה', 'חובות', 'יומי', 'שבועי', 'הערה'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows),
      h('tfoot', {}, h('tr', {}, h('td', { colspan: 2 }, 'סה"כ'), h('td', { class: 'num' }, money(t.register)), h('td', { class: 'num' }, money(t.debts)), h('td', { class: 'num strong' }, money(t.total)), h('td', {}), h('td', {})))))));

  // VAT and the income tax advance: the current report so far, the one before in full.
  const head = (title, extra) => h('div', { class: 'mn-head' }, h('h2', {}, title), extra ?? null);
  return page('money', null, null, null, h('div', { class: 'mn' },
    h('div', { class: 'mn-title' },
      h('div', {}, h('h1', {}, 'כסף'), h('div', { class: 'mn-subtitle' }, `${['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][new Date(today + 'T00:00:00Z').getUTCDay()]}, ${+today.slice(8, 10)} ב${HEB_MONTH[+today.slice(5, 7) - 1]} ${today.slice(0, 4)}`,
        m.dev ? ' · עותק בדיקה מקומי' : '')),
      h('a', { class: 'mn-link', href: '#/balances' }, 'יתרות ותשלומים', h('span', {}, '‹'))),
    // Two tabs: today (entry, balances, VAT) and history (the weeks' chart and the month table).
    h('nav', { class: 'mn-tabs' },
      h('a', { class: 'mn-tab' + (tab === 'today' ? ' on' : ''), href: `#/money?m=${ym}&d=${day}` }, micon('cash'), 'היום'),
      h('a', { class: 'mn-tab' + (tab === 'history' ? ' on' : ''), href: `#/money?tab=history&m=${ym}&d=${day}` }, micon('list'), 'היסטוריה')),
    tab === 'today' ? [tiles, entry, quick] : [
      head([micon('chart'), 'הכנסות לפי שבוע'], h('span', { class: 'muted' }, '12 שבועות אחרונים')), h('section', { class: 'mn-card' }, box),
      history]));
}

// VAT and the income tax advance for the current two-month period (data so far only).
function taxCard(b, today) {
  const cur = `${today.slice(0, 4)}-${String(Math.floor((+today.slice(5, 7) - 1) / 2) * 2 + 1).padStart(2, '0')}`;
  const taxBlock = (from) => {
    const v = M.vat(b, from, vatPurchases(from), today), adv = M.advance(b, from, today), [net] = M.turnover(b, from, today);
    const to = M.addDays(`${from}-01`, 40).slice(0, 7);
    // The VAT as a bar: the takings' VAT, of it the input VAT deducted, the rest to pay.
    const share = v.sales > 0 ? Math.max(0, Math.min(1, v.purchases / v.sales)) : 0;
    return h('div', { class: 'tax-card' + (v.complete ? '' : ' live') },
      h('div', { class: 'tax-top' }, h('span', { class: 'tax-period' }, `${monthName(from).split(' ')[0]}–${monthName(to)}`),
        h('span', { class: 'tax-chip' }, v.complete ? 'סופי' : 'עד היום')),
      h('div', { class: 'tax-item' },
        h('span', { class: 'tax-label' }, 'מע"מ לתשלום'), h('span', { class: 'tax-value' + (v.payable < 0 ? ' ok' : '') }, money(v.payable)),
        h('div', { class: 'tax-bar', title: 'מתוך מע"מ העסקאות: החלק המקוזז בתשומות, והחלק לתשלום' }, h('span', { class: 'in', style: `width:${(share * 100).toFixed(1)}%` }), h('span', { class: 'pay' })),
        h('div', { class: 'tax-legend' }, h('span', {}, `מע"מ עסקאות ${money(v.sales)}:`), h('span', {}, h('i', { class: 'k-in' }), `תשומות ${money(v.purchases)}`), h('span', {}, h('i', { class: 'k-out' }), 'לתשלום'))),
      h('div', { class: 'tax-item' },
        h('span', { class: 'tax-label' }, 'מקדמת מס הכנסה'), h('span', { class: 'tax-value' }, adv == null ? '—' : money(adv)),
        h('div', { class: 'tax-legend' }, h('span', {}, M.advanceRate(b) == null ? 'לא הוגדר שיעור מקדמה' : `${+M.advanceRate(b).toFixed(2)}% ממחזור של ${money(net)}`))));
  };
  return h('section', { class: 'tax-section' },
    h('div', { class: 'mn-head' }, h('h2', {}, micon('percent'), 'מע"מ ומקדמות')),
    taxBlock(cur));
}

function balancesView() {
  const m = state.money;
  if (!m?.book) { if (!m) loadMoney(); return page('money', 'יתרות ותשלומים', null, null, h('p', { class: m?.error ? 'error' : 'muted' }, m?.error ?? 'טוען…')); }
  const b = m.book, today = M.todayIso(), paid = invoicePaid(), auto = autoAmounts(b, today);
  const put = (item) => saveMoney((bk) => ({ ...bk, items: { ...bk.items, [item.id]: { ...item, at: Date.now() } } }));
  const editor = (item, sec) => {
    const f = (label, el) => h('label', { class: 'form-row' }, h('span', { class: 'muted' }, label), el);
    const title = h('input', { class: 'search', value: item.title ?? '' });
    const amount = h('input', { class: 'search', inputmode: 'decimal', value: item.amount ?? '' });
    const dueDay = h('input', { class: 'search', inputmode: 'numeric', value: item.dueDay ?? '' });
    const noteIn = h('input', { class: 'search', value: item.note ?? '' });
    const two = h('input', { type: 'checkbox', checked: (item.every ?? 1) >= 2 || null });
    const quickBox = h('input', { type: 'checkbox', checked: item.quick || null });
    const err = h('span', { class: 'error' });
    const save = () => {
      const a = num(amount.value), dd = dueDay.value.trim() ? +dueDay.value : null;
      if (!title.value.trim() || Number.isNaN(a) || (dd != null && !(dd >= 1 && dd <= 31))) { err.textContent = 'בדוק את השם, הסכום והיום'; return; }
      put({ ...item, title: title.value.trim(), amount: a, dueDay: dd, note: noteIn.value.trim() || null, link: null, every: two.checked ? 2 : 1, quick: quickBox.checked });
    };
    return h('div', { class: 'review-form' },
      f('שם', title), f(sec.incoming ? 'יתרה' : 'סכום', amount),
      sec.incoming ? null : f('יום חיוב בחודש', dueDay), f('הערה', noteIn),
      sec.incoming ? null : h('label', { class: 'form-row' }, h('span', {}, two, ' כל חודשיים')),
      h('label', { class: 'form-row' }, h('span', {}, quickBox, ' הצג בעדכון מהיר')),
      h('div', { class: 'toolbar' }, h('button', { class: 'button', onclick: save }, 'שמור'),
        item.title ? h('button', { class: 'button tonal', onclick: () => saveMoney((bk) => ({ ...bk, items: { ...bk.items, [item.id]: { ...item, deleted: true, at: Date.now() } } })) }, 'מחק') : null, err));
  };
  // A ledger per section: a clean row a line (paid, name and details, charge day, amount); the
  // balance on top with a bar of what is left after what is still due.
  // The app's tones (no palette of its own) to tell the sections apart.
  const SECTION_COLOR = { accounts: 'var(--success)', fixed: 'var(--info)', cards: 'var(--warning)', orders: 'var(--warning)', employee: 'var(--neutral)', private_income: 'var(--success)', private_expense: 'var(--danger)' };
  const section = (sec) => {
    const items = M.liveItems(b).filter((i) => i.section === sec.id);
    const total = sec.incoming ? items.reduce((x, i) => x + (i.amount ?? 0), 0) : items.reduce((x, i) => x + M.remaining(b, i, today, paid, auto), 0);
    const open = state.moneyOpen?.has(sec.id) ?? false;
    const toggleOpen = () => { state.moneyOpen ??= new Set(); open ? state.moneyOpen.delete(sec.id) : state.moneyOpen.add(sec.id); render(); };
    const unpaid = sec.incoming ? 0 : items.filter((i) => i.amount != null && !M.isPaid(b, i, today, paid)).length;
    const rows = items.flatMap((i) => {
      const p = sec.incoming ? null : M.isPaid(b, i, today, paid);
      const how = p === 'invoice' ? 'שולם · יש חשבונית' : p === 'card' ? 'שולם · חיוב באשראי' : p === 'hand' ? 'שולם' : null;
      const next = sec.incoming ? null : M.nextDue(i, today);
      const later = next && next > M.addDays(today, M.HORIZON_DAYS);
      const v = i.auto === M.AUTO_VAT && next ? M.vat(b, M.vatPeriodFor(next), vatPurchases(M.vatPeriodFor(next)), today) : null;
      const vatText = v ? `${monthName(v.from).split(' ')[0]}–${monthName(v.to).split(' ')[0]}${v.complete ? '' : ', עד היום'}: עסקאות ${money(v.salesForecast)} − תשומות ${money(v.purchases)}` : null;
      const adv = i.auto === M.AUTO_INCOME_TAX && next && M.advanceRate(b) != null ? (() => { const f = M.vatPeriodFor(next); const [net, done] = M.turnover(b, f, today);
        return `מקדמה ${(+M.advanceRate(b).toFixed(2))}% × מחזור ${monthName(f).split(' ')[0]}–${monthName(M.addDays(f + '-01', 40).slice(0, 7)).split(' ')[0]}${done ? '' : ' עד היום'} ${money(net)}`; })() : null;
      const meta = [how ?? (later ? 'מעבר ל-30 הימים הקרובים, עוד לא נספר' : null), i.every >= 2 ? 'כל חודשיים' : null, adv, vatText, i.note].filter(Boolean).join(' · ');
      const editing = state.moneyEdit === i.id;
      const check = sec.incoming ? h('span', { class: 'lg-dot', style: `background:${SECTION_COLOR[sec.id]}` }) : h('button', {
        class: 'lg-check' + (p ? ' on' : '') + (p === 'invoice' || p === 'card' ? ' auto' : ''),
        disabled: (p === 'invoice' || p === 'card' || i.amount == null) || null,
        title: how ?? 'סמן ששולם החודש',
        onclick: (e) => { e.stopPropagation(); const key = M.cycleKey(i, today); put({ ...i, paidFor: i.paidFor === key ? null : key }); },
      }, p ? '✓' : '');
      return [h('div', { class: 'lg-row' + (p ? ' paid' : '') + (editing ? ' editing' : ''), onclick: () => { state.moneyEdit = editing ? null : i.id; render(); } },
        check,
        h('div', { class: 'lg-text' }, h('div', { class: 'lg-name' }, i.title), meta ? h('div', { class: 'lg-meta' + (p ? ' ok' : '') }, meta) : null),
        next ? h('span', { class: 'lg-day', title: 'החיוב הבא' }, shortDate(next)) : h('span'),
        h('span', { class: 'lg-amount' }, (() => { const a = M.amountDue(i, today, auto); return a == null ? '—' : money(a); })())),
        editing ? h('div', { class: 'lg-editor' }, editor(i, sec)) : null];
    });
    const adding = state.moneyEdit === `new-${sec.id}`;
    const fresh = { id: `w-${Date.now()}`, section: sec.id, title: '', amount: null, dueDay: null, note: null, link: null, every: 1, paidFor: null, sort: Math.max(0, ...Object.values(b.items).map((x) => x.sort)) + 1 };
    return h('section', { class: 'lg' + (open ? ' open' : '') },
      h('button', { class: 'lg-head', onclick: toggleOpen },
        h('span', { class: 'lg-icon' }, micon(SECTION_ICON[sec.id] ?? 'home', SECTION_COLOR[sec.id])),
        h('span', { class: 'lg-title' }, sec.title),
        h('span', { class: 'lg-count' }, unpaid ? `${unpaid} לא שולמו` : `${items.length}`),
        h('span', { class: 'lg-total' }, h('small', {}, sec.incoming ? 'יתרה' : 'עוד ירד'), money(total)),
        h('span', { class: 'lg-chevron' }, open ? '▴' : '▾')),
      open ? h('div', { class: 'lg-body' }, rows,
        h('div', { class: 'lg-row add', onclick: () => { state.moneyEdit = adding ? null : `new-${sec.id}`; render(); } }, h('span', { class: 'lg-plus' }, '+'), h('div', { class: 'lg-text' }, 'הוסף שורה')),
        adding ? h('div', { class: 'lg-editor' }, editor(fresh, sec)) : null) : null);
  };
  const bus = M.balance(b, M.BUSINESS, today, paid, auto), prv = M.balance(b, M.PRIVATE, today, paid, auto);
  const busIn = M.incoming(b, M.BUSINESS), busDue = M.outgoing(b, M.BUSINESS, today, paid, auto).reduce((x, [, r]) => x + r, 0);
  const left = busIn > 0 ? Math.max(0, Math.min(1, bus / busIn)) : 0;
  const hero = h('section', { class: 'bal-hero' },
    h('div', { class: 'bal-main' },
      h('span', { class: 'bal-label' }, micon('wallet'), 'מאזן עסק'),
      h('span', { class: 'bal-value' + (bus < 0 ? ' neg' : '') }, money(bus)),
      h('div', { class: 'bal-meter' }, h('span', { style: `width:${(left * 100).toFixed(1)}%` })),
      h('div', { class: 'bal-legend' }, h('span', {}, h('i', { class: 'k1' }), `נזיל ${money(busIn)}`), h('span', {}, h('i', { class: 'k2' }), `עוד ירד ${money(busDue)}`))),
    h('div', { class: 'bal-side' },
      h('div', {}, h('span', { class: 'bal-label' }, 'מאזן פרטי'), h('span', { class: 'bal-sub' + (prv < 0 ? ' neg' : '') }, money(prv))),
      h('div', {}, h('span', { class: 'bal-label' }, 'סה"כ'), h('span', { class: 'bal-sub' + (bus + prv < 0 ? ' neg' : '') }, money(bus + prv)))));
  return page('money', null, null, null,
    h('div', { class: 'period-head' }, h('a', { class: 'text', href: '#/money' }, '‹ כסף'), h('span', { class: 'muted' }, m.error ?? (m.dev ? 'עותק בדיקה מקומי (לא נשמר)' : ''))),
    h('div', { class: 'bal-page' }, hero,
      h('h2', { class: 'bal-scope' }, micon('store'), 'עסק'), M.SECTIONS.filter((x) => x.scope === M.BUSINESS).map(section),
      h('h2', { class: 'bal-scope' }, micon('person'), 'פרטי'), M.SECTIONS.filter((x) => x.scope === M.PRIVATE).map(section),
      taxCard(b, today), ratesCard()));
  // Recognition rates per expense group (VAT deducted, recognized for income tax).
  function ratesCard() {
    const open = state.moneyOpen?.has('rates') ?? false;
    const groups = state.data.groups.map((g) => [g.title, g.kind]);
    const pctIn = (title, kind, key) => h('input', { class: 'search rate-in', inputmode: 'decimal', value: +M.rate(b, title, kind)[key].toFixed(1),
      onchange: (e) => { const v = +e.target.value; if (!(v >= 0 && v <= 100)) return; const r = M.rate(b, title, kind);
        saveMoney((bk) => ({ ...bk, rates: { ...(bk.rates ?? {}), [title]: { vat: key === 'vat' ? v : r.vat, tax: key === 'tax' ? v : r.tax, at: Date.now() } } })); } });
    return h('section', { class: 'lg' + (open ? ' open' : '') },
      h('button', { class: 'lg-head', onclick: () => { state.moneyOpen ??= new Set(); open ? state.moneyOpen.delete('rates') : state.moneyOpen.add('rates'); render(); } },
        h('span', { class: 'lg-bar', style: 'background:var(--ink-2)' }), h('span', { class: 'lg-title' }, 'מקדמות ואחוזי הכרה'), h('span'), h('span'), h('span', { class: 'lg-chevron' }, open ? '▴' : '▾')),
      open ? h('div', { class: 'lg-body' },
        h('div', { class: 'lg-row rate-row' }, h('span'),
          h('div', { class: 'lg-text' }, h('div', { class: 'lg-name' }, 'שיעור מקדמת מס הכנסה'), h('div', { class: 'lg-meta' }, 'אחוז מהמחזור בלי מע"מ, לפי פנקס המקדמות. חושב בהתחלה ממה שאתה משלם (12,000 לחודשיים).')),
          h('input', { class: 'search rate-in', inputmode: 'decimal', value: M.advanceRate(b) == null ? '' : +M.advanceRate(b).toFixed(2),
            onchange: (e) => { const v = +e.target.value; if (!(v >= 0 && v <= 100)) return; saveMoney((bk) => ({ ...bk, rates: { ...(bk.rates ?? {}), [M.ADVANCE_KEY]: { vat: v, tax: 0, at: Date.now() } } })); } }), h('span')),
        h('p', { class: 'note', style: 'padding: 8px 18px 0' }, 'כמה מהמע"מ של החשבוניות מקוזז, וכמה מההוצאה מוכר למס הכנסה. ברירות המחדל: רכב פרטי שמשמש גם לעסק ⅔ מהמע"מ ו-45% למס, כל השאר במלואו. כדאי לאשר מול רואה החשבון.'),
        h('div', { class: 'lg-row rate-head' }, h('span'), h('div', { class: 'lg-text muted' }, 'קבוצה'), h('span', { class: 'muted' }, 'מע"מ %'), h('span', { class: 'muted' }, 'מס %')),
        groups.map(([title, kind]) => h('div', { class: 'lg-row rate-row' }, h('span'),
          h('div', { class: 'lg-text' }, h('div', { class: 'lg-name' }, title), b.rates?.[title] ? null : h('div', { class: 'lg-meta' }, 'ברירת מחדל')),
          pctIn(title, kind, 'vat'), pctIn(title, kind, 'tax')))) : null);
  }
}

// --- router ---------------------------------------------------------------------------------
function render() {
  if (!state.data) { show(welcome()); return; }
  const [path, query] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  let view;
  try {
    if (parts[0] === 'period') view = periodView(parts[1]);
    else if (parts[0] === 'doc') view = docView(+parts[1]);
    else if (parts[0] === 'pending') view = pendingFileView(parts[1]);
    else if (parts[0] === 'card') view = cardView(parts[1]);
    else if (parts[0] === 'gmail') view = gmailView(new URLSearchParams(query ?? '').get('period'));
    else if (parts[0] === 'upload') view = uploadView(new URLSearchParams(query ?? '').get('period'));
    else if (parts[0] === 'products') view = productsView(new URLSearchParams(query ?? '').get('q') ?? '');
    else if (parts[0] === 'supplier') view = supplierView(+parts[1]);
    else if (parts[0] === 'money') view = moneyView(new URLSearchParams(query ?? ''));
    else if (parts[0] === 'balances') view = balancesView();
    else if (parts[0] === 'product') view = productView(+parts[1], decodeURIComponent(parts.slice(2).join('/')));
    else view = homeView();
  } catch (e) {
    console.error(e);
    view = errorView('שגיאה בהצגת הדף: ' + e.message);
  }
  show(...[view].flat().filter(Boolean));
  watchHead();
}

// The sticky file preview sits under the header, whatever its height.
let headObserver;
function watchHead() {
  const head = document.querySelector('.head');
  headObserver?.disconnect();
  if (!head) return;
  headObserver = new ResizeObserver(() => document.documentElement.style.setProperty('--head', head.offsetHeight + 'px'));
  headObserver.observe(head);
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
// Local testing only: http://localhost:<port>/?dev opens a copy of the database next to the page.
if (['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('dev')) {
  window.__dev = { alreadyHave, periodFor, isTaxDoc, state, render }; // local testing only
  // The copy's own time (not "now"), so an old copy doesn't look up to date.
  fetch('dev.db', { cache: 'no-store' }).then(async (r) => {
    const time = new Date(r.headers.get('Last-Modified') ?? Date.now()).toISOString();
    await open(new Uint8Array(await r.arrayBuffer()), 'dev', time);
  });
} else {
  start();
}

async function start() {
  state.token = savedToken();
  if (state.token) { loadFromDrive(); return; }
  const last = localGet(SIGNED_IN_KEY) === '1' ? await cache.get() : null;
  if (last) await open(last.bytes, 'cache', last.time);
  else render();
}
