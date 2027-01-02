// The desktop web view of the app: reads the phone's database backup from Google Drive (view
// only) and shows the periods, invoices and the suppliers & products dashboard.
import { CONFIG } from './config.js?v=225';
import { Data } from './data.js?v=225';
import { timeChart } from './charts.js?v=225';
import * as M from './money.js?v=225';
import { account, matchAll, merge, parseStatement } from './card.js?v=225';
import { EXTRA_DAYS, GMAIL_SCOPE, findInvoices, periodEnd } from './gmail.js?v=225';
import * as S from './orders.js?v=225';
import { RECEIVING_DAYS, billsToSend, dayOf, gotOf, leftOf, modelsOf, ownDelivery, receiving, shortOf } from './receiving.js?v=225';
import { findIn, historyOf, missingOf, numbersOf, outcomeOf, unitsOf } from './history.js?v=225';
import * as Pay from './pay.js?v=225';
import * as R from './rises.js?v=225';
import { lastMonth, monthShort, receiptLine, withReceipt, withoutReceipt } from './accountant.js?v=225';
import { byHand, foundByHand, handMade, isSized, lineOf, markOf, openReport, rowsOf, sections, siblings, similarByHand, sizeLines, sizeTable } from './rows.js?v=225';
import { drawOrder } from './orderpic.js?v=225';
import { cardMarks, rowMarks } from './marks.js?v=225';
import {
  ALL_KINDS, EXCLUDED, FIXED, OCCASIONAL, PRODUCTS, RUNNING, displayDate, displayPeriod, parsePeriod,
  groupFor, normalizeName, normalizeTaxId, quantityByMonth, sameDayTogether, sameName, similarProducts, withVat, costsAs, packPriceOf, packRule, packsOf,
} from './logic.js?v=225';

// What is loaded from other sites is pinned to its exact content (integrity): were it ever changed there,
// the browser refuses it, as this page holds the owner's sign-in (security, 2026-12-29). A new version
// needs its new sha384 here (and in index.html).
const SQL_WASM = ['https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/sql-wasm.wasm', 'sha384-kSm0AH9ho89napVfNFf/kCRTH6xBoCS3qf/ATGJeYFQFKiegBMLhQ3aUIZBlYLpa'];
const XLSX_JS = ['https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js', 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT'];
const PDF_JS = ['https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.min.mjs', 'sha384-z/XbAtvhBXJoK+yvYimnFuTCF6/2wTCDSIFD09/HtIfwFtvDKOMdAe5Z3wOChkmW'];
const PDF_WORKER = ['https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.worker.min.mjs', 'sha384-vbNBYP03jHFPlgtK4qSXtazEmGfmpTWlSsfq9OiU20MroW/Q9TbaEXiM7PpeWg+6'];
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

const state = { data: null, token: null, backupTime: null, source: null, vat: localGet('vat') === '1', fileCache: new Map() };

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
function localDel(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } }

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
const money = (v) => (v == null ? '—' : (v < 0 ? '-₪' : '₪') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const qty = (q) => (Number.isInteger(q) ? q.toLocaleString('en-US') : q.toLocaleString('en-US', { maximumFractionDigits: 2 }));
const pct = (p) => (p > 0 ? '+' : '') + p.toFixed(1) + '%';

const KIND_LABEL = { [FIXED]: 'הוצאה קבועה', [PRODUCTS]: 'ספקים', [RUNNING]: 'דלק / שוטפות', [OCCASIONAL]: 'ארעי' };
const KIND_TONE = { [FIXED]: 'info', [PRODUCTS]: 'success', [RUNNING]: 'primary', [OCCASIONAL]: 'neutral' };
const STATUS = { pending: 'ממתין', extracted: 'נקרא', needs_review: 'לבדיקה', confirmed: 'אושר', not_invoice: 'לא חשבונית מס', failed: 'נכשל', duplicate: 'כפולה (נמחקה)' };
const DOC_TYPE = { tax_invoice: 'חשבונית מס', tax_invoice_receipt: 'חשבונית מס/קבלה', receipt: 'קבלה', credit_note: 'חשבונית זיכוי', other: 'אחר' };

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
// The Google account that holds the app's data, kept in this browser (never in the code, which is public):
// every sign-in goes straight to it, without Google's list of accounts (owner, 2026-12-28).
const ACCOUNT_KEY = 'account';
/** Learned once the app's backup was found with this sign-in, so a wrong account is never kept. */
async function rememberAccount() {
  if (localGet(ACCOUNT_KEY)) return;
  try {
    const email = (await (await drive('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)')).json()).user?.emailAddress;
    if (email) localSet(ACCOUNT_KEY, email);
  } catch (e) { console.warn('account', e); }
}

function savedToken() {
  try {
    const a = JSON.parse(localGet(AUTH_KEY) ?? 'null');
    if (!(a && a.expires > Date.now() + 60000)) return null;
    state.scopes = a.scopes ?? '';
    return a.token;
  } catch { return null; }
}

/**
 * When the hour runs out while the page is open (owner, 2026-12-16: the screens then said "not
 * allowed" and the like): the page forgets the token at once and shows "התחבר מחדש" at the top,
 * instead of each request failing with its own message.
 */
const EXPIRED = 'החיבור ל-Google פג. לחץ "התחבר מחדש" למעלה.';
let expiryTimer;
function watchExpiry() {
  clearTimeout(expiryTimer);
  let a = null;
  try { a = JSON.parse(localGet(AUTH_KEY) ?? 'null'); } catch { /* */ }
  if (!a?.expires) return;
  expiryTimer = setTimeout(() => {
    if (savedToken()) { watchExpiry(); return; } // signed in again meanwhile (another tab)
    state.token = null;
    render();
  }, Math.max(0, a.expires - 60000 - Date.now()));
}

function signIn(extraScope) {
  if (!CONFIG.clientId) { show(errorView('חסר מזהה OAuth לאתר (config.js). אפשר בינתיים לפתוח קובץ גיבוי מהמחשב.')); return; }
  tokenClient ??= google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.clientId, scope: SCOPE, include_granted_scopes: true,
    callback: (resp) => {
      if (resp.error) { show(errorView('ההתחברות נכשלה: ' + resp.error)); return; }
      state.token = resp.access_token;
      if (!state.money?.book) state.money = null; // the money book is read again with the new token
      state.scopes = resp.scope ?? '';
      localSet(AUTH_KEY, JSON.stringify({ token: resp.access_token, scopes: state.scopes, expires: Date.now() + (+resp.expires_in || 3600) * 1000 }));
      localSet(SIGNED_IN_KEY, '1');
      watchExpiry();
      afterStockSignIn();
      if (state.data && state.afterSignIn) { const next = state.afterSignIn; state.afterSignIn = null; render(); next(); }
      else loadFromDrive();
    },
  });
  // A returning user already granted access: Google's window only flashes, no questions.
  const scope = extraScope ? `${SCOPE} ${extraScope}` : undefined;
  const account = localGet(ACCOUNT_KEY);
  // With the account known, an empty prompt asks only for access not given yet.
  tokenClient.requestAccessToken({ ...(account ? { login_hint: account, prompt: '' } : localGet(SIGNED_IN_KEY) === '1' && !extraScope ? { prompt: '' } : {}), ...(scope ? { scope } : {}) });
}

function signOut() {
  if (state.token) { try { google.accounts.oauth2.revoke(state.token, () => {}); } catch { /* offline */ } }
  state.token = null;
  state.data = null;
  try { localStorage.removeItem(AUTH_KEY); localStorage.removeItem(SIGNED_IN_KEY); } catch { /* */ }
  lastKeys().forEach(localDel);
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
    queueMicrotask(render); // the "התחבר מחדש" button at the top
    throw new Error(EXPIRED);
  }
  if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r;
}

/** The phone's last copy of its data in Drive: { id, modifiedTime }, or undefined. */
async function backupFile() {
  const q = encodeURIComponent("appProperties has { key='role' and value='database-backup' } and trashed=false");
  return (await (await drive(`${DRIVE}?q=${q}&fields=files(id,modifiedTime,size)&spaces=drive`)).json()).files?.[0];
}

/**
 * The page brings a newer copy by itself (owner, 2026-12-28: an invoice was on the phone for hours and
 * not here): every few minutes while it is seen, and when it is returned to. What was typed is not
 * wiped: then "נתונים חדשים" at the top shows the new copy when tapped.
 */
const FRESH_EVERY = 3 * 60000;
let freshAt = 0, freshBusy = false, typed = false;
async function checkFresh() {
  if (freshBusy || document.hidden || !state.data || !['drive', 'cache'].includes(state.source) || Date.now() - freshAt < 20000) return;
  if (!state.token) {
    state.token = savedToken(); // signed in again in another tab
    if (!state.token) return;
    watchExpiry();
  }
  freshBusy = true;
  freshAt = Date.now();
  try {
    const file = await backupFile();
    const newest = state.waiting?.time ?? state.backupTime;
    if (file && new Date(file.modifiedTime) > new Date(newest)) {
      const bytes = new Uint8Array(await (await drive(`${DRIVE}/${file.id}?alt=media`)).arrayBuffer());
      if (!state.data) return; // signed out meanwhile
      await cache.put(bytes, file.modifiedTime);
      state.waiting = { bytes, time: file.modifiedTime };
    }
    if (state.waiting) {
      if (typed || document.querySelector('dialog[open]')) offerFresh();
      else await showFresh();
    }
  } catch (e) { console.warn('fresh', e); } finally { freshBusy = false; }
}
async function showFresh() {
  const w = state.waiting;
  if (!w) return;
  const y = window.scrollY;
  typed = false;
  await open(w.bytes, 'drive', w.time);
  window.scrollTo(0, y);
  loadPending();
  loadPhoneSettings();
}
const freshButton = () => h('button', { class: 'reconnect new-data', onclick: showFresh, title: 'הגיע עותק חדש מהטלפון. לחיצה מציגה אותו, ומה שהוקלד בדף הזה ולא נשמר יימחק.' }, 'נתונים חדשים, הצג');
/** Only the button is added, so the page and what was typed in it stay as they are. */
function offerFresh() {
  if (!document.querySelector('.new-data')) document.querySelector('.top-actions')?.prepend(freshButton());
}
setInterval(checkFresh, FRESH_EVERY);
document.addEventListener('visibilitychange', checkFresh);
window.addEventListener('focus', checkFresh);
document.addEventListener('input', () => { typed = true; });
window.addEventListener('hashchange', () => { typed = false; });

async function loadFromDrive() {
  show(loadingView('טוען את הנתונים מ-Drive…'));
  try {
    const file = await backupFile();
    if (!file) { show(errorView('לא נמצא גיבוי של האפליקציה ב-Drive. פתח את האפליקציה בטלפון, והגיבוי ייווצר אחרי הקריאה הבאה.')); return; }
    const bytes = new Uint8Array(await (await drive(`${DRIVE}/${file.id}?alt=media`)).arrayBuffer());
    await cache.put(bytes, file.modifiedTime);
    await open(bytes, 'drive', file.modifiedTime);
    rememberAccount();
    loadPending();
    loadPhoneSettings();
  } catch (e) {
    // The sign-in ran out on the way: what is already here stays shown, with "התחבר מחדש" at the top.
    if (signInExpired()) {
      if (state.data) { render(); return; }
      const last = await cache.get();
      if (last) { await open(last.bytes, 'cache', last.time); return; }
    }
    show(errorView(String(e.message ?? e)));
  }
}

async function openFile(file) {
  show(loadingView('פותח את הקובץ…'));
  await open(new Uint8Array(await file.arrayBuffer()), 'file', new Date(file.lastModified).toISOString());
}

let SQL;
async function open(bytes, source, time) {
  SQL ??= await window.initSqlJs({ wasmBinary: await (await fetch(SQL_WASM[0], { integrity: SQL_WASM[1] })).arrayBuffer() });
  state.data = new Data(new SQL.Database(bytes));
  state.source = source;
  state.backupTime = time;
  state.waiting = null;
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
    h('h1', {}, 'ניהול P&G'),
    h('p', {}, 'צפייה במחשב בנתונים של האפליקציה: תקופות, חשבוניות, ספקים ומוצרים. הנתונים נקראים מהגיבוי של האפליקציה ב-Google Drive שלך, ונשארים רק בדפדפן הזה.'),
    welcomeActions());
}

// The logo's snail on the yellow bar, in the P&G look's colors, smoking (owner, 2026-12-17; as on the phone,
// app/src/main/res/drawable/ic_snail_app.xml).
const SNAIL_SVG = '<svg viewBox="18 64 226 140" aria-hidden="true"><path d="M174 162L184 120" stroke="#325EC5" stroke-width="7" stroke-linecap="round"/>'
  + '<circle cx="184" cy="118" r="9" fill="#325EC5"/><rect x="24" y="160" width="168" height="38" rx="19" fill="#325EC5"/><circle cx="102" cy="126" r="54" fill="#F8E4D3"/>'
  + '<path d="M102 126a8 8 0 0 1 16 0a16 16 0 0 1-32 0a24 24 0 0 1 48 0a32 32 0 0 1-64 0" fill="none" stroke="#325EC5" stroke-width="9" stroke-linecap="round"/>'
  + '<rect x="186" y="178" width="32" height="8" rx="2" fill="#fff" stroke="#1E2A44" stroke-width="2"/><rect x="216" y="178" width="6" height="8" rx="1.5" fill="#E07B39"/>'
  + '<path class="smoke" d="M222 170q-8-9 0-18t0-18" fill="none" stroke="#1E2A44" stroke-width="3.5" stroke-linecap="round"/></svg>';
function snail() {
  const s = h('span', { class: 'snail' });
  s.innerHTML = SNAIL_SVG;
  return s;
}

function topBar(active, alerts = null) {
  const fresh = state.backupTime ? `${state.source === 'dev' ? 'עותק בדיקה מקומי, ' : ''}נתונים מ-${new Date(state.backupTime).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}${['drive', 'cache'].includes(state.source) && signInExpired() ? ' · לא מתעדכן עד שמתחברים' : ''}` : '';
  return h('header', { class: 'top' },
    h('div', { class: 'brand' }, h('a', { href: '#/' }, 'ניהול P&G'), snail(), h('span', { class: 'fresh' }, fresh)),
    h('nav', {}, h('a', { href: '#/', class: active === 'invoices' ? 'on' : '' }, 'חשבוניות'), h('a', { href: '#/products', class: active === 'products' ? 'on' : '' }, 'מוצרים'),
      h('a', { href: '#/card', class: active === 'card' ? 'on' : '' }, 'כרטיס אשראי'),
      h('a', { href: '#/money', class: active === 'money' ? 'on' : '' }, 'כסף'),
      h('a', { href: '#/orders', class: 'ord-nav' + (active === 'orders' ? ' on' : '') }, 'הזמנות', ordNavBadge()),
      h('a', { href: '#/employees', class: 'emp-nav' + (active === 'employees' ? ' on' : '') }, 'עובדים', active === 'employees' ? null : empNavBadge())),
    h('div', { class: 'top-actions' }, alerts, state.waiting ? freshButton() : null,
      ...(['drive', 'cache'].includes(state.source) ? [
        signInExpired()
          ? h('button', { class: 'reconnect', onclick: () => signIn(), title: 'החיבור ל-Google פג (הוא תקף שעה). לחיצה מחברת שוב בלי שאלות.' }, 'התחבר מחדש')
          : h('button', { class: 'text', onclick: () => (state.token ? loadFromDrive() : signIn()), title: 'טען שוב את הגיבוי מ-Drive' }, 'רענן'),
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
  // New products waiting for approval (as on the phone's bell; owner, 2026-12-18).
  const askCount = priceAsks().length;
  const newCount = waitingSuppliers().reduce((n, s) => n + s.pending.length, 0), ownCount = sentProducts().length;
  const newRow = (href, text) => h('a', { class: 'row', href, onclick: () => dlg.close() }, h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, text)));
  const row = (folder, title, sub) => h('a', { class: 'row', href: `#/period/${folder}`, onclick: () => dlg.close() },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, title), sub ? h('div', { class: 'muted' }, sub) : null));
  const dlg = h('dialog', { class: 'alerts' }, h('h2', {}, 'התראות'),
    due ? row(due.folder_name, `תקופה ${due.period.label}: לשלוח עד ה-7`, `נשארו ${due.review + due.pending} מסמכים לבדיקה או בקריאה`) : null,
    review.map((p) => row(p.folder_name, `${p.review} לבדיקה בתקופה ${p.period?.label ?? p.folder_name}`)),
    newCount ? newRow('#/new-products?from=invoices', newCount === 1 ? 'מוצר חדש אחד מחשבונית ממתין לאישור' : `${newCount} מוצרים חדשים מחשבוניות ממתינים לאישור`) : null,
    ownCount ? newRow('#/new-products?from=employees', ownCount === 1 ? 'מוצר אחד שעובד הוסיף ממתין לאישור' : `${ownCount} מוצרים שעובדים הוסיפו ממתינים לאישור`) : null,
    askCount ? newRow('#/price-asks', askCount === 1 ? 'מחיר אחד שעובד כתב ממתין לאישור' : `${askCount} מחירים שעובדים כתבו ממתינים לאישור`) : null,
    !due && !review.length && !newCount && !ownCount && !askCount ? h('p', { class: 'muted' }, 'אין התראות.') : null,
    h('div', { class: 'actions' }, h('button', { class: 'text', onclick: () => dlg.close() }, 'סגור')));
  return h('span', { class: 'bell-wrap' },
    h('button', { class: 'bell', 'aria-label': 'התראות', title: 'התראות', onclick: () => dlg.showModal() }, '🔔',
      toCheck ? h('span', { class: 'badge' }, String(toCheck)) : due || newCount || ownCount || askCount ? h('span', { class: 'badge dot' }) : null),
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

// --- the report and its invoices (Android ui/InvoicesUi.kt) ----------------------------------
// Material icons of the phone's status badges and quick actions.
const IICON = {
  check: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z',
  done: 'M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z',
  warning: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  date: 'M9 11H7v2h2v-2zm4 0h-2v2h2v-2zm4 0h-2v2h2v-2zm2-7h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V9h14v11z',
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  info: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
  list: 'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z',
  mail: 'M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z',
  receipt: 'M18 17H6v-2h12v2zm0-4H6v-2h12v2zm0-4H6V7h12v2zM3 22l1.5-1.5L6 22l1.5-1.5L9 22l1.5-1.5L12 22l1.5-1.5L15 22l1.5-1.5L18 22l1.5-1.5L21 22V2l-1.5 1.5L18 2l-1.5 1.5L15 2l-1.5 1.5L12 2l-1.5 1.5L9 2 7.5 3.5 6 2 4.5 3.5 3 2v20z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z',
  star: 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
  more: 'M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
};
function iicon(name, size = 18) {
  const span = document.createElement('span');
  span.className = 'iicon';
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path fill="currentColor" d="${IICON[name]}"/></svg>`;
  return span;
}
// The Excel mark of the export tile (its own colors, as the phone's ic_excel).
const EXCEL_ICON = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" fill="#1D6F42"/><path fill="#fff" d="M8.2 7h2.1l1.7 3 1.7-3h2.1l-2.7 4.6L16 17h-2.1L12 13.7 10.1 17H8l2.9-5.4z"/></svg>';

const STATUS_TONE = { confirmed: 'success', extracted: 'primary', needs_review: 'danger', failed: 'danger', pending: 'info' };
const STATUS_ICON = { confirmed: 'check', extracted: 'done', needs_review: 'warning', failed: 'warning', pending: 'date' };
const statusTone = (s) => STATUS_TONE[s] ?? 'neutral';
/** A round badge in a tone (IconBadge). */
const iconBadge = (icon, tone, size = 40) => h('span', { class: `badge-icon ${tone}`, style: `width:${size}px;height:${size}px` }, iicon(icon, Math.round(size * 0.55)));
const statusBadge = (s, size) => iconBadge(STATUS_ICON[s] ?? 'close', statusTone(s), size);
/** The status as a pill with its icon (StatusPill). */
const statusPill = (s) => h('span', { class: `pill ${statusTone(s)} with-icon` }, iicon(STATUS_ICON[s] ?? 'close', 14), STATUS[s] ?? s);
/** The sum that counts in the report: not duplicates or non-invoices. */
const reportedTotal = (docs) => docs.filter((d) => !['duplicate', 'not_invoice'].includes(d.status)).reduce((s, d) => s + (d.total ?? 0), 0);
const sectionTotal = (total) => h('div', { class: 'section-total' }, `סה״כ ${money(total)}`);
const periodTitle = (folder) => { const p = parsePeriod(folder); return p ? `${p.label} ${p.year}` : folder; };

// Sections open or closed, remembered while on other screens (rememberSaveable); closed by default.
state.open = new Set();
function foldCard(key, head, body, extraClass = '') {
  const open = state.open.has(key);
  const toggle = () => { open ? state.open.delete(key) : state.open.add(key); render(); };
  return h('section', { class: `card fold ${extraClass}` },
    h('button', { class: 'fold-head', type: 'button', 'aria-expanded': String(open), onclick: toggle }, head, h('span', { class: 'chev' }, open ? '▲' : '▼')),
    body(open));
}

/**
 * The reports in the title's menu, by year, newest first: each with its total and how many wait
 * for a check (PeriodMenuItems). A sideways swipe moves to the next one.
 */
function periodMenu(folder) {
  const periods = state.data.periods();
  const p = periods.find((x) => x.folder_name === folder);
  const dlg = h('dialog', { class: 'alerts period-menu' },
    [...new Set(periods.map((x) => x.period?.year ?? ''))].map((year) => [
      h('div', { class: 'menu-year' }, String(year)),
      periods.filter((x) => (x.period?.year ?? '') === year).map((x) => {
        const here = x.folder_name === folder;
        return h('a', { class: 'menu-item' + (here ? ' on' : ''), href: `#/period/${x.folder_name}`, onclick: () => dlg.close() },
          h('span', { class: 'menu-mark' }, here ? iicon('check', 18) : null),
          h('span', { class: 'menu-label' }, ltr(x.period?.label ?? x.folder_name)),
          h('span', { class: 'muted' }, money(x.total)),
          x.review ? pill(`${x.review} לבדיקה`, 'danger') : null);
      })]),
    h('div', { class: 'actions' }, h('button', { class: 'text', onclick: () => dlg.close() }, 'סגור')));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  return h('div', { class: 'title' },
    h('button', { class: 'title-menu', type: 'button', onclick: () => dlg.showModal() }, h('h1', {}, `תקופה `, ltr(p?.period?.label ?? folder)), h('span', { class: 'chev' }, '▾')),
    p?.period ? h('p', {}, `${p.period.year}${isCurrentPeriod(p.period) ? ' · התקופה הנוכחית' : ''}`) : null,
    dlg);
}

// A sideways swipe moves to the next report: left to right the older one, right to left the newer one.
function onPeriodSwipe(node, folder) {
  let x0 = null;
  node.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  node.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) < 72) return;
    const all = state.data.periods().map((x) => x.folder_name), i = all.indexOf(folder);
    const target = i < 0 ? null : dx < 0 ? all[i - 1] : all[i + 1];
    if (target) location.hash = `#/period/${target}`;
  }, { passive: true });
}

// One period (PeriodScreen / PeriodContent).
function periodView(folder, ...extra) {
  const p = state.data.periods().find((x) => x.folder_name === folder);
  if (!p) {
    const waiting = pendingCard(folder);
    return waiting ? page('invoices', `תקופה ${parsePeriod(folder)?.label ?? folder}`, String(parsePeriod(folder)?.year ?? ''), null, waiting) : page('invoices', 'התקופה לא נמצאה', null, null);
  }
  const docs = p.documents;
  const invoices = docs.filter((d) => !['not_invoice', 'duplicate'].includes(d.status));
  const counted = invoices.filter((d) => d.invoice_id != null && !['pending', 'failed'].includes(d.status)).length;
  const quick = (icon, label, attrs) => h(attrs.href ? 'a' : 'button', { class: 'quick-tile', type: attrs.href ? null : 'button', ...attrs },
    icon === 'excel' ? Object.assign(document.createElement('span'), { className: 'iicon', innerHTML: EXCEL_ICON }) : iicon(icon, 22), h('span', {}, label));
  // The sum paid, large, with the invoices' count beside its label; one main action, then three even tiles.
  const hero = h('section', { class: 'card tone primary period-hero' },
    h('div', { class: 'hero-head' }, h('span', { class: 'hero-label' }, 'שולם בתקופה'), h('span', { class: 'count-chip' }, `${counted} חשבוניות`)),
    h('div', { class: 'big' }, money(invoices.reduce((s, d) => s + (d.total ?? 0), 0))),
    h('a', { class: 'button primary hero-main', href: `#/upload?period=${folder}` }, iicon('add', 20), 'העלאת חשבוניות'),
    h('div', { class: 'quick-row' },
      quick('mail', 'ייבוא מהמייל', { href: `#/gmail?period=${folder}` }),
      quick('check', 'הצלבה מול אשראי', { href: `#/card/${folder}` }),
      quick('excel', 'לאקסל', { onclick: () => exportPeriod(p) })),
    h('a', { class: 'button outlined acc-open', href: `#/accountant/${folder}` }, oicon('share'), 'שתף עם רואה החשבון'));

  // Each document in one place: the fixed-expenses card holds the invoices of its items; read
  // invoices not yet approved wait in their own section; approved ones by expense category.
  const inChecklist = new Set(p.checklist.flatMap((c) => [...c.ids, ...c.outsideIds]));
  const approved = docs.filter((d) => d.status === 'confirmed' && !inChecklist.has(d.id));
  const byDate = (a, b) => (a.invoice_date ?? a.file_name).localeCompare(b.invoice_date ?? b.file_name);
  const sections = [
    ['review', 'לבדיקה', docs.filter((d) => ['needs_review', 'failed'].includes(d.status)), 'danger'],
    ['unapproved', 'ממתינות לאישור שלך', docs.filter((d) => d.status === 'extracted'), 'warning'],
    ...[...ALL_KINDS, null].map((kind) => [`kind_${kind}`, kind ? KIND_LABEL[kind] : 'לא משויך',
      approved.filter((d) => (kind == null ? !d.group || !ALL_KINDS.includes(d.group.kind) : d.group?.kind === kind)), kind ? KIND_TONE[kind] : 'warning']),
    ['pending', 'ממתינים לקריאה', docs.filter((d) => d.status === 'pending'), 'neutral'],
    ['not_invoice', 'לא חשבוניות מס (קבלות, תעודות משלוח…)', docs.filter((d) => d.status === 'not_invoice'), 'neutral'],
    ['duplicate', 'כפולות (הועברו לסל המחזור ב-Drive)', docs.filter((d) => d.status === 'duplicate'), 'neutral'],
  ].filter(([, , list]) => list.length).map(([key, title, list, tone]) => {
    const kind = key.startsWith('kind_');
    return foldCard(`${folder}|${key}`, [h('h2', {}, title), pill(String(list.length), tone)], (open) => [
      // Each expense category's sum, shown also when closed.
      kind ? sectionTotal(reportedTotal(list)) : null,
      !open ? null : kind
        // Categories by supplier: a supplier with several invoices is one row with their sum, opened to list them.
        ? groupBySupplier(list)
          .sort((a, b) => (a[0].supplier_name ?? a[0].file_name).localeCompare(b[0].supplier_name ?? b[0].file_name, 'he'))
          .map((group) => (group.length === 1 ? documentRow(group[0]) : supplierGroupRow(`${folder}|${key}|${group[0].supplier_name}`, group.sort(byDate))))
        : list.sort(byDate).map(documentRow),
    ]);
  });

  // A search by the supplier's name: while there is text, one list of the period's documents whose
  // supplier matches takes the place of the cards below (owner, 2026-12-14). Only the list is
  // redrawn while typing, so the box keeps its focus.
  state.supplierQuery ??= {};
  const lists = h('div', { class: 'stack' });
  const showLists = (raw) => {
    const q = raw.trim();
    if (!q) { lists.replaceChildren(...[recurringChecklist(p, docs), ...sections].filter(Boolean)); return; }
    const wanted = normalizeName(q).toLowerCase();
    const hits = docs.filter((d) => {
      const name = d.supplier_name ?? d.file_name ?? '';
      return name.toLowerCase().includes(q.toLowerCase()) || (wanted && normalizeName(name).includes(wanted));
    }).sort((a, b) => (a.supplier_name ?? a.file_name).localeCompare(b.supplier_name ?? b.file_name, 'he') || byDate(a, b));
    lists.replaceChildren(card(`תוצאות (${hits.length})`,
      ...(hits.length ? [sectionTotal(reportedTotal(hits)), ...hits.map(documentRow)] : [h('p', { class: 'muted' }, 'אין בתקופה הזו חשבוניות של ספק בשם הזה')])));
  };
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש לפי שם ספק', value: state.supplierQuery[folder] ?? '',
    oninput: (e) => { state.supplierQuery[folder] = e.target.value; showLists(e.target.value); } });
  showLists(search.value);

  pageAlerts = alertsBell(state.data.periods());
  const body = h('div', { class: 'stack period' }, hero, pendingCard(folder), search, lists, ...extra);
  onPeriodSwipe(body, folder);
  return page('invoices', null, null, null, periodMenu(folder), body);
}

/** Which fixed expenses the period has, which are missing, and their invoices (RecurringChecklist). */
function recurringChecklist(p, docs) {
  if (!p.checklist.length) return null;
  const missing = p.checklist.reduce((n, c) => n + c.missing, 0);
  const outside = p.checklist.reduce((n, c) => n + c.outsideIds.length, 0);
  const ids = new Set(p.checklist.flatMap((c) => [...c.ids, ...c.outsideIds]));
  return foldCard(`${p.folder_name}|recurring`,
    [h('span', { class: 'card-icon' }, iicon('check', 22)), h('h2', {}, 'חשבוניות קבועות'),
      outside ? pill(`+${outside} מחוץ לתקופה`, 'info') : null,
      missing ? pill(`חסרות ${missing}`, 'warning') : pill('הכל נמצא', 'success')],
    (open) => [sectionTotal(reportedTotal(docs.filter((d) => ids.has(d.id)))),
      open ? p.checklist.map((c) => {
        const [icon, tone, value] = !c.linked ? ['info', 'neutral', 'לא משויך']
          : c.missing > 0 ? ['warning', 'warning', `${c.found}/${c.item.expectedPerPeriod}`] : ['check', 'success', `${c.found}/${c.item.expectedPerPeriod}`];
        // The item's invoices, each named by the period the bill covers (or its date); tapped, shown.
        const mine = [...c.ids, ...c.outsideIds].map((id) => docs.find((d) => d.id === id)).filter(Boolean)
          .sort((a, b) => (a.billing_start ?? a.invoice_date ?? '').localeCompare(b.billing_start ?? b.invoice_date ?? ''));
        const key = `${p.folder_name}|fixed|${c.item.id ?? c.item.title}`;
        const itemOpen = state.open.has(key);
        return [h('div', { class: 'check-row' + (mine.length ? ' tappable' : ''), onclick: mine.length ? () => { itemOpen ? state.open.delete(key) : state.open.add(key); render(); } : null },
          iconBadge(icon, tone, 28), h('span', { class: 'check-title' }, c.item.title),
          c.outsideIds.length ? pill(`+${c.outsideIds.length} מחוץ לתקופה`, 'info') : null,
          h('span', { class: `check-value ${tone}` }, ltr(value)),
          h('span', { class: 'chev small' }, mine.length ? (itemOpen ? '▲' : '▼') : ' ')),
        itemOpen ? mine.map(fixedInvoiceRow) : null];
      }) : null]);
}

/** One invoice of a fixed expense, named by its billing period, or its date when it has none (FixedInvoiceRow). */
function fixedInvoiceRow(d) {
  const period = displayPeriod(d.billing_start, d.billing_end);
  return h('a', { class: 'sub-row', href: `#/doc/${d.id}` },
    h('div', { class: 'row-main' }, h('div', {}, ltr(period ?? displayDate(d.invoice_date) ?? d.file_name)),
      h('div', { class: 'muted' }, period ? 'תקופת חשבון' : 'תאריך חשבונית'), outsidePill(d)),
    sourceIcon(d.source), h('span', {}, money(d.total)), h('span', { class: `status-mark ${statusTone(d.status)}`, title: STATUS[d.status] ?? d.status }, iicon(STATUS_ICON[d.status] ?? 'close', 18)));
}

/** One supplier's several invoices in a category: name, how many and their sum; tapped, each one (SupplierGroupRow). */
function supplierGroupRow(key, list) {
  const open = state.open.has(key);
  return [h('div', { class: 'row tappable', onclick: () => { open ? state.open.delete(key) : state.open.add(key); render(); } },
    iconBadge('list', KIND_TONE[list[0].group?.kind] ?? 'warning'),
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, list[0].supplier_name ?? ltr(list[0].file_name)), h('div', { class: 'muted' }, `${list.length} חשבוניות`)),
    h('div', { class: 'row-end inline' }, h('span', { class: 'amount' }, money(reportedTotal(list))), h('span', { class: 'chev small' }, open ? '▲' : '▼'))),
  open ? list.map((d) => h('a', { class: 'sub-row', href: `#/doc/${d.id}` },
    h('div', { class: 'row-main' }, h('div', {}, ltr(displayDate(d.invoice_date) ?? d.file_name)),
      d.invoice_number ? h('div', { class: 'muted' }, ltr('#' + d.invoice_number)) : null, outsidePill(d)),
    sourceIcon(d.source), h('span', {}, money(d.total)), h('span', { class: `status-mark ${statusTone(d.status)}`, title: STATUS[d.status] ?? d.status }, iicon(STATUS_ICON[d.status] ?? 'close', 18)))) : null];
}

/** Documents by supplier name (one list each), as the phone's groupBy. */
function groupBySupplier(list) {
  const m = new Map();
  for (const d of list) { const k = d.supplier_name ?? ` ${d.id}`; m.set(k, [...(m.get(k) ?? []), d]); }
  return [...m.values()];
}

/** A document's row (DocumentRow): status badge, supplier, date and number, source, sum, its group or status. */
function documentRow(d) {
  const o = originOf(d);
  return h('a', { class: 'row', href: `#/doc/${d.id}` },
    statusBadge(d.status),
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, d.supplier_name ?? ltr(d.file_name)),
      h('div', { class: 'muted' }, [d.invoice_date ? ltr(d.invoice_date) : null, d.invoice_number ? ltr('#' + d.invoice_number) : null, o ? originText(o) : null]
        .filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x])))),
    h('div', { class: 'row-end' }, h('div', { class: 'amount' }, sourceIcon(d.source), money(d.total)), outsidePill(d),
      commandPill(d.drive_file_id) ?? (d.invoice_id != null && !['not_invoice', 'duplicate'].includes(d.status)
        ? kindPill(d.group) : h('span', { class: `status-text ${statusTone(d.status)}` }, STATUS[d.status] ?? d.status))));
}

/** The reading as stored, with the fields as they are now (the owner may have corrected them). */
function storedExtraction(d) {
  let raw = {};
  try { raw = JSON.parse(d.raw_extraction ?? '{}') ?? {}; } catch { /* none */ }
  return { ...raw, is_invoice: d.status !== 'not_invoice', supplier_name: d.supplier_name ?? raw.supplier_name ?? null, supplier_tax_id: d.supplier_tax_id ?? raw.supplier_tax_id ?? null,
    doc_type: d.doc_type ?? raw.doc_type ?? 'tax_invoice', invoice_number: d.invoice_number ?? raw.invoice_number ?? null, invoice_date: d.invoice_date ?? raw.invoice_date ?? null,
    amount_before_vat: d.amount_before_vat ?? raw.amount_before_vat ?? null, vat_amount: d.vat_amount ?? raw.vat_amount ?? null, total: d.total ?? raw.total ?? null,
    billing_period_start: d.billing_start ?? raw.billing_period_start ?? null, billing_period_end: d.billing_end ?? raw.billing_period_end ?? null };
}

// --- approving from the web page: requests left in Drive, applied by the phone ---------------
state.commands = new Map(); // drive file id -> {id, action}
const ACTION_LABEL = { confirm: 'אושרה', not_invoice: 'סומנה כלא חשבונית מס', duplicate: 'סומנה ככפולה',
  product_approve: 'אושר כמוצר חדש', product_ignore: 'סומן להתעלמות', product_merge: 'צורף למוצר קיים', product_pack: 'האריזה עודכנה' };

function commandPill(fileId) {
  const c = state.commands.get(fileId);
  return c ? pill(`${ACTION_LABEL[c.action] ?? c.action}, ממתין לטלפון`, 'info') : null;
}

/** [extra]: more of the request (a new product's key, short name or the product it joins). */
async function sendCommand(fileId, action, fields, group, extra = {}) {
  await postCommand(await commandsFolder(), fileId, action, fields, group, extra);
  render();
}

const commandsFolder = async () => folder('פקודות', await folder('גיבוי', await folder('חשבוניות', 'root')));

/** One request file in [target], the requests' folder; the page is not drawn again. */
async function postCommand(target, fileId, action, fields, group, extra = {}) {
  const old = state.commands.get(fileId);
  if (old) await fetch(`${DRIVE}/${old.id}`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
  const command = { file: fileId, action, createdAt: new Date().toISOString(), ...(fields ? { fields } : {}), ...(group !== undefined ? { group } : {}), ...extra };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name: `${fileId}.json`, parents: [target], appProperties: { role: 'command', file: fileId } })], { type: 'application/json' }));
  form.append('file', new Blob([JSON.stringify(command)], { type: 'application/json' }));
  const r = await fetch(`${UPLOAD_API}?uploadType=multipart&fields=id`, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token }, body: form });
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  state.commands.set(fileId, { id: (await r.json()).id, action, ...extra });
}

async function cancelCommand(fileId) {
  await dropCommand(fileId);
  render();
}

async function dropCommand(fileId) {
  const c = state.commands.get(fileId);
  if (!c) return;
  const r = await fetch(`${DRIVE}/${c.id}`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
  if (!r.ok && r.status !== 404) throw new Error(`Drive ${r.status}`);
  state.commands.delete(fileId);
}

// One document (ReviewScreen): the file, its status, group, warnings, then the form to check and approve.
function docView(id) {
  const d = state.data.document(id);
  if (!d) return page('invoices', 'המסמך לא נמצא', null, null);
  const e = storedExtraction(d);
  const preview = h('div', { class: 'preview' }, h('p', { class: 'muted' }, 'טוען את הקובץ…'));
  loadPreview(d, preview);
  const o = originOf(d);
  const notes = e.notes && e.notes !== 'null' ? String(e.notes) : null;
  const driveUrl = `https://drive.google.com/file/d/${d.drive_file_id}/view`;
  // With a delivery note that has a file: the two side by side, the details under them (owner, 2026-12-28).
  const beside = (d.notes ?? []).filter((n) => n.mimeType !== 'text/plain');
  const about = [
    h('div', { class: 'status-line' }, statusPill(d.status), h('span', { class: 'muted' }, ltr(d.file_name))),
    // A duplicate: where its original is, and a way to it.
    o ? h('section', { class: 'card tone info' }, h('div', { class: 'card-title' }, iicon('info', 22), h('h2', {}, 'חשבונית כפולה')),
      h('p', {}, `המקור נמצא בדיווח ${periodTitle(o.folder)}. העותק הזה לא נספר.`),
      h('a', { class: 'button outlined', href: o.id ? `#/doc/${o.id}` : `#/period/${o.folder}` }, o.id ? 'פתח את המקור' : 'פתח את הדיווח')) : null,
    d.status === 'failed' || d.issues.length ? h('section', { class: 'card tone danger' }, h('div', { class: 'card-title' }, iicon('warning', 22), h('h2', {}, 'צריך לבדוק:')),
      d.status === 'failed' && d.error ? h('p', {}, `הקריאה נכשלה: ${d.error}`) : null,
      d.issues.map((x) => h('div', {}, `• ${issueText(x)}`))) : null,
    notesCard(d.notes?.length ? d.notes.filter((n) => !beside.includes(n)) : d.notes, beside.length > 0),
    notes ? h('section', { class: 'card tone info' }, h('div', { class: 'card-title' }, iicon('info', 22), h('p', {}, `הערות מהקריאה: ${notes}`))) : null,
    risesCard(d)];
  const review = reviewCard(d.drive_file_id, e, d.group_id ?? null, d);
  const [group, form, lines, checks, bar] = review;
  return page('invoices', null, null, null,
    reviewTitle(d.supplier_name ?? d.file_name, d.folder_name, d.drive_file_id, driveUrl),
    beside.length ? [
      h('div', { class: 'beside' },
        h('section', { class: 'beside-one' }, besideHead('חשבונית', e.invoice_number, e.invoice_date, e.total), preview),
        notesPane(beside)),
      h('div', { class: 'stack' }, about,
        h('div', { class: 'beside' }, h('div', { class: 'stack' }, group, lines, checks), form), bar)]
      : h('div', { class: 'split' }, preview, h('div', { class: 'stack' }, about, review)));
}

/** Over a file seen beside another: what it is, its date and total. */
function besideHead(kind, number, date, total) {
  return h('div', { class: 'beside-head' }, h('h2', {}, kind, number ? [' ', ltr(number)] : null),
    h('span', { class: 'muted' }, [date ? displayDate(date) : null, total == null || total === '' ? null : money(+total)].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]))));
}

/** The invoice's delivery notes, seen beside it: one at a time, a chip for each when there are several. */
function notesPane(notes) {
  const box = h('section', { class: 'beside-one' });
  const show = (n) => {
    const preview = h('div', { class: 'preview' }, h('p', { class: 'muted' }, 'טוען את הקובץ…'));
    box.replaceChildren(...[besideHead('תעודת משלוח', n.number, n.date, n.total),
      notes.length > 1 ? h('div', { class: 'chips' }, notes.map((x, i) => h('button', { class: 'chip' + (x === n ? ' on' : ''), type: 'button', onclick: () => show(x) }, x.number ? ltr(x.number) : `תעודה ${i + 1}`))) : null,
      preview].filter(Boolean));
    loadNote(n, preview);
  };
  show(notes[0]);
  return box;
}

/** A note's file: a document of its own, or the copy the phone keeps in Drive; else its email, if it came by one. */
async function loadNote(n, box) {
  const file = { mime_type: n.mimeType, file_name: `תעודת משלוח ${n.number ?? ''}` };
  if (n.driveFileId) return loadPreview({ ...file, drive_file_id: n.driveFileId }, box);
  const email = n.emailId ? h('a', { class: 'button outlined', href: `https://mail.google.com/mail/#all/${encodeURIComponent(n.emailId)}`, target: '_blank', rel: 'noopener' }, 'פתח את המייל עם התעודה ↗') : null;
  const say = (text) => box.replaceChildren(h('div', { class: 'center-note' }, h('p', { class: 'muted' }, text), email));
  if (!state.token) return say('תצוגת התעודה זמינה אחרי התחברות עם Google.');
  try {
    const f = (await driveList(`appProperties has { key='role' and value='note-file' } and appProperties has { key='note' and value='${String(n.sha).replace(/['\\]/g, '')}' } and trashed=false`, 'id'))[0];
    if (f) return loadPreview({ ...file, drive_file_id: f.id }, box);
    say('הקובץ של התעודה עוד לא הועלה מהטלפון.');
  } catch (e) {
    say('לא הצלחתי לטעון את התעודה: ' + e.message);
  }
}

/**
 * The invoice's delivery notes that have no file to see beside it (an order's email), or none found.
 * Connecting and looking for a note is done on the phone, which has them all.
 */
function notesCard(notes, others) {
  if (!notes || (others && !notes.length)) return null;
  const body = notes.map((n) => h('div', { class: 'stack' }, noteRows([n]),
    n.emailId ? h('a', { class: 'button outlined', href: `https://mail.google.com/mail/#all/${encodeURIComponent(n.emailId)}`, target: '_blank', rel: 'noopener' }, 'פתח את המייל עם התעודה ↗') : null));
  return card(notes.length > 1 ? `תעודות משלוח (${notes.length})` : 'תעודת משלוח', notes.length ? body
    : [pill('לא נמצאה', 'warning'), h('p', { class: 'muted' }, 'עוד לא חוברה תעודת משלוח לחשבונית הזו. מחפשים ומחברים תעודה במסך החשבונית באפליקציה בטלפון.')]);
}

/** The phone's settings kept with its backup (contact names, the suppliers' VAT choice), read beside the database. */
async function loadPhoneSettings() {
  try {
    const f = (await driveList("appProperties has { key='role' and value='settings-backup' } and trashed=false", 'id'))[0];
    if (!f) return;
    state.phoneSettings = await (await drive(`${DRIVE}/${f.id}?alt=media`)).json();
    if (/^#\/doc\//.test(location.hash)) render();
  } catch { /* the page works without them */ }
}

// --- an invoice's price rises (owner, 2026-12-16), as on the phone's exception report ----------
const RISE_VAT = 'rise-vat';
function riseVatChoices() { try { return JSON.parse(localGet(RISE_VAT) ?? '{}') ?? {}; } catch { return {}; } }
/** Before or with VAT for a supplier: chosen here, else on the phone, else מחסנית before and the rest with. */
function riseVat(group) {
  const id = String(group.id), here = riseVatChoices()[id], phone = state.phoneSettings?.supplier_vat?.[id];
  return here != null ? here : phone != null ? phone === '1' : R.defaultIncludesVat(group.title);
}
/** The supplier's WhatsApp number from the orders' list (read now, or kept from the last time). */
function riseSupplier(groupId) {
  let st = ord.state;
  if (!st) { try { const raw = JSON.parse(localGet(ORD_CACHE) ?? 'null'); if (raw) st = S.stateOf(raw); } catch { /* none */ } }
  return st?.suppliers?.find((s) => s.id === String(groupId)) ?? null;
}

/**
 * The products of the invoice whose price went up (5%+ against the last purchase): a colorful
 * table picture to copy, or to send to the supplier on WhatsApp with a few words asking why.
 */
function risesCard(d) {
  const g = d.group;
  if (g?.kind !== PRODUCTS || !d.lines?.length) return null;
  const lines = d.lines.filter((l) => l.kind === 'product')
    .map((l) => ({ description: l.description ?? '', sku: l.sku, quantity: l.quantity, unitPrice: l.unit_price_before_vat }));
  const rises = R.priceRises(lines, state.data.priceHistory(g.id, d.id));
  if (!rises.length) return null;
  const sup = riseSupplier(g.id);
  const number = sup ? S.whatsappNumber(sup.phone) : null;
  const contact = ordContacts()[String(g.id)] ?? state.phoneSettings?.supplier_contacts?.[String(g.id)] ?? null;
  let withVat = riseVat(g), canvas = null;
  const picture = h('div', { class: 'rise-picture' });
  const msg = h('p', { class: 'muted' });
  const draw = () => {
    canvas = R.drawRises(g.title ?? d.supplier_name, d.invoice_number, d.invoice_date, R.riseRows(rises, d.invoice_date, withVat), withVat);
    picture.replaceChildren(h('img', { src: canvas.toDataURL('image/png'), alt: 'טבלת ההתייקרויות' }));
  };
  const sw = h('div');
  const drawSwitch = () => sw.replaceChildren(modes(['לפני מע״מ', 'כולל מע״מ'], withVat ? 1 : 0, (i) => {
    withVat = i === 1;
    localSet(RISE_VAT, JSON.stringify({ ...riseVatChoices(), [String(g.id)]: withVat }));
    drawSwitch(); draw();
  }));
  drawSwitch(); draw();
  const blob = () => new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  const copy = async () => {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob() })]);
  };
  const copyBtn = h('button', { class: 'outlined', type: 'button', onclick: async () => {
    try { await copy(); msg.textContent = 'הטבלה הועתקה כתמונה.'; } catch (err) { msg.textContent = 'ההעתקה נכשלה: ' + (err.message ?? err); }
  } }, 'העתק');
  const sendBtn = h('button', { class: 'primary', type: 'button', onclick: async () => {
    const text = R.whatsappText(contact, d.invoice_number, d.invoice_date, rises.length);
    // On a phone, the share sheet takes the picture with the words.
    const file = new File([await blob()], 'price-rises.png', { type: 'image/png' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], text }); return; } catch (err) { if (err.name === 'AbortError') return; }
    }
    // On a computer: the picture on the clipboard, and the chat open with the words, to paste it in.
    try { await copy(); } catch { /* the words still go */ }
    window.open(`https://wa.me/${number ?? ''}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    msg.textContent = 'הטבלה הועתקה: הדבק אותה בצ׳אט (Ctrl+V) ושלח.';
  } }, 'שלח לספק בוואטסאפ');
  return h('section', { class: 'card tone danger rises' },
    h('div', { class: 'card-title' }, iicon('warning', 22), h('h2', {}, `התייקרויות (${rises.length})`)),
    sw, picture,
    h('p', { class: 'note' }, number ? `יישלח אל ${contact ?? number}` : 'אין מספר וואטסאפ לספק ברשימת ההזמנות: בוואטסאפ תבחר למי לשלוח.'),
    h('div', { class: 'row-buttons' }, copyBtn, sendBtn), msg);
}

/** The title row (AppScaffold): back to the report, the title and supplier, and the "more" menu. */
function reviewTitle(subtitle, folder, fileId, driveUrl) {
  const menu = h('div', { class: 'more-menu', hidden: true });
  const close = () => { menu.hidden = true; };
  const item = (icon, label, attrs) => h(attrs.href ? 'a' : 'button', { class: 'menu-item', type: attrs.href ? null : 'button', ...attrs, onclick: (ev) => { close(); attrs.onclick?.(ev); } }, iicon(icon, 18), label);
  const signedIn = !!state.token;
  menu.append(...[
    item('date', 'פתח את הקובץ ב-Drive', { href: driveUrl, target: '_blank', rel: 'noopener' }),
    signedIn ? item('close', 'זו לא חשבונית מס', { onclick: () => decide(fileId, 'not_invoice') }) : null,
    signedIn ? item('list', 'סמן ככפולה', { onclick: () => decide(fileId, 'duplicate') }) : null,
  ].filter(Boolean));
  return h('div', { class: 'title review-title' },
    folder ? h('a', { class: 'text back', href: `#/period/${folder}` }, '‹ ', `תקופה ${parsePeriod(folder)?.label ?? folder}`) : null,
    h('div', { class: 'title-row' },
      h('div', { class: 'grow' }, h('h1', {}, 'בדיקת חשבונית'), h('p', {}, subtitle)),
      h('div', { class: 'more-wrap' },
        h('button', { class: 'icon-button more-button', type: 'button', title: 'פעולות נוספות', 'aria-label': 'פעולות נוספות', onclick: () => { menu.hidden = !menu.hidden; } }, iicon('more', 22)),
        menu)));
}

// A click outside an open "more" menu closes it.
document.addEventListener('click', (ev) => {
  if (ev.target.closest?.('.more-wrap')) return;
  document.querySelectorAll('.more-menu:not([hidden])').forEach((m) => { m.hidden = true; });
});

/** A decision from the menu (not a tax invoice, a duplicate), left in Drive for the phone. */
async function decide(fileId, action) {
  try { await sendCommand(fileId, action, null); } catch (err) { alertBox('השמירה נכשלה: ' + err.message); }
}

/**
 * The review (ReviewScreen's group card, details, amounts and lines, and the bottom bar): what the
 * phone's review screen edits. Approving leaves a request in Drive that the phone applies.
 */
function reviewCard(fileId, e, groupId, doc = null) {
  const pending = state.commands.get(fileId);
  const signedIn = !!state.token;
  const input = (label, key, attrs = {}) => h('label', { class: 'field-box' }, h('span', {}, label),
    h('input', { name: key, value: e[key] ?? '', ...attrs }));
  // The document type as chips (FilterChip).
  let docType = e.doc_type ?? 'tax_invoice';
  const typeChips = h('div', { class: 'chips' });
  const drawTypes = () => typeChips.replaceChildren(...Object.entries(DOC_TYPE).map(([k, v]) => h('button', {
    class: 'chip' + (docType === k ? ' on' : ''), type: 'button', onclick: () => { docType = k; drawTypes(); } }, v)));
  drawTypes();
  const form = h('form', { onsubmit: (ev) => ev.preventDefault() });
  const details = h('section', { class: 'card' }, h('h2', {}, 'פרטי המסמך'),
    input('ספק', 'supplier_name'), input('ח.פ / ע.מ', 'supplier_tax_id', { dir: 'ltr', inputmode: 'numeric' }),
    h('div', { class: 'field-label' }, 'סוג מסמך'), typeChips,
    input('מספר מסמך', 'invoice_number', { dir: 'ltr' }),
    input('תאריך', 'invoice_date', { type: 'date' }),
    input('תקופת חשבון: מתאריך', 'billing_period_start', { type: 'date' }),
    input('תקופת חשבון: עד תאריך', 'billing_period_end', { type: 'date' }));
  const invalid = h('p', { class: 'error', hidden: true }, 'יש שדה לא תקין: תאריך בפורמט 2026-11-03, סכומים כמספרים.');
  const amounts = h('section', { class: 'card' }, h('h2', {}, 'סכומים'),
    input('לפני מע״מ', 'amount_before_vat', { dir: 'ltr', inputmode: 'decimal' }), input('מע״מ', 'vat_amount', { dir: 'ltr', inputmode: 'decimal' }),
    input('סה״כ', 'total', { dir: 'ltr', inputmode: 'decimal' }), invalid);
  form.append(details, amounts);

  // The lines read (collapsed): description, quantity × price, line total.
  // A supplier whose invoice has one general item: its delivery notes' lines in its place (owner, 2026-12-28).
  const noted = (doc?.notes ?? []).flatMap((n) => n.lines);
  const lines = noted.length ? noted : Array.isArray(e.lines) ? e.lines : [];
  const lineRows = () => lines.map((l) => h('div', { class: 'line-row' },
    h('div', { class: 'grow' }, h('div', {}, l.description ?? ''),
      l.quantity != null || l.unit_price != null ? h('div', { class: 'muted' }, [l.quantity != null ? ltr(`${qty(+l.quantity)} ×`) : null, l.unit_price != null ? money(+l.unit_price) : null].filter(Boolean).flatMap((x, i) => (i ? [' ', x] : [x]))) : null),
    h('strong', {}, l.line_total == null ? '' : money(+l.line_total))));
  const linesCard = noted.length ? card(`שורות מתעודת המשלוח (${lines.length})`, lineRows())
    : lines.length ? foldCard(`lines|${fileId}`, [h('h2', {}, `שורות (${lines.length})`)], (open) => (open ? lineRows() : null)) : null;

  const number = (v) => (String(v ?? '').trim() === '' ? null : Number(String(v).replace(/,/g, '')));
  const values = () => {
    const f = new FormData(form), txt = (k) => String(f.get(k) ?? '').trim() || null;
    return { is_invoice: true, supplier_name: txt('supplier_name'), supplier_tax_id: txt('supplier_tax_id'), doc_type: docType, invoice_number: txt('invoice_number'),
      invoice_date: txt('invoice_date'), billing_period_start: txt('billing_period_start'), billing_period_end: txt('billing_period_end'),
      amount_before_vat: number(f.get('amount_before_vat')), vat_amount: number(f.get('vat_amount')), total: number(f.get('total')) };
  };
  const valid = () => { const v = values(); return ['amount_before_vat', 'vat_amount', 'total'].every((k) => v[k] == null || Number.isFinite(v[k])); };
  const confirmBtn = h('button', { class: 'primary', type: 'button', disabled: !signedIn || null }, iicon('check', 18), 'שמור ואשר');
  form.addEventListener('input', () => { const ok = valid(); invalid.hidden = ok; confirmBtn.disabled = !ok || !signedIn; });
  const group = groupCard(groupId, doc);
  const msg = h('span', { class: 'muted' });
  confirmBtn.onclick = async () => {
    if (!valid()) return;
    msg.textContent = 'שומר…';
    try {
      // The group goes only when one was picked and it changed.
      const g = group.value();
      await sendCommand(fileId, 'confirm', values(), g != null && String(groupId ?? '') !== String(g) ? g : undefined);
    } catch (err) { msg.textContent = 'השמירה נכשלה: ' + err.message; }
  };
  // The bottom bar: approve, or why not (the phone applies what is decided here).
  const bar = h('div', { class: 'action-bar' },
    pending ? [commandPill(fileId), h('span', { class: 'muted grow' }, 'ההחלטה תבוצע כשהאפליקציה בטלפון תיפתח.'), h('button', { class: 'text', type: 'button', onclick: () => cancelCommand(fileId) }, 'בטל')]
      : signedIn ? [confirmBtn, msg]
        : h('span', { class: 'muted' }, signInExpired() ? EXPIRED : 'כדי לאשר מכאן צריך להתחבר עם Google (כפתור "רענן" למעלה).'));
  return [doc?.supplier_name || e.supplier_name ? group.node : null, form, linesCard,
    h('p', { class: 'note' }, 'הבדיקות של הטלפון רצות גם כאן: חשבונית שכבר קיימת עם אותו ספק, מספר וסכום תסומן ככפולה גם אם תאשר.'), bar];
}

/**
 * Which group the invoice's supplier belongs to (ReviewGroupCard): a category chip, and for each
 * category the groups in it to pick from. The choice goes with the approval.
 */
const KIND_HINT = {
  [FIXED]: 'חשמל, ארנונה, קופה… בדיקה שלא חסרה חשבונית בכל דיווח',
  [PRODUCTS]: 'נקראים מוצרים, כמויות ומחירים, ואפשר לקבל דוח חריגות',
  [RUNNING]: 'דלק וכו׳. מעקב אחרי הסכום בכל דיווח',
  [OCCASIONAL]: 'ללא מעקב: החשבונית נספרת רק בסיכום התקופה',
};
function groupCard(groupId, doc) {
  const groups = state.data.groups;
  let chosen = groupId;
  let shown = groups.find((g) => g.id === groupId)?.kind ?? doc?.group?.kind ?? '';
  const body = h('div', { class: 'stack tight' });
  const draw = () => {
    const inKind = groups.filter((g) => g.kind === shown);
    body.replaceChildren(...[
      h('div', { class: 'chips' }, ALL_KINDS.map((k) => h('button', { class: 'chip' + (shown === k ? ' on' : ''), type: 'button', onclick: () => {
        shown = k;
        const list = groups.filter((g) => g.kind === k);
        // A single group of the kind: no need to ask which. Otherwise one is picked below.
        chosen = list.length === 1 ? list[0].id : list.some((g) => g.id === groupId) ? groupId : null;
        draw();
      } }, KIND_LABEL[k]))),
      shown && inKind.length > 1 ? [h('div', { class: 'field-label' }, shown === FIXED ? 'איזו הוצאה קבועה?' : 'לאיזו קבוצה?'),
        h('div', { class: 'chips' }, inKind.map((g) => h('button', { class: 'chip' + (g.id === chosen ? ' on' : ''), type: 'button', onclick: () => { chosen = g.id; draw(); } },
          g.id === chosen ? iicon('check', 16) : null, g.title)))] : null,
      h('p', { class: 'muted' }, KIND_HINT[shown] ?? 'הספק עוד לא שויך לקבוצה. בחר קבוצה כדי שהאפליקציה תדע מה לעקוב.')].flat().filter(Boolean));
  };
  draw();
  const node = h('section', { class: 'card' }, h('div', { class: 'card-title' }, h('span', { class: 'card-icon' }, iicon('star', 22)), h('h2', {}, 'קבוצת הוצאה')), body);
  return { node, value: () => chosen };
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
      e ? h('div', { class: 'stack' }, reviewCard(f.id, e, null)) : card(null, h('p', { class: 'muted' }, 'הקובץ עוד לא נקרא.'), readingLine(f.id)))));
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

// --- the shared stock list (the orders' list) ------------------------------------------------
// The list the phone shares with the employees' page (web/stock.html), from the "stock" cloud
// function: the products' short names, kinds (category / sub-category), pictures, specs, versions,
// suppliers and the barcodes learned by scanning in the store. Read only here: it is loaded with the
// personal key stock.html keeps in this browser ('stock-key'); with none, the pages show what the
// backup alone has. Kept in this browser so the next visit has it at once.
const STOCK_API = 'https://me-west1-invoice-collector-515710.cloudfunctions.net/stock';
const STOCK_CACHE = 'stock-cache';
const stock = { list: null, tried: false, error: null };

/**
 * Who is asking the "stock" function: the owner by their Google sign-in on this page (security,
 * 2026-12-15: no shared owner key), an employee by the personal key kept in this browser.
 */
function stockHeaders() {
  const headers = { 'content-type': 'application/json' };
  const token = savedToken();
  if (token) headers.Authorization = 'Bearer ' + token;
  const key = localGet('stock-key');
  if (key) headers['x-key'] = key;
  return headers;
}

/**
 * What a refused stock request means. With no live Google sign-in, the owner's hour ran out
 * (owner, 2026-12-15: the page said "the link is not valid" then, and needed a refresh after
 * signing in again); otherwise the key kept in this browser is not a valid one.
 */
const signInExpired = () => !savedToken() && localGet(SIGNED_IN_KEY) === '1';
const stockRefused = () => (signInExpired() ? EXPIRED : 'הקישור לדף המלאי לא תקף');

/**
 * After a Google sign-in: the stock list and the orders are read again at once with it (no
 * refresh needed), and a key left in this browser from before the owner signed in with Google
 * (the old shared owner key, removed 2026-12-15) is forgotten when it no longer opens the list.
 */
function afterStockSignIn() {
  // What failed while the sign-in was out is read again (the money and employees screens).
  for (const kind of ['months', 'days', 'misc']) for (const k in cashState[kind]) if (cashState[kind][k]?.error) delete cashState[kind][k];
  stock.tried = false;
  stock.error = null;
  ord.error = null;
  loadStock();
  if (ord.started) ordLoad(true);
  const key = localGet('stock-key');
  if (!key) return;
  fetch(STOCK_API, { method: 'POST', headers: { 'content-type': 'application/json', 'x-key': key }, body: JSON.stringify({ op: 'init' }) })
    .then((r) => { if (r.status === 401) { try { localStorage.removeItem('stock-key'); } catch { /* */ } } })
    .catch(() => { /* offline: tried again at the next sign-in */ });
}

/** The list with what the pages look up in it (as the phone's Stock.State). */
function indexStock(raw) {
  const all = raw.products ?? [];
  S.useTypes(raw.attrTypes);
  const byId = new Map(all.map((p) => [p.id, p]));
  const sids = new Map();
  for (const p of all) if (!String(p.id).startsWith('m:')) { if (!sids.has(p.sid)) sids.set(p.sid, []); sids.get(p.sid).push(p); }
  return {
    raw, byId,
    owner: !!raw.me?.owner,
    suppliers: raw.suppliers ?? [],
    /** A linked product (the same item from another supplier) stands for the one it is linked into. */
    product: (id) => { const p = byId.get(id); return p?.sameAs ? byId.get(p.sameAs) ?? p : p; },
    /** Suppliers whose invoices name no real items: all their products are hidden (only the owner's key sees hidden ones). */
    generic: raw.me?.owner ? new Set([...sids].filter(([, own]) => own.every((p) => p.hidden)).map(([sid]) => sid)) : new Set(),
  };
}

function loadStock() {
  if (stock.tried) return;
  stock.tried = true;
  try { const c = JSON.parse(localGet(STOCK_CACHE) ?? 'null'); if (c?.products) stock.list = indexStock(c); } catch { /* none kept */ }
  const fresh = (raw) => {
    const text = JSON.stringify({ ...raw, reports: [] });
    if (stock.list && JSON.stringify({ ...stock.list.raw, reports: [] }) === text) return;
    stock.list = indexStock(raw);
    localSet(STOCK_CACHE, text);
    if (/^#\/(products|supplier|product|pricing|attrs|new-products|price-asks)/.test(location.hash) && !(/^#\/new-products/.test(location.hash) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName))) render();
  };
  // Local testing (?dev): the made-up list of the orders.
  if (ord.dev) { ord.dev.call('init').then(fresh); return; }
  const headers = stockHeaders();
  if (!headers['x-key'] && !headers.Authorization) return;
  fetch(STOCK_API, { method: 'POST', headers, body: JSON.stringify({ op: 'init' }) })
    .then(async (r) => { if (!r.ok) throw new Error(r.status === 401 ? stockRefused() : `שגיאה ${r.status}`); return r.json(); })
    .then(fresh)
    .catch((e) => { stock.error = e.message; });
}

/** A product's id in the list: the supplier group and the catalog's key (Stock.productId). */
const stockId = (groupId, key) => `${groupId}:${String(key).slice(0, 100)}`;
const stockOf = (groupId, p) => stock.list?.product(stockId(groupId, p.key)) ?? null;

// The name the orders show (Stock.Product.shown): the owner's short name, a series' name, or the
// invoice's name without "Kit" and the specs.
// With its attributes (owner, 2026-12-20): "חולצה טקטית · L · שחור".
function stockShown(p) {
  return S.withAttrs({ ...p, attrVals: S.attrValues(p.attrs, stock.list?.raw?.attrTypes) }, stockBaseName(p));
}
function stockBaseName(p) {
  if (p.nick) return p.nick;
  const v = p.series ? p.name.match(/\((.*)\)\s*$/)?.[1]?.trim() : null;
  if (v) return `${p.series}${/^oxva/i.test(p.series) && !/pods?$/i.test(p.series) ? ' Pod' : ''} (${v})`;
  const [, base = p.name, variant = ''] = p.name.match(/^(.*?)\s*(\(.*\))?\s*$/) ?? [];
  const b = base.replace(/\b(full kit|vape kit|kit)\b/gi, ' ').split(/\s+/).filter((w) => w && !/^\d+(\.\d+)?(w|mah|ml|pcs)$/i.test(w)).join(' ');
  return (b + (variant ? ' ' + variant.replace(/\(\s+/, '(').replace(/\s+\)/, ')') : '')).trim() || p.name;
}
const stockRoot = (p) => p.name.replace(/\s*\(.*\)\s*$/, '').trim();

/** The product's name as the phone's supplier and product screens show it: the list's, else the invoice's. */
function nameOf(groupId, p) { const sp = stockOf(groupId, p); return sp ? stockShown(sp) : p.name; }
/**
 * Its color tag (owner, 2026-12-18): the list's spec or names, else the invoice's name; at a
 * supplier of smoking, snus or drinks ("LIN BLACK CUBA") only "מגוון צבעים".
 */
function colorOf(groupId, p) {
  const sp = stockOf(groupId, p);
  if (!sp) return S.colorTag(p.name, '', [], flavorSuppliers().has(+groupId));
  const exact = (sp.swatches ?? []).map((x) => parseInt(String(x).replace(/^#/, ''), 16)).filter(Number.isFinite);
  return S.colorTag(`${sp.name} ${sp.nick ?? ''}`, sp.spec, exact, S.noColors(sp.cat));
}
/** Its kind: the list's sub-category, else category ('' for none). */
function kindOf(groupId, p) { const sp = stockOf(groupId, p); return sp ? sp.sub || sp.cat || '' : ''; }
/** The barcodes learned by scanning in the store (a linked product's with its main one's). */
function scannedOf(groupId, p) {
  const id = stockId(groupId, p.key);
  return [...new Set([...(stock.list?.byId.get(id)?.codes ?? []), ...(stock.list?.product(id)?.codes ?? [])])];
}
/** Deleted (hidden) in the list: left out of the supplier's products, as on the phone. */
const hiddenIn = (groupId, p) => !!stock.list?.byId.get(stockId(groupId, p.key))?.hidden;
/** A supplier whose invoices name only a generic word: no products to show. */
const genericSupplier = (s) => !!stock.list?.generic.has(String(s.groupId));
/** The catalog as the phone's tab shows it: generic suppliers without products. */
const shownCatalog = () => state.data.catalog().map((s) => (genericSupplier(s) ? { ...s, products: [] } : s));

// --- suppliers & products -------------------------------------------------------------------
const matches = (p, q, name = '') => p.name.toLowerCase().includes(q.toLowerCase()) || name.toLowerCase().includes(q.toLowerCase()) || (p.sku ?? '').includes(q);

// Where a product's barcode came from (Stock.barcodeFrom, owner 2026-12-10): the invoice's catalog
// number (6+ digits, only a guess), a scan in the store (wins), or both when a scan is that number.
const barcodeKey = (c) => String(c ?? '').replace(/\D/g, '').replace(/^0+/, '');
function barcodeFrom(sku, scanned) {
  const scans = scanned.map(barcodeKey).filter(Boolean);
  const fromSku = String(sku ?? '').replace(/\D/g, '').length >= 6;
  if (scans.length && fromSku && scans.includes(barcodeKey(sku))) return 'ברקוד · מחשבונית ומסריקה בחנות';
  if (scans.length) return 'ברקוד · מסריקה בחנות';
  return fromSku ? 'ברקוד · מחשבונית' : null;
}
const BARCODE_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M3 5h2v14H3zM7 5h1v14H7zM10 5h2v14h-2zM14 5h1v14h-1zM17 5h1v14h-1zM20 5h1v14h-1z"/></svg>';
function barcodeMark(groupId, p) {
  const text = barcodeFrom(p.sku, scannedOf(groupId, p));
  if (!text) return null;
  const mark = h('div', { class: 'barcode-mark' }, h('span', { class: 'barcode-icon' }), text);
  mark.firstChild.innerHTML = BARCODE_SVG;
  return mark;
}

/** The shared list with the open orders, as it is now; read once for each drawing of the page. Null until it is here. */
let shop;
function shopState() {
  if (shop !== undefined) return shop;
  const raw = stock.list?.raw ?? ord.raw;
  shop = raw ? S.stateOf({ ...raw, reports: ord.raw?.reports ?? [], onWay: ord.raw?.onWay ?? [] }) : null;
  return shop;
}

/** One product of the lists (rows.js): [p] as the supplier [s]'s invoices know it, with what the shared list has of it. */
const itemOf = (s, p) => ({ bought: p, shared: shopState()?.product(stockId(s.groupId, p.key)) ?? null, name: nameOf(s.groupId, p), supplier: s.title, groupId: s.groupId });
/** The products of the shared list as items, each with what the invoices know of it. */
function itemsOf(products) {
  const bought = new Map();
  for (const s of state.data ? shownCatalog() : []) for (const p of s.products) for (const k of [p.key, ...(p.formerKeys ?? [])]) bought.set(stockId(s.groupId, k), [s, p]);
  const all = shopState();
  return products.map((p) => {
    const [s, b] = [p, ...all.linkedTo(p)].map((x) => bought.get(x.id)).find(Boolean) ?? [];
    return { bought: b ?? null, shared: p, name: S.shown(p), supplier: all.supplier(p.sid)?.title ?? '', groupId: s?.groupId ?? +p.sid };
  });
}
const itemHref = (it) => (it.bought ? `#/product/${it.groupId}/${encodeURIComponent(it.bought.key)}` : `#/item/${encodeURIComponent(it.shared.id)}`);

/**
 * A row of the products, the same in every list (owner, 2027-01-01): by supplier, by category and in the
 * searches. Its picture, name, price to the customer, and whether it is missing or on its way; a model of
 * several sizes or colors is one row. [ofSupplier]: on the supplier's own page, which needn't name it.
 */
function itemRow(r, ofSupplier = false) {
  const it = r.main, all = shopState(), cost = r.latest.bought;
  const mark = all ? markOf(all, r) : { missing: [], onWay: [] };
  const size = (p, text) => (r.isModel ? `${p.attrVals.join(' ')}: ${text}` : text);
  const prices = all && it.shared ? [...new Set((r.isModel ? lineOf(all, it.shared) : [it.shared]).map((p) => p.price).filter(Boolean))].sort((a, b) => a - b) : [];
  const change = cost?.lastChangePercent;
  return h('a', { class: 'row prod-row', href: itemHref(it) },
    it.shared?.image ? h('img', { class: 'thumb', src: it.shared.image, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }),
    h('div', { class: 'row-main grow' },
      h('div', { class: 'row-title' }, r.name, r.isModel ? null : colorTagView(it.bought ? colorOf(it.groupId, it.bought) : S.productColorTag(it.shared)), r.isModel ? null : rowMarks(it.shared ?? it.bought)),
      h('div', { class: 'muted' }, [ofSupplier ? null : r.suppliers.join(', '), r.isModel ? `${r.items.length} מידות וצבעים` : null,
        r.purchases ? `${r.purchases} קניות · סה״כ ${qty(r.quantity)} יח׳` : null].filter(Boolean).join(' · ')),
      mark.missing.length || mark.onWay.length ? h('div', { class: 'prod-marks' },
        mark.missing.length ? pill(mark.missing.length > 1 ? `${mark.missing.length} מידות דווחו חסרות` : size(mark.missing[0].p, mark.missing[0].out ? 'נגמר' : 'לקראת סיום'), mark.missing[0].out ? 'danger' : 'warning') : null,
        mark.onWay.length ? pill(mark.onWay.length > 1 ? `${mark.onWay.length} מידות בדרך` : size(mark.onWay[0].p, 'בדרך'), 'info') : null) : null,
      !r.isModel && it.bought ? barcodeMark(it.groupId, it.bought) : null),
    h('div', { class: 'row-end' },
      prices.length ? h('div', { class: 'prod-price' }, prices.length > 1 ? `${money(prices[0])} עד ${money(prices.at(-1))}` : money(prices[0])) : null,
      cost ? h('div', { class: prices.length ? 'muted' : 'amount' }, prices.length ? 'קנייה ' : null, money(shown(cost.lastPrice, cost.lastDate))) : null,
      change != null && Math.abs(change) >= 0.01 ? changePill(change) : null));
}
const itemRows = (items, ofSupplier = false) => rowsOf(items).map((r) => itemRow(r, ofSupplier));

// The kinds of the suppliers tab's tabs (SupplierKind), by the words of the list's categories.
const SUPPLIER_KINDS = [
  ['הכל', []],
  ['ציוד טקטי', ['ציוד', 'ביגוד', 'דרגות', 'כומתות', 'שפצור', 'נשק', 'טקטי', 'שטח']],
  ['עישון', ['עישון', 'טבק']],
  ['אידוי', ['פעמיות', 'נוזל', 'אידוי']],
  ['סנוס', ['סנוס', 'ניקוטין']],
  ['הגנה עצמית', ['הגנה עצמית']],
  ['שתייה', ['שתייה']],
];
// The owner's list (SupplierKindPrefs.FIRST, 2026-12-05) by group id, as a phone with none set yet
// starts with; a long press on the phone changes a supplier's kinds there only.
const KINDS_SET = { 24: [1], 32: [3], 28: [3], 20: [3], 23: [3], 29: [4, 2], 12: [1], 15: [5], 33: [2, 4], 25: [3, 2], 27: [2, 3, 4, 5], 22: [6], 31: [1], 35: [2], 34: [3], 30: [1] };
const productsKind = { tab: 0 };

/** The kinds a category's words tell. */
const kindsIn = (cat) => SUPPLIER_KINDS.map(([, words], i) => (i && words.some((w) => cat.includes(w)) ? i : 0)).filter(Boolean);

/** Each supplier's kinds: the owner's list, else from its products' categories in the shared list. */
function supplierKinds() {
  const out = new Map();
  for (const p of stock.list?.raw.products ?? []) {
    if (p.hidden || !p.cat) continue;
    const ks = kindsIn(p.cat);
    if (!out.has(+p.sid)) out.set(+p.sid, new Set());
    ks.forEach((k) => out.get(+p.sid).add(k));
  }
  for (const [id, ks] of Object.entries(KINDS_SET)) out.set(+id, new Set(ks));
  return out;
}

/** The suppliers of smoking, snus or drinks (their kinds 2, 4 and 6), for as long as the list stays the same. */
let flavorsOf = { list: undefined, ids: new Set() };
function flavorSuppliers() {
  if (flavorsOf.list !== stock.list) {
    const ids = new Set([...supplierKinds()].filter(([, ks]) => [2, 4, 6].some((k) => ks.has(k))).map(([id]) => id));
    flavorsOf = { list: stock.list, ids };
  }
  return flavorsOf.ids;
}

// The app's pastels (Theme.kt pastelFor): the same color for a name every time (Java's String.hashCode).
const PASTELS = [['#E1EFE2', '#2E5B39'], ['#DDEBF7', '#23507A'], ['#FCE6D4', '#8A4A1B'], ['#EBE3F6', '#5A4286'],
  ['#F8DFE5', '#8A2E47'], ['#F7EECB', '#6B5A12'], ['#DAF0EC', '#1E5E58'], ['#F1E7D8', '#6B5333']];
const DARK_PASTELS = [['#223B27', '#BFE3C5'], ['#1C3249', '#BBD7F2'], ['#47301C', '#F7D2B4'], ['#342A49', '#D9CBF2'],
  ['#47232D', '#F4C4D0'], ['#423A15', '#EFE0A3'], ['#173B37', '#B3E6DE'], ['#3B3022', '#E6D5BC']];
function pastelVars(name) {
  let x = 0;
  for (let i = 0; i < name.length; i++) x = (Math.imul(31, x) + name.charCodeAt(i)) | 0;
  const i = ((x % 8) + 8) % 8;
  return `--pb:${PASTELS[i][0]};--pf:${PASTELS[i][1]};--pbd:${DARK_PASTELS[i][0]};--pfd:${DARK_PASTELS[i][1]}`;
}

// The bands opened on each supplier's products (closed by default; kept while the page is open).
const openedKinds = new Map();

/** The supplier's products by kind, each under a colored band, the kind with most units first, unsorted ones last. */
function kindBands(s, items, searching, redraw) {
  const groups = new Map();
  for (const p of items) { const k = p.shared ? p.shared.sub || p.shared.cat : kindOf(s.groupId, p.bought); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  const units = (list) => list.reduce((t, p) => t + (p.bought?.totalQuantity ?? 0), 0);
  const ordered = [...groups].sort((a, b) => (!a[0] - !b[0]) || units(b[1]) - units(a[1]));
  if (!openedKinds.has(s.groupId)) openedKinds.set(s.groupId, new Set());
  const opened = openedKinds.get(s.groupId);
  return ordered.map(([kind, list]) => {
    const open = searching || opened.has(kind);
    return h('section', { class: 'kind-card' },
      h('button', { class: 'kind-band', type: 'button', style: pastelVars(kind), 'aria-expanded': open ? 'true' : 'false',
        onclick: () => { if (opened.has(kind)) opened.delete(kind); else opened.add(kind); redraw(); } },
      h('span', { class: 'kind-mark' }), h('span', { class: 'kind-name' }, kind || 'שונות'), h('span', { class: 'kind-count' }, String(rowsOf(list).length)),
      h('span', { class: 'kind-chev' }, open ? '▴' : '▾')),
      open ? h('div', { class: 'kind-rows' }, itemRows(list, true)) : null);
  });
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

/**
 * The products in one place (owner, 2027-01-01), in tabs: the suppliers, what waits for the owner's
 * approval, each apart, and the categories (moved here from the orders). [tab]: 0, or 3 for the categories.
 */
const productsBy = { tab: 0 };
function productTabs(selected) {
  const waiting = waitingSuppliers().reduce((n, s) => n + s.pending.length, 0) + sentProducts().length, asks = priceAsks().length;
  const badge = (n) => (n ? h('span', { class: 'tab-badge' }, String(n)) : null);
  return tabRow([[oicon('store'), 'ספקים'], [oicon('box'), 'מוצרים חדשים לאישור', badge(waiting)], [oicon('cash'), 'מחירים לאישור', badge(asks)], [oicon('list'), 'קטגוריות']], selected, (i) => {
    const to = i === 1 ? '#/new-products' : i === 2 ? '#/price-asks' : '#/products';
    if (i === 0 || i === 3) productsBy.tab = i;
    if (location.hash.split('?')[0] === to) { render(); window.scrollTo(0, 0); } else location.hash = to;
  });
}

// --- the prices the employees wrote, waiting for the owner (owner, 2026-12-20; here 2027-01-01) ---
const priceAsking = { busy: null };
/** The newest first: {ask, products}, one asked for a whole line once, with all its products. */
function priceAsks() {
  const s = shopState(), groups = new Map();
  for (const p of s ? [...s.products, ...s.linked] : []) {
    if (!p.ask) continue;
    const k = p.ask.line ? `l:${p.ask.line}|${p.ask.at}|${p.ask.by}|${p.ask.price}` : `p:${p.id}`;
    if (!groups.has(k)) groups.set(k, { key: k, ask: p.ask, products: [] });
    groups.get(k).products.push(p);
  }
  return [...groups.values()].sort((a, b) => b.ask.at - a.ask.at);
}
/** Settles an ask: [price] is the price from now, null turns it down. */
async function settlePrice({ key, ask, products }, price) {
  if (priceAsking.busy) return;
  priceAsking.busy = key; render();
  const pids = products.map((p) => p.id);
  try {
    if (price == null) await ordCall('priceAsksOff', { pids });
    else if (pids.length > 1) await ordCall('priceAsk', { pids, price, line: ask.line });
    else await ordCall('edit', { pid: pids[0], price });
    for (const id of pids) { const raw = stock.list?.byId.get(id); if (raw) { raw.ask = null; if (price != null) raw.price = price; } }
  } catch (e) { alert(`לא נשמר: ${e.message || e}`); }
  priceAsking.busy = null;
  render();
  ordLoad(true);
}
function priceAskCard(x) {
  const { ask, products } = x, p = products[0], whole = products.length > 1, n = S.oneEach(products).length, off = !!priceAsking.busy || null;
  const was = [...new Set(products.map((y) => y.price))];
  const edit = () => {
    const input = h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', value: String(ask.price) });
    const error = h('p', { class: 'error small' });
    const save = () => { const v = priceTyped(input.value); if (!v) { error.textContent = 'מחיר לא תקין'; return; } dlg.close(); settlePrice(x, v); };
    const dlg = ordDialog(ask.line || S.shown(p), h('div', { class: 'stack tight' }, h('label', { class: 'field-label' }, 'מחיר לצרכן (כולל מע״מ)'), input, error),
      [dlgButton('ביטול'), h('button', { class: 'text', type: 'button', onclick: save }, 'שמור')]);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    input.focus(); input.select();
  };
  // A tap anywhere on the product opens its page, as in the lists (owner, 2027-01-01).
  return card(null, h('a', { class: 'row prod-row', href: pageOf(shopState().product(p.id) ?? p) },
    p.image ? h('img', { class: 'thumb', src: p.image, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }),
    h('div', { class: 'row-main grow' }, h('span', { class: 'row-title' }, ask.line || S.shown(p)),
      h('div', { class: 'muted' }, [`${ask.by || 'עובד'}, ${whenText(ask.at)}`, whole ? `לכל הקו, ${n} מוצרים` : null].filter(Boolean).join(' · ')),
      h('div', { class: 'muted' }, was.length > 1 ? 'היום: מחירים שונים' : was[0] ? `היום: ${money(was[0])}` : 'עוד בלי מחיר')),
    h('div', { class: 'row-end' }, h('div', { class: 'prod-price' }, money(ask.price)))),
  h('div', { class: 'actions ask-actions' },
    h('button', { class: 'text danger', type: 'button', disabled: off, onclick: () => settlePrice(x, null) }, 'דחה'),
    h('button', { class: 'text', type: 'button', disabled: off, onclick: edit }, 'ערוך'),
    h('button', { class: 'primary', type: 'button', disabled: off, onclick: () => settlePrice(x, ask.price) }, priceAsking.busy === x.key ? 'שומר…' : whole ? 'אשר לכל הקו' : 'אשר')));
}
function priceAsksView() {
  loadStock();
  const list = priceAsks();
  return page('products', 'מוצרים', null, productTabs(2),
    list.length ? [h('p', { class: 'note' }, 'מחירים לצרכן שהעובדים כתבו. מחיר שתאשר הוא המחיר שהעובדים רואים.'), list.map(priceAskCard)]
      : card(null, h('p', { class: 'muted' }, shopState() ? 'אין מחירים שממתינים לאישור.' : stock.error ? `לא הצלחתי לטעון את רשימת המוצרים: ${stock.error}.` : ordConfigured() ? 'רשימת המוצרים נטענת…' : 'כדי לראות את המחירים, התחבר עם Google.')));
}

/** Every product a text finds, of the invoices and of the shared list alike, those bought most first. */
function foundProducts(q) {
  const all = shopState(), ids = new Set(), out = [];
  for (const s of state.data ? shownCatalog() : []) for (const p of s.products) {
    if (hiddenIn(s.groupId, p)) continue;
    const it = itemOf(s, p), id = it.shared?.id;
    if (!matches(p, q, it.name) && !(it.shared && S.matches(it.shared, q, s.title)) && !s.title.toLowerCase().includes(q.toLowerCase())) continue;
    if (id && ids.has(id)) continue;
    if (id) ids.add(id);
    out.push(it);
  }
  if (all) out.push(...itemsOf(S.oneEach(all.products.filter((p) => !p.hidden && !p.byVariants && !ids.has(p.id) && S.matches(p, q, all.supplier(p.sid)?.title ?? '')))));
  return out.sort((a, b) => (b.bought?.totalQuantity ?? 0) - (a.bought?.totalQuantity ?? 0));
}

/**
 * The search over all the products and what is under it: the results, or what [rest] gives. [keep]: what
 * is typed, kept in the page's address. The same in both views, and when adding a product to an order.
 */
function productSearch(query, keep, rest) {
  const results = h('div', { class: 'stack' });
  const draw = (q) => {
    q = q.trim();
    if (q.length < 2) { results.replaceChildren(...[rest()].flat(9).filter(Boolean)); return; }
    const rows = rowsOf(foundProducts(q));
    results.replaceChildren(card(`תוצאות (${rows.length})`, rows.length ? rows.slice(0, 80).map((r) => itemRow(r)) : h('p', { class: 'muted' }, 'לא נמצא מוצר')));
  };
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש לפי שם, ספק או ברקוד', value: query, oninput: (e) => { keep(e.target.value); draw(e.target.value); } });
  const voiced = withVoice(search, (t) => foundProducts(t).length);
  const row = voiced === search ? h('div', { class: 'search-row' }, search) : voiced;
  if (shopState()) row.append(h('button', { type: 'button', class: 'mic ord-scan', title: 'סרוק ברקוד', 'aria-label': 'סרוק ברקוד', onclick: () => ordScan(shopState()) }, oicon('barcode', 22)));
  draw(query);
  return [pendingCodeCard(), row, results];
}

/** A scanned barcode no product has: the next product opened can take it. */
const pendingCodeCard = () => (ord.pendingCode ? sectionCard({ tone: 'info' },
  h('p', {}, 'ברקוד ', ltr(ord.pendingCode), ' עוד לא מוכר. בחר את המוצר (בחיפוש או ברשימה) כדי לקשר אליו.'),
  h('div', {}, h('button', { class: 'text', type: 'button', onclick: () => { ord.pendingCode = null; render(); } }, 'ביטול'))) : null);

/** The products by category, or why they are not here yet. */
function byCategory() {
  const s = shopState();
  if (s) return h('div', { class: 'ord stack' }, ordBrowse(s));
  return card(null, h('p', { class: 'muted' }, stock.error ? `לא הצלחתי לטעון את רשימת המוצרים: ${stock.error}.` : ordConfigured() ? 'רשימת המוצרים נטענת…' : 'כדי לראות את המוצרים לפי קטגוריה, התחבר עם Google.'));
}

/** The suppliers by what they sell, as tabs (owner, 2026-12-05): all, tactical, smoking, ... */
const supplierKindTabs = () => h('nav', { class: 'text-tabs', role: 'tablist' }, SUPPLIER_KINDS.map(([label], i) => h('button', {
  class: 'text-tab' + (i === productsKind.tab ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': i === productsKind.tab ? 'true' : 'false',
  onclick: () => { productsKind.tab = i; render(); },
}, label)));

function productsView(query = '') {
  loadStock();
  const suppliers = shownCatalog();
  const tabs = productTabs(productsBy.tab);
  const keep = (q) => history.replaceState(null, '', `#/products${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  if (productsBy.tab === 3) return page('products', 'מוצרים', null, tabs, productSearch(query, keep, byCategory), vatSwitch());
  // The search at the top, then the four numbers, then the suppliers (two to a row), as on the phone.
  return page('products', 'מוצרים', null, tabs,
    productSearch(query, keep, () => [
      h('section', { class: 'card hero' }, kpis([
        ['ספקים', String(suppliers.length)], ['מוצרים', String(suppliers.reduce((s, x) => s + x.products.length, 0))],
        ['סה״כ רכישות מאז ומעולם', money(suppliers.reduce((s, x) => s + (state.vat ? x.totalWithVat : x.totalBeforeVat), 0))],
        ['חשבוניות', String(suppliers.reduce((s, x) => s + x.invoices.length, 0))]])),
      pricingCard(),
      attrKindsCard(),
      supplierKindTabs(),
      supplierTiles(suppliers),
    ]),
    supplierCategoriesCard(),
    h('div', { class: 'toolbar' },
      h('button', { class: 'button tonal', onclick: () => exportCatalog(suppliers) }, '⬇ ייצוא ספקים ומוצרים ל-Excel')),
    vatSwitch());
}

/** A product to add to an order (owner, 2027-01-01): the same lists, opened from the open orders. Without the invoices' copy, by category only. */
function orderPickView(query = '') {
  loadStock();
  const bySupplier = productsBy.tab === 0 && !!state.data;
  return page('orders', 'הוספת מוצר להזמנה', null,
    state.data ? tabRow([[oicon('store'), 'ספקים'], [oicon('list'), 'קטגוריות']], bySupplier ? 0 : 1, (i) => { productsBy.tab = i ? 3 : 0; render(); window.scrollTo(0, 0); }) : null,
    h('div', { class: 'toolbar' }, h('a', { class: 'button text', href: '#/orders' }, '→ הזמנות')),
    productSearch(query, (q) => history.replaceState(null, '', `#/orders/add${q ? `?q=${encodeURIComponent(q)}` : ''}`),
      () => (bySupplier ? [supplierKindTabs(), supplierTiles(shownCatalog())] : byCategory())));
}

/**
 * Quick pricing, at the top of the suppliers page (owner, 2026-12-18: at the page's bottom it was
 * not seen); how many products have no price to the customer yet, once the shared list is here.
 */
function pricingCard() {
  const all = stock.list?.raw.products.filter((p) => !p.hidden && !p.sameAs && !p.byVariants) ?? [];
  const missing = all.filter((p) => !(p.price > 0)).length;
  return h('a', { class: 'card new-products-link', href: '#/pricing' },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, '₪ תמחור מהיר'),
      h('div', { class: 'muted' }, !all.length ? 'מחיר לצרכן לכל המוצרים, מוצר אחרי מוצר.'
        : missing ? `${missing} מתוך ${all.length} מוצרים עוד בלי מחיר לצרכן.` : 'לכל המוצרים יש מחיר לצרכן.')),
    h('span', { class: 'chev' }, '‹'));
}

// --- products' attributes (owner, 2026-12-20) ---------------------------------------------------
// Size, color, resistance…: each kind a list of values in order (small to big), the ones the shop
// usually holds, and the categories it is offered in. A product picks one value of each kind; its
// name shows them ("חולצה טקטית · L · שחור"), the invoice's name stays.

const attrKinds = () => stock.list?.raw?.attrTypes ?? [];
const kindOffered = (t, p) => (t.cats ?? []).includes(p.cat) || (!!p.sub && (t.cats ?? []).includes(`${p.cat} › ${p.sub}`));
const kindChip = (label, on, unusual, onclick) => h('button', { type: 'button', class: ['chip', on ? 'on' : '', unusual ? 'unusual' : ''].filter(Boolean).join(' '), onclick }, label);

/** The link to the kinds, under quick pricing on the suppliers page. */
function attrKindsCard() {
  if (!stock.list?.owner) return null;
  const kinds = attrKinds();
  return h('a', { class: 'card new-products-link', href: '#/attrs' },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, 'תכונות מוצרים'),
      h('div', { class: 'muted' }, kinds.length ? `${kinds.map((t) => t.name).join(', ')}: הערכים, מה מחזיקים בדרך כלל ובאילו קטגוריות.` : 'מידה, צבע, התנגדות: לכל סוג הערכים שלו.')),
    h('span', { class: 'chev' }, '‹'));
}

/** A product's attributes, picked as chips: the kinds offered in its category, those it has, and any added. */
function attrPicker(p) {
  const attrs = { ...(p.attrs ?? {}) };
  const extra = new Set();
  const box = h('div', { class: 'stack tight attr-picker' });
  const draw = () => {
    const kinds = attrKinds();
    const here = kinds.filter((t) => kindOffered(t, p) || attrs[t.name] || extra.has(t.name));
    const others = kinds.filter((t) => !here.includes(t));
    box.replaceChildren(...[
      h('div', { class: 'field-label' }, 'תכונות'),
      ...here.map((t) => h('div', { class: 'attr-kind' }, h('div', { class: 'muted small' }, t.name),
        h('div', { class: 'chips' }, t.values.map((v) => kindChip(v, attrs[t.name] === v, t.usual?.length && !t.usual.includes(v), () => {
          if (attrs[t.name] === v) delete attrs[t.name]; else attrs[t.name] = v;
          draw();
        }))))),
      here.length ? null : h('p', { class: 'muted small' }, 'לקטגוריה הזו עוד לא נקבעו תכונות (ספקים ← תכונות מוצרים).'),
      others.length ? h('select', { class: 'search', onchange: (e) => { if (e.target.value) { extra.add(e.target.value); draw(); } } },
        h('option', { value: '' }, '+ תכונה נוספת'), others.map((t) => h('option', { value: t.name }, t.name))) : null,
    ].filter(Boolean));
  };
  draw();
  return { el: box, get: () => attrs };
}

/** Saves a product's attributes on the shared list and in this browser's copy. */
async function saveAttrs(p, attrs) {
  await ordCall('edit', { pid: p.id, attrs });
  p.attrs = attrs;
  if (stock.list) localSet(STOCK_CACHE, JSON.stringify({ ...stock.list.raw, reports: [] }));
  if (ord.started) ordLoad(true);
}

/**
 * The kinds of attributes (owner, 2026-12-20): each one's name, its values in order (typed, a comma
 * between), the ones usually held (a tap on a value; dashed = not usually held), and where it is
 * offered (a tap on a category or a sub-category). Saved all at once.
 */
const attrsEdit = { kinds: null };
function attrsView() {
  loadStock();
  const list = stock.list;
  if (!list || !list.owner) {
    return page('products', 'תכונות מוצרים', null, null, card(null, h('p', { class: 'muted' },
      !list ? (stock.error ? `לא הצלחתי לטעון את רשימת המוצרים: ${stock.error}.` : 'רשימת המוצרים נטענת…') : 'רק הבעלים קובע את תכונות המוצרים.')));
  }
  attrsEdit.kinds ??= structuredClone(attrKinds());
  const kinds = attrsEdit.kinds;
  const cats = (list.raw.categories ?? []).flatMap((c) => [c.name, ...(c.subs ?? []).map((x) => `${c.name} › ${x}`)]);
  const used = (t) => list.raw.products.filter((p) => p.attrs?.[t.name]).length;
  const error = h('p', { class: 'error small' });
  const save = async (e) => {
    const b = e.currentTarget;
    const names = kinds.map((t) => t.name.trim());
    if (names.some((n) => !n)) { error.textContent = 'לכל תכונה צריך שם.'; return; }
    if (new Set(names).size !== names.length) { error.textContent = 'שתי תכונות באותו שם.'; return; }
    b.disabled = true; error.textContent = '';
    try {
      const r = await ordCall('attrTypes', { types: kinds });
      list.raw.attrTypes = r.types;
      S.useTypes(r.types);
      localSet(STOCK_CACHE, JSON.stringify({ ...list.raw, reports: [] }));
      attrsEdit.kinds = null;
      stock.tried = false; loadStock();
      toast('התכונות נשמרו');
      render();
    } catch (err) { error.textContent = `לא נשמר: ${err.message || err}`; }
    finally { b.disabled = false; }
  };
  const kindCard = (t, i) => {
    const valuesIn = h('input', { class: 'search', value: t.values.join(', '), placeholder: 'XS, S, M, L, XL',
      onchange: (e) => {
        t.values = [...new Set(e.target.value.split(',').map((x) => x.trim()).filter(Boolean))];
        t.usual = t.usual.filter((v) => t.values.includes(v));
        render();
      } });
    const n = used(t);
    return card(null, h('div', { class: 'stack tight' },
      h('div', { class: 'attr-head' },
        h('input', { class: 'search attr-name', value: t.name, placeholder: 'שם התכונה', 'aria-label': 'שם התכונה', oninput: (e) => { t.name = e.target.value; } }),
        h('button', { class: 'text', type: 'button', onclick: () => {
          if (n && !confirm(`ל-${n} מוצרים יש ${t.name}. למחוק את התכונה? היא תוסר מהם.`)) return;
          kinds.splice(i, 1); render();
        } }, 'מחק')),
      h('div', { class: 'field-label' }, 'ערכים, לפי הסדר (פסיק בין ערך לערך)'), valuesIn,
      t.values.length ? [h('div', { class: 'field-label' }, 'מה מחזיקים בדרך כלל (מקווקו: לא מחזיקים)'),
        h('div', { class: 'chips' }, t.values.map((v) => kindChip(v, t.usual.includes(v), !t.usual.includes(v), () => {
          t.usual = t.usual.includes(v) ? t.usual.filter((x) => x !== v) : t.values.filter((x) => x === v || t.usual.includes(x));
          render();
        })))] : null,
      h('div', { class: 'field-label' }, 'באילו קטגוריות'),
      cats.length ? h('div', { class: 'chips' }, cats.map((c) => kindChip(c, t.cats.includes(c), false, () => {
        t.cats = t.cats.includes(c) ? t.cats.filter((x) => x !== c) : [...t.cats, c];
        render();
      }))) : h('p', { class: 'muted small' }, 'אין עדיין קטגוריות.'),
      n ? h('p', { class: 'muted small' }, `${n} מוצרים עם ${t.name}`) : null));
  };
  return page('products', 'תכונות מוצרים', 'לכל סוג: הערכים שלו לפי הסדר, מה מחזיקים בדרך כלל, ובאילו קטגוריות הוא מוצע בעריכת מוצר.', null,
    h('div', { class: 'toolbar' }, h('a', { class: 'button text', href: '#/products', onclick: () => { attrsEdit.kinds = null; } }, '→ מוצרים')),
    suggestionsCard(list),
    kinds.map(kindCard),
    h('div', { class: 'toolbar' },
      h('button', { class: 'button outlined', type: 'button', onclick: () => { kinds.push({ name: '', values: [], usual: [], cats: [] }); render(); } }, '+ תכונה חדשה'),
      h('span', { class: 'grow' }),
      h('button', { class: 'button primary', type: 'button', onclick: save }, 'שמור')),
    error);
}

/**
 * The products that already exist (owner, 2026-12-20): attributes read off their names ("- XL",
 * "(0.6ohm)"), each to approve; only the ones ticked are saved. By the saved kinds and categories.
 */
const attrsSuggest = { off: new Set(), busy: false, done: 0 };
function suggestionsCard(list) {
  const all = S.suggestAttrs(list.raw.products, attrKinds());
  if (!all.length) {
    return card('הצעות מהשמות של המוצרים', h('p', { class: 'muted small' }, attrKinds().some((t) => t.cats?.length)
      ? 'אין הצעות: לכל מוצר שהשם שלו אומר מידה, צבע או התנגדות כבר יש תכונות.'
      : 'קודם בוחרים לכל תכונה באילו קטגוריות היא מוצעת ושומרים. אחר כך יופיעו כאן הצעות מהשמות של המוצרים הקיימים.'));
  }
  const ticked = all.filter((x) => !attrsSuggest.off.has(x.p.id));
  const kindsText = (attrs) => Object.entries(attrs).map(([k, v]) => `${k}: ${v}`).join(' · ');
  const apply = async () => {
    if (attrsSuggest.busy || !ticked.length) return;
    attrsSuggest.busy = true; attrsSuggest.done = 0; render();
    // One at a time, each tried again a few times: a burst of writes is refused (429).
    const failed = [];
    for (const x of ticked) {
      for (let i = 0; ; i++) {
        try { await ordCall('edit', { pid: x.p.id, attrs: x.attrs }); x.p.attrs = x.attrs; break; }
        catch (e) { if (i >= 3 || /not allowed|unknown|פג|לא תקף/.test(e.message ?? '')) { failed.push(x.p); break; } await new Promise((r) => setTimeout(r, 1000 * 2 ** i)); }
      }
      attrsSuggest.done++;
      if (attrsSuggest.done % 5 === 0) render();
    }
    attrsSuggest.busy = false;
    localSet(STOCK_CACHE, JSON.stringify({ ...list.raw, reports: [] }));
    toast(failed.length ? `נשמרו ${ticked.length - failed.length}; ${failed.length} לא נשמרו, נסה שוב` : `נשמרו תכונות ל-${ticked.length} מוצרים`);
    render();
  };
  return card(`הצעות מהשמות של המוצרים (${all.length})`,
    h('p', { class: 'muted small' }, 'תכונות שנקראו מהשם של כל מוצר. מה שמסומן יישמר; הסר סימון ממה שלא נכון.'),
    h('div', { class: 'attr-suggest' }, all.map((x) => h('label', { class: 'row attr-suggest-row' },
      h('input', { type: 'checkbox', checked: !attrsSuggest.off.has(x.p.id), disabled: attrsSuggest.busy, onchange: (e) => {
        if (e.target.checked) attrsSuggest.off.delete(x.p.id); else attrsSuggest.off.add(x.p.id);
        render();
      } }),
      h('div', { class: 'row-main' }, h('div', {}, stockShown(x.p)), h('div', { class: 'muted small' }, kindsText(x.attrs)))))),
    h('div', { class: 'toolbar' }, h('span', { class: 'grow' }),
      h('button', { class: 'button primary', type: 'button', disabled: attrsSuggest.busy || !ticked.length, onclick: apply },
        attrsSuggest.busy ? `שומר… ${attrsSuggest.done}/${ticked.length}` : `החל על המסומנים (${ticked.length})`)));
}

/** Every supplier, not only those of goods, by category as in the app's settings (owner, 2026-12-18); each folded. */
function supplierCategoriesCard() {
  const cats = state.data.supplierCategories();
  if (!cats.length) return null;
  return card('כל הספקים לפי קטגוריה',
    h('p', { class: 'note' }, 'הקטגוריה של ספק נקבעת באפליקציה, בכרטיס הספק.'),
    cats.map((c) => h('details', { class: 'cat-group' },
      h('summary', {}, h('span', {}, c.name ?? 'בלי קטגוריה'), pill(String(c.suppliers.length), c.name ? 'neutral' : 'warning')),
      h('ul', { class: 'cat-list' }, c.suppliers.map((n) => h('li', {}, n))))));
}

/** The suppliers as names, two to a row: starred first, then by how much was bought before VAT (as on the phone). */
function supplierTiles(suppliers) {
  const favorites = favoriteSuppliers();
  const starred = (s) => favorites.has(String(s.groupId));
  const kindsOf = supplierKinds();
  const sorted = [...suppliers].sort((a, b) => (starred(b) - starred(a)) || (b.totalBeforeVat - a.totalBeforeVat));
  const ordered = sorted.filter((s) => !productsKind.tab || kindsOf.get(s.groupId)?.has(productsKind.tab));
  const tiles = tilesOf(ordered, starred);
  return productsKind.tab ? [tiles, kindProducts(productsKind.tab, suppliers, kindsOf, [...ordered, ...sorted].map((s) => s.groupId))] : tiles;
}

/**
 * All the products of the kind chosen, under its suppliers' tiles (owner, 2027-01-02): apart by supplier,
 * each row with its number at the side. The numbers run on through the whole list; they are its rows'
 * places only, no part of the product.
 */
function kindProducts(kind, suppliers, kindsOf, order) {
  const s = shopState();
  if (!s) return h('p', { class: 'muted' }, stock.error ? `לא הצלחתי לטעון את רשימת המוצרים: ${stock.error}.` : 'רשימת המוצרים נטענת…');
  // Those on invoices the shared list doesn't have yet are listed too.
  const fresh = suppliers.flatMap((x) => x.products.map((p) => itemOf(x, p)).filter((it) => ![it.bought.key, ...(it.bought.formerKeys ?? [])].some((k) => s.product(stockId(x.groupId, k)))));
  const has = (it) => { const own = kindsIn(it.shared?.cat ?? ''); return own.length ? own.includes(kind) : !!kindsOf.get(it.groupId)?.has(kind); };
  const parts = sections([...itemsOf(s.products.filter((p) => !p.hidden && !p.byVariants)), ...fresh].filter(has), order);
  const count = parts.reduce((t, x) => t + x.rows.length, 0);
  return h('div', { class: 'stack kind-products' },
    h('h2', { class: 'kind-products-title' }, `כל המוצרים: ${SUPPLIER_KINDS[kind][0]} (${count})`),
    parts.length ? parts.map((x) => h('section', { class: 'kind-card' },
      h('div', { class: 'kind-band still', style: pastelVars(x.supplier) }, h('h3', { class: 'kind-name' }, x.supplier), h('span', { class: 'kind-total' }, `${x.rows.length} מוצרים`)),
      x.rows.map((r, i) => h('div', { class: 'numbered' }, h('span', { class: 'row-number' }, String(x.from + i)), itemRow(r, true)))))
      : h('p', { class: 'muted' }, 'אין מוצרים בקטגוריה הזאת.'));
}

function tilesOf(ordered, starred) {
  if (!ordered.length) return h('p', { class: 'muted' }, 'אין ספקים מהסוג הזה.');
  return h('div', { class: 'tiles' }, ordered.map((s) => {
    const on = starred(s);
    return h('div', { class: 'supplier-tile', role: 'link', tabindex: 0, onclick: () => { location.hash = `#/supplier/${s.groupId}`; } },
      h('button', { class: 'star' + (on ? ' on' : ''), type: 'button', title: on ? 'הסר מהמועדפים' : 'הוסף למועדפים', 'aria-label': on ? 'הסר מהמועדפים' : 'הוסף למועדפים',
        onclick: (e) => { e.stopPropagation(); toggleFavorite(s.groupId); render(); } }, on ? '★' : '☆'),
      h('span', { class: 'supplier-tile-title' }, s.title));
  }));
}

/**
 * A supplier's latest price rises, folded until opened (owner, 2026-12-18: one list mixing all the
 * suppliers was of little use, so it left the suppliers page for each supplier's own). Its products
 * whose last price rose at all (before VAT), bought in the last 90 days, newest first.
 */
function recentIncreases(s) {
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const ups = s.products.map((p) => [s, p])
    .filter(([, p]) => (p.lastChangePercent ?? 0) >= 0.01 && p.lastChangeIsPrice && (p.lastDate ?? '') >= since)
    .sort((a, b) => (b[1].lastDate ?? '').localeCompare(a[1].lastDate ?? '') || b[1].lastChangePercent - a[1].lastChangePercent);
  if (!ups.length) return null;
  return h('details', { class: 'card section' },
    h('summary', {}, h('span', {}, 'התייקרויות אחרונות'), pill(String(ups.length), 'danger')),
    h('p', { class: 'note' }, 'מוצרים שהמחיר האחרון שלהם עלה לעומת הקנייה הקודמת (כל עלייה), ונקנו ב-90 הימים האחרונים.'),
    ups.map(([, p]) => itemRow(rowsOf([itemOf(s, p)])[0], true)));
}

// The supplier screen's tab: 0 the products (the default), 1 the purchases, 2 the orders (as on the phone; kept while the app is open).
const supplierTab = { tab: 0 };

function tabRow(labels, selected, onSelect) {
  return h('nav', { class: 'tabs' + (labels.length > 4 ? ' many' : ''), role: 'tablist' }, labels.map((label, i) => h('button', {
    class: 'tab' + (i === selected ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': i === selected ? 'true' : 'false', onclick: () => onSelect(i),
  }, label)));
}

/** The supplier's name as a menu of the other suppliers (SupplierMenuItems): starred first, then by how much was bought. */
function supplierMenu(s) {
  const favorites = favoriteSuppliers();
  const others = shownCatalog().filter((x) => x.groupId !== s.groupId)
    .sort((a, b) => (favorites.has(String(b.groupId)) - favorites.has(String(a.groupId))) || (b.totalBeforeVat - a.totalBeforeVat));
  const dlg = h('dialog', { class: 'alerts period-menu' },
    others.map((x) => h('a', { class: 'menu-item', href: `#/supplier/${x.groupId}`, onclick: () => dlg.close() },
      (favorites.has(String(x.groupId)) ? '★ ' : '') + x.title)),
    h('div', { class: 'actions' }, h('button', { class: 'text', onclick: () => dlg.close() }, 'סגור')));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  return h('div', { class: 'title sticky-title' },
    h('button', { class: 'title-menu', type: 'button', onclick: () => dlg.showModal() }, h('h1', {}, s.title), h('span', { class: 'chev' }, '▾')), dlg);
}

function supplierView(groupId, order = null) {
  loadStock();
  const whole = shownCatalog().find((x) => x.groupId === groupId);
  if (!whole) return page('products', 'הספק לא נמצא', null, null, vatSwitch());
  // Products deleted in the shared list are left out of the products tab, as on the phone.
  const s = { ...whole, products: whole.products.filter((p) => !hiddenIn(groupId, p)) };
  if (order) return pastOrderView(whole, order);
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש מוצר או ברקוד' });
  const list = h('div', { class: 'stack' });
  // Those added by hand too: they are on no invoice (owner, 2027-01-01: as by category).
  const ids = new Set(whole.products.flatMap((p) => [p.key, ...(p.formerKeys ?? [])]).map((k) => stockId(groupId, k)));
  const mine = s.products.map((p) => itemOf(s, p));
  const hand = (all) => (shopState() ? itemsOf(byHand(shopState(), String(groupId), ids, all)) : []);
  const found = (q) => [...mine.filter((it) => matches(it.bought, q, it.name)), ...hand(true).filter((it) => S.matches(it.shared, q))];
  // The products, whatever the time picked; most units bought first (as on the phone), by kind
  // when the shared list is here.
  const renderList = (q) => {
    q = q.trim();
    const items = (q ? found(q) : [...mine, ...hand(false)]).sort((a, b) => (b.bought?.totalQuantity ?? 0) - (a.bought?.totalQuantity ?? 0));
    const title = `המוצרים של הספק (${rowsOf(items).length})`;
    if (!items.length) list.replaceChildren(card(null, h('p', { class: 'muted' }, q ? 'לא נמצא מוצר' : 'אין פירוט מוצרים: החשבוניות של הספק לא מפרטות פריטים.')));
    else if (stock.list) list.replaceChildren(h('div', { class: 'list-title' }, title), ...kindBands(s, items, !!q, () => renderList(search.value)));
    else list.replaceChildren(card(title, itemRows(items, true)));
  };
  search.addEventListener('input', (e) => renderList(e.target.value));
  renderList('');
  const tabs = tabRow([[micon('list'), 'מוצרים'], [micon('chart'), 'רכישות'], [micon('box'), 'הזמנות']], supplierTab.tab, (i) => { supplierTab.tab = i; render(); });
  // As on the phone: the supplier's name (a menu of the others), then the tabs, then the products'
  // search, all staying at the top while the list scrolls.
  const sticky = h('div', { class: 'stack' }, supplierMenu(s), tabs,
    supplierTab.tab === 0 && (s.products.length || hand(false).length) ? withVoice(search, (t) => found(t).length) : null);
  return page('products', null, null, sticky, ...(supplierTab.tab === 0 ? [newProductsCard(groupId), recentIncreases(s), list] : supplierTab.tab === 1 ? purchasesTab(whole) : ordersTab(whole)),
    supplierTab.tab === 2 ? null : vatSwitch());
}

// --- a supplier's orders, all of them (OrderHistoryUi; owner, 2027-01-01) ----------------------
// Read from the server when the tab is opened, and again when what is here is over two minutes old.
const pastOrders = { bySupplier: new Map(), time: { quick: QUICK_YEAR, year: 0, month: 0 }, query: '' };
function loadPastOrders(sid) {
  const was = pastOrders.bySupplier.get(sid);
  if (was?.loading || (was && Date.now() - was.at < 120e3)) return;
  const it = { raw: was?.raw ?? null, at: Date.now(), loading: true, error: null };
  pastOrders.bySupplier.set(sid, it);
  (async () => {
    try {
      const [raw] = await Promise.all([ordCall('history', { sid }), ord.state ? null : ordLoad(true)]);
      if (!ord.state) throw new Error(ord.error ?? 'רשימת המוצרים עוד לא נטענה');
      it.raw = raw;
    } catch (e) { it.error = e.message || String(e); }
    it.loading = false;
    if (location.hash.startsWith(`#/supplier/${sid}`) && !document.querySelector('dialog[open], .reader') && document.activeElement?.tagName !== 'INPUT') render();
  })();
}
/** The supplier's deliveries and how its reading went: {list: null until read, error}. */
function pastOrdersOf(s) {
  const sid = String(s.groupId);
  if (!ordConfigured()) return { list: null, error: 'רשימת ההזמנות לא מחוברת.' };
  loadPastOrders(sid);
  const it = pastOrders.bySupplier.get(sid);
  return { raw: it.raw, error: it.error, list: it.raw && ord.state ? historyOf(ord.state, sid, it.raw, state.data.catalog(), state.data.mergeTargets()) : null };
}
const pastOrdersState = (x) => card(null, h('p', { class: x.error ? 'error' : 'muted' }, x.error ? `לא הצלחתי לקרוא את ההזמנות: ${x.error}` : 'קורא את ההזמנות…'));
function outcomePill(d) {
  const o = outcomeOf(d);
  return { way: () => pill('בדרך', 'info'), short: () => pill(o.n === 1 ? 'חסר 1' : `חסרו ${S.quantity(o.n)}`, 'danger'), full: () => pill('הגיע הכול', 'success'),
    billed: () => pill('לפי החשבונית, הכול', 'success'), unknown: () => pill('לא סומן מה הגיע') }[o.kind]();
}
/** How a delivery no order was sent for came to be. */
const howOpened = (d) => (d.byBill ? 'לפי חשבונית' : d.byHand ? 'נפתחה ידנית' : null);
const cameDay = (d) => (d.came ? dayText(dayOf(d.came.at)) : null);

function ordersTab(s) {
  const x = pastOrdersOf(s);
  if (!x.list) return [pastOrdersState(x)];
  if (!x.list.length) return [card(null, h('p', { class: 'muted' }, 'עוד לא נשלחו הזמנות לספק הזה דרך האפליקציה.'))];
  const months = timeMonths(pastOrders.time), list = x.list.filter((d) => inMonths(months, d.day)), n = numbersOf(list);
  const found = h('div', { class: 'stack' });
  const line = ({ d, rows }) => {
    const units = unitsOf(d);
    return h('a', { class: 'row', href: `#/supplier/${s.groupId}/order/${encodeURIComponent(d.id)}` },
      h('div', { class: 'row-main grow' }, h('div', { class: 'row-title' }, dayText(d.day), howOpened(d) ? h('span', { class: 'muted' }, ` · ${howOpened(d)}`) : null),
        h('div', { class: 'muted' }, rows.length ? rows.slice(0, 3).map((r) => h('div', {}, `${r.title}${r.ordered != null ? ` · הוזמנו ${S.quantity(r.ordered)}` : ''}${d.came && r.arrived != null ? ` · הגיעו ${S.quantity(r.arrived)}` : ''}`))
          : [d.rows.length === 1 ? 'מוצר אחד' : `${d.rows.length} מוצרים`, units ? (units === 1 ? 'יחידה אחת' : `${S.quantity(units)} יחידות`) : null, d.came ? `הגיע ${cameDay(d)}` : null].filter(Boolean).join(' · '))),
      // Of a product that was looked for: what became of it, not of the whole order.
    outcomePill(rows.length ? { ...d, rows } : d));
  };
  const draw = () => {
    const hits = findIn(list, pastOrders.query), by = new Map();
    for (const it of hits) { const ym = it.d.day.slice(0, 7); if (!by.has(ym)) by.set(ym, []); by.get(ym).push(it); }
    found.replaceChildren(...(hits.length ? [...by].map(([ym, items]) => card(monthName(ym), items.map(line)))
      : [card(null, h('p', { class: 'muted' }, pastOrders.query.trim() ? 'המוצר לא נמצא בהזמנות מהזמן הזה.' : 'אין הזמנות בזמן הזה.'))]));
    return hits.length;
  };
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש מוצר בהזמנות', value: pastOrders.query, oninput: (e) => { pastOrders.query = e.target.value; draw(); } });
  draw();
  return [withVoice(search, (t) => findIn(list, t).length), timeChoice(pastOrders.time, yearsOf(x.list.map((d) => d.day))),
    list.length ? h('section', { class: 'card hero' }, kpis([
      ['הזמנות', String(n.orders)],
      ['הגיעו במלואן', n.known ? `${n.full} מתוך ${n.known}` : '—'],
      ['עד שמגיע', n.days == null ? '—' : n.days === 0 ? 'באותו יום' : n.days === 1 ? 'יום אחד' : `${n.days} ימים`],
    ])) : null,
    n.repeats.length ? card('מה חסר שוב ושוב', n.repeats.slice(0, 5).map((p) => h('button', { type: 'button', class: 'row past-repeat', onclick: productOpener(p.pid), disabled: productOpener(p.pid) ? null : true },
      h('div', { class: 'row-main grow' }, h('div', { class: 'row-title' }, p.title), h('div', { class: 'muted' }, `הוזמנו ${S.quantity(p.ordered)}, הגיעו ${S.quantity(p.came)}`)),
      h('span', { class: 'past-short' }, `חסר ב-${p.times} הזמנות`)))) : null,
    found];
}

/** One order of the past, only to read. */
function pastOrderView(s, id) {
  const x = pastOrdersOf(s), d = x.list?.find((o) => o.id === id);
  const back = h('a', { class: 'past-back', href: `#/supplier/${s.groupId}`, onclick: () => { supplierTab.tab = 2; } }, `→ כל ההזמנות מ${s.title}`);
  const head = (sub) => h('div', { class: 'title sticky-title' }, back, h('h1', {}, s.title), sub ? h('p', { class: 'muted' }, sub) : null);
  if (!d) return page('products', null, null, head(), x.list ? card(null, h('p', { class: 'muted' }, 'ההזמנה לא נמצאה.')) : pastOrdersState(x));
  const settled = d.rows.filter((r) => ['again', 'cancelled', 'nostock'].includes(r.settled) && missingOf(d, r));
  const on = (r) => { const at = x.raw.reports.find((y) => y.id === r.key)?.settledAt; return at ? ` ב-${dayText(dayOf(at))}` : ''; };
  const missing = d.rows.filter((r) => missingOf(d, r)).length, o = outcomeOf(d);
  return page('products', null, null, head([`${howOpened(d) ? `${howOpened(d)},` : 'הוזמן'} ${displayDate(d.day)}`, d.came ? `הגיע ${cameDay(d)}` : null].filter(Boolean).join(' · ')),
    h('div', { class: 'past-say' }, outcomePill(d), o.kind === 'short' ? (missing === 1 ? 'במוצר אחד' : `ב-${missing} מוצרים`) : null),
    deliveryTable(d, true),
    settled.length ? card('מה קרה עם מה שחסר', settled.map((r) => h('div', { class: 'row' }, h('div', { class: 'row-main grow' }, h('div', { class: 'row-title' }, `${r.title} × ${S.quantity(missingOf(d, r))}`),
      h('div', { class: 'muted' }, r.settled === 'nostock' ? NO_STOCK : r.settled === 'again' ? `הוזמן שוב${on(r)}` : `ויתרת${on(r)}`))))) : null,
    d.invoices.filter((v) => v.documentId > 0).length ? card('חשבוניות', d.invoices.filter((v) => v.documentId > 0).map((v) => h('a', { class: 'row', href: `#/doc/${v.documentId}` },
      h('div', { class: 'row-main grow' }, h('div', { class: 'row-title' }, `חשבונית ${v.number ?? ''}`), h('div', { class: 'muted' }, displayDate(v.date)))))) : null,
    d.pages.length ? h('div', { class: 'rcv-pages' }, h('h3', {}, 'צילום הדף של הספק'), d.pages.map((f) => pageThumb(d, f))) : null);
}

// --- new products waiting for approval (NewProductsScreen; owner, 2026-12-18) ----------------
// Each is approved as a new product (its name edited first if wanted), joined to a product the
// supplier already has, or ignored. The decision is left in Drive; the phone applies it.
const newProducts = { from: null, group: null, drafts: new Map(), picked: new Map(), search: new Map(), packs: new Map() };
const waitingSuppliers = () => state.data.catalog().filter((s) => s.pending?.length);
/** The request's id for a waiting product (the key may be long and in Hebrew: a short hash). */
function productCommandId(groupId, key) {
  let x = 0;
  for (let i = 0; i < key.length; i++) x = (Math.imul(31, x) + key.charCodeAt(i)) | 0;
  return `product-${groupId}-${(x >>> 0).toString(36)}-${key.length}`;
}

// --- new products the employees sent (owner, 2027-01-01), apart from those of the invoices -------
// Each with all the employee wrote of it, corrected here before it is approved. Decided on the stock
// server at once (cloud/stock/proposals.js), with no need for the phone; the employee is told.
const sent = { drafts: new Map(), search: new Map(), busy: null };
/** Those waiting, the newest first. */
const sentProducts = () => stock.list?.raw?.proposals ?? [];
const SENT_ERRORS = {
  'no name': 'צריך לכתוב את שם המוצר.', 'no category': 'צריך לבחור קטגוריה.', 'no supplier': 'צריך לבחור ספק.', 'bad price': 'המחיר לא תקין.', 'bad barcode': 'הברקוד לא תקין.',
  'code taken': 'הברקוד כבר שמור על מוצר אחר. מחק אותו כאן, או בחר את המוצר הקיים.', 'product exists': 'כבר יש לספק הזה מוצר בשם הזה. בחר אותו כמוצר הקיים, או שנה את השם.',
  'unknown product': 'המוצר כבר לא ברשימה.', 'proposal settled': 'המוצר הזה כבר טופל. הרשימה מתרעננת.', 'unknown proposal': 'המוצר הזה כבר לא ממתין.',
};
async function sentDo(r, op, body) {
  if (sent.busy) return;
  sent.busy = r.id; render();
  try {
    const { proposals } = await ordCall(op, { id: r.id, ...body });
    if (stock.list) stock.list.raw.proposals = proposals;
    sent.drafts.delete(r.id); sent.search.delete(r.id);
    if (ord.started) ordLoad(true);
  } catch (e) { alert(SENT_ERRORS[e.message] ?? e.message); }
  sent.busy = null;
  // The list has the new product now.
  stock.tried = false; loadStock();
  render();
}

function sentProductCard(r) {
  const raw = stock.list.raw, OTHER = '+';
  const d = sent.drafts.get(r.id) ?? { name: r.name, price: r.price ?? '', code: r.code, sid: r.sid || (r.supplier ? OTHER : ''), supplier: r.supplier, cat: r.cat, sub: r.sub, spec: r.spec, attrs: { ...r.attrs } };
  sent.drafts.set(r.id, d);
  const off = !!sent.busy || null;
  const opt = (v, t) => h('option', { value: v }, t);
  const row = (label, ...field) => h('label', { class: 'form-row' }, h('span', { class: 'muted small' }, label), field);
  const keep = (k, el, after) => { el.value = d[k]; el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => { d[k] = el.value; after?.(); sync(); }); return el; };
  const supName = keep('supplier', h('input', { class: 'search', placeholder: 'שם הספק החדש', maxlength: 60, 'aria-label': 'שם הספק החדש' }));
  const name = keep('name', h('input', { class: 'search', maxlength: 80 }));
  const price = keep('price', h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', placeholder: 'לא חובה' }));
  const codeIn = keep('code', h('input', { class: 'search', inputmode: 'numeric', dir: 'ltr', placeholder: 'לא חובה' }));
  const sup = keep('sid', h('select', { class: 'search' }, opt('', 'בחר ספק'), [...raw.suppliers].sort((a, b) => a.title.localeCompare(b.title, 'he')).map((x) => opt(x.id, x.title)), opt(OTHER, 'ספק חדש…')), () => { supName.hidden = d.sid !== OTHER; });
  supName.hidden = d.sid !== OTHER;
  const spec = keep('spec', h('textarea', { class: 'search', rows: Math.min(8, Math.max(2, d.spec.split('\n').length)), maxlength: 600, placeholder: 'לא חובה' }));
  // The sub-categories and the attributes of the category.
  const more = h('div', { class: 'sp-more' });
  const drawMore = () => {
    const subs = (raw.categories ?? []).find((c) => c.name === d.cat)?.subs ?? [];
    const kinds = attrKinds().filter((t) => t.cats?.includes(d.cat) || (d.sub && t.cats?.includes(`${d.cat} › ${d.sub}`)) || d.attrs[t.name]);
    const sub = h('select', { class: 'search', onchange: (e) => { d.sub = e.target.value; drawMore(); } }, opt('', 'בלי'), subs.map((x) => opt(x, x)));
    sub.value = d.sub;
    more.replaceChildren(...[subs.length ? row('תת-קטגוריה', sub) : null, ...kinds.map((t) => {
      const el = h('select', { class: 'search', onchange: (e) => { if (e.target.value) d.attrs[t.name] = e.target.value; else delete d.attrs[t.name]; } }, opt('', 'בלי'), t.values.map((v) => opt(v, v)));
      el.value = d.attrs[t.name] ?? '';
      return row(t.name, el);
    })].filter(Boolean));
  };
  const cat = keep('cat', h('select', { class: 'search' }, opt('', 'בחר קטגוריה'), (raw.categories ?? []).map((c) => opt(c.name, c.name))), () => { d.sub = ''; drawMore(); });
  const ok = h('button', { class: 'primary', type: 'button', onclick: () => sentDo(r, 'proposalOk', { name: d.name.trim(), price: priceTyped(d.price), code: d.code.trim(), sid: d.sid === OTHER ? '' : d.sid, supplier: d.sid === OTHER ? d.supplier.trim() : '', cat: d.cat, sub: d.sub, spec: d.spec.trim(), attrs: d.attrs }) }, 'אשר והוסף לרשימה');
  const lack = h('div', { class: 'muted small' });
  const sync = () => {
    const miss = [d.name.trim().length < 2 ? 'שם' : null, !d.sid || (d.sid === OTHER && !d.supplier.trim()) ? 'ספק' : null, !d.cat ? 'קטגוריה' : null, Number.isNaN(priceTyped(d.price)) ? 'מחיר תקין' : null].filter(Boolean);
    ok.disabled = !!off || miss.length > 0;
    lack.textContent = miss.length ? `כדי לאשר חסר: ${miss.join(', ')}` : '';
    lack.hidden = !miss.length;
  };
  // One of the list after all: those the employee was shown, or any other.
  const same = (p) => h('button', { class: 'np-candidate', type: 'button', disabled: off, onclick: () => {
    if (confirm(`לצרף את "${r.name}" למוצר "${stockShown(p)}"? המוצר הקיים יקבל את הברקוד, ואת התמונה, המחיר והמפרט אם אין לו. מוצר חדש לא ייווצר.`)) sentDo(r, 'proposalSame', { pid: p.id });
  } }, p.image ? h('img', { class: 'np-thumb', src: p.image, alt: '', loading: 'lazy' }) : null,
  h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, stockShown(p)), h('span', { class: 'muted small' }, [raw.suppliers.find((x) => x.id === p.sid)?.title, p.price > 0 ? money(p.price) : null].filter(Boolean).join(' · '))));
  const near = r.near.map((id) => stock.list.product(id)).filter((p, i, a) => p && !p.hidden && a.indexOf(p) === i);
  const results = h('div', { class: 'sp-near' });
  const find = (q) => {
    sent.search.set(r.id, q); q = q.trim();
    const hit = q.length < 2 ? [] : raw.products.filter((p) => !p.hidden && !p.sameAs && matches({ name: p.name, sku: [p.sku, ...(p.codes ?? [])].join(' ') }, q, stockShown(p))).slice(0, 6);
    results.replaceChildren(...(q.length >= 2 && !hit.length ? [h('div', { class: 'muted small' }, 'לא נמצא מוצר כזה.')] : hit.map(same)));
  };
  const q0 = sent.search.get(r.id);
  const searchIn = h('input', { type: 'search', class: 'search', placeholder: 'שם או ברקוד של המוצר הקיים', value: q0 ?? '', oninput: (e) => find(e.target.value) });
  if (q0) find(q0);
  const no = () => {
    const why = h('input', { class: 'search', maxlength: 200, placeholder: 'לא חובה, למשל: לא מוכרים כאלה' });
    ordDialog('לא לאשר את המוצר?', h('div', { class: 'mn-form' }, h('p', {}, `"${r.name}" לא ייכנס לרשימה, ותישלח על זה הודעה אל ${r.by}.`), row('סיבה', why)),
      [dlgButton('ביטול'), dlgButton('לא לאשר', () => sentDo(r, 'proposalNo', { reason: why.value.trim() }), 'button primary')]);
    why.focus();
  };
  drawMore(); sync();
  return h('section', { class: 'card new-product sent-product' + (sent.busy === r.id ? ' busy' : '') },
    h('div', { class: 'sp-by' }, pill(r.by, 'info'), h('span', { class: 'muted small' }, [whenText(r.at), r.editedAt ? 'תוקן על ידי העובד' : null].filter(Boolean).join(' · '))),
    r.photos.length ? [photoStrip(r.photos), r.photos.length > 1 ? h('div', { class: 'muted small' }, 'התמונה הראשונה תהיה תמונת המוצר.') : null] : h('div', { class: 'muted small' }, 'נשלח בלי תמונה.'),
    r.note ? h('div', { class: 'sp-note' }, h('b', {}, 'הערה מהעובד: '), r.note) : null,
    near.length ? h('div', { class: 'sp-near warn' }, h('div', { class: 'field-label' }, 'העובד ראה שיש מוצרים דומים, ובחר להוסיף בכל זאת:'), near.map(same), h('div', { class: 'muted small' }, 'אם זה אחד מהם, הקש עליו.')) : null,
    h('div', { class: 'sp-form' }, row('שם המוצר', name), row('מחיר לצרכן (₪)', price), row('ברקוד', codeIn), row('ספק', sup, supName), row('קטגוריה', cat), more),
    row('מפרט', spec),
    h('details', { open: q0 ? true : null }, h('summary', {}, 'המוצר כבר קיים ברשימה? חיפוש ובחירה'), h('div', { class: 'sp-near' }, searchIn, results)),
    lack,
    h('div', { class: 'actions np-actions' }, ok, h('button', { class: 'button tonal', type: 'button', disabled: off, onclick: no }, 'לא לאשר')));
}

/** The two places new products come from, each apart with how many wait. */
function newProductsFrom(from, invoices, employees) {
  const tab = (key, label, n) => h('button', { class: 'seg' + (from === key ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': from === key ? 'true' : 'false',
    onclick: () => { newProducts.from = key; render(); } }, label, ' ', h('span', { class: 'count-badge' }, String(n)));
  return h('nav', { class: 'segmented np-from', role: 'tablist' }, tab('invoices', 'מחשבוניות', invoices), tab('employees', 'מהעובדים', employees));
}

/** The card at the top of a supplier's page when new products of it wait. */
function newProductsCard(groupId) {
  const n = waitingSuppliers().find((s) => s.groupId === groupId)?.pending.length ?? 0;
  return n ? h('a', { class: 'card new-products-link', href: `#/new-products?g=${groupId}` }, h('div', { class: 'row-main' },
    h('div', { class: 'row-title' }, n === 1 ? 'מוצר חדש אחד מחשבונית ממתין לאישור' : `${n} מוצרים חדשים מחשבוניות ממתינים לאישור`),
    h('div', { class: 'muted' }, 'מוצרים שהופיעו לראשונה בחשבונית. עד שתאשר אותם הם לא בהזמנות ולא ברשימת המוצרים.')), h('span', { class: 'chev' }, '‹')) : null;
}

function newProductsView(groupId) {
  loadStock();
  const waiting = waitingSuppliers();
  if (groupId) newProducts.group = groupId;
  const current = waiting.find((s) => s.groupId === newProducts.group) ?? waiting[0];
  const own = sentProducts(), fromInvoices = waiting.reduce((n, s) => n + s.pending.length, 0);
  // Until one is picked: where something waits.
  const from = newProducts.from ?? (!fromInvoices && own.length ? 'employees' : 'invoices');
  const sources = newProductsFrom(from, fromInvoices, own.length);
  if (from === 'employees') {
    return page('products', 'מוצרים', null, productTabs(1), sources,
      stock.error && !own.length ? card(null, h('p', { class: 'muted' }, stock.error)) : null,
      own.length ? h('p', { class: 'note' }, 'מוצרים שהעובדים כתבו ידנית. אפשר לתקן כל פרט לפני האישור. ההחלטה נשמרת מיד, והעובד מקבל הודעה.')
        : card(null, h('p', { class: 'muted' }, 'אין מוצרים מהעובדים שממתינים לאישור.')),
      own.map(sentProductCard));
  }
  const chips = waiting.length > 1 ? h('nav', { class: 'text-tabs', role: 'tablist' }, waiting.map((s) => h('button', {
    class: 'text-tab' + (s === current ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': s === current ? 'true' : 'false',
    onclick: () => { newProducts.group = s.groupId; render(); },
  }, s.title, ' ', h('span', { class: 'count-badge' }, String(s.pending.length))))) : null;
  if (!current) return page('products', 'מוצרים', null, productTabs(1), sources, card(null, h('p', { class: 'muted' }, 'אין מוצרים חדשים מחשבוניות שממתינים לאישור.')));
  const signedIn = !!state.token;
  return page('products', 'מוצרים', null, productTabs(1), sources, chips ?? h('div', { class: 'list-title' }, current.title),
    signedIn ? null : card(null, h('p', { class: 'muted' }, signInExpired() ? EXPIRED : 'כדי לאשר מכאן צריך להתחבר עם Google (כפתור "רענן" למעלה).')),
    h('p', { class: 'note' }, 'ההחלטות כאן מבוצעות כשהאפליקציה בטלפון תיפתח. אחרי זה המוצר עובר לרשימת המוצרים של הספק ולהזמנות.'),
    newProductsTogether(current, signedIn),
    current.pending.map((p) => pendingProductCard(current, p, signedIn)));
}

/**
 * All of a supplier's new products at once (owner, 2026-12-28): ignored after a question, and taken
 * back together until the phone does it. Each is a request of its own, as one ignored by itself;
 * those already decided here stay as decided.
 */
function newProductsTogether(s, signedIn) {
  const idOf = (p) => productCommandId(s.groupId, p.key);
  const open = s.pending.filter((p) => !state.commands.has(idOf(p)));
  const ignored = s.pending.filter((p) => state.commands.get(idOf(p))?.action === 'product_ignore');
  const busy = newProducts.busy;
  if (!busy && open.length < 2 && ignored.length < 2) return null;
  const run = async (doing, list, one) => {
    newProducts.busy = { group: s.groupId, doing, done: 0, of: list.length };
    render();
    let failed = null, next = 0;
    // A few at a time: one by one, a supplier's fifty take a minute.
    const worker = async () => {
      while (next < list.length && !failed) {
        try { await one(list[next++]); newProducts.busy.done++; render(); } catch (e) { failed = e; }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    const { done, of } = newProducts.busy;
    newProducts.busy = null;
    render();
    if (failed) alert(`נשמרו ${done} מתוך ${of}: ${failed.message}`);
  };
  const ignoreAll = async () => {
    if (!confirm(`להתעלם מכל ${open.length} המוצרים החדשים של ${s.title}? הם לא יופיעו במוצרים של הספק, בהזמנות ובאתר. החשבוניות והרכישות עדיין נספרות. מוצרים חדשים שיגיעו מהספק בהמשך ימתינו לאישור כרגיל.`)) return;
    let target;
    try { target = await commandsFolder(); } catch (e) { alert(`לא הצלחתי לשמור את ההחלטה: ${e.message}`); return; }
    await run('מסמן להתעלמות', open, (p) => postCommand(target, idOf(p), 'product_ignore', undefined, s.groupId, { key: p.key }));
  };
  const undoAll = () => run('מחזיר', ignored, (p) => dropCommand(idOf(p)));
  const mine = busy?.group === s.groupId;
  const off = !signedIn || !!busy || null;
  return h('div', { class: 'np-together' },
    h('span', { class: 'muted grow' }, mine ? `${busy.doing} ${busy.done} מתוך ${busy.of}…`
      : [open.length ? `${open.length} מוצרים חדשים של ${s.title}` : null, ignored.length ? `${ignored.length} סומנו להתעלמות` : null].filter(Boolean).join(' · ')),
    ignored.length > 1 ? h('button', { class: 'button tonal', type: 'button', disabled: off, onclick: undoAll }, 'בטל את ההתעלמות') : null,
    open.length > 1 ? h('button', { class: 'button tonal', type: 'button', disabled: off, onclick: ignoreAll }, 'התעלם מכולם') : null);
}

// --- a product bought in packs (owner, 2027-01-01) --------------------------------------------
// Any product can be defined a pack of N, as the invoices do not always say so: what the pack and a
// unit of it cost is then shown, and its price to the customer is a unit's. As PackChoice on the phone.
const packCommandId = (groupId, key) => productCommandId(groupId, key).replace('product-', 'pack-');
/** A product's pack as defined, {units, byUnit, whole}: here, still waiting for the phone, or already there. */
function packOf(groupId, p) {
  const sent = state.commands.get(packCommandId(groupId, p.key));
  const rule = sent?.pack != null ? packRule({ units: sent.pack, byUnit: sent.byUnit, whole: sent.whole }) : null;
  if (rule?.units > 1) return rule;
  // One whose name gives a count is a pack, sold whole when not opened.
  const units = p.packUnits > 1 ? p.packUnits : p.packNamed ?? 1;
  return units < 2 || (rule && !p.packNamed) ? packRule(1) : { units, byUnit: !rule && !!p.packRule?.byUnit, whole: !!rule || p.packNow === 1 };
}
const samePack = (a, b) => a.units === b.units && a.byUnit === b.byUnit && a.whole === b.whole;
/** Sold by the unit, a pack opened: its price to the customer is a unit's. */
const soldByUnit = (rule) => rule.units > 1 && !rule.whole;
/** As the phone is asked for it. */
const packAsked = (rule) => ({ pack: rule.units, ...(rule.byUnit ? { byUnit: true } : {}), ...(rule.whole ? { whole: true } : {}) });
/** What is typed of a pack, until it is saved. */
const packDraft = (rule) => ({ on: rule.units > 1, count: rule.units > 1 ? String(rule.units) : '', byUnit: rule.byUnit, whole: rule.whole, price: '' });
/** The pack typed; units 1: not a pack; null: a pack whose count is missing. */
function packTyped(d) {
  if (!d.on) return packRule(1);
  const n = /^\d+$/.test(d.count.trim()) ? +d.count : NaN;
  return n >= 2 && n <= 1000 ? { units: n, byUnit: d.byUnit, whole: d.whole } : null;
}

/** What the latest pack and a unit of it cost, side by side; null when it is no pack or has no price. */
function packCosts(p, rule) {
  const c = rule?.units > 1 ? costsAs(p, rule) : null;
  if (c?.unit == null) return null;
  const one = (label, v) => h('div', {}, h('div', { class: 'hero-label' }, label), h('div', { class: 'big' }, money(shown(v, p.lastDate))));
  return h('div', { class: 'unit-price' }, h('div', { class: 'pack-costs' }, one(`עלות לאריזה (${rule.units} יח׳)`, c.pack), one('עלות ליחידה', c.unit)),
    h('div', { class: 'pack-from' }, `מהקנייה האחרונה, ${state.vat ? 'כולל' : 'לפני'} מע״מ `, changePill(p.lastChangePercent)),
    rule.whole ? h('span', { class: 'pill neutral' }, 'נמכר כאריזה') : null);
}

/** What the product [sp] of the shared list cost at its latest purchase, in one line: a pack and a unit of it, or a unit; null when it has no price. */
function costLine(sp) {
  const x = sp && invoicedAs(sp);
  if (x?.p.lastPrice == null) return null;
  const rule = packOf(x.s.groupId, x.p), sum = (v) => money(shown(v, x.p.lastDate));
  // Guessed a pack sold whole, its price may be a unit's: no more is said than the price.
  if (rule.units < 2 || (x.p.packUnits < 2 && !state.commands.has(packCommandId(x.s.groupId, x.p.key)))) return `${sum(x.p.lastPrice)} ליח׳`;
  const c = costsAs(x.p, rule);
  return `אריזה (${rule.units} יח׳): ${sum(c.pack)} · יחידה: ${sum(c.unit)}`;
}

/** The packs whose supplier counts their units on its invoices, by the product's id in the shared list: units in each. Kept in this browser, as the orders open before the backup is read. */
function packBoxes() {
  if (!state.data) { try { return new Map(JSON.parse(localGet(BOXES_CACHE) ?? '[]')); } catch { return new Map(); } }
  const out = new Map();
  for (const s of state.data.catalog()) for (const p of [...s.products, ...(s.pending ?? [])]) {
    const rule = packOf(s.groupId, p);
    if (rule.byUnit) for (const k of [p.key, ...(p.formerKeys ?? [])]) out.set(stockId(s.groupId, k), rule.units);
  }
  localSet(BOXES_CACHE, JSON.stringify([...out]));
  return out;
}
const BOXES_CACHE = 'packBoxes';

/**
 * Choosing how [p] comes, into the draft [d]: a pack or not and of how many, what this supplier's
 * invoices count (the same box is written once as 1 and once as 25), and whether it is sold opened or
 * whole. The costs follow as it is typed. [withPrice]: a unit's price too.
 */
function packFields(p, d, withPrice, onChange) {
  const box = h('div', { class: 'stack tight' }), costs = h('div', {});
  const named = p.packNamed != null;
  const note = h('div', { class: 'muted small' });
  const count = h('input', { class: 'search np-pack-count', type: 'number', min: '2', max: '1000', value: d.count, 'aria-label': 'יחידות באריזה',
    oninput: (e) => { d.count = e.target.value; follow(); } });
  const price = h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', placeholder: '₪', value: d.price, 'aria-label': 'מחיר לצרכן ליחידה', oninput: (e) => { d.price = e.target.value; } });
  const follow = () => {
    const rule = packTyped(d);
    costs.replaceChildren(...[packCosts(p, rule)].filter(Boolean));
    note.textContent = rule?.byUnit ? `בהזמנה לספק הזה, אריזה אחת נשלחת כ־${rule.units} יחידות.` : '';
    note.hidden = !rule?.byUnit;
    onChange?.();
  };
  const pick = (key, title, labels) => [h('div', { class: 'field-label' }, title),
    h('div', { class: 'toolbar np-pack' }, [false, true].map((v, i) => h('button', { class: 'button' + (d[key] === v ? ' primary' : ' tonal'), type: 'button', 'aria-pressed': d[key] === v ? 'true' : 'false',
      onclick: () => { d[key] = v; draw(); if (key === 'on' && v) count.focus(); } }, labels[i])), key === 'on' && d.on ? [count, h('span', { class: 'muted small' }, 'יחידות באריזה')] : null)];
  const draw = () => {
    box.replaceChildren(...[
      named ? h('div', { class: 'toolbar np-pack' }, h('span', { class: 'field-label' }, 'יחידות באריזה'), count) : pick('on', 'איך זה מגיע מהספק', ['יחידה בודדת', 'אריזה']),
      d.on ? [pick('byUnit', 'החשבונית של הספק מתמחרת', ['לפי אריזה', 'לפי יחידה']), note, pick('whole', 'איך נמכר', ['מפורק ליחידות', 'אריזה שלמה'])] : null,
      costs, withPrice && d.on && !d.whole ? [h('label', { class: 'field-label' }, 'מחיר לצרכן ליחידה (כולל מע״מ)'), price] : null].flat(3).filter(Boolean));
    follow();
  };
  draw();
  return box;
}

function pendingProductCard(s, p, signedIn) {
  const id = productCommandId(s.groupId, p.key);
  const sent = state.commands.get(id);
  const name = newProducts.drafts.get(id) ?? sent?.nick ?? p.name;
  const send = (action, extra) => sendCommand(id, action, undefined, s.groupId, { key: p.key, ...extra })
    .catch((e) => alert(`לא הצלחתי לשמור את ההחלטה: ${e.message}`));
  const box = h('section', { class: 'card new-product' });
  const add = (...xs) => box.append(...xs.flat(Infinity).filter((x) => x != null && x !== false));
  // The supplier's products added by hand (owner, 2027-01-01): offered and found as those of the invoices.
  // One already chosen for another new product is not offered again.
  const list = shopState();
  const placed = new Set([...state.commands.values()].map((c) => c.inPlaceOf).filter(Boolean));
  const own = list ? handMade(list, s.groupId).filter((o) => !placed.has(o.id)) : [];
  // Decided already: what was decided, until the phone does it; it can be taken back.
  if (sent) {
    const target = sent.target ? s.products.find((x) => x.key === sent.target) : null;
    const hand = sent.inPlaceOf ? list?.product(sent.inPlaceOf) : null;
    add(h('div', { class: 'row-title' }, sent.action === 'product_approve' && sent.nick ? sent.nick : p.name),
      sent.action === 'product_approve' && sent.nick ? h('div', { class: 'muted small' }, `בחשבונית: ${p.name}`) : null,
      target ? h('div', { class: 'muted small' }, `צורף אל: ${nameOf(s.groupId, target)}`) : null,
      hand ? h('div', { class: 'muted small' }, `צורף אל: ${S.shown(hand)}`) : null,
      h('div', { class: 'toolbar' }, commandPill(id), signedIn ? h('button', { class: 'text', type: 'button', onclick: () => cancelCommand(id) }, 'בטל') : null));
    return box;
  }
  if (!newProducts.packs.has(id)) newProducts.packs.set(id, packDraft(packOf(s.groupId, p)));
  const draft = newProducts.packs.get(id), packWas = packOf(s.groupId, p);
  const packSent = () => { const rule = packTyped(draft); return rule && !samePack(rule, packWas) ? packAsked(rule) : {}; };
  // Its name, edited before it is approved: kept as the short name the orders and this page show.
  const nameInput = h('input', { class: 'search', type: 'text', value: name, 'aria-label': 'שם המוצר',
    oninput: (e) => { newProducts.drafts.set(id, e.target.value); invoiceName.hidden = e.target.value.trim() === p.name.trim() || !e.target.value.trim(); } });
  // Of a pack, its cost and a unit's are shown apart, as typed.
  const factLine = h('div', { class: 'muted small' });
  const packsBought = p.purchases.reduce((t, x) => t + (packsOf(x) ?? 0), 0);
  // As the invoice counts them: its packs, or its units by the pack typed.
  const asBilled = packWas.byUnit ? packsBought * packWas.units : packsBought;
  const packsNow = () => { const rule = packTyped(draft); return rule?.byUnit ? asBilled / rule.units : asBilled; };
  const showPrice = () => { factLine.textContent = [p.lastDate ? displayDate(p.lastDate) : null, `סה״כ ${qty(Math.round(packsNow() * 100) / 100)} ${draft.on ? 'אריזות' : 'יח׳'}`,
    !draft.on && p.lastPrice != null ? `${money(shown(costsAs(p, 1).unit, p.lastDate))} ליחידה` : null].filter(Boolean).join(' · '); };
  const invoiceName = h('div', { class: 'muted small' }, `בחשבונית: ${p.name}`);
  invoiceName.hidden = name.trim() === p.name.trim() || !name.trim();
  add(h('label', { class: 'field-label' }, 'שם המוצר (אפשר לשנות לפני האישור)'), nameInput, invoiceName, factLine);
  const picked = newProducts.picked.get(id);
  const thumb = (o) => { const img = stockOf(s.groupId, o)?.image; return img ? h('img', { class: 'np-thumb', src: img, alt: '', loading: 'lazy' }) : h('span', { class: 'np-thumb' }); };
  const line = (o) => [o.lastDate ? displayDate(o.lastDate) : null, o.lastPrice != null ? money(shown(o.lastPrice, o.lastDate)) : null].filter(Boolean).join(' · ');
  const candidate = (o) => h('button', { class: 'np-candidate', type: 'button', onclick: () => { newProducts.picked.set(id, o.key); render(); } },
    thumb(o), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, nameOf(s.groupId, o)), h('span', { class: 'muted small' }, line(o))));
  const target = picked ? s.products.find((x) => x.key === picked) : null;
  if (target) {
    add(h('div', { class: 'np-picked' }, thumb(target),
      h('a', { class: 'row-main', href: `#/product/${s.groupId}/${encodeURIComponent(target.key)}` }, h('span', { class: 'row-title' }, nameOf(s.groupId, target)), h('span', { class: 'muted small' }, line(target))),
      h('button', { class: 'text', type: 'button', 'aria-label': 'בטל את הבחירה', onclick: () => { newProducts.picked.delete(id); render(); } }, '✕')),
    h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', disabled: !signedIn || null, onclick: () => send('product_merge', { target: target.key }) }, 'צרף למוצר הזה')));
    return box;
  }
  const ownLine = (o) => ['נוסף ידנית, עוד לא בחשבונית', o.price != null ? `${money(o.price)} לצרכן` : null].filter(Boolean).join(' · ');
  const ownThumb = (o) => (o.image ? h('img', { class: 'np-thumb', src: o.image, alt: '', loading: 'lazy' }) : h('span', { class: 'np-thumb' }));
  const ownCandidate = (o) => h('button', { class: 'np-candidate', type: 'button', onclick: () => { newProducts.picked.set(id, o.id); render(); } },
    ownThumb(o), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, S.shown(o)), h('span', { class: 'muted small' }, ownLine(o))));
  const hand = picked ? own.find((o) => o.id === picked) : null;
  if (hand) {
    add(h('div', { class: 'np-picked' }, ownThumb(hand),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, S.shown(hand)), h('span', { class: 'muted small' }, ownLine(hand))),
      h('button', { class: 'text', type: 'button', 'aria-label': 'בטל את הבחירה', onclick: () => { newProducts.picked.delete(id); render(); } }, '✕')),
    // Approved, and the phone puts it in the place of the one added by hand.
    h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', disabled: !signedIn || null, onclick: () => send('product_approve', { nick: '', inPlaceOf: hand.id, ...packSent() }) }, 'צרף למוצר הזה')));
    return box;
  }
  const similar = similarProducts(p, s.products, (o) => nameOf(s.groupId, o)), mayBe = list ? similarByHand(list, p.name, own, 3, p.sku) : [];
  if (similar.length || mayBe.length) add(h('div', { class: 'field-label' }, 'אולי זה אחד מהמוצרים הקיימים:'), mayBe.map(ownCandidate), similar.map(candidate));
  if (s.products.length || own.length) {
    const results = h('div', {});
    const q0 = newProducts.search.get(id);
    const find = (q) => {
      newProducts.search.set(id, q);
      q = q.trim();
      const found = q ? s.products.filter((o) => matches(o, q, nameOf(s.groupId, o))).sort((a, b) => (b.lastDate ?? '').localeCompare(a.lastDate ?? '')).slice(0, 6) : [];
      const foundOwn = q ? own.filter((o) => foundByHand(list, o, q)).slice(0, 6) : [];
      results.replaceChildren(...(q && !found.length && !foundOwn.length ? [h('div', { class: 'muted small' }, 'לא נמצא מוצר כזה אצל הספק.')] : [...foundOwn.map(ownCandidate), ...found.map(candidate)]));
    };
    if (q0 == null) add(h('button', { class: 'text', type: 'button', onclick: () => { newProducts.search.set(id, ''); render(); } }, '🔍 חפש מוצר אחר של הספק'));
    else {
      const input = h('input', { type: 'search', class: 'search', placeholder: 'שם המוצר הקיים', value: q0, oninput: (e) => find(e.target.value) });
      add(input, results);
      find(q0);
    }
  }
  // A pack or not, of how many, and a unit's price (owner, 2027-01-01): sent with the approval, as on the phone.
  add(packFields(p, draft, true, showPrice));
  add(h('div', { class: 'actions np-actions' },
    h('button', { class: 'primary', type: 'button', disabled: !signedIn || null, onclick: () => {
      const n = (newProducts.drafts.get(id) ?? p.name).trim();
      const pack = packTyped(draft), price = pack && soldByUnit(pack) ? priceTyped(draft.price) : null;
      if (pack == null) { alert('חסר כמה יחידות יש באריזה (2 עד 1000).'); return; }
      if (Number.isNaN(price)) { alert('המחיר לצרכן לא תקין.'); return; }
      send('product_approve', { nick: n && n !== p.name.trim() ? n : '', ...packSent(), ...(price ? { price } : {}) });
    } }, 'אשר כמוצר חדש'),
    h('button', { class: 'button tonal', type: 'button', disabled: !signedIn || null, onclick: () => {
      if (confirm(`להתעלם מ"${p.name}"? הוא לא יופיע במוצרים של הספק, בהזמנות ובאתר. הרכישות שלו עדיין נספרות.`)) send('product_ignore', {});
    } }, 'התעלם')));
  return box;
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
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, nameOf(s.groupId, c.product)),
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
  return card(`החשבוניות בזמן (${invoices.length})`, [...invoices].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')).map((inv) => [
    h('a', { class: 'row', href: `#/doc/${inv.documentId}` },
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, 'חשבונית ', ltr(inv.number ? '#' + inv.number : '—')),
        h('div', { class: 'muted' }, displayDate(inv.date) ?? '')),
      h('div', { class: 'amount' }, money(state.vat ? inv.total : inv.amountBeforeVat))),
    noteRows(inv.notes)]));
}

/**
 * An invoice's delivery notes under it, as on the phone (its number, date and total, which notes
 * print with VAT). Their files are on the phone, so here they don't open.
 */
function noteRows(notes) {
  return (notes ?? []).map((n) => h('div', { class: 'note-row' },
    h('span', { class: 'note-arrow' }, '↳'),
    h('div', { class: 'row-main' }, h('div', {}, 'תעודת משלוח ', ltr(n.number ?? '—')), h('div', { class: 'muted' }, displayDate(n.date) ?? '—')),
    h('div', { class: 'muted' }, money(n.total))));
}

// The product screen's tab: 0 its spec, 1 its purchases. As on the phone the spec is first and the
// default; with no shared list in this browser (nothing to show there) the purchases open first.
const productTab = { tab: null };

function productView(groupId, key) {
  loadStock();
  const s = state.data.catalog().find((x) => x.groupId === groupId);
  const whole = [...(s?.products ?? []), ...(s?.pending ?? [])].find((x) => x.key === key || x.formerKeys?.includes(key));
  if (!whole) return page('products', 'המוצר לא נמצא', null, null, vatSwitch());
  const tab = productTab.tab ?? (stock.list ? 0 : 1);
  // Its name as the orders show it, its supplier under it, then the two tabs, staying at the top.
  const sticky = h('div', { class: 'stack' }, h('div', { class: 'title sticky-title' }, h('h1', {}, nameOf(groupId, whole)), h('p', {}, s.title)),
    tabRow([[micon('list'), 'מפרט'], [micon('chart'), 'רכישות']], tab, (i) => { productTab.tab = i; render(); }));
  // The VAT switch is for the numbers: on the purchases tab only.
  if (tab === 0) return page('products', null, null, sticky, ...specTab(s, whole));
  return page('products', null, null, sticky, ...productData(s, whole), vatSwitch());
}

/** The page of a product that is on no invoice (added by hand), or of any when the invoices' copy is not here. */
function itemView(pid) {
  loadStock();
  const sp = stock.list?.product(pid);
  if (!sp) return page('products', stock.list ? 'המוצר לא נמצא' : null, null, null, stock.list ? null : card(null, h('p', { class: 'muted' }, stock.error ? `לא הצלחתי לטעון את רשימת המוצרים: ${stock.error}.` : 'רשימת המוצרים נטענת…')));
  const title = stock.list.suppliers.find((x) => x.id === sp.sid)?.title ?? '';
  return page('products', null, null, h('div', { class: 'title sticky-title' }, h('h1', {}, stockShown(sp)), h('p', {}, title)), ...specTab({ groupId: +sp.sid, title }, null, sp));
}

/** The address of [p]'s one page (a product of the shared list): among its supplier's, or its own. */
const pageOf = (p) => itemHref(itemsOf([p])[0]);

/** The sizes, colors or flavors of [p]'s line to click: a table as on the employees' page (owner, 2027-01-01), or buttons for one kind. */
let sizeSwitch = false;
function noPicture() {
  const box = h('div', { class: 'spec-picture steady no-picture' });
  box.innerHTML = '<svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4h11a2 2 0 0 1 2 2v11M17.5 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 .6-1.4M3 16l5-5 9 9M14 12.5l1.5-1.5 5.5 5.5M3 3l18 18"/></svg>';
  box.append(h('span', {}, 'אין תמונה למוצר'));
  return box;
}
function sizePicker(s, p, sizes) {
  const lines = sizeLines(s.attrTypes, sizes), table = sizeTable(s.attrTypes, lines);
  const button = (x, label, says = '') => { const r = openReport(s, x);
    return h('button', { type: 'button', class: ['chip', x.id === p.id ? 'on' : '', r ? r.level : ''].filter(Boolean).join(' '), 'aria-pressed': x.id === p.id ? 'true' : 'false', 'aria-label': says || null,
      // Another size takes this one's place, so "back" leads to the list, and the page stays where it is scrolled (owner, 2027-01-02).
      onclick: () => { if (x.id !== p.id) { sizeSwitch = true; location.replace(pageOf(x)); } } }, label ?? (r ? (r.level === 'out' ? 'נגמר' : 'מעט') : '✓'),
      label && r ? h('small', {}, r.level === 'out' ? 'נגמר' : 'לקראת סיום') : null); };
  if (table) return h('div', { class: 'prod-sizes' }, h('table', { class: 'prod-size-table' },
    h('tr', {}, h('th', {}), table.columns.map((c) => h('th', { scope: 'col' }, ltr(c)))),
    table.rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.title), r.cells.map((x) => h('td', {}, x ? button(x, null, stockShown(x)) : h('span', { class: 'muted', 'aria-label': 'אין' }, '—')))))));
  return h('div', { class: 'prod-sizes' }, lines.map((l) => h('div', { class: 'prod-size-line' }, l.title ? h('span', { class: 'muted small' }, l.title) : null,
    h('div', { class: 'chips' }, l.chips.map(({ p: x, label }) => button(x, label))))));
}

/**
 * The top of a product's page, as on the phone (ProductTop; owner, 2027-01-01): edit, its picture, the
 * other sizes and colors, its price and the whole line's, and adding it to the order.
 */
function productTop(sp, on = null) {
  const s = shopState(), p = s?.product(sp.id);
  if (!p) return null;
  const sizes = siblings(s, p), line = lineOf(s, p), code = ord.pendingCode;
  const prices = [...new Set(line.map((x) => x.price))];
  const report = openReport(s, p), way = s.onWay(p);
  return card(null, h('div', { class: 'stack tight' },
    // The product's edit mode (owner, 2026-12-18): its price to the customer is changed there.
    s.owner ? h('div', { class: 'spec-edit-row' }, h('button', { class: 'button primary', type: 'button', onclick: () => productEditDialog(sp, on ?? undefined) }, oicon('edit'), 'עריכה')) : null,
    // A click opens it larger (owner, 2027-01-01).
    sp.image ? h('button', { class: 'spec-zoom', type: 'button', 'aria-label': 'הגדלת התמונה', onclick: () => showProductPicture(sp.image, stockShown(sp)) },
      h('img', { class: sizes.length ? 'spec-picture steady' : 'spec-picture', src: sp.image, alt: stockShown(sp), loading: 'lazy' }))
      // A size or flavor with none: its place stays, at the same height (owner, 2027-01-02).
      : sizes.some((x) => x.image) ? noPicture() : null,
    cardMarks(p),
    sizes.length ? sizePicker(s, p, sizes) : null,
    consumerPrice(sp, soldByUnit(packOfStock(sp))),
    line.length > 1 ? h('div', { class: 'consumer-price' }, h('span', { class: 'cp-label' }, `מחיר לכל הקו · ${line.length} מוצרים`),
      h('span', {}, prices.length > 1 ? 'מחירים שונים' : prices[0] ? money(prices[0]) : 'אין עדיין'),
      s.owner ? h('button', { class: 'button outlined', type: 'button', onclick: () => linePriceDialog(line, S.seriesLabel(p.series)) }, 'קבע לכולם') : null) : null,
    code ? h('button', { class: 'button primary', type: 'button', onclick: async () => { ord.pendingCode = null; await ordChange('link', { pid: p.id, code }); } }, ['קשר את ברקוד ', ltr(code), ' למוצר הזה']) : null,
    // Ordered by its versions only, or hidden: nothing to order here. Ordered and on its way: not again (owner, 2026-12-28).
    p.hidden || p.byVariants ? null : report ? h('div', { class: 'ord-in-order' }, 'כבר בהזמנה הפתוחה')
      : way ? h('div', { class: 'ord-in-order' }, way.message)
      : h('button', { class: 'button primary ord-add', type: 'button', onclick: (e) => { e.currentTarget.disabled = true; ordChange('report', { pid: p.id, level: 'low', qty: p.lastQty }); } }, oicon('cart', 22), 'הוסף להזמנה'),
    ord.error ? h('p', { class: 'error small' }, ord.error) : null));
}

/**
 * A product's picture large, on a white card over the dimmed page, with its name. Dragging it up, a click
 * outside it, the X, Escape or "back" return to the page (owner, 2027-01-01).
 */
function showProductPicture(src, name) {
  const close = () => dlg.close();
  const img = h('img', { src, alt: name, draggable: 'false' });
  const dlg = h('dialog', { class: 'picture-large', 'aria-label': name, onclick: (e) => { if (e.target !== img) close(); } },
    img, h('p', {}, name), h('button', { class: 'close', type: 'button', 'aria-label': 'סגור' }, '✕'));
  let from = null, by = 0;
  img.addEventListener('pointerdown', (e) => { if (!e.isPrimary) return; from = e.clientY; by = 0; img.setPointerCapture(e.pointerId); img.style.transition = 'none'; });
  img.addEventListener('pointermove', (e) => { if (from == null || !e.isPrimary) return; by = e.clientY - from; img.style.transform = `translateY(${by < 0 ? by : by / 4}px)`; });
  // Let go too early, it slides back; a second finger (a pinch) takes the drag over.
  const drop = (e) => { if (from == null) return; from = null; if (e.type === 'pointerup' && by < -64) return close(); img.style.transition = ''; img.style.transform = ''; };
  for (const t of ['pointerup', 'pointercancel']) img.addEventListener(t, drop);
  dlg.addEventListener('close', () => { dlg.remove(); removeEventListener('hashchange', close); });
  addEventListener('hashchange', close);
  document.body.append(dlg);
  dlg.showModal();
}

/** One price to the customer for a whole line, set at once (cloud/stock/catalog.js linePrice). */
function linePriceDialog(products, label) {
  const same = new Set(products.map((p) => p.price)).size === 1 && products[0].price;
  const input = h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', placeholder: '₪', value: same ? String(same) : '' });
  const error = h('p', { class: 'error small' });
  const save = async () => {
    const v = priceTyped(input.value);
    if (!v) { error.textContent = 'מחיר לא תקין'; return; }
    try {
      await ordCall('priceAsk', { pids: products.map((p) => p.id), price: v, line: label });
      for (const p of products) { const raw = stock.list?.byId.get(p.id); if (raw) Object.assign(raw, { price: v, ask: null }); }
      dlg.close(); render(); ordLoad(true);
    } catch (e) { error.textContent = `לא נשמר: ${e.message || e}`; }
  };
  const dlg = ordDialog(`מחיר לכל הקו · ${label}`, h('div', { class: 'stack tight' },
    h('label', { class: 'field-label' }, `מחיר לצרכן (כולל מע״מ) ל-${products.length} מוצרים`), input, error),
  [dlgButton('ביטול'), h('button', { class: 'text', type: 'button', onclick: save }, 'קבע לכולם')]);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  input.focus();
}

/** The spec tab (ProductSpecCard, versions, suppliers, merged names), from the shared list; [whole]: as the invoices know it, if they do. */
function specTab(s, whole, sp = stockOf(s.groupId, whole)) {
  const merges = whole ? state.data.mergesInto(s.groupId, whole.key) : [];
  const mergesCard = merges.length ? card(`מוצרים שאוחדו לתוכו (${merges.length})`, merges.map((m) => h('div', { class: 'row' },
    h('div', { class: 'row-main' }, h('div', {}, m.name),
      h('div', { class: 'muted' }, m.mergedAt ? `אוחד ב-${new Date(m.mergedAt).toLocaleDateString('en-GB')}` : 'אוחד לפני שנשמרו תאריכים'))))) : null;
  if (!sp) {
    const why = stock.list ? 'המוצר עוד לא ברשימת ההזמנות. הוא יתווסף בעדכון הבא.'
      : stock.error ? `לא הצלחתי לטעון את רשימת ההזמנות: ${stock.error}.`
        : 'המפרט, התמונה והגרסאות נמצאים ברשימת ההזמנות. כדי לראות אותם כאן, התחבר עם Google.';
    return [card(null, h('p', { class: 'muted' }, why)), mergesCard];
  }
  const list = stock.list;
  const supplierTitle = (sid) => list.suppliers.find((x) => x.id === sid)?.title ?? s.title;
  // Its versions (flavor, color, size), added by hand on the phone: each a product of its own in the orders.
  const versions = stockRoot(sp) === sp.name.trim()
    ? list.raw.products.filter((x) => x.manual && x.sid === sp.sid && x.id !== sp.id && !x.hidden && x.name.startsWith(stockRoot(sp) + ' ('))
      .sort((a, b) => stockShown(a).toLowerCase().localeCompare(stockShown(b).toLowerCase()))
    : [];
  // Its suppliers: its own, those of the products linked into it, and the others named.
  const linked = list.raw.products.filter((x) => x.sameAs === sp.id);
  const sources = [{ sid: sp.sid, p: sp }, ...linked.map((x) => ({ sid: x.sid, p: x })), ...(sp.alsoFrom ?? []).map((sid) => ({ sid, p: null }))]
    .filter((x, i, all) => all.findIndex((y) => y.sid === x.sid) === i);
  const auto = [sp, ...linked].filter((x) => x.last).sort((a, b) => b.last.localeCompare(a.last))[0]?.sid ?? sp.sid, boxes = packBoxes();
  return [
    productTop(sp, whole ? { s, p: whole } : null),
    card(null, h('div', { class: 'stack tight' },
      // Its price per unit, the latest.
      whole && (whole.packUnits > 1 || state.commands.has(packCommandId(s.groupId, whole.key))) && packCosts(whole, packOf(s.groupId, whole)) ? packCosts(whole, packOf(s.groupId, whole))
        : whole?.lastPrice != null ? h('div', { class: 'unit-price' },
        h('div', { class: 'hero-label' }, state.vat ? 'מחיר אחרון ליחידה (כולל מע״מ)' : 'מחיר אחרון ליחידה (לפני מע״מ)'),
        h('div', { class: 'big' }, money(shown(whole.lastPrice, whole.lastDate)), ' ', changePill(whole.lastChangePercent)),
        // Sold as the pack it comes in (owner, 2026-12-18), as on the phone.
        whole.packAsked && whole.packNow === 1 ? h('span', { class: 'pill neutral' }, whole.packNamed ? `נמכר כאריזה (${whole.packNamed} יח׳)` : 'נמכר כאריזה') : null) : null,
      whole && state.commands.has(packCommandId(s.groupId, whole.key)) ? h('div', {}, commandPill(packCommandId(s.groupId, whole.key))) : null,
      skuRows(sources.map((x) => ({ sid: x.sid, product: x.p })), list.suppliers),
      h('p', { class: 'muted small' }, [sp.manual || String(sp.id).startsWith('m:') ? null : `בחשבונית: ${sp.name}`, supplierTitle(sp.sid)].filter(Boolean).join(' · ')),
      sp.facts?.items?.length ? factsPanel(`מפרט · ${sp.facts.title}`, sp.facts.items.map((f) => [f.k, f.v])) : null,
      sp.spec ? ownSpec(sp.spec) : null,
      sp.aliases?.length ? h('p', { class: 'muted small' }, `נמצא גם לפי: ${sp.aliases.join(', ')}`) : null,
      sp.codes?.length ? [h('div', { class: 'field-label' }, 'ברקודים שנלמדו בסריקה'), sp.codes.map((c) => h('div', {}, ltr(c)))] : null)),
    versions.length ? card(`גרסאות (${versions.length})`, versions.map((v) => h('button', { class: 'row version-row', type: 'button', onclick: () => { location.hash = `#/item/${encodeURIComponent(v.id)}`; } },
      v.image ? h('img', { class: 'thumb', src: v.image, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }),
      h('div', { class: 'row-main' }, stockShown(v)), h('span', { class: 'chev' }, '›'))),
    sp.byVariants ? h('p', { class: 'muted small' }, 'בהזמנות מוצעות רק הגרסאות.') : null) : null,
    sources.length > 1 ? card(`ספקים (${sources.length})`, sources.map((x) => h('div', { class: 'row' },
      h('div', { class: 'row-main stack tight' }, h('div', { class: x.sid === auto ? 'strong' : null }, supplierTitle(x.sid)),
        sourceKind(x, sp),
        h('div', { class: 'muted' }, [x.p?.last ? `נקנה ${displayDate(x.p.last) ?? x.p.last}` : 'עוד לא נקנה ממנו',
          x.p?.lastQty != null ? `× ${qty(x.p.lastQty)}${boxes.has(x.p.id) ? ` (${qty(x.p.lastQty * boxes.get(x.p.id))} יח׳)` : ''}` : null, x.sid === auto ? 'ההזמנה הולכת לכאן' : null].filter(Boolean).join(' · ')),
        // The same box compared, whether it is invoiced as one or as its units (owner, 2027-01-01).
        costLine(x.p) ? h('div', { class: 'strong' }, costLine(x.p)) : null,
        packButton(x.p),
        sourceActions(x, sp))))) : null,
    mergesCard,
  ];
}

/** How [sp] comes from its own supplier, which may invoice the same box otherwise than the others (owner, 2027-01-01). */
function packButton(sp) {
  const on = sp && state.token ? invoicedAs(sp) : null;
  return on && shopState()?.owner ? h('div', {}, h('button', { class: 'text', type: 'button', onclick: () => packDialog(on) }, 'האריזה אצל הספק')) : null;
}
function packDialog({ s, p }) {
  const was = packOf(s.groupId, p), draft = packDraft(was);
  const error = h('p', { class: 'error small' });
  const save = async () => {
    const pack = packTyped(draft);
    if (pack == null) { error.textContent = 'חסר כמה יחידות יש באריזה (2 עד 1000)'; return; }
    try {
      if (!samePack(pack, was)) await sendCommand(packCommandId(s.groupId, p.key), 'product_pack', undefined, s.groupId, { key: p.key, ...packAsked(pack) });
      dlg.close(); render();
    } catch (e) { error.textContent = `לא נשמר: ${e.message || e}`; }
  };
  const dlg = ordDialog(`האריזה אצל ${s.title}`, h('div', { class: 'stack tight' }, h('p', { class: 'muted small' }, `בחשבונית: ${p.name}`), packFields(p, draft, false),
    h('p', { class: 'muted small' }, 'שינוי באריזה נשמר בטלפון כשהאפליקציה תיפתח.'), error), [dlgButton('ביטול'), h('button', { class: 'text', type: 'button', onclick: save }, 'שמור')]);
}

/**
 * Whether a supplier's own product is linked here, and which, or only the supplier's name is listed
 * (owner, 2027-01-01): such a one can be ordered from, but its invoices stay on its own product.
 */
function sourceKind({ sid, p }, sp) {
  if (!p) return h('div', {}, pill('רק שם הספק', 'warning'));
  return [sid === sp.sid ? null : h('div', {}, pill('מקושר למוצר', 'success')), p.manual || String(p.id).startsWith('m:') ? null : h('div', { class: 'small' }, `אצל הספק: ${p.name}`)];
}

/** What can be done about it: pick the supplier's product, or take a linked one off. */
function sourceActions({ sid, p: linked }, sp) {
  const s = shopState(), p = s?.product(sp.id), sup = s?.supplier(sid);
  const able = s?.owner && p?.id === sp.id && sup;
  if (linked) return able && sid !== sp.sid ? h('div', {}, h('button', { class: 'text', type: 'button', onclick: () => unlinkDialog(linked, sup) }, 'בטל קישור')) : null;
  return [h('div', { class: 'small' }, 'אפשר להזמין ממנו, אבל החשבוניות והעלות שלו לא מגיעות למוצר הזה.'),
    !able ? null : s.linkable(p, sid).length ? h('div', {}, h('button', { class: 'button outlined', type: 'button', onclick: () => linkDialog(s, p, sup) }, 'בחר את המוצר שלו'))
      : h('div', { class: 'muted small' }, 'אין עדיין מוצרים מחשבוניות של הספק הזה.')];
}

const unlinkDialog = (linked, sup) => ordDialog('לבטל את הקישור?', h('p', {}, `"${stockShown(linked)}" של ${sup.title} יחזור להיות מוצר נפרד.`),
  [dlgButton('ביטול'), dlgButton('בטל קישור', () => ordChange('unjoin', { other: linked.id }), 'text danger')]);

/** Which of the supplier's products is this one: a click links it (SuppliersPanel on the phone). */
function linkDialog(s, p, sup) {
  const all = s.linkable(p, sup.id).sort((a, b) => S.shown(a).toLowerCase().localeCompare(S.shown(b).toLowerCase()));
  const list = h('div', { class: 'ord-menu link-list' });
  const input = h('input', { class: 'search', type: 'search', placeholder: 'חיפוש לפי שם או ברקוד', oninput: () => draw() });
  const draw = () => {
    const found = all.filter((x) => S.matches(x, input.value)).slice(0, 60);
    list.replaceChildren(...(found.length ? found.map((x) => h('button', { class: 'menu-item', type: 'button', onclick: (e) => {
      e.currentTarget.closest('dialog').close(); ordChange('join', { pid: p.id, other: x.id });
    } }, S.shown(x))) : [h('p', { class: 'muted' }, 'לא נמצא מוצר כזה.')]));
  };
  draw();
  ordDialog(`איזה מוצר של ${sup.title} זה?`, h('div', { class: 'mn-form' }, input, list), [dlgButton('ביטול')]);
}

/** The maker's specs or the owner's "name: value" lines: one line each, the name and its value at the other end. */
function factsPanel(title, items) {
  return h('div', { class: 'facts' }, h('div', { class: 'facts-title' }, title),
    h('div', { class: 'facts-grid' }, items.map(([k, v]) => h('div', { class: 'facts-item' }, h('span', {}, k), h('b', {}, ltr(v))))));
}

/** The owner's spec: its "name: value" lines as facts, the other lines as text (Stock.specFields / specNotes). */
function ownSpec(spec) {
  const field = (l) => { const i = l.indexOf(':'); const k = i > 0 && i <= 40 ? l.slice(0, i).trim() : ''; const v = k ? l.slice(i + 1).trim() : ''; return k && v ? [k, v] : null; };
  const lines = spec.split('\n');
  const fields = lines.map(field).filter(Boolean);
  const notes = lines.filter((l) => !field(l)).join('\n').trim();
  return [fields.length ? factsPanel('מפרט', fields) : null, notes ? h('p', { class: 'spec-notes' }, notes) : null];
}

/** The product's catalog numbers, each with a button that copies it (owner, 2026-12-23): only of a supplier whose numbers are used in its orders. */
function skuRows(sources, suppliers) {
  const codes = S.codesToCopy(sources, suppliers);
  return codes.map(({ title, sku }) => {
    // Said on the button itself: a toast is hidden behind an open dialog.
    const label = h('span', { role: 'status' }, 'העתק');
    const say = (t) => { label.textContent = t; setTimeout(() => { label.textContent = 'העתק'; }, 1800); };
    return h('div', { class: 'sku-row' }, h('span', { class: 'muted' }, codes.length > 1 ? `מק״ט · ${title}` : 'מק״ט'), h('b', {}, ltr(sku)),
      h('button', { class: 'button outlined', type: 'button', 'aria-label': `העתק מק״ט ${sku}`, onclick: () => navigator.clipboard.writeText(sku).then(() => say('הועתק ✓'), () => say('ההעתקה נכשלה')) }, label));
  });
}

/** A product's price to the customer, with VAT (owner, 2026-12-18): the one price the employees see. Shown when set. */
function consumerPrice(p, perUnit = false) {
  if (!(p.price > 0)) return null;
  return h('div', { class: 'consumer-price' }, h('span', { class: 'cp-label' }, perUnit ? 'מחיר לצרכן ליחידה' : 'מחיר לצרכן'), h('span', { class: 'cp-value' }, money(p.price)));
}

/** The product of the shared list [sp] as the invoices know it: {s, p}, or null for one added by hand. */
function invoicedAs(sp) {
  for (const s of state.data?.catalog() ?? []) {
    if (String(s.groupId) !== String(sp.sid)) continue;
    const p = [...s.products, ...(s.pending ?? [])].find((x) => [x.key, ...(x.formerKeys ?? [])].some((k) => stockId(s.groupId, k) === sp.id));
    if (p) return { s, p };
  }
  return null;
}
const packOfStock = (sp) => { const x = invoicedAs(sp); return x ? packOf(x.s.groupId, x.p) : packRule(1); };

/** A price as typed: a number ("49.9", "₪1,200"), null for blank; NaN when it is not one. */
function priceTyped(t) {
  t = String(t ?? '').trim().replace(/[₪,\s]/g, '');
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) && v >= 0 && v < 1e6 ? (v > 0 ? Math.round(v * 100) / 100 : null) : NaN;
}

/** Saves a product's price to the customer ([v]: null for none) on the shared list, and keeps it in this browser's copy. */
// One price at a time, tried again a few times (owner, 2026-12-18: priced fast with Tab, each save
// and two readings of the lists went out at once, and the server, out of instances, refused many:
// "Failed to fetch"). The lists are read again once, when the saving stops for a while.
let priceQueue = Promise.resolve(), priceReload = null;
function savePrice(p, v) {
  const job = priceQueue.then(async () => {
    for (let i = 0; ; i++) {
      try { await ordCall('edit', { pid: p.id, price: v }); break; }
      // A refusal by its rules (not allowed, the sign-in ran out) is not tried again.
      catch (e) { if (i >= 4 || /פג|לא תקף|not allowed|unknown/.test(e.message ?? '')) throw e; await new Promise((r) => setTimeout(r, 1000 * 2 ** i)); }
    }
    p.price = v;
    if (stock.list) localSet(STOCK_CACHE, JSON.stringify({ ...stock.list.raw, reports: [] }));
    clearTimeout(priceReload);
    priceReload = setTimeout(() => { if (ord.started) ordLoad(true); }, 5000);
  });
  priceQueue = job.catch(() => {});
  return job;
}

/**
 * The product's edit mode on the site (owner, 2026-12-18: the price to the customer is changed only
 * while editing the product, not by a pencil always there). The quick pricing screen sets many at once.
 */
// [on]: its product on the invoices, of the supplier on screen ({s, p}): one linked to [p] has a pack of its own.
function productEditDialog(p, on = invoicedAs(p)) {
  const input = h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', placeholder: '₪', value: p.price > 0 ? String(p.price) : '' });
  const error = h('p', { class: 'error small' });
  const label = h('label', { class: 'field-label' });
  // Bought in packs (owner, 2027-01-01): left for the phone to keep, as the new products' decisions.
  const packWas = on ? packOf(on.s.groupId, on.p) : packRule(1);
  const draft = on && state.token ? packDraft(packWas) : null;
  // Its price to the customer is by how the product it is linked into is sold.
  const own = !on || stockId(on.s.groupId, on.p.key) === p.id;
  const perUnit = () => { label.textContent = soldByUnit(!own ? packOfStock(p) : draft ? packTyped(draft) ?? { units: 2, whole: draft.whole } : packWas) ? 'מחיר לצרכן ליחידה (כולל מע״מ)' : 'מחיר לצרכן (כולל מע״מ)'; };
  const packs = draft ? packFields(on.p, draft, false, perUnit) : null;
  perUnit();
  // Its size, color, resistance… (owner, 2026-12-20), saved with the price.
  const picker = attrPicker(p);
  const same = (a, b) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());
  const save = async () => {
    const v = priceTyped(input.value);
    if (Number.isNaN(v)) { error.textContent = 'מחיר לא תקין'; return; }
    const pack = draft ? packTyped(draft) : packWas;
    if (pack == null) { error.textContent = 'חסר כמה יחידות יש באריזה (2 עד 1000)'; return; }
    try {
      if (!samePack(pack, packWas)) await sendCommand(packCommandId(on.s.groupId, on.p.key), 'product_pack', undefined, on.s.groupId, { key: on.p.key, ...packAsked(pack) });
      if (v !== (p.price > 0 ? p.price : null)) await savePrice(p, v);
      if (!same(picker.get(), p.attrs)) await saveAttrs(p, picker.get());
      dlg.close(); render();
    } catch (e) { error.textContent = `לא נשמר: ${e.message || e}`; }
  };
  const dlg = ordDialog(`עריכת מוצר · ${stockShown(p)}`, h('div', { class: 'stack tight' },
    packs, draft ? h('p', { class: 'muted small' }, 'שינוי באריזה נשמר בטלפון כשהאפליקציה תיפתח.') : null, label, input,
    h('p', { class: 'muted small' }, 'העובדים רואים רק את המחיר הזה. ריק: בלי מחיר.'), picker.el, error),
  [dlgButton('ביטול'), h('button', { class: 'text', type: 'button', onclick: save }, 'שמור')]);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  input.focus();
  input.select();
}

/**
 * Quick pricing (owner, 2026-12-18): every product of the shared list with a box for its price to
 * the customer; each is saved as it is left, and Tab or Enter goes on to the next product's box.
 */
const pricing = { filter: 0, query: '' };
function pricingView() {
  loadStock();
  const list = stock.list;
  if (!list || !list.owner) {
    // Prices are set by the owner's Google sign-in on this page (owner, 2026-12-18: with the hour's
    // sign-in run out, the list came with an employee's link kept in this browser, and the screen
    // only said "the owner sets prices"). Signing in again reads the list again at once.
    const signedIn = !!savedToken();
    const why = signedIn && !list ? (stock.error ? `לא הצלחתי לטעון את רשימת המוצרים: ${stock.error}.` : 'רשימת המוצרים נטענת…')
      : signedIn ? 'החשבון שמחובר עכשיו הוא לא חשבון הבעלים. התחבר עם חשבון הבעלים כדי לקבוע מחירים.'
        : signInExpired() ? 'החיבור ל-Google פג (הוא תקף שעה). התחבר מחדש כדי לקבוע מחירים.'
          : 'כדי לקבוע מחירים צריך להתחבר עם Google בחשבון הבעלים.';
    return page('products', 'תמחור מהיר', null, null, card(null, h('p', { class: 'muted' }, why),
      signedIn && !list ? null : h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => signIn() }, signInExpired() ? 'התחבר מחדש' : 'התחבר עם Google'))));
  }
  // What each was bought at last (per unit, with VAT), from the invoices: a guide for the price.
  const bought = new Map();
  for (const s of state.data.catalog()) for (const p of s.products) bought.set(stockId(s.groupId, p.key), p);
  const title = (sid) => list.suppliers.find((x) => x.id === sid)?.title ?? '';
  // As the employees get them: not hidden, not linked into another, not offered only by their versions.
  const all = list.raw.products.filter((p) => !p.hidden && !p.sameAs && !p.byVariants)
    .sort((a, b) => title(a.sid).localeCompare(title(b.sid), 'he') || stockShown(a).localeCompare(stockShown(b), 'he'));
  const priced = all.filter((p) => p.price > 0).length;
  const count = h('span', {}, `${priced} מתוך ${all.length} מתומחרים`);
  const rows = h('div', { class: 'pricing-list' });
  const draw = () => {
    const q = pricing.query.trim().toLowerCase();
    // Picked once, as the screen is drawn: a product priced now stays in place while typing on.
    const shownList = all.filter((p) => (pricing.filter === 0 || !(p.price > 0))
      && (!q || `${stockShown(p)} ${p.name} ${title(p.sid)} ${(p.codes ?? []).join(' ')}`.toLowerCase().includes(q)));
    let sid = null;
    rows.replaceChildren(...shownList.flatMap((p) => {
      const head = p.sid !== sid ? h('div', { class: 'supplier-tag' }, title(p.sid)) : null;
      sid = p.sid;
      return [head, pricingRow(p, bought.get(p.id), () => { count.textContent = `${all.filter((x) => x.price > 0).length} מתוך ${all.length} מתומחרים`; })];
    }).filter(Boolean), shownList.length ? '' : h('p', { class: 'muted' }, 'אין מוצרים להצגה.'));
  };
  draw();
  const search = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש מוצר או ספק', value: pricing.query, oninput: (e) => { pricing.query = e.target.value; draw(); } });
  return page('products', 'תמחור מהיר', 'מחיר לצרכן, כולל מע״מ. נשמר כשעוברים הלאה; Tab או Enter עוברים למוצר הבא.', null,
    h('div', { class: 'toolbar' }, h('a', { class: 'button text', href: '#/products' }, '→ מוצרים')),
    card(null, modes(['הכול', 'בלי מחיר'], pricing.filter, (i) => { pricing.filter = i; render(); }), search, h('p', { class: 'muted small' }, count)),
    // The columns' names stay at the top while the list scrolls (owner, 2026-12-18), under the page's own head.
    card(null, h('div', { class: 'pricing-head' }, h('span', { class: 'grow' }), h('span', { class: 'pricing-mark' }),
      h('span', { class: 'pricing-cost-h' }, 'קנייה כולל מע״מ'), h('span', { class: 'pricing-price-h' }, 'מחיר לצרכן'), h('span', { class: 'pricing-markup-h' }, 'רווח (פי)')), rows),
    stickUnderHead());
}

/** Keeps --head-h at the page head's height, for what sticks right under it. */
function stickUnderHead() {
  const set = () => { const head = document.querySelector('.head'); if (head) document.documentElement.style.setProperty('--head-h', head.offsetHeight + 'px'); };
  requestAnimationFrame(set);
  if (!stickUnderHead.on) { stickUnderHead.on = true; addEventListener('resize', set); }
  return null;
}

/** One product's row on the quick pricing screen: its picture, name, last cost and the price box. */
function pricingRow(p, invoice, onSaved) {
  const cost = invoice?.lastPrice != null ? withVat(invoice.lastPrice, invoice.lastDate) : null;
  const mark = h('span', { class: 'pricing-mark' });
  const input = h('input', { class: 'search pricing-input', inputmode: 'decimal', dir: 'ltr', placeholder: '₪', 'aria-label': `מחיר לצרכן של ${stockShown(p)}`,
    value: p.price > 0 ? String(p.price) : '' });
  let saving = Promise.resolve();
  const save = () => {
    const v = priceTyped(input.value);
    if (Number.isNaN(v)) { mark.textContent = 'לא תקין'; mark.className = 'pricing-mark bad'; return; }
    if (v === (p.price > 0 ? p.price : null)) return;
    mark.textContent = '…'; mark.className = 'pricing-mark';
    saving = saving.then(() => savePrice(p, v)).then(() => {
      mark.textContent = '✓'; mark.className = 'pricing-mark ok';
      if (v != null) input.value = String(v);
      onSaved();
    }).catch((e) => { mark.textContent = 'לא נשמר'; mark.className = 'pricing-mark bad'; mark.title = e.message || String(e); });
  };
  input.addEventListener('change', save);
  // Enter goes on to the next product's box, as Tab does.
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const boxes = [...document.querySelectorAll('.pricing-input')];
    const next = boxes[boxes.indexOf(input) + (e.shiftKey ? -1 : 1)];
    if (next) { next.focus(); next.select(); } else input.blur();
  });
  input.addEventListener('focus', () => input.select());
  const markup = h('span', { class: 'pricing-markup' });
  const showMarkup = () => {
    const v = priceTyped(input.value);
    const x = cost > 0 && v > 0 ? v / cost : null;
    markup.textContent = x == null ? '—' : `×${x.toFixed(2)}`;
    markup.classList.toggle('loss', x != null && x < 1);
  };
  input.addEventListener('input', showMarkup);
  showMarkup();
  return h('div', { class: 'row pricing-row' },
    p.image ? h('img', { class: 'thumb', src: p.image, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }),
    h('div', { class: 'row-main grow' }, h('div', {}, stockShown(p)),
      invoice?.lastDate ? h('div', { class: 'muted small' }, `נקנה לאחרונה ${displayDate(invoice.lastDate) ?? invoice.lastDate}`) : null),
    mark,
    // What it was bought at last, per unit with VAT (owner, 2026-12-18): beside the price, not editable.
    h('span', { class: 'pricing-cost', title: 'מחיר הקנייה האחרון ליחידה, כולל מע״מ' }, cost != null ? money(cost) : '—'),
    input,
    // The markup: the price to the customer is how many times what it was bought at (owner, 2026-12-18), as it is typed.
    markup);
}

/** The purchases tab: the time choice, the last price and numbers, the charts and every purchase. */
function productData(s, whole) {
  const groupId = s.groupId;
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
  // price and quantity charts, then every purchase.
  // Delivery notes beside their invoice's purchases.
  const notesOf = new Map(s.invoices.map((i) => [i.documentId, i.notes]));
  return [
    timeChoice(productTime, years),
    h('section', { class: 'card hero' },
      h('div', { class: 'muted' }, state.vat ? 'מחיר אחרון ליחידה (כולל מע״מ)' : 'מחיר אחרון ליחידה (לפני מע״מ)'),
      h('div', { class: 'big' }, money(shown(whole.lastPrice, whole.lastDate)), ' ', changePill(whole.lastChangePercent)),
      kpis([
        [state.vat ? 'סה״כ כולל מע״מ' : 'סה״כ לפני מע״מ', money(spent), months ? ever(money(wholeSpent)) : null],
        ['סה״כ הוזמנו', qty(totalQty), months ? ever(qty(whole.totalQuantity)) : null],
        ['קניות', String(count), months ? ever(String(whole.purchaseCount)) : null],
        whole.lastDate && ['קנייה אחרונה', displayDate(whole.lastDate)],
        // What is bought is the pack (owner, 2027-01-01).
        whole.packUnits > 1 && whole.lastPrice != null && [`עלות לאריזה (${whole.packUnits} יח׳)`, money(shown(whole.lastPrice * whole.packNow, whole.lastDate))],
      ]),
      whole.sku ? h('p', { class: 'muted' }, 'ברקוד / מק״ט: ', ltr(whole.sku)) : null,
      barcodeMark(groupId, whole)),
    spendingCard('סכום כל רכישה של המוצר', spending),
    card('מחיר ליחידה לאורך זמן', prices.length ? priceBox : h('p', { class: 'muted' }, 'אין מחירים בחשבוניות של המוצר.')),
    card('כמות שהוזמנה בכל חודש', monthsQty.length ? qtyBox : h('p', { class: 'muted' }, 'אין כמויות בחשבוניות של המוצר.')),
    historyCard(p, notesOf),
  ];
}

/** Every purchase, newest first: a row each, tapped to its invoice (an order without one has none to open), its delivery notes under it. */
function historyCard(p, notesOf = new Map()) {
  return card('כל הקניות', p.purchases.length
    ? [...p.purchases].reverse().map((b) => {
      const sub = [b.orderNumber ? `הזמנה #${b.orderNumber} · בלי חשבונית` : (b.invoiceNumber ? '#' + b.invoiceNumber : null),
        b.quantity == null ? null : `${qty(b.quantity)} יח׳`,
        b.unitPrice == null ? null : `מחיר ליח׳ ${money(shown(b.unitPrice, b.date))}`,
        packPriceOf(b) == null ? null : `${money(shown(packPriceOf(b), b.date))} לאריזה`].filter(Boolean).join(' · ');
      return [h(b.orderNumber ? 'div' : 'a', { class: 'row', href: b.orderNumber ? null : `#/doc/${b.documentId}` },
        h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, displayDate(b.date) ?? '—'), h('div', { class: 'muted' }, sub)),
        h('div', { class: 'amount' }, money(shown(b.amount, b.date)))),
      b.orderNumber ? null : noteRows(notesOf.get(b.documentId))];
    })
    : h('p', { class: 'muted' }, 'אין קניות בזמן הזה.'),
  vatNote());
}

// --- Excel (SheetJS, loaded only when needed) ------------------------------------------------
let xlsxLoading;
function loadXlsx() {
  xlsxLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    [s.src, s.integrity] = XLSX_JS;
    s.crossOrigin = 'anonymous';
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

// --- credit card check (Android ui/InvoicesUi.kt CardReportScreen; the same matching as on the phone) ---
state.card = { statements: [], error: null, loading: false };

function invoicesForMatching() {
  return state.data.documents()
    .filter((d) => d.invoice_id != null && !EXCLUDED.includes(d.status))
    .map((d) => ({ documentId: d.id, supplierName: d.supplier_name, supplierTaxId: d.supplier_tax_id, date: d.invoice_date?.slice(0, 10) ?? null,
      total: d.total, groupId: d.group?.id ?? null, description: d.description, folder: d.folder_name,
      readName: d.read_supplier_name && d.read_supplier_name !== d.supplier_name ? d.read_supplier_name : null }));
}

async function addStatements(files) {
  if (!files.length) return;
  state.card.error = null;
  state.card.loading = true;
  render();
  try {
    const XLSX = await loadXlsx();
    for (const f of files) {
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      const rows = wb.SheetNames.flatMap((n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' }));
      const txs = parseStatement(rows);
      if (!txs.length) { state.card.error = `${f.name}: לא זיהיתי עסקאות בקובץ. צריך קובץ ייצוא של פירוט עסקאות (Excel או CSV) מאתר חברת האשראי.`; continue; }
      state.card.statements = state.card.statements.filter((s) => s.name !== f.name).concat([{ name: f.name, txs }]);
    }
  } catch (e) {
    state.card.error = 'לא הצלחתי לקרוא את הקובץ: ' + e.message;
  }
  state.card.loading = false;
  render();
}

/** A SectionCard: an optional icon and title with something at its end, in a tone; tapped when onclick. */
const sectionCard = ({ title, icon, tone, trailing, onclick }, ...body) => h('section', { class: `card cc-card${tone ? ' tone ' + tone : ''}` },
  title || icon ? h(onclick ? 'button' : 'div', { class: 'card-title cc-title', type: onclick ? 'button' : null, onclick },
    icon ? h('span', { class: 'card-icon' }, iicon(icon, 22)) : null, title ? h('h2', {}, title) : null, trailing) : null, ...body);

/** A card charge (CardRow): merchant; date · foreign amount · its invoice · details; the amount. Opens the invoice when matched. */
function cardRow(r, reportFolder) {
  const t = r.transaction, inv = r.invoice;
  const foreign = t.originalCurrency && t.originalCurrency !== '₪' && t.originalAmount != null ? ltr(`${t.originalAmount} ${t.originalCurrency}`) : null;
  const sub = [displayDate(t.date) ? ltr(displayDate(t.date)) : null, foreign,
    inv?.supplierName ? `חשבונית: ${inv.supplierName}` : null,
    // Paid in this period, invoiced in another (e.g. a bill paid by standing order).
    inv?.folder && reportFolder && inv.folder !== reportFolder ? `חשבונית מדוח ${periodTitle(inv.folder)}` : null,
    t.details].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]));
  const link = inv && reportFolder;
  return h(link ? 'a' : 'div', { class: 'row cc-row', href: link ? `#/doc/${inv.documentId}` : null },
    h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, t.merchant), h('div', { class: 'muted' }, sub)), h('div', { class: 'amount' }, money(t.amount)));
}

function cardView(folder) {
  const TITLE = 'הצלבה מול כרטיס אשראי';
  const periods = state.data.periods();
  const p = periods.find((x) => x.folder_name === folder) ?? periods[0];
  if (!p) return page('card', TITLE, null, null, card(null, h('p', {}, 'אין עדיין תקופות.')));
  const input = h('input', { type: 'file', accept: '.xlsx,.xls,.csv', multiple: true, hidden: true, onchange: (e) => addStatements([...e.target.files]) });
  const pick = () => input.click();
  const dropEvents = {
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
    ondragleave: (e) => e.currentTarget.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); addStatements([...e.dataTransfer.files]); },
  };
  const select = h('select', { class: 'select', onchange: (e) => { location.hash = `#/card/${e.target.value}`; } },
    periods.map((x) => h('option', { value: x.folder_name, selected: x === p ? true : null }, `תקופה ${x.period?.label ?? x.folder_name} ${x.period?.year ?? ''}`)));
  const periodBar = h('div', { class: 'toolbar' }, h('label', { class: 'muted' }, 'תקופה: '), select);
  const loading = state.card.loading ? h('div', { class: 'center cc-loading' }, h('div', { class: 'spinner' })) : null;
  const error = state.card.error ? sectionCard({ icon: 'warning', tone: 'danger' }, h('p', {}, state.card.error)) : null;

  if (!state.card.statements.length) {
    // On the phone the statement is picked from the report's quick action; here it is chosen or dropped.
    const drop = h('div', { class: 'dropzone', onclick: pick, ...dropEvents },
      micon('card'), h('strong', {}, 'גרור לכאן את קובץ פירוט העסקאות, או לחץ לבחירה'),
      h('span', { class: 'muted' }, 'ייצוא Excel או CSV מאתר חברת האשראי. הקובץ נקרא בדפדפן בלבד ולא נשמר.'));
    return page('card', TITLE, null, null, h('div', { class: 'stack cc' }, card(null, periodBar, drop, input), loading, error));
  }

  const period = { year: p.period.year, start: p.period.start, end: p.period.end };
  const accounts = state.data.groups.filter((g) => g.onAccount).map(account);
  const m = matchAll(merge(state.card.statements.map((s) => s.txs)), invoicesForMatching(), period, accounts);
  const by = (o) => m.results.filter((r) => r.outcome === o).sort((a, b) => a.transaction.date.localeCompare(b.transaction.date));
  const [missing, matched, noInvoice, outside] = ['missing', 'matched', 'no_invoice', 'outside'].map(by);
  const inPeriod = m.results.length - outside.length;
  const pending = p.pending;
  const files = state.card.statements;

  const summary = sectionCard({ tone: missing.length ? 'warning' : 'success' },
    periodBar,
    h('div', { class: 'cc-files' }, files.map((s) => h('span', { class: 'cc-file' }, ltr(s.name),
      h('button', { class: 'pill-x', type: 'button', title: 'הסר', onclick: () => { state.card.statements = state.card.statements.filter((x) => x !== s); render(); } }, '✕')))),
    files.length < 2 ? h('p', { class: 'cc-small' }, 'נטען קובץ אחד. לתקופה דו-חודשית בדרך כלל צריך שני קבצים: הוסף את החודש השני בכפתור בתחתית.') : null,
    pending ? h('p', { class: 'cc-small error' }, `${pending} חשבוניות עוד לא נקראו (מכסה יומית). עסקאות שהחשבונית שלהן ביניהן יופיעו כ"חסרה חשבונית" עד שהן ייקראו.`) : null,
    h('div', { class: 'cc-big' }, missing.length ? `${missing.length} עסקאות בלי חשבונית · ${money(missing.reduce((t, r) => t + r.transaction.amount, 0))}` : 'לכל העסקאות נמצאה חשבונית'),
    h('p', {}, `${inPeriod} עסקאות · ${matched.length} נמצאה חשבונית · ${noInvoice.length} לא דורשות חשבונית`));

  const outsideKey = `card|${p.folder_name}|outside`;
  const outsideOpen = state.open.has(outsideKey);
  const toggleOutside = () => { outsideOpen ? state.open.delete(outsideKey) : state.open.add(outsideKey); render(); };

  return page('card', TITLE, null, null, h('div', { class: 'stack cc' },
    loading, error, summary,
    missing.length ? sectionCard({ title: 'חסרה חשבונית', icon: 'warning', trailing: pill(String(missing.length), 'danger') },
      h('p', { class: 'cc-small' }, 'לא נמצאה חשבונית באותו סכום בתאריך קרוב. כדאי לבדוק אם החשבונית לא הועלתה, או שהיא עדיין ממתינה לקריאה.'),
      missing.map((r) => cardRow(r, null))) : null,
    m.accounts.map((b) => accountCard(b, pending)),
    matched.length ? sectionCard({ title: 'נמצאה חשבונית', icon: 'check', trailing: pill(String(matched.length), 'success') },
      matched.map((r) => cardRow(r, p.folder_name))) : null,
    noInvoice.length ? sectionCard({ title: 'לא דורשות חשבונית (מסים, עמלות, אמזון, עלי אקספרס)', icon: 'info', trailing: pill(String(noInvoice.length), 'neutral') },
      noInvoice.map((r) => cardRow(r, null))) : null,
    // Purchases from other months: not part of this report, collapsed by default.
    outside.length ? sectionCard({ title: 'מחוץ לתקופה (לא נבדקו)', icon: 'info', onclick: toggleOutside,
      trailing: h('span', { class: 'cc-trail' }, pill(String(outside.length), 'neutral'), h('span', { class: 'chev' }, outsideOpen ? '▲' : '▼')) },
    outsideOpen ? outside.map((r) => cardRow(r, null)) : null) : null,
    // One file per billing month: a period usually needs two.
    h('button', { class: 'cc-add', type: 'button', onclick: pick, ...dropEvents }, iicon('add', 18), 'הוסף קובץ נוסף (חודש חיוב נוסף)'),
    input));
}

/**
 * One supplier paid on account (AccountCard): every card payment as its own block (date, amount,
 * whether invoices add up to it) with the invoices it covered under it, then the invoices left over.
 */
function accountCard(b, pending) {
  const uncovered = b.payments.filter((p) => !b.hints.get(p)).length;
  const name = b.payments[0]?.merchant?.trim() || b.account.title;
  const invLine = (inv) => h('a', { class: 'row cc-inv', href: `#/doc/${inv.documentId}` },
    h('div', { class: 'row-main' }, h('div', { class: 'cc-ellipsis' }, inv.description ?? 'חשבונית'), h('div', { class: 'muted' }, ltr(displayDate(inv.date) ?? ''))),
    h('div', {}, money(inv.total)));
  const key = `card|account|${b.account.groupId}`;
  const open = state.open.has(key);
  const toggle = () => { open ? state.open.delete(key) : state.open.add(key); render(); };
  return sectionCard({ title: `בהקפה: ${name}`, icon: uncovered ? 'warning' : 'check', tone: uncovered ? 'danger' : 'success' },
    h('p', {}, uncovered ? `ל-${uncovered} תשלומים לא נמצאו חשבוניות שמסתכמות בדיוק בסכום.` : 'לכל תשלום בכרטיס נמצאו החשבוניות שמסתכמות בו.'),
    pending ? h('p', { class: 'cc-small error' }, `${pending} חשבוניות עוד לא נקראו (מכסה יומית). ייתכן שחלקן של הספק הזה, והיתרה תשתנה אחרי הקריאה.`) : null,
    b.payments.map((p) => {
      const covered = b.hints.get(p);
      return h('div', { class: 'cc-payment' },
        h('div', { class: 'cc-payment-head' },
          h('div', { class: 'row-main' }, h('div', { class: 'cc-pay-amount' }, money(p.amount)), h('div', { class: 'cc-small' }, 'שולם בכרטיס ב-', ltr(displayDate(p.date) ?? ''))),
          covered ? pill('מכוסה', 'success') : pill('חסרות חשבוניות', 'danger')),
        covered ? [h('hr', { class: 'cc-divider' }), covered.map(invLine)] : h('p', { class: 'cc-small' }, 'לא נמצאו חשבוניות שמסתכמות בדיוק בסכום הזה'));
    }),
    b.unassigned.length ? [
      h('button', { class: 'cc-unassigned', type: 'button', 'aria-expanded': String(open), onclick: toggle },
        h('span', {}, `חשבוניות שלא שויכו לתשלום (${b.unassigned.length})`), h('span', {}, open ? '▲' : '▼')),
      open ? [h('p', { class: 'cc-small' }, 'עוד לא שולמו, או ששולמו בתשלום שלא נמצא לו צירוף מדויק.'), b.unassigned.map(invLine)] : null,
    ] : null);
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

const folder_ = (name, parent) => folder(name, parent);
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
      i.reading ? h('div', { class: 'reading' }, [state.data?.ownerName(i.reading.extraction?.supplier_name, i.reading.extraction?.supplier_tax_id) ?? i.reading.extraction?.supplier_name, displayDate(i.reading.extraction?.invoice_date),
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
      try { const o = await (await drive(`${DRIVE}/${c.id}?alt=media`)).json(); state.commands.set(o.file, { id: c.id, action: o.action, nick: o.nick, target: o.target, inPlaceOf: o.inPlaceOf, pack: o.pack, byUnit: o.byUnit, whole: o.whole }); } catch { /* skip */ }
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
  box: 'M12,2L3,7v10l9,5 9,-5V7l-9,-5zM12,4.3L17.9,7.6 12,10.9 6.1,7.6 12,4.3zM5,9.3l6,3.3v6.6l-6,-3.3V9.3zM13,19.2v-6.6l6,-3.3v6.6l-6,3.3z',
  chart: 'M5,9.2h3V19H5V9.2zM10.6,5h2.8v14h-2.8V5zM16.2,13H19v6h-2.8V13z',
  gear: 'M19.14,12.94c0.04,-0.3 0.06,-0.61 0.06,-0.94 0,-0.32 -0.02,-0.64 -0.07,-0.94l2.03,-1.58c0.18,-0.14 0.23,-0.41 0.12,-0.61l-1.92,-3.32c-0.12,-0.22 -0.37,-0.29 -0.59,-0.22l-2.39,0.96c-0.5,-0.38 -1.03,-0.7 -1.62,-0.94l-0.36,-2.54c-0.04,-0.24 -0.24,-0.41 -0.48,-0.41h-3.84c-0.24,0 -0.43,0.17 -0.47,0.41l-0.36,2.54c-0.59,0.24 -1.13,0.57 -1.62,0.94l-2.39,-0.96c-0.22,-0.08 -0.47,0 -0.59,0.22L2.74,8.87c-0.12,0.21 -0.08,0.47 0.12,0.61l2.03,1.58c-0.05,0.3 -0.09,0.63 -0.09,0.94s0.02,0.64 0.07,0.94l-2.03,1.58c-0.18,0.14 -0.23,0.41 -0.12,0.61l1.92,3.32c0.12,0.22 0.37,0.29 0.59,0.22l2.39,-0.96c0.5,0.38 1.03,0.7 1.62,0.94l0.36,2.54c0.05,0.24 0.24,0.41 0.48,0.41h3.84c0.24,0 0.44,-0.17 0.47,-0.41l0.36,-2.54c0.59,-0.24 1.13,-0.56 1.62,-0.94l2.39,0.96c0.22,0.08 0.47,0 0.59,-0.22l1.92,-3.32c0.12,-0.22 0.07,-0.47 -0.12,-0.61l-2.01,-1.58zM12,15.6c-1.98,0 -3.6,-1.62 -3.6,-3.6s1.62,-3.6 3.6,-3.6 3.6,1.62 3.6,3.6 -1.62,3.6 -3.6,3.6z',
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
  // Drawn after the view that called this has shown its "טוען…", or that would cover the error.
  if (!state.token) { state.money = { error: signInExpired() ? EXPIRED : 'צריך להתחבר כדי לראות ולעדכן' }; queueMicrotask(render); return; }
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
  // One after the other: an amount changed and at once undone must not reach Drive in the wrong order.
  const mine = (m.queue ?? Promise.resolve()).then(async () => {
    try {
      const latest = M.fromJson(await (await drive(`${DRIVE}/${m.id}?alt=media`)).json());
      m.book = M.merge(latest, m.book);
      const r = await fetch(`${UPLOAD_API}/${m.id}?uploadType=media&fields=id`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify(M.toJson(m.book)) });
      if (!r.ok) throw new Error(`Drive ${r.status}`);
      m.error = null;
    } catch (e) { m.error = 'השמירה נכשלה: ' + e.message; }
  });
  m.queue = mine;
  await mine;
  if (m.queue !== mine) return; // a later save is still on its way, and draws when done
  m.saving = false; render();
}

// --- the money tab (Android ui/MoneyUi.kt) --------------------------------------------------
const pctText = (v) => (Number.isInteger(v) ? `${v}%` : `${v.toFixed(1)}%`); // MoneyUi pct()
const wholeAmount = (v) => (v == null || v === 0 ? '' : Math.round(v).toLocaleString('en-US')); // MonthTable "%,.0f"
const dmy = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const DAY_NAME = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const dayName = (s) => DAY_NAME[new Date(s + 'T00:00:00Z').getUTCDay()];
const periodName = (from) => `${HEB_MONTH[+from.slice(5, 7) - 1]}–${HEB_MONTH[+from.slice(5, 7) % 12]}`;
const amountText = (v) => (v == null ? '' : Number.isInteger(v) ? String(v) : v.toFixed(2)); // MoneyUi amountText()

/** A dialog in the app's look (AlertDialog): title, body, then the buttons; closed, it is removed. */
function moneyDialog(title, body, buttons, onClose) {
  const dlg = h('dialog', { class: 'alerts mn-dialog', onclose: () => { dlg.remove(); onClose?.(); } },
    h('h2', {}, title), body, h('div', { class: 'actions' }, buttons));
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

/**
 * The bell on the money tab (MoneyScreen actions): the days of the last two weeks without takings,
 * the days the store was closed aside (MoneyReminder.missingDays); a day tapped opens on the entry, to be written.
 */
function moneyBell(b, today) {
  const shut = cashFetch('misc', 'shutDays', 'shutDays', { from: M.addDays(today, -M.MISSING_BACK), to: today });
  const gaps = M.missingDays(b, today, shut?.days);
  const dlg = h('dialog', { class: 'alerts' }, h('h2', {}, `ימים בלי קופה (${gaps.length})`),
    h('p', { class: 'muted' }, 'בשבועיים האחרונים, בלי שבתות וחגים שהחנות סגורה בהם. שבת או חג שיש בהם עובד משובץ כן נספרים. לחיצה על יום פותחת אותו להזנה.'),
    gaps.map((d) => h('a', { class: 'row', href: moneyDayLink(d), onclick: () => dlg.close() },
      h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, ltr(dmy(d))), h('div', { class: 'muted' }, `יום ${dayName(d)}`)))),
    h('div', { class: 'actions' }, h('button', { class: 'text', onclick: () => dlg.close() }, 'סגור')));
  return h('span', { class: 'bell-wrap' },
    h('button', { class: 'bell', 'aria-label': 'ימים בלי קופה', title: 'ימים בלי קופה', disabled: !gaps.length || null, onclick: () => dlg.showModal() }, '🔔',
      gaps.length ? h('span', { class: 'badge' }, String(gaps.length)) : null),
    dlg);
}

// A sideways swipe moves between the two tabs (as on the phone): left to right to history, back.
let moneySwipe = null;
function onMoneySwipe(node, onSwipe) {
  node.addEventListener('touchstart', (e) => { moneySwipe = e.touches[0].clientX; }, { passive: true });
  node.addEventListener('touchend', (e) => {
    if (moneySwipe == null) return;
    const dx = e.changedTouches[0].clientX - moneySwipe;
    moneySwipe = null;
    if (Math.abs(dx) > 72) onSwipe(dx > 0 ? 1 : 0);
  }, { passive: true });
}

function moneyView(query) {
  const m = state.money;
  if (!m) { loadMoney(); return page('money', 'כסף', null, null, h('p', { class: 'muted' }, 'טוען…')); }
  if (!m.book) return page('money', 'כסף', null, null, m.loading ? h('p', { class: 'muted' }, 'טוען…') : h('p', { class: 'error' }, m.error ?? ''));
  const b = m.book, today = M.todayIso(), paid = invoicePaid(), auto = autoAmounts(b, today);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(query.get('d') ?? '') && query.get('d') <= today ? query.get('d') : today;
  const ym = /^\d{4}-\d{2}$/.test(query.get('m') ?? '') ? query.get('m') : today.slice(0, 7);
  // מאזן (the default), the day's register (the book's day and the employees' register, owner
  // 2026-12-16: moved here from the employees' tab), the sales by day and hour (owner, 2026-12-29), and
  // the history.
  const TABS = ['', 'register', 'sales', 'history'];
  const tab = Math.max(0, TABS.indexOf(query.get('tab') ?? ''));
  const link = (t, d = day, mm = ym) => `#/money?${t ? `tab=${TABS[t]}&` : ''}m=${mm}&d=${d}`;
  const go = (d) => { location.hash = link(1, d, d.slice(0, 7)); };
  const monthDays = query.get('s') === 'days' && ordConfigured();

  pageAlerts = moneyBell(b, today);
  const tabs = tabRow([[micon('wallet'), 'מאזן'], [micon('cash'), 'קופה יומית'], [micon('chart'), 'מכירות'], [micon('list'), 'היסטוריה']], tab, (i) => { location.hash = link(i); });
  // "השינויים עוד לא נשלחו" on the phone: here the save's error.
  const notSent = m.error ? h('p', { class: 'error mn-small' }, m.error) : null;
  const body = h('div', { class: 'mn' }, notSent, ...(tab === 0
    ? [moneyOverview(b, today, paid, auto), weekAndMonthCard(b, today), quickBalances(b)]
    // In two (owner, 2026-12-30): a day's register, its transactions under it; and the month's days.
    : tab === 1 ? [segLinks([['קופה של יום', link(1, day, day.slice(0, 7)), !monthDays], ['ימי הקופה', `${link(1)}&s=days`, monthDays]]),
      ...(monthDays ? [registerDaysCard(ym, day, today)] : [dayEntryCard(b, day, today, go, m), daySalesCard(day)])]
    : tab === 2 ? salesTab()
    : [balanceHistoryCard(b), weeksChart(M.recentWeeks(b, today, 12)), monthHistory(b, ym, today, day, link)]));
  onMoneySwipe(body, (dir) => { const t = Math.max(0, Math.min(TABS.length - 1, tab + (dir ? 1 : -1))); if (t !== tab) location.hash = link(t); });
  return page('money', 'כסף', m.dev ? 'עותק בדיקה מקומי (לא נשמר ל-Drive)' : null, tabs, body);
}

// --- the sales by day of the week and by hour (owner, 2026-12-29; cloud/stock/sales.js) ---------
const salesAt = { range: 'months', days: 'all' };
/** Bars of [list] ([label, value]), the first at the right; a value is written over those in [said], or all. */
function salesBars(list, text, label, said = null) {
  const max = Math.max(1, ...list.map(([, v]) => v));
  return h('div', { class: 'sl-bars', role: 'img', 'aria-label': label }, list.map(([k, v], i) => h('div', { title: `${k}: ${text(v)}` },
    h('b', {}, !said || said.has(i) ? text(v) : ''), h('i', { style: `height:${v > 0 ? Math.max(2, v / max * 125) : 0}px` }), h('span', {}, k))));
}
/** The hours whose numbers are written over the bars: the highest, and the first and last with 2% or more. */
function saidHours(list) {
  const top = list.reduce((m, x, i) => (x.part > list[m].part ? i : m), 0);
  return new Set([top, list.findIndex((x) => x.part >= 2), list.findLastIndex((x) => x.part >= 2)]);
}
const salesChips = (items, at, pick) => h('div', { class: 'sl-chips' }, items.map(([k, name]) => h('button', { type: 'button', class: k === at ? 'on' : '', 'aria-pressed': String(k === at), onclick: () => { pick(k); render(); } }, name)));
function salesTab() {
  const { r, busy, failed, final } = cashReading('misc', 'sales', 'sales', {});
  const say = (...x) => [h('section', { class: 'mn-card mn-stack' }, ...x), bigSaleCard()];
  if (!r) return say(h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })), h('p', { class: 'muted mn-small' }, 'קורא את המכירות מ-Nayax. בפעם הראשונה זה לוקח קצת יותר זמן.'));
  const again = () => readNow('misc', 'sales', 'sales', {});
  if (r.off || r.refused) return say(h('p', { class: 'muted' }, r.off ? 'כדי לראות את המכירות, חבר את הקופה (Nayax).' : 'Nayax דחו את הכניסה השמורה. צריך להתחבר מחדש.'), h('button', { class: 'button primary', type: 'button', onclick: () => nayaxDialog(again) }, 'חיבור לקופה'));
  if (r.error) return say(h('p', { class: 'error' }, 'לא הצלחתי לקרוא את המכירות מ-Nayax.'), h('button', { class: 'text', type: 'button', onclick: again }, 'נסה שוב'));
  const x = r.ranges[salesAt.range], week = x.week.filter((d) => d.days && d.day < 6), hours = x.hours[salesAt.days];
  return [
    registerLine(busy, failed, final, again),
    salesChips([['month', 'חודש'], ['months', '4 חודשים'], ['year', 'שנה']], salesAt.range, (k) => { salesAt.range = k; }),
    h('section', { class: 'mn-card mn-stack' }, h('div', { class: 'mn-card-title' }, micon('calendar'), 'לפי יום'), h('div', { class: 'mn-small muted' }, 'הכנסה ביום רגיל, בשקלים'),
      week.length ? salesBars(week.map((d) => [`${DAY_LETTER[d.day]}׳`, d.usual]), wholeAmount, 'הכנסה לפי יום בשבוע') : h('p', { class: 'muted' }, 'אין מכירות בתקופה הזו.')),
    h('section', { class: 'mn-card mn-stack' }, h('div', { class: 'mn-card-title' }, micon('chart'), 'לפי שעה'),
      salesChips([['all', 'כל הימים'], ['sun', 'א׳'], ['mid', 'ב׳–ה׳'], ['fri', 'ו׳']], salesAt.days, (k) => { salesAt.days = k; }),
      h('div', { class: 'mn-small muted' }, 'כמה אחוזים מההכנסות נכנסים בכל שעה'),
      hours.length ? salesBars(hours.map((t) => [String(t.hour), t.part]), (v) => `${Math.round(v)}%`, 'הכנסה לפי שעה', saidHours(hours)) : h('p', { class: 'muted' }, 'אין מכירות בימים האלה.')),
    bigSaleCard(),
  ];
}

// --- a day's transactions, under its register (owner, 2026-12-30; cloud/stock/daysales.js) --------
const daySales = { got: {}, loading: new Set(), timer: null };
const PAID_HOW = { card: ['אשראי', 'info'], cash: ['מזומן', 'success'], other: ['מזומן או אחר', 'neutral'] };
/**
 * Read from Nayax when the day is opened, and today's every minute while it is on the screen. Only the
 * card itself is drawn again, so an amount being typed above it stays.
 */
function daySalesCard(day) {
  if (!ordConfigured()) return null;
  const box = h('section', { class: 'mn-card mn-stack' }), isToday = day === M.todayIso();
  const read = async (fresh) => {
    if (daySales.loading.has(day)) return;
    daySales.loading.add(day);
    draw();
    try { const r = await cashCall('daySales', { date: day, fresh }); daySales.got[day] = { ...r, read: Date.now() }; keepRead('daySales', { date: day }, r); }
    // What was known stays, with its hour.
    catch (e) { daySales.got[day] = { ...daySales.got[day], error: e.message, read: Date.now() }; }
    daySales.loading.delete(day);
    // Drawn again by the whole screen meanwhile: that card, not this one, is there.
    (box.isConnected ? draw : daySales.draw)?.();
  };
  function draw() {
    const r = daySales.got[day] ??= lastRead('daySales', { date: day }), busy = daySales.loading.has(day), again = () => read(true);
    const head = (...x) => h('div', { class: 'mn-row' }, h('h2', { class: 'mn-card-title grow ds-title' }, micon('list'), isToday ? 'עסקאות היום' : `עסקאות ${+day.slice(8)}.${+day.slice(5, 7)}`), ...x);
    if (!r || (!r.list && busy)) return box.replaceChildren(head(), h('p', { class: 'muted' }, 'קורא את העסקאות מ-Nayax…'));
    if (r.off || r.refused) return box.replaceChildren(head(), h('p', { class: 'muted' }, r.off ? 'כדי לראות את העסקאות, חבר את הקופה (Nayax).' : 'Nayax דחו את הכניסה השמורה. צריך להתחבר מחדש.'),
      h('button', { class: 'button primary', type: 'button', onclick: () => nayaxDialog(again) }, 'חיבור לקופה'));
    if (!r.list) return box.replaceChildren(head(), h('p', { class: 'error' }, 'לא הצלחתי לקרוא את העסקאות מ-Nayax.'), h('button', { class: 'text', type: 'button', onclick: again }, 'נסה שוב'));
    box.replaceChildren(
      head(h('b', {}, money(r.total))),
      h('div', { class: 'mn-row' }, h('div', { class: 'grow' }, h('div', { class: 'mn-small muted' }, r.count === 1 ? 'מכירה אחת' : `${r.count} מכירות`, ` · נכון ל-${hhmm(r.at)}`), registerLine(busy, !!r.error, dayFinal(day, r.at), again))),
      r.list.length ? h('div', { class: 'ds-list' }, r.list.map((x) => h('div', { class: `ds-row${x.returned ? ' gone' : ''}` }, h('span', { class: 'ds-time' }, x.time),
        h('div', { class: 'grow' }, x.back ? pill('החזרה', 'danger') : null, x.returned ? pill('הוחזרה', 'neutral') : null, x.how ? pill(...PAID_HOW[x.how]) : null),
        h('b', { class: x.back ? 'error' : null }, ltr(money(x.amount)))))) : h('p', { class: 'muted' }, isToday ? 'עוד אין עסקאות היום.' : 'אין עסקאות ביום הזה.'));
  }
  daySales.draw = () => { if (box.isConnected) draw(); };
  clearInterval(daySales.timer);
  if (isToday) daySales.timer = setInterval(() => { if (!box.isConnected) clearInterval(daySales.timer); else if (!document.hidden && daySales.got[day]?.list && !dayFinal(day, daySales.got[day].at)) read(false); }, 60e3);
  draw();
  if (!(Date.now() - daySales.got[day]?.read < 60e3) && !(daySales.got[day]?.list && !daySales.got[day].error && dayFinal(day, daySales.got[day].at))) queueMicrotask(() => read(false));
  return box;
}

/** The notification of a sale of an unusual amount (owner, 2026-12-29; cloud/stock/bigsales.js): from what amount, and changing it. */
function bigSaleCard() {
  const a = cashFetch('misc', 'bigSale', 'saleAlert', {});
  const again = () => { delete cashState.misc.bigSale; render(); };
  const text = !a ? 'טוען…' : a.error ? 'לא הצלחתי לקרוא את ההגדרה.' : a.on ? `כשנרשמת בקופה מכירה של ${shekels(a.limit)} ומעלה, מגיעה התראה לטלפון תוך כמה דקות.` : 'ההתראה כבויה.';
  return h('section', { class: 'mn-card mn-stack' }, h('div', { class: 'mn-card-title' }, micon('cash'), 'התראה על מכירה חריגה'),
    h('div', { class: 'mn-row' }, h('div', { class: `grow${a?.error ? ' error' : ''}` }, text),
      !a ? null : h('button', { class: 'text', type: 'button', onclick: a.error ? again : () => bigSaleDialog(a) }, a.error ? 'נסה שוב' : a.on ? 'שינוי' : 'הפעלה')));
}
const shekels = (v) => `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })} ₪`;
function bigSaleDialog(a) {
  const limit = h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', value: String(a.limit) });
  const error = h('p', { class: 'error mn-small', hidden: true });
  const say = (text) => { error.textContent = text; error.hidden = !text; };
  const send = async (change) => {
    off.disabled = save.disabled = true; say('');
    try { cashState.misc.bigSale = await cashCall('saleAlert', change); dlg.close(); render(); } catch { say('השינוי לא נשמר. נסה שוב.'); off.disabled = save.disabled = false; }
  };
  const off = h('button', { class: 'text danger', type: 'button', hidden: !a.on || null, onclick: () => send({ on: false }) }, 'כיבוי ההתראה');
  const save = h('button', { class: 'text', type: 'button', onclick: () => {
    const v = num(limit.value);
    if (v >= 10 && v <= 1e6) send({ limit: v, on: true }); else { say('צריך סכום בין 10 ל-1,000,000 ₪.'); limit.focus(); }
  } }, a.on ? 'שמירה' : 'הפעלה');
  limit.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !save.disabled) save.click(); });
  const dlg = moneyDialog('התראה על מכירה חריגה', h('div', { class: 'mn-form' }, field('להתריע על מכירה מסכום של (₪)', limit), error), [off, h('span', { class: 'grow' }), closeBtn(), save]);
  limit.select();
}

/** A day opened on the money tab's daily register. */
const moneyDayLink = (d) => `#/money?tab=register&m=${d.slice(0, 7)}&d=${d}`;
/** The week and the month so far, on the balance tab. */
const weekAndMonthCard = (b, today) => h('section', { class: 'mn-card' }, weekAndMonth(b, today));

/** The business balance (Overview): tap for the balances and payments. */
function moneyOverview(b, today, paid, auto) {
  const bus = M.balance(b, M.BUSINESS, today, paid, auto);
  const due = M.outgoing(b, M.BUSINESS, today, paid, auto).reduce((x, [, r]) => x + r, 0);
  return h('a', { class: 'mn-card mn-overview', href: '#/balances' },
    h('div', { class: 'mn-overview-main' },
      h('div', { class: 'mn-label' }, micon('wallet'), 'מאזן עסק'),
      h('div', { class: 'mn-overview-value' + (bus < 0 ? ' neg' : '') }, money(bus)),
      h('div', { class: 'mn-small muted' }, `נזיל ${money(M.incoming(b, M.BUSINESS))} · עוד ירד ${money(due)}`)),
    h('span', { class: 'mn-chevron' }, '‹'));
}

/** The date as a pill with the days around it; tapped, the calendar (days up to today). */
function dayPill(day, today, go) {
  const picker = h('input', { type: 'date', class: 'mn-date-picker', value: day, max: today, tabindex: -1, 'aria-hidden': 'true', onchange: (e) => e.target.value && go(e.target.value) });
  const openPicker = () => { try { picker.showPicker(); } catch { picker.focus(); } };
  return h('div', { class: 'mn-date-pill' },
    h('button', { class: 'mn-step', title: 'יום קודם', onclick: () => go(M.addDays(day, -1)) }, '›'),
    h('button', { class: 'mn-date', title: 'בחר יום', onclick: openPicker }, ltr(dmy(day))), picker,
    h('button', { class: 'mn-step', title: 'יום הבא', disabled: day >= today || null, onclick: () => go(M.addDays(day, 1)) }, '‹'));
}

/** One day (DayEntryCard): two big fields, the total and save, the note on demand; the date opens a calendar. */
function dayEntryCard(b, day, today, go, m) {
  const ex = b.days[day] && !b.days[day].deleted ? b.days[day] : null;
  // What the book lacks of today, so far: shown in the fields, and saved only if typed over.
  const live = ex?.register != null && ex?.debts != null ? null : liveDay(day);
  const field = (label, k) => {
    const input = h('input', { class: 'mn-input', inputmode: 'decimal', value: amountText(ex?.[k] ?? live?.[k]), placeholder: '0' });
    const box = h('label', { class: 'mn-field' + (live && ex?.[k] == null ? ' live' : '') }, h('span', { class: 'mn-label' }, label), input);
    input.addEventListener('input', () => box.classList.remove('live'));
    // The amount to save: a number only shown so far is not the owner's.
    return [input, box, () => (box.classList.contains('live') ? null : num(input.value))];
  };
  const [reg, regBox, regNum] = field('קופה', 'register');
  const [debt, debtBox, debtNum] = field('חובות', 'debts');
  const note = h('input', { class: 'search mn-note', value: ex?.note ?? '', placeholder: 'הערה: חג, מלחמה…', hidden: !ex?.note || null });
  const noteToggle = ex?.note ? null : h('button', { class: 'text', onclick: () => { note.hidden = false; noteToggle.remove(); note.focus(); } }, '+ הערה');
  const sum = h('div', { class: 'mn-sum' }, money(M.dayTotal(ex ?? {})));
  // Save only when the amounts are valid and something changed (as the phone's button).
  const saveBtn = h('button', { class: 'primary mn-save', onclick: () => save() }, m.saving ? 'שומר…' : 'שמור');
  const update = () => {
    const r = num(reg.value), dd = num(debt.value);
    sum.textContent = money((Number.isNaN(r) ? 0 : r ?? 0) + (Number.isNaN(dd) ? 0 : dd ?? 0));
    const valid = !Number.isNaN(r) && !Number.isNaN(dd);
    const changed = regNum() !== (ex?.register ?? null) || debtNum() !== (ex?.debts ?? null) || note.value.trim() !== (ex?.note ?? '');
    saveBtn.disabled = !(valid && changed) || !!m.saving;
  };
  const save = () => {
    const r = regNum(), dd = debtNum();
    if (Number.isNaN(r) || Number.isNaN(dd)) return;
    const empty = r == null && dd == null && !note.value.trim();
    saveMoney((bk) => ({ ...bk, days: { ...bk.days, [day]: { date: day, register: r, debts: dd, note: note.value.trim() || null, at: Date.now(), ...(empty ? { deleted: true } : {}) } } }));
  };
  [reg, debt, note].forEach((i) => { i.addEventListener('input', update); i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !saveBtn.disabled) save(); }); });
  update();
  return h('section', { class: 'mn-entry' },
    h('div', { class: 'mn-entry-top' },
      h('div', { class: 'mn-entry-head' },
        h('div', { class: 'mn-entry-title' }, micon('cash'), day === today ? 'הקופה של היום' : `הקופה של יום ${dayLetter(day)}'`),
        h('div', { class: 'mn-small ' + (ex ? 'mn-ok' : 'muted') }, ex ? '✓ נרשם בספר' : 'עוד לא נרשם בספר')),
      dayPill(day, today, go)),
    h('div', { class: 'mn-fields' }, regBox, debtBox),
    live?.line,
    note,
    h('div', { class: 'mn-entry-bottom' },
      h('div', { class: 'mn-total' }, h('span', { class: 'mn-small muted' }, live ? 'סה"כ עד עכשיו' : 'סה"כ'), sum),
      noteToggle, saveBtn),
    ...registerParts(day, ex));
}

// --- the employees' register of the day, inside the day's card (owner, 2026-12-16) --------------
// The book's day first; below it the employees' close (with "into the book") and what was taken out
// of the register: each number shown once.
/** The employees' close and what they took out of [day]'s register; none without the shared list. */
function registerParts(day, ex) {
  if (!ordConfigured()) return [];
  const { r: d, busy, failed } = cashReading('days', day, 'day', { date: day });
  if (!d || d.error) return [h('div', { class: 'mn-sub' }, h('p', { class: d ? 'error' : 'muted' }, d ? d.error : 'טוען…'))];
  return [closePart(d, day, ex, busy || failed ? registerLine(busy, failed) : null), takenPart(d)];
}

/** The employees' close: its total, cash and debts; corrected or taken back; into the book with a tap. */
function closePart(d, day, ex, reading) {
  const c = d.close;
  // A Saturday or a closed holiday with no one in its shifts (owner, 2026-12-26; cash.js).
  const shut = d.shut;
  const head = h('div', { class: 'mn-row' }, h('div', { class: 'mn-sub-title grow' }, micon('cash'), 'סגירת העובדים'), reading, pill(c ? 'נסגרה' : shut ? 'החנות סגורה' : 'עוד לא נסגרה', c ? 'success' : 'neutral'));
  if (!c) {
    return h('div', { class: 'mn-sub' }, head,
      d.undone ? h('div', { class: 'mn-small muted' }, `הסגירה על ${money(d.undone.register)} בוטלה על ידי ${d.undone.name}${d.undone.at ? ` ב-${hhmm(d.undone.at)}` : ''}`) : null,
      h('button', { class: 'button outlined', onclick: () => closeDialog(d) }, 'סגירת קופה'));
  }
  // Into the book: the close's total, and as its debts the debts and what was taken out of the register (owner, 2026-12-14).
  const debts = Math.round(((c.debts ?? 0) + (d.taken ?? 0)) * 100) / 100 || null;
  const same = ex && (ex.register ?? null) === c.register && (ex.debts ?? null) === debts;
  const take = () => saveMoney((bk) => ({ ...bk, days: { ...bk.days, [day]: { date: day, register: c.register, debts, note: ex?.note ?? null, at: Date.now() } } }));
  const tile = (label, v) => h('div', { class: 'mn-tile' }, h('div', { class: 'mn-small muted' }, label), h('b', {}, v == null ? '—' : money(v)));
  return h('div', { class: 'mn-sub' }, head,
    h('div', { class: 'mn-tiles' }, tile('סה"כ קופה', c.register), tile('מתוכם מזומן', c.cash), tile('חובות', c.debts), tile('חוסרים', d.taken ?? 0),
      // The cash and the debts paid back, summed (owner, 2026-12-27); unknown until the cash is written.
      h('div', { class: 'mn-tile mn-tile-sum' }, h('div', { class: 'mn-small muted' }, 'סה"כ מזומן וחובות'), h('b', {}, c.cash == null ? '—' : money(Math.round((c.cash + (c.debts ?? 0)) * 100) / 100)))),
    h('div', { class: 'mn-small muted' }, `נסגרה על ידי ${c.mine ? 'אתה' : c.name}${c.at ? ` ב-${hhmm(c.at)}` : ''}`,
      c.edits?.length ? ` · תוקנה על ידי ${c.edits.at(-1).name}` : '', c.note ? ` · ${c.note}` : ''),
    zPart(day),
    d.taken ? h('div', { class: 'mn-small muted' }, 'בספר החובות כוללים את החוסרים: ', ltr(`${money(c.debts ?? 0)} + ${money(d.taken)} = ${money(debts)}`)) : null,
    h('div', { class: 'mn-row mn-sub-actions' },
      h('button', { class: 'text', onclick: () => closeDialog(d) }, 'תיקון'),
      h('button', { class: 'text danger', onclick: () => moneyDialog('לבטל את סגירת הקופה?', h('p', {}, 'אפשר לסגור אותה שוב אחר כך.'),
        [closeBtn(), h('button', { class: 'text danger', onclick: (e) => { e.currentTarget.closest('dialog').close(); empDayCall(d.date, 'closeUndo', {}); } }, 'ביטול סגירה')]) }, 'ביטול סגירה'),
      h('span', { class: 'grow' }),
      !state.money?.book ? null : same ? h('span', { class: 'mn-small mn-ok' }, '✓ בספר') : h('button', { class: 'primary', onclick: take }, ex ? 'עדכן בספר לפי הקופה' : 'הכנס לספר')));
}

// The employees' close against the register's Z (owner, 2026-12-29; cloud/stock/zcheck.js): the difference marked, nothing written.
const Z_WHAT = { cash: 'מזומן', card: 'אשראי', total: 'סה"כ' };
const Z_WHY = { swap: 'הסך הכל תואם: כנראה סכום שנרשם במזומן במקום באשראי, או להפך.', taken: 'ההפרש שווה לחוסרים: כנראה המזומן נרשם אחרי שהכסף יצא מהקופה.',
  debts: 'ההפרש שווה לחובות: כנראה הם נרשמו גם בתוך המזומן.' };
/** "חסר ₪50" / "עודף ₪50": the close beside the Z. */
const zDiff = (v) => [v < 0 ? 'חסר ' : 'עודף ', ltr(money(Math.abs(v)))];
const zOff = (x) => Math.abs(x.diff) >= 1;

/** In the close: matches the Z in a line, or the parts side by side with what differs. Nothing without a sign-in to Nayax. */
function zPart(day) {
  const ym = day.slice(0, 7), c = lastRead('day', { date: day })?.close, m = cashReading('misc', 'z' + ym, 'zCheck', { month: ym }, (r) => !!c && zMatches(r.days?.[day], c)).r;
  if (!m) return h('div', { class: 'mn-small muted' }, 'משווה ל-Z…');
  if (m.off || m.refused) return null;
  if (m.error) return h('div', { class: 'mn-row' }, h('span', { class: 'mn-small error grow' }, 'לא הצלחתי לקרוא את ה-Z מ-Nayax.'),
    h('button', { class: 'text', onclick: () => { delete cashState.misc['z' + day.slice(0, 7)]; render(); } }, 'נסה שוב'));
  const z = m.days[day];
  if (!z) return null;
  if (!z.z.length) return h('div', { class: 'mn-small muted' }, 'עוד אין Z ליום הזה, ולכן אין למה להשוות.');
  const name = `Z ${z.z.join(', ')}`;
  if (z.same) return h('div', { class: 'mn-small mn-ok' }, '✓ תואם ל-', ltr(name), z.rows.length < 2 ? ' (רק הסך הכל: לא נרשם כמה במזומן)' : '');
  return h('div', { class: 'mn-z' },
    h('div', { class: 'mn-row' }, h('b', { class: 'grow' }, 'השוואה ל-', ltr(name)), pill('יש הפרש', 'danger')),
    h('table', {}, h('thead', {}, h('tr', {}, ['', 'העובד', 'Z', 'הפרש'].map((x) => h('th', {}, x)))),
      h('tbody', {}, z.rows.map((x) => h('tr', {}, h('td', {}, Z_WHAT[x.what]), h('td', {}, ltr(money(x.close))), h('td', {}, ltr(money(x.z))),
        h('td', { class: zOff(x) ? 'mn-bad strong' : 'mn-ok' }, zOff(x) ? zDiff(x.diff) : '✓'))))),
    z.why ? h('div', { class: 'mn-small muted' }, Z_WHY[z.why]) : null);
}

/** In the month's days: ✓, or what differs from the Z. */
function zCell(z) {
  if (!z?.z.length) return h('td', {});
  return z.same ? h('td', { class: 'mn-ok' }, '✓') : h('td', { class: 'mn-bad nowrap' }, z.rows.filter(zOff).map((x) => h('div', {}, `${Z_WHAT[x.what]}: `, zDiff(x.diff))));
}

/**
 * Today until the employees close it (owner, 2026-12-29): the register's own total so far, read from Nayax
 * (cloud/stock/nayax.js), and as the debts what was taken out of the register, shown in the day's two
 * fields; marked as not closed yet, and never written into the book by themselves. Null: closed, shut, or
 * not today. {register, debts} (null: nothing yet, or not known) and the line that says so.
 */
function liveDay(day) {
  if (day !== M.todayIso() || !ordConfigured()) return null;
  const d = cashReading('days', day, 'day', { date: day }).r;
  if (!d || d.error || d.close || d.shut) return null;
  const { r: now, busy, failed } = cashReading('misc', 'now', 'registerNow', {});
  const again = () => { delete cashState.misc.now; cashFetch('misc', 'now', 'registerNow', { fresh: true }); render(); };
  const read = now && !now.off && !now.refused && !now.error && now.date === day;
  const [text, label, act] = !now ? ['קורא את הקופה…'] : now.off ? ['', 'הצג כאן את הקופה מ-Nayax', () => nayaxDialog()]
    : now.refused ? ['Nayax לא קיבלו את המייל או הסיסמה.', 'התחבר מחדש', () => nayaxDialog()]
    : now.error ? ['לא הצלחתי לקרוא את הקופה מ-Nayax.', 'נסה שוב', again]
    : [read ? `זמני, נכון ל-${hhmm(now.at)}` : '', 'רענן', again];
  return { register: read ? now.register || null : null, debts: d.taken || null,
    line: h('div', { class: 'mn-row mn-live' }, pill('הקופה עוד לא נסגרה', 'warning'), h('div', { class: 'grow' }, h('div', { class: `mn-small${now?.refused || now?.error ? ' error' : ''}` }, text), read ? registerLine(busy, failed) : null),
      label ? h('button', { class: 'text', disabled: busy || null, onclick: act }, label) : null) };
}

/** Why Nayax refused the sign-in, by the code in the server's words ("nayax refused 16"). */
function nayaxRefusal(message) {
  const code = /refused (.+)/.exec(message)?.[1];
  return { 16: 'Nayax ענו שהמייל או הסיסמה שגויים. לחץ "הצג" ובדוק שהסיסמה הוקלדה נכון.', 17: 'הסיסמה ב-Nayax פגה. צריך להחליף אותה באתר שלהם.',
    1008: 'Nayax העבירו את החשבון לכניסה החדשה שלהם, ולכן אי אפשר להתחבר מכאן.', 1010: 'החשבון חסום ב-Nayax.' }[code] ?? `Nayax דחו את הכניסה${code ? ` (קוד ${code})` : ''}.`;
}

/** The owner's sign-in to Nayax's back office, typed once: the server tries it and keeps it encrypted. [then]: what was asked for before it. */
function nayaxDialog(then = null) {
  const login = h('input', { class: 'search', type: 'email', dir: 'ltr', autocomplete: 'off' });
  const password = h('input', { class: 'search', type: 'password', dir: 'ltr', autocomplete: 'off' });
  const show = h('button', { class: 'text', type: 'button', onclick: () => { const on = password.type === 'password'; password.type = on ? 'text' : 'password'; show.textContent = on ? 'הסתר' : 'הצג'; } }, 'הצג');
  const error = h('p', { class: 'error mn-small', hidden: true });
  const save = h('button', { class: 'text', onclick: async () => {
    if (!login.value.trim()) { login.focus(); return; }
    if (!password.value) { password.focus(); return; }
    save.disabled = true; save.textContent = 'מתחבר…'; error.hidden = true;
    try {
      cashState.misc.now = await cashCall('registerLogin', { login: login.value.trim(), password: password.value });
      dlg.close(); render(); then?.();
    } catch (e) {
      error.textContent = /refused/.test(e.message) ? nayaxRefusal(e.message) : 'החיבור ל-Nayax לא הצליח. נסה שוב עוד מעט.';
      error.hidden = false; save.disabled = false; save.textContent = 'התחבר';
    }
  } }, 'התחבר');
  const dlg = moneyDialog('חיבור לקופה (Nayax)', h('div', { class: 'mn-form' },
    h('p', { class: 'muted mn-small' }, 'המייל והסיסמה שבהם נכנסים לאתר של Nayax. מקלידים פעם אחת, והם נשמרים מוצפנים בשרת.'),
    field('מייל', login), field('סיסמה', h('div', { class: 'mn-row' }, password, show)), error), [h('span', { class: 'grow' }), closeBtn(), save]);
  login.focus();
}

/** The money taken out of the register (the close's shortages), a row each; tapped, changed. */
function takenPart(d) {
  const all = [...d.entries].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  // Paid not out of the register (owner, 2026-12-16): below, apart, not in the shortages.
  // Products taken on the pay (owner, 2026-12-28): apart too, never the register's.
  const list = all.filter((e) => !e.off), goods = all.filter((e) => e.src === 'goods'), off = all.filter((e) => e.off && e.src !== 'goods');
  const sumOf = (xs) => Math.round(xs.reduce((t, e) => t + e.amount, 0) * 100) / 100;
  const row = (e) =>
      h('div', { class: 'mn-row cash-entry clickable', role: 'button', tabindex: 0, onclick: () => entryDialog(d, e) }, pill(cashKind(e), e.off ? 'neutral' : CASH_TONE[e.type]),
        h('div', { class: 'grow' }, goodsNames(e.goods) || e.note || (e.type === 'other' ? CASH_TYPE[e.type] : e.by),
          h('span', { class: 'mn-small muted' }, ' · ', [e.goods || e.note || e.type === 'other' ? (e.mine ? 'אתה' : e.by) : null, e.goods && e.note ? e.note : null, CASH_SRC[e.src], e.from ? `${e.from}–${e.to} (${hoursText(e.hours)})` : null,
            e.travel ? `שכר ${money(e.amount - e.travel)} + נסיעות ${money(e.travel)}` : null, e.offset ? `קוזזו מוצרים ${money(e.offset)}` : null, e.daily ? 'מקוזז מהשכר בסוף המשמרת' : null, hhmm(e.at)].filter(Boolean).join(' · '))),
        h('b', { class: e.off ? 'muted' : null }, money(e.amount)));
  return h('div', { class: 'mn-sub' },
    h('div', { class: 'mn-row' }, h('div', { class: 'mn-sub-title grow' }, micon('wallet'), 'כסף שיצא מהקופה (חוסרים)'), d.taken ? h('b', {}, money(d.taken)) : null),
    list.length ? list.map(row) : h('p', { class: 'mn-small muted' }, 'לא יצא כסף מהקופה ביום הזה.'),
    off.length ? [h('div', { class: 'mn-row' }, h('div', { class: 'mn-small muted strong grow' }, 'לא מהקופה (לא נכנס לחוסרים)'), h('b', { class: 'muted' }, money(sumOf(off)))), off.map(row)] : null,
    goods.length ? [h('div', { class: 'mn-row' }, h('div', { class: 'mn-small muted strong grow' }, 'מוצרים על חשבון השכר (לא מהקופה)'), h('b', { class: 'muted' }, money(sumOf(goods)))), goods.map(row)] : null,
    h('button', { class: 'text emp-add', onclick: () => entryDialog(d, null) }, '+ כסף שיצא מהקופה'));
}

// --- the employees (owner, 2026-12-14): their own tab ---------------------------------------
// Written by the employees on their page (web/stock.html) and kept by the shared stock function.
// The day, as the employees' "קופה" tab shows it, the owner changing all of it (money taken out, the close),
// is on the money tab's "קופה יומית" (owner, 2026-12-16). The "עובדים" tab: the month (the days, each employee's advances,
// wages and hours); and the team (their personal links and hourly rates). No shifts (owner,
// 2026-12-14). Each employee has a page of their own advances and daily wages, month by month. The
// bell and the count on the tab: what the employees wrote since last time.
const CASH_TYPE = { advance: 'מקדמה', wage: 'שכר יומי', other: 'אחר', manual: 'מקדמה ידנית' };
/** Where an advance's or a wage's money came from (owner, 2026-12-16), as the employees' page has it. */
const CASH_SRC = { debts: 'מזומן מהחובות', bit: 'ביט מלקוח', bank: 'העברה בנקאית מלקוח', dror: 'העברה מדרור', other: 'מקור אחר' };
/** Each source's icon (owner, 2026-12-16): drawn here (cash of debts a jar with money); Bit its logo, as the owner gave it. */
const SRC_SVG = {
  debts: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M8 9 9.6 3.4l6 1.7L14.4 9"/><circle cx="12.2" cy="6.1" r="1" fill="currentColor" stroke="none"/><path d="M4.5 9h15l-1.7 11.3a1.5 1.5 0 0 1-1.5 1.2H7.7a1.5 1.5 0 0 1-1.5-1.2L4.5 9z"/><circle cx="12" cy="13" r="1.7"/><circle cx="9.8" cy="17.2" r="1.7"/><circle cx="14.2" cy="17.2" r="1.7"/></svg>',
  bit: '<img src="img/bit.png" alt="">',
  bank: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 2 7v2h20V7L12 2zm0 2.2L17.5 7h-11L12 4.2zM4 11v6h2.5v-6H4zm5 0v6h2.5v-6H9zm4.5 0v6H16v-6h-2.5zm4.5 0v6h2.5v-6H18zM2 19v3h20v-3H2z"/></svg>',
  dror: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.7 0-8 1.3-8 4v2h11.3a6.5 6.5 0 0 1 .9-5.6c-1.6-.3-3.1-.4-4.2-.4zm9 -1.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zm.6 7v.8h-1.2v-.8c-.8-.2-1.4-.7-1.5-1.5h1.2c.1.4.4.6 1 .6s.9-.2.9-.5-.2-.5-1-.7c-1.1-.2-1.9-.6-1.9-1.5 0-.7.6-1.3 1.3-1.5v-.8h1.2v.8c.7.2 1.2.7 1.3 1.4h-1.2c-.1-.3-.4-.5-.8-.5s-.8.2-.8.5.3.4 1.1.6c1.1.3 1.8.6 1.8 1.6 0 .8-.6 1.3-1.4 1.5z"/></svg>',
  other: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>',
};
/** The sources as tiles, two a row, an icon each; "another source" the whole row (owner, 2026-12-16). */
function srcTiles(now, pick) {
  const el = h('div', { class: 'src-grid' }, Object.entries(CASH_SRC).map(([v, label]) => {
    const ic = h('span', { class: `src-ic src-${v}` });
    ic.innerHTML = SRC_SVG[v];
    return h('button', { type: 'button', class: now === v ? 'src-tile on' : 'src-tile', onclick: (e) => {
      pick(v); for (const b of el.children) b.classList.toggle('on', b === e.currentTarget);
    } }, ic, h('span', {}, label));
  }));
  return el;
}
/** What an entry is, in a word: products an employee took on the pay are an advance of their own kind (owner, 2026-12-28; cash.js takeGoods). */
const cashKind = (e) => (e.src === 'goods' ? 'מוצרים' : CASH_TYPE[e.type]);
const goodsNames = (goods) => (goods ?? []).map((x) => (x.qty > 1 ? `${x.name} ×${x.qty}` : x.name)).join(', ');
/** The products of an entry, a row each: its picture and quantity. */
const goodsRows = (goods) => h('div', { class: 'cash-goods' }, goods.map((x) => h('div', { class: 'mn-row' },
  x.image ? h('img', { src: x.image, alt: '', loading: 'lazy' }) : h('span', { class: 'ph' }),
  h('div', { class: 'grow' }, x.name), x.qty > 1 ? h('b', {}, ltr(`×${x.qty}`)) : null)));
const CASH_TONE = { advance: 'info', wage: 'success', other: 'warning', manual: 'primary' };
const cashState = { months: {}, days: {}, misc: {}, loading: new Set() };
const empPath = (hash) => /^#\/employees/.test(hash);
const EMP_SEEN = 'employees-seen-at';
/** The server's errors, as on the employees' page. */
const CASH_ERRORS = {
  'bad amount': 'הסכום לא תקין.', 'bad register': 'צריך לכתוב כמה בקופה בסך הכל.', 'cash over register': 'המזומן לא יכול להיות יותר מסך הקופה.',
  'bad hours': 'השעות לא תקינות: שעת הסיום צריכה להיות אחרי שעת ההתחלה.', 'bad employee': 'בחר עובד.', 'no rate': 'לעובד הזה עוד אין שכר שעתי. מגדירים אותו בדף העובד (צוות ← השם שלו).',
  'monthly': 'העובד מוגדר חודשי: הוא מקבל תלוש, בלי שכר יומי מהקופה.', 'no pay': 'מוגדר ללא שכר: אין לו שכר יומי מהקופה.', 'owner other only': 'הוא מסומן כבעלים: בלי מקדמה ובלי שכר יומי, רק "אחר".', 'daily no advance': 'העובד מוגדר יומי: בלי מקדמה, רק שכר יומי או "אחר".', 'bad travel': 'כתוב כמה דמי נסיעה ליום.', 'bad kind': 'בחר עובד יומי או חודשי.',
  'goods offset': 'המוצרים כבר קוזזו משכר יומי. כדי לשנות אותם, מחק קודם את השכר היומי.',
  'dup off': 'כבר נרשם באותו יום כסף מהסוג הזה שלא מהקופה.',
  'dup person': 'העובד הזה כבר נבחר לשם אחר בקובץ.', 'no file': 'קובץ הנוכחות כבר לא שם. רענן את המסך.', 'empty file': 'לא מצאתי עובדים בקובץ הנוכחות.',
  'other source': 'במקור אחר צריך לבחור אם הכסף יצא מהכנסות העסק, ולכתוב ממי או איך.',
};

let devCashOps = null, devSaleAlert = { limit: 1000, on: true };
/** Local testing only: the rules of cloud/stock/cash.js in the page, kept with the employees' page's test copy. */
async function devCash(op, body) {
  if (!devCashOps) {
    const C = await import('../cloud/stock/cash.js');
    const saved = JSON.parse(localGet('dev-cash') ?? '{"days":{},"schedule":null}');
    const keep = () => localSet('dev-cash', JSON.stringify(saved));
    devCashOps = C.cashOps({
      async getDay(d) { return saved.days[d] ? structuredClone(saved.days[d]) : null; },
      async updateDay(d, change) { const rec = structuredClone(saved.days[d] ?? { date: d }); const out = change(rec); saved.days[d] = { ...rec, date: d }; keep(); return out; },
      async daysBetween(a, b) { return Object.values(saved.days).filter((x) => x.date >= a && x.date <= b).map((x) => structuredClone(x)); },
      async getSchedule() { return saved.schedule && structuredClone(saved.schedule); },
      async shiftHours(d) { const S = await import('../cloud/stock/shifts.js'); return S.hoursOn(JSON.parse(localGet('dev-shifts') ?? '{}')[S.weekOf(d)], d); },
      async shutBetween(a, b) { const S = await import('../cloud/stock/shifts.js'); return S.closedDays(JSON.parse(localGet('dev-shifts') ?? '{}'), a, b, JSON.parse(localGet('dev-holidays') ?? 'null')); },
      async updateSchedule(change) { const rec = structuredClone(saved.schedule ?? {}); change(rec); saved.schedule = rec; keep(); },
      async getPay(m) { return saved.pay?.[m] ? structuredClone(saved.pay[m]) : null; },
      async updatePay(m, change) { const rec = change(saved.pay?.[m] ? structuredClone(saved.pay[m]) : null); saved.pay = { ...saved.pay, [m]: structuredClone(rec) }; keep(); return rec; },
      async staffList() { return structuredClone(ord.employees); },
    });
  }
  if (op === 'sales' || op === 'daySales' || op.startsWith('opening')) return (await import('./demo-nayax.js')).devNayax({ owner: true, name: 'בעלים', key: null }, op, body, ord.employees);
  // The register's numbers so far, made up: nothing here reaches Nayax.
  if (op === 'registerNow' || op === 'registerLogin') return { date: M.todayIso(), register: 770.5, cash: 40, at: Date.now() };
  if (op === 'payFresh') return { changed: false };
  if (op === 'saleAlert') return (devSaleAlert = { ...devSaleAlert, ...body });
  // The Z's, made up from the closes: one the same, then one of each difference.
  if (op === 'zCheck') {
    const Z = await import('../cloud/stock/zcheck.js');
    const off = [[0, 0], [0, -50], [30, 0], [0, 40]];
    return Z.zCheckOps(devCashOps.cashMonth, async () => ({ list: (await devCashOps.cashMonth({ owner: true }, body)).days.filter((d) => d.register != null).map((d, i) => {
      const [cash, card] = off[i % off.length];
      return { date: d.date, number: 512 + i, income: d.register + cash + card, tenders: [{ name: 'מזומן', amount: (d.cash ?? 0) + cash }] };
    }) })).zCheck({ owner: true }, body);
  }
  if (op === 'payNayax') {
    const shift = (d, from, to, hours) => ({ date: `${body.month}-${d}`, from, to, hours });
    op = 'payFile';
    body = { month: body.month, source: 'nayax', fileName: '', people: ord.employees.slice(0, 4).map((e, i) => ({ name: e.name, code: String(i + 1), hours: 40.5 + i * 13.25, missing: i === 1 ? 1 : 0,
      shifts: [shift('01', '06:30', '14:00', 7.5), i === 1 ? shift('02', '14:00', null, null) : shift('02', '14:00', '21:00', 7)] })) };
  }
  return structuredClone(await devCashOps[op]({ owner: true, name: 'בעלים', key: null }, body));
}
const cashCall = (op, body) => (ord.dev ? devCash(op, body) : ordCall(op, body));

/**
 * What was read last about the register, kept in this browser (owner, 2027-01-01): it stays on the screen
 * while it is read again, and nothing is hidden meanwhile. Under the day's date, so yesterday's numbers
 * are never shown as today's.
 */
const LAST_READ = { registerNow: () => M.todayIso(), daySales: (b) => b.date, day: (b) => b.date, sales: () => '', openings: (b) => b.month ?? '', zCheck: (b) => b.month, cashMonth: (b) => b.month };
const LAST_KEY = 'last-read:', LAST_MOST = 60;
const lastKeys = () => { try { return Object.keys(localStorage).filter((k) => k.startsWith(LAST_KEY)); } catch { return []; } };
const lastName = (op, body) => `${LAST_KEY}${op}-${LAST_READ[op](body)}`;
function lastRead(op, body) {
  if (!LAST_READ[op]) return undefined;
  let got = null;
  try { got = JSON.parse(localGet(lastName(op, body))); } catch { /* not ours */ }
  if (!got) return undefined;
  // Whether it was opened today: of that very day only.
  return op === 'openings' && got.day !== M.todayIso() ? { ...got.r, now: null } : got.r;
}
function keepRead(op, body, r) {
  if (!LAST_READ[op] || !r || r.off || r.refused || r.error) return;
  const text = JSON.stringify({ day: M.todayIso(), at: Date.now(), r });
  const old = lastKeys();
  if (old.length >= LAST_MOST) {
    const at = (k) => { try { return JSON.parse(localGet(k)).at ?? 0; } catch { return 0; } };
    old.sort((a, b) => at(a) - at(b)).slice(0, old.length - LAST_MOST + 1).forEach(localDel);
  }
  localSet(lastName(op, body), text);
}
/** What was read of [day] won't change any more, by the close known here; then it is read again only by hand. */
const dayFinal = (day, at) => M.isFinal(day, lastRead('day', { date: day })?.close?.at, at);
/** Each op's own: [r] is what was read last, [body] what was asked. */
const LAST_FINAL = {
  daySales: (r, b) => dayFinal(b.date, r.at),
  sales: (r) => dateOf(r.at) === M.todayIso(), // up to yesterday
  openings: (r, b) => (b.month && b.month < M.todayIso().slice(0, 7) ? dateOf(r.at).slice(0, 7) > b.month : dateOf(r.at) === M.todayIso() && (!!r.now?.open || dayFinal(M.todayIso(), r.at))),
  // Every close of the month was compared, as it is now, with a Z that is in.
  zCheck: (r, b) => !!(cashState.months[b.month] ?? lastRead('cashMonth', b))?.days?.every((d) => d.register == null || zMatches(r.days?.[d.date], d)),
};
const dateOf = (ms) => { const d = new Date(ms ?? 0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function zMatches(z, d) {
  const near = (a, b) => Math.abs((a ?? 0) - (b ?? 0)) < 0.01;
  return !!z?.z.length && z.same && near(z.rows.reduce((t, x) => t + x.close, 0), d.register) && (d.cash == null) === (z.rows.length < 2) && (d.cash == null || near(z.rows.find((x) => x.what === 'cash')?.close, d.cash));
}
const fromLast = new WeakSet();
const isFinalRead = (op, body, r) => !!r && !!LAST_FINAL[op]?.(r, body);

/** Being read now: turning; up to date: a check; or that it failed. The line is always there, so nothing moves. */
const registerLine = (busy, failed, final = false, again = null) => h('div', { class: `rd-line${failed && !busy ? ' error' : ''}`, role: 'status' },
  busy ? h('span', { class: 'spinner' }) : h('span', { 'aria-hidden': 'true' }, failed ? '✕' : '✓'), busy ? 'מייבא נתון מעודכן…' : failed ? 'הייבוא לא הצליח' : final ? 'נתון סופי' : 'מעודכן',
  again && !busy ? h('button', { class: 'text', type: 'button', onclick: again }, 'רענן') : null);
/** {r, busy, failed, final}: as cashFetch, and while there is no answer yet (or it failed), what was read last; what is final isn't asked for again. */
function cashReading(kind, k, op, body, final = (r) => isFinalRead(op, body, r)) {
  const store = cashState[kind], old = lastRead(op, body);
  // No longer final: the close was taken back, or changed.
  if (fromLast.has(store[k]) && !final(store[k])) delete store[k];
  if (!(k in store) && !cashState.loading.has(kind + k) && old && final(old)) { store[k] = old; fromLast.add(old); }
  const now = cashFetch(kind, k, op, body), busy = cashState.loading.has(kind + k);
  if (now && !now.error && !busy) return { r: now, busy: false, failed: false, final: final(now) };
  return { r: old ?? now, busy, failed: !busy && !!now?.error };
}

/** Reads it now, final or not: what was read last stays meanwhile. */
function readNow(kind, k, op, body) { delete cashState[kind][k]; cashFetch(kind, k, op, body); render(); }

/** Read once per visit to the money and employees screens (cashRefresh); drawn again when it comes. */
function cashFetch(kind, k, op, body) {
  const store = cashState[kind];
  if (k in store || cashState.loading.has(kind + k) || !ordConfigured()) return store[k];
  cashState.loading.add(kind + k);
  cashCall(op, body).then((r) => { store[k] = r; keepRead(op, body, r); }, (e) => { store[k] = { error: e.message }; })
    .finally(() => {
      cashState.loading.delete(kind + k);
      empBadgeUpdate();
      if (moneyPath(location.hash) || (empPath(location.hash) && !document.querySelector('dialog[open]'))) render();
    });
  return undefined;
}
const cashMonth = (ym) => cashFetch('months', ym, 'cashMonth', { month: ym });
const cashDay = (date) => cashFetch('days', date, 'day', { date });
/**
 * How each one is paid (owner, 2026-12-16): {staff: {key: {kind, travelPaid, travel}}, rates, travel
 * (a month's, the payslip's)}. Read once the list of employees is there: those not set yet get set.
 */
const cashStaff = () => (ord.state ? cashFetch('misc', 'staff', 'staff', { keys: empStaff().map((e) => e.key) }) : undefined);
const KIND_TEXT = { daily: 'עובד יומי', monthly: 'עובד חודשי', none: 'ללא שכר (בעלים)' };
/** The three kinds, for a choice (owner, 2026-12-16: the owner on the list is paid nothing). */
const KIND_SEG = [['daily', 'יומי'], ['monthly', 'חודשי'], ['none', 'ללא שכר']];
function cashRefresh() { cashState.months = {}; cashState.days = {}; cashState.misc = {}; debtState.got = {}; roster.w = undefined; reqs.list = undefined; reqs.got = {}; }

// --- customers' debts ("הקפה", owner 2026-12-16): as on the employees' page, to see and to delete -----
// As on the phone and the employees' page (cloud/stock/debts.js): who owes and how much, a new customer,
// bought on credit (items from the stock list), paid, a correction, a follow-up, a line edited, put away,
// and a customer deleted after asking.
const debtState = { got: {}, loading: new Set() };
let devDebtOps = null;
/** Local testing only: the rules of cloud/stock/debts.js in the page, kept with the employees' page's test copy. */
async function devDebts(op, body) {
  if (!devDebtOps) {
    const D = await import('../cloud/stock/debts.js');
    const saved = JSON.parse(localGet('dev-debts') ?? '{}');
    devDebtOps = D.debtOps(D.memoryDebts(saved, () => localSet('dev-debts', JSON.stringify(saved))));
  }
  return structuredClone(await devDebtOps[op]({ owner: true, name: 'בעלים', key: null }, body));
}
const debtCall = (op, body) => (ord.dev ? devDebts(op, body) : ordCall(op, body));
/** Read once per visit; drawn again when it comes. */
function debtFetch(k, op, body) {
  if (k in debtState.got || debtState.loading.has(k) || !ordConfigured()) return debtState.got[k];
  debtState.loading.add(k);
  debtCall(op, body).then((r) => { debtState.got[k] = r; }, (e) => { debtState.got[k] = { error: e.message }; })
    .finally(() => { debtState.loading.delete(k); if (empPath(location.hash) && !document.querySelector('dialog[open]')) render(); });
  return undefined;
}
const DEBT_KIND = { buy: ['קנה בהקפה', 'danger'], pay: ['שילם', 'success'], fix: ['תיקון', 'warning'], contact: ['פנייה', 'info'] };
const daysAgoText = (ms) => {
  const days = Math.round((new Date(new Date().toDateString()) - new Date(new Date(ms).toDateString())) / 864e5);
  return days <= 0 ? 'היום' : days === 1 ? 'אתמול' : `לפני ${days} ימים`;
};

/** The server's refusals, in words. */
const DEBT_ERRORS = { exists: 'כבר יש לקוח בשם הזה.', 'bad phone': 'מספר הטלפון לא תקין.', 'still owes': 'אי אפשר להעביר לארכיון לקוח שעוד חייב.',
  'no note': 'צריך לכתוב סיבה.', 'bad amount': 'הסכום לא תקין.', 'no name': 'כתוב את שם הלקוח.', 'unknown customer': 'הלקוח לא נמצא (אולי נמחק).', 'bad date': 'התאריך לא תקין. אפשר לבחור עד היום.', 'unknown line': 'הרישום כבר לא קיים (אולי נמחק).', 'unknown contact': 'הפנייה כבר לא קיימת (אולי נמחקה).' };
/** A change of a customer; the answer (the customer again) shows at once, the list is read again. False when refused. */
async function debtAct(op, body) {
  try {
    const r = await debtCall(op, body);
    delete debtState.got.list;
    if (r?.customer) debtState.got['c:' + r.customer.id] = r;
    render();
    return r ?? true;
  } catch (e) { alert(DEBT_ERRORS[e.message] ?? e.message); return false; }
}
const debtLink = (link, id) => `${link(4)}&c=${encodeURIComponent(id)}`;
const signedMoney = (kind, amount) => ltr((kind === 'pay' || amount < 0 ? '−' : '+') + money(Math.abs(amount)));
const itemsSum = (items) => Math.round((items ?? []).reduce((t, x) => t + (x.price ?? 0) * (x.qty ?? 1), 0) * 100) / 100;

/**
 * A line's items (owner, 2026-12-16), as on the phone: a search of the stock list, a product picked (its
 * name and picture) or a name not found added as it is; each with how many and one item's price, empty
 * until written. The same product again adds one. [onTotal] gets price × quantity summed on each change.
 */
/** [onItems]: a purchase's, each item taken or kept (owner, 2026-12-20); gets the items on each change. */
function debtItemsPicker(start, onTotal, onItems) {
  if (!ord.state && ordConfigured()) ordLoad();
  const items = (start ?? []).map((x) => ({ ...x }));
  const total = () => itemsSum(items);
  const q = h('input', { class: 'search', type: 'search', placeholder: 'חפש מוצר לפי שם או ברקוד…', autocomplete: 'off' });
  const finds = h('div', { class: 'dpick-finds', style: 'display:none' });
  const list = h('div', { class: 'dpick-list' });
  const pic = (src) => (src ? h('img', { class: 'dpick-pic', src, alt: '', loading: 'lazy' }) : h('span', { class: 'dpick-pic' }));
  const add = (x) => {
    const had = x.pid && items.find((y) => y.pid === x.pid);
    if (had) had.qty = Math.min(999, (had.qty ?? 1) + 1); else items.push({ pid: '', image: '', qty: 1, price: null, ...x });
    q.value = ''; showFinds(); draw(); onTotal?.(total()); q.focus();
  };
  function showFinds() {
    const t = q.value.trim();
    finds.replaceChildren();
    finds.style.display = t ? '' : 'none';
    if (!t) return;
    const s = ord.state;
    const found = s ? S.oneEach(s.products.filter((p) => !p.hidden && S.matches(p, t, s.supplier(p.sid)?.title ?? ''))).sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).slice(0, 6) : [];
    for (const p of found) finds.append(h('button', { class: 'dpick-row', type: 'button', onclick: () => add({ pid: p.id, name: S.shown(p), image: p.image || '', ...(p.price > 0 ? { price: p.price } : {}) }) }, pic(p.image), h('span', { class: 'grow' }, S.shown(p))));
    finds.append(h('button', { class: 'dpick-row muted', type: 'button', onclick: () => add({ name: t }) },
      !s ? 'רשימת המוצרים עוד נטענת. ' : '', found.length ? `לא ברשימה? הוסף "${t}" כפריט` : `לא נמצא מוצר. הוסף "${t}" כפריט`));
  }
  function draw() {
    list.replaceChildren(...items.map((x, i) => {
      const price = amountInput(x.price, 'מחיר ליח׳');
      price.classList.add('dpick-price');
      price.addEventListener('input', () => { const v = num(price.value); x.price = v > 0 ? v : null; onTotal?.(total()); });
      const step = (d) => { x.qty = Math.max(1, Math.min(999, (x.qty ?? 1) + d)); draw(); onTotal?.(total()); };
      const kept = onItems ? h('button', { class: 'held-chip' + (x.held ? ' on' : ''), type: 'button', onclick: () => { x.held = !x.held; draw(); } }, x.held ? 'נשמר לו בחנות' : 'הלקוח לקח') : null;
      return h('div', { class: 'dpick-item' }, pic(x.image), h('span', { class: 'grow' }, x.name), kept,
        h('span', { class: 'dpick-qty' },
          h('button', { type: 'button', 'aria-label': 'אחד פחות', disabled: (x.qty ?? 1) <= 1 || null, onclick: () => step(-1) }, '−'),
          h('b', {}, String(x.qty ?? 1)),
          h('button', { type: 'button', 'aria-label': 'עוד אחד', onclick: () => step(1) }, '+')),
        price,
        h('button', { class: 'icon-button', type: 'button', 'aria-label': 'הסר', title: 'הסר', onclick: () => { items.splice(i, 1); draw(); onTotal?.(total()); } }, oicon('delete', 18)));
    }));
    onItems?.(items);
  }
  q.addEventListener('input', showFinds);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finds.querySelector('button')?.click(); } });
  draw();
  return { el: h('div', { class: 'dpick' }, q, finds, list), items: () => items.map(({ pid, name, image, qty, price, held }) => ({ pid, name, image, qty: qty ?? 1, price, ...(held && onItems ? { held: true } : {}) })) };
}
/** The amount follows the items' prices while it is empty or still the last sum put in it; one typed by hand stays. */
function followAmount(input, last = null) {
  return (total) => {
    const now = num(input.value);
    if (now == null || now === last) { input.value = total ? amountText(total) : ''; last = total || null; }
  };
}

/**
 * A new customer (and maybe what they bought now), or one's details changed: then also the lines of the
 * debt, newest first, each opened to edit or delete (and back here after), and the customer deleted (owner, 2026-12-16).
 */
function debtCustomerDialog(link, ex) {
  const nameIn = h('input', { class: 'search', value: ex?.name ?? '', placeholder: 'שם הלקוח' });
  const phoneIn = h('input', { class: 'search', type: 'tel', value: ex?.phone ?? '', placeholder: 'לא חובה', style: 'direction:ltr;text-align:end' });
  const noteIn = h('input', { class: 'search', value: ex?.note ?? '', placeholder: 'לא חובה' });
  const amountIn = amountInput(null, 'לא חובה');
  // Took it, or it is kept in the store for them (owner, 2026-12-20); took when not said. With items, each one.
  let held = false;
  const heldRow = ex ? null : field('המוצר', heldSeg(held, (v) => { held = v; }));
  // The purchase is its items' prices; an advance paid on it comes off the debt (owner, 2026-12-20).
  const sumLine = h('div', { class: 'mn-small muted' });
  const sums = () => {
    const total = itemsSum(picker?.items()), paid = num(amountIn.value) || 0;
    sumLine.textContent = total || paid ? `סה"כ הקנייה ${money(total)}${paid ? ` · מקדמה ${money(paid)}` : ''} · חוב ${money(Math.round((total - paid) * 100) / 100)}` : '';
  };
  const picker = ex ? null : debtItemsPicker([], sums, (its) => { heldRow.style.display = its.length ? 'none' : ''; });
  amountIn.addEventListener('input', sums);
  const save = h('button', { class: 'text', type: 'button', onclick: async (e) => {
    const name = nameIn.value.trim();
    if (!name) { nameIn.focus(); return; }
    const paid = num(amountIn.value), amount = ex ? null : itemsSum(picker.items());
    if (!ex && (Number.isNaN(paid) || paid < 0)) { amountIn.focus(); alert('הסכום לא תקין.'); return; }
    if (!ex && picker.items().length && !amount) { alert('כתוב מחיר לפריטים.'); return; }
    if (!ex && paid > amount && !confirm(`המקדמה (${money(paid)}) גדולה מסכום הקנייה (${money(amount)}). להמשיך? היתרה תהיה זכות לטובת הלקוח.`)) return;
    const r = await debtAct('debtCustomer', { id: ex?.id, name, phone: phoneIn.value.trim(), limit: null, note: noteIn.value.trim(), ...(ex ? {} : { amount: amount || null, paid: paid || null, items: picker.items(), held: picker.items().length ? picker.items().some((x) => x.held) : held }) });
    if (!r) return;
    e.target.closest('dialog').close();
    if (!ex) location.hash = debtLink(link, r.customer.id);
  } }, ex ? 'שמור' : 'הוסף');
  ordDialog(ex ? 'פרטי הלקוח' : 'לקוח חדש בהקפה', h('div', { class: 'mn-form' },
    field('שם', nameIn), field('טלפון (לתזכורת בוואטסאפ)', phoneIn),
    picker ? field('פריטים שלקח', picker.el) : null,
    ex ? null : field('סכום מקדמה ששולמה', amountIn),
    ex ? null : sumLine,
    heldRow,
    field('הערה', noteIn),
    ex ? [h('h3', {}, 'רישומי החוב'),
      ex.entries.length ? h('div', { class: 'mn-small muted' }, 'לחיצה על רישום פותחת אותו לעריכה או למחיקה.') : h('p', { class: 'muted' }, 'אין עדיין רישומים.'),
      [...ex.entries].sort((a, b) => b.at - a.at).map((x) => h('button', { class: 'ord-emp debt-line', type: 'button', onclick: (e) => {
        e.currentTarget.closest('dialog').close();
        debtEntryDialog(ex, x.kind, x, (c) => debtCustomerDialog(link, c));
      } },
        pill(DEBT_KIND[x.kind][0], DEBT_KIND[x.kind][1]),
        h('div', { class: 'grow' }, h('div', {}, x.note || (x.items?.length ? x.items.map((i) => i.name).join(', ') : DEBT_KIND[x.kind][0])),
          h('div', { class: 'mn-small muted' }, `${x.name} · ${whenText(x.at)}${x.held ? ' · שמור בחנות' : ''}`)),
        h('b', {}, signedMoney(x.kind, x.amount)))),
      // The follow-ups, a WhatsApp reminder's too, each deleted after asking (owner, 2026-12-16).
      ex.contacts.length ? [h('h3', {}, 'פניות'), h('div', { class: 'mn-small muted' }, 'לחיצה על פנייה פותחת אותה לעריכה או למחיקה.'),
        [...ex.contacts].sort((a, b) => b.at - a.at).map((x) => h('button', { class: 'ord-emp debt-line', type: 'button', onclick: (e) => {
          e.currentTarget.closest('dialog').close();
          debtContactDialog(ex, x, (c) => debtCustomerDialog(link, c));
        } },
          pill(DEBT_KIND.contact[0], DEBT_KIND.contact[1]),
          h('div', { class: 'grow' }, h('div', {}, x.note), h('div', { class: 'mn-small muted' }, `${x.name} · ${whenText(x.at)}`))))] : null,
      h('button', { class: 'button outlined ord-wide danger-text', type: 'button', onclick: (e) => { e.currentTarget.closest('dialog').close(); debtCustomerDelete(link, ex); } },
        oicon('delete'), 'מחק לקוח')] : null), [closeBtn(), save], 'debt-dialog');
  if (!ex) nameIn.focus();
}

/** A follow-up deleted, after asking (owner, 2026-12-16); back to editing it on "ביטול". [done]: as in debtContactDialog. */
function debtContactDelete(c, x, done) {
  ordDialog('למחוק את הפנייה?', h('div', { class: 'mn-form' }, h('div', {},
    `"${x.note}", נרשמה על ידי ${x.name} · ${whenText(x.at)}. הפנייה תימחק מההיסטוריה${x.extends ? ', והארכת הזמן לתשלום שנרשמה בה תבוטל' : ''}.`)),
  [dlgButton('ביטול', () => debtContactDialog(c, x, done)), dlgButton('כן, מחק', async () => {
    const r = await debtAct('debtContactDelete', { id: c.id, contact: x.id });
    if (r) done?.(r.customer ?? c);
  }, 'text danger')]);
}

/** The customer deleted, owing or not, after asking (owner, 2026-12-16); back to their details on "ביטול". */
function debtCustomerDelete(link, c) {
  ordDialog(`למחוק את ${c.name}?`,
    h('p', {}, c.balance > 0
      ? `הלקוח עדיין חייב ${money(c.balance)}. אחרי המחיקה החוב לא ייספר יותר בסך החובות, והלקוח וההיסטוריה שלו לא יופיעו יותר.`
      : 'הלקוח וההיסטוריה שלו לא יופיעו יותר ברשימה.'),
    [dlgButton('ביטול', () => debtCustomerDialog(link, c)), dlgButton('כן, מחק', async () => {
      try { await debtCall('debtDelete', { id: c.id }); }
      catch (e) { alert(DEBT_ERRORS[e.message] ?? e.message); return; }
      debtState.got = {};
      location.hash = link(4);
    }, 'text danger')]);
}

/** A purchase taken by the customer (the default) or kept in the store for them (owner, 2026-12-20). */
const heldSeg = (now, pick) => segRow([[false, 'הלקוח לקח'], [true, 'נשמר לו בחנות']], now, pick);

/** A time's day, YYYY-MM-DD. */
const isoDay = (ms) => new Date(ms).toLocaleDateString('en-CA');
/** The day an event happened, to put right (owner, 2027-01-01): up to today. */
const debtDayInput = (x) => h('input', { class: 'search', type: 'date', value: isoDay(x.at), max: isoDay(Date.now()) });
/**
 * Bought on credit, paid back, a correction (plus or minus, with its reason); or [ln], one written already,
 * edited. [done]: opened from the customer's details, which it goes back to (with the customer as now) after.
 */
function debtEntryDialog(c, kind, ln, done) {
  const dayIn = ln ? debtDayInput(ln) : null;
  let sign = ln && ln.amount < 0 ? -1 : 1;
  let held = !!ln?.held;
  const amountIn = amountInput(ln ? Math.abs(ln.amount) : null);
  const noteIn = h('input', { class: 'search', value: ln?.note ?? '', placeholder: kind === 'fix' ? 'חובה: מה תוקן ולמה' : kind === 'buy' ? 'לא חובה, למשל: ישלם ביום חמישי' : 'לא חובה, למשל: מזומן' });
  const heldRow = kind === 'buy' ? field('המוצר', heldSeg(held, (v) => { held = v; })) : null;
  const picker = kind === 'pay' ? null : debtItemsPicker(ln?.items, followAmount(amountIn, ln && itemsSum(ln.items) === Math.abs(ln.amount) ? Math.abs(ln.amount) : null),
    kind === 'buy' ? (its) => { heldRow.style.display = its.length ? 'none' : ''; } : null);
  // The debt as it would be without this line, for the warning when it is edited.
  const base = c.balance - (ln ? (ln.kind === 'pay' ? -ln.amount : ln.amount) : 0);
  const title = ln ? `עריכת רישום: ${DEBT_KIND[kind][0]}` : { buy: `${c.name} קנה בהקפה`, pay: `${c.name} שילם`, fix: 'תיקון טעות' }[kind];
  const save = h('button', { class: 'text', type: 'button', onclick: async (e) => {
    const amount = num(amountIn.value);
    if (!(amount > 0)) { amountIn.focus(); alert('כתוב סכום.'); return; }
    if (dayIn && !dayIn.value) { dayIn.focus(); alert('בחר תאריך.'); return; }
    if (kind === 'fix' && !noteIn.value.trim()) { noteIn.focus(); alert('כתוב מה תוקן ולמה.'); return; }
    if (kind === 'pay' && amount > base && !confirm(`הלקוח חייב רק ${money(base)}. לרשום תשלום של ${money(amount)}? היתרה תהיה זכות לטובתו.`)) return;
    const line = { amount: kind === 'fix' ? sign * amount : amount, note: noteIn.value.trim(), items: picker ? picker.items() : (ln?.items ?? []), ...(kind === 'buy' ? { held: picker.items().length ? picker.items().some((x) => x.held) : held } : {}) };
    const r = await debtAct(ln ? 'debtEntryEdit' : 'debtEntry', { id: c.id, ...(ln ? { entry: ln.id, date: dayIn.value } : { kind }), ...line });
    if (!r) return;
    e.target.closest('dialog').close();
    done?.(r.customer ?? c);
  } }, ln ? 'שמור' : 'רשום');
  ordDialog(title, h('div', { class: 'mn-form' },
    h('div', { class: 'mn-small muted' }, ln ? `נרשם על ידי ${ln.name} · ${whenText(ln.at)}. מה שהיה לפני העריכה נשמר.` : `חוב כרגע: ${money(c.balance)} · כל העובדים יראו את הרישום ומי רשם אותו.`),
    kind === 'fix' ? segRow([[1, 'להוסיף לחוב'], [-1, 'להוריד מהחוב']], sign, (v) => { sign = v; }) : null,
    picker ? field('פריטים שלקח', picker.el) : null,
    heldRow,
    field('סכום', amountIn),
    dayIn ? field('תאריך', dayIn) : null,
    field(kind === 'fix' ? 'סיבה' : 'הערה', noteIn)), [ln ? dlgButton('מחק רישום', () => debtLineDelete(c, ln, done), 'text danger') : null, done ? dlgButton('ביטול', () => done(c)) : closeBtn(), save], 'debt-dialog');
  (picker && !ln ? picker.el.querySelector('input') : amountIn).focus();
}

/** One line deleted, after asking (owner, 2026-12-16): off the history and the debt; back to editing it on "ביטול". */
function debtLineDelete(c, ln, done) {
  ordDialog('למחוק את הרישום?', h('div', { class: 'mn-form' }, h('div', {},
    `${DEBT_KIND[ln.kind][0]} של ${money(Math.abs(ln.amount))}, נרשם על ידי ${ln.name} · ${whenText(ln.at)}. הרישום יימחק מההיסטוריה והחוב יחושב בלעדיו.`)),
  [dlgButton('ביטול', () => debtEntryDialog(c, ln.kind, ln, done)), dlgButton('כן, מחק', async () => {
    const r = await debtAct('debtEntryDelete', { id: c.id, entry: ln.id });
    if (r) done?.(r.customer ?? c);
  }, 'text danger')]);
}

/** A follow-up with the customer: a call, a message, what they said. */
/**
 * A follow-up with the customer: a call, a message, what they said; or [x], one written already, its words
 * edited or deleted (owner, 2026-12-16). [done]: opened from the customer's details, which it goes back to after.
 */
function debtContactDialog(c, x, done) {
  const noteIn = h('textarea', { class: 'search', rows: 3, placeholder: 'למשל: התקשרתי, הבטיח לבוא לשלם ביום חמישי' });
  if (x) noteIn.value = x.note;
  const dayIn = x ? debtDayInput(x) : null;
  const save = h('button', { class: 'text', type: 'button', onclick: async (e) => {
    const note = noteIn.value.trim();
    if (!note) { noteIn.focus(); return; }
    if (dayIn && !dayIn.value) { dayIn.focus(); alert('בחר תאריך.'); return; }
    const r = x && note === x.note && dayIn.value === isoDay(x.at) ? { customer: c } : await debtAct(x ? 'debtContactEdit' : 'debtContact', { id: c.id, note, ...(x ? { contact: x.id, date: dayIn.value } : {}) });
    if (!r) return;
    e.target.closest('dialog').close();
    done?.(r.customer ?? c);
  } }, x ? 'שמור' : 'רשום');
  ordDialog(x ? 'עריכת פנייה' : `פנייה ל${c.name}`, h('div', { class: 'mn-form' },
    h('div', { class: 'mn-small muted' }, x ? `נרשמה על ידי ${x.name} · ${whenText(x.at)}. מה שהיה לפני העריכה נשמר.` : 'כך כולם יודעים מי דיבר איתו ומה סוכם.'),
    field('מה היה', noteIn), dayIn ? field('תאריך', dayIn) : null),
  [x ? dlgButton('מחק פנייה', () => debtContactDelete(c, x, done), 'text danger') : null, done ? dlgButton('ביטול', () => done(c)) : closeBtn(), save]);
  noteIn.focus();
}

/** The icons on a customer's buttons (owner, 2026-12-16), as on the phone: a call, WhatsApp (its own green), a follow-up. */
const DEBT_ICON = {
  call: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg>',
  whatsapp: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#25D366" d="M12 1.5a10.5 10.5 0 1 1-5.2 19.6L1.5 22.5l1.45-5.1A10.5 10.5 0 0 1 12 1.5z"/><g transform="translate(5.6 5.6) scale(.53)"><path fill="#fff" d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></g></svg>',
  contact: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z"/></svg>',
};
function debtIcon(name) {
  const span = document.createElement('span');
  span.className = 'iicon debt-icon';
  span.innerHTML = DEBT_ICON[name];
  return span;
}

/** A WhatsApp message to the customer with what they owe; written down as a follow-up. */
function debtRemind(c) {
  const digits = c.phone.replace(/\D/g, '');
  const intl = c.phone.startsWith('+') ? digits : digits.startsWith('0') ? '972' + digits.slice(1) : digits;
  open(`https://wa.me/${intl}?text=${encodeURIComponent(`שלום ${c.name}, תזכורת ידידותית מהחנות: היתרה הפתוחה שלך היא ${money(c.balance)}. תודה!`)}`, '_blank');
  debtAct('debtContact', { id: c.id, note: `נשלחה תזכורת בוואטסאפ על ${money(c.balance)}` });
}

/** The debts tab, as on the phone: the customers who owe (the oldest debt first), then the rest; one open by [id]. */
function debtsTab(link) {
  const d = debtFetch('list', 'debts', {});
  // Among those who owe: a running number [n] and the date the debt was opened (owner, 2026-12-16).
  const sinceText = (ms) => { const d = new Date(ms); return `חוב מ-${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)} (${daysAgoText(ms)})`; };
  const row = (c, n) => h('a', { class: 'ord-emp debt-row', href: debtLink(link, c.id), 'data-find': `${c.name} ${c.phone}`.toLowerCase(), 'data-archived': c.archived && c.balance <= 0 ? '1' : null },
    n ? h('span', { class: 'debt-idx' }, String(n)) : null,
    h('span', { class: 'grow' }, h('div', { class: 'strong' }, c.name),
      h('div', { class: 'mn-small muted' }, [c.balance > 0 && c.since ? sinceText(c.since) : null,
        c.lastContact ? `פנייה אחרונה: ${daysAgoText(c.lastContact.at)}, ${c.lastContact.name}` : c.balance > 0 ? 'עוד לא פנו אליו' : null,
        c.archived && c.balance <= 0 ? 'בארכיון' : null].filter(Boolean).join(' · ')),
      c.held ? h('span', { class: 'held-badge' }, 'יש לו פריטים שמורים בחנות') : null),
    h('b', { class: c.balance > 0 ? 'danger-text' : '' }, money(c.balance)));
  // The search hides rows without drawing again (the input keeps its focus); archived ones show only in a search.
  const search = h('input', { class: 'search', type: 'search', placeholder: 'חפש לקוח לפי שם או טלפון…', autocomplete: 'off', oninput: (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const r of e.target.closest('section').querySelectorAll('.debt-row')) r.style.display = (q ? r.dataset.find.includes(q) : !r.dataset.archived) ? '' : 'none';
  } });
  const owing = d?.customers?.filter((c) => c.balance > 0) ?? [];
  const clear = d?.customers?.filter((c) => c.balance <= 0) ?? [];
  const archived = clear.filter((c) => c.archived).length;
  return h('section', { class: 'card cc-card' },
    h('div', { class: 'card-title cc-title' }, h('span', { class: 'card-icon' }, micon('card')), h('h2', {}, 'חובות לקוחות')),
    !d ? h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })) : d.error ? h('p', { class: 'error' }, d.error) : [
      h('p', {}, 'סה"כ חובות: ', h('b', {}, money(d.owed)), ` · ${owing.length} לקוחות חייבים`),
      search,
      h('button', { class: 'button outlined ord-wide', type: 'button', onclick: () => debtCustomerDialog(link, null) }, oicon('add'), 'הוסף חוב לקוח'),
      h('h3', {}, 'חייבים'),
      owing.length ? owing.map((c, i) => row(c, i + 1)) : h('p', { class: 'muted' }, 'אף לקוח לא חייב כרגע.'),
      clear.length ? [h('h3', {}, 'בלי חוב'), clear.map((c) => { const r = row(c); if (c.archived) r.style.display = 'none'; return r; })] : null,
      archived ? h('p', { class: 'mn-small muted' }, `${archived} לקוחות בארכיון (מופיעים בחיפוש)`) : null,
    ]);
}

/** One customer: what they owe, the actions, every line with what they took and who wrote it (a line opens to edit). */
function debtCustomerCard(link, id) {
  const r = debtFetch('c:' + id, 'debt', { id });
  const back = h('a', { href: link(4) }, '→ כל הלקוחות');
  if (!r) return h('section', { class: 'card cc-card' }, back, h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })));
  if (r.error) return h('section', { class: 'card cc-card' }, back, h('p', { class: 'error' }, DEBT_ERRORS[r.error] ?? r.error));
  const c = r.customer;
  const btn = (label, onclick, cls = 'button outlined') => h('button', { class: cls, type: 'button', onclick }, label);
  const lines = [...c.entries.map((e) => ({ ...e, type: e.kind })), ...c.contacts.map((x) => ({ ...x, type: 'contact' }))].sort((a, b) => b.at - a.at);
  // What was owed after each line, oldest first, for the timeline.
  const after = {};
  [...c.entries].sort((a, b) => a.at - b.at).reduce((t, e) => (after[e.id] = Math.round((t + (e.kind === 'pay' ? -e.amount : e.amount)) * 100) / 100), 0);
  const items = (list) => (list?.length ? h('div', { class: 'debt-items' }, list.map((x) => h('div', {},
    x.image ? h('img', { class: 'dpick-pic', src: x.image, alt: '', loading: 'lazy' }) : h('span', { class: 'dpick-pic' }),
    h('span', { class: 'grow mn-small' }, x.name, x.held ? [' ', h('span', { class: 'held-badge' }, 'שמור בחנות')] : null),
    x.qty > 1 || x.price != null ? h('b', { class: 'mn-small' }, ltr([x.qty > 1 ? `${x.qty} × ` : '', x.price != null ? money(x.price) : ''].join('').trim())) : null))) : null);
  return h('section', { class: 'card cc-card' },
    back,
    h('div', { class: 'card-title cc-title' }, h('h2', { class: 'grow' }, c.name), btn('עריכה', () => debtCustomerDialog(link, c), 'text')),
    h('p', { class: 'muted' }, c.phone ? h('a', { href: `tel:${c.phone}` }, ltr(c.phone)) : 'אין טלפון'),
    h('p', {}, 'חוב כרגע: ', h('b', { class: c.balance > 0 ? 'danger-text' : '' }, money(c.balance)),
      c.balance > 0 && c.since ? ` · חוב פתוח מ${daysAgoText(c.since)}` : ''),
    // Kept in the store for them (owner, 2026-12-20).
    c.held ? h('p', {}, h('span', { class: 'held-badge' }, c.held === 1 ? 'פריט אחד שמור לו בחנות' : `${c.held} פריטים שמורים לו בחנות`)) : null,
    c.note ? h('p', { class: 'mn-small muted' }, c.note) : null,
    h('div', { class: 'debt-actions' },
      btn('+ הוספת פריטים', () => debtEntryDialog(c, 'buy'), 'button primary'),
      btn('שילם', () => debtEntryDialog(c, 'pay'), 'button primary debt-pay'),
      btn([debtIcon('contact'), 'תיעוד פנייה'], () => debtContactDialog(c)),
      // A call when there is a phone (owner, 2026-12-16).
      c.phone ? btn([debtIcon('call'), 'התקשר'], () => { location.href = `tel:${c.phone}`; }) : null,
      c.phone && c.balance > 0 ? btn([debtIcon('whatsapp'), 'תזכורת בוואטסאפ'], () => debtRemind(c)) : null,
      c.balance <= 0 ? btn(c.archived ? 'החזר לרשימה' : 'העבר לארכיון (שילם הכל)', () => debtAct('debtArchive', { id: c.id, archived: !c.archived })) : null),
    h('h3', {}, 'היסטוריה'),
    // A timeline (owner, 2026-12-16): the last event on top, down to where it started; what was owed after each line.
    h('p', { class: 'mn-small muted' }, lines.length ? 'מהאירוע האחרון (למעלה) ועד הפתיחה (למטה). העיפרון פותח אירוע לעריכה, ושם אפשר גם למחוק אותו.' : 'אין עדיין רישומים.'),
    h('div', { class: 'tl' },
      lines.map((x, i) => {
        const line = x.type !== 'contact';
        // Each event has its own edit, a tap on it too; deleted only from inside it (owner, 2027-01-01).
        const edit = () => (line ? debtEntryDialog(c, x.kind, x) : debtContactDialog(c, x));
        const was = x.edited ? [line ? signedMoney(x.type, x.edited.was.amount) : null, x.edited.was.at && isoDay(x.edited.was.at) !== isoDay(x.at) ? whenText(x.edited.was.at) : null].filter(Boolean) : [];
        return h('div', { class: `tl-ev opens ${x.type}${i === 0 ? ' last' : ''}`, onclick: edit },
          h('span', { class: 'tl-dot' }),
          h('div', { class: 'tl-body' },
            h('div', { class: 'tl-top' }, pill(DEBT_KIND[x.type][0], DEBT_KIND[x.type][1]),
              i === 0 ? h('span', { class: 'tl-badge' }, 'האחרון') : null,
              x.held ? h('span', { class: 'held-badge' }, 'שמור בחנות') : null,
              line ? h('b', { class: 'tl-amt' }, signedMoney(x.type, x.amount)) : null),
            x.note ? h('div', { class: 'tl-note' }, x.note) : null,
            line ? items(x.items) : null,
            h('div', { class: 'tl-foot' },
              h('div', {},
                h('div', { class: 'mn-small muted' }, `${x.name} · ${whenText(x.at)}`),
                x.edited ? h('div', { class: 'mn-small muted' }, `נערך על ידי ${x.edited.name} · ${whenText(x.edited.at)}`, was.length ? [' (לפני העריכה: ', was.flatMap((w, j) => (j ? [', ', w] : [w])), ')'] : null) : null,
                line ? h('div', { class: 'mn-small muted' }, 'חוב אחרי זה: ', money(after[x.id])) : null),
              h('button', { class: 'tl-act', type: 'button', 'aria-label': 'עריכה', title: 'עריכה', onclick: (e) => { e.stopPropagation(); edit(); } }, oicon('edit', 20)))));
      }),
      h('div', { class: 'tl-ev start' }, h('span', { class: 'tl-dot' }),
        h('div', { class: 'tl-body' }, h('div', { class: 'tl-note' }, 'ההתחלה: הלקוח נפתח'),
          h('div', { class: 'mn-small muted' }, `${c.created.name} · ${whenText(c.created.at)}`)))));
}

// --- the week's shifts and the requests (owner, 2026-12-16: as on the phone's employees' tab) ----
// As on the employees' page (web/stock.html) and the phone (RosterUi.kt, RequestsUi.kt): the week's
// shifts, built and changed by everyone, a morning and an evening a day, one employee a shift; and the
// customers' requests, the suggestions for products and for working better. Rules in cloud/stock/shifts.js
// and cloud/stock/requests.js; the owner is a person there too (key "owner").
const OWNER_ME = { owner: true, name: 'בעלים', key: null };
let devShiftOps = null, devReqOps = null;
/** Local testing only: the rules in the page, kept with the employees' page's test copy. */
async function devShifts(op, body) {
  if (!devShiftOps) {
    const SH = await import('../cloud/stock/shifts.js');
    const saved = JSON.parse(localGet('dev-shifts') ?? '{}');
    const born = JSON.parse(localGet('dev-birthdays') ?? '{}'); // {key: "1999-04-19"}
    const staff = [{ key: 'dev-dana-000000000000', name: 'דנה' }, { key: 'dev-avi-0000000000000', name: 'אבי' }, ...ord.employees.filter((e) => e.active)].map((p) => ({ key: p.key, name: p.name, birthday: born[p.key] ?? null }));
    devShiftOps = SH.shiftOps(SH.memoryShifts(saved, staff, () => localSet('dev-shifts', JSON.stringify(saved))), async () => {}, devClock(), async () => JSON.parse(localGet('dev-holidays') ?? 'null'));
  }
  return structuredClone(await devShiftOps[op](OWNER_ME, body));
}
/** &today=2027-04-20 in the address: as on that day. */
const devClock = () => { const d = new URLSearchParams(location.search).get('today'); return d ? () => ({ date: d, minutes: 600 }) : undefined; };
async function devHolidays(op, body) {
  const H = await import('../cloud/stock/holidays.js');
  const saved = JSON.parse(localGet('dev-holidays') ?? '{}');
  return structuredClone(await H.holidayOps(H.memoryHolidays(saved, () => localSet('dev-holidays', JSON.stringify(saved))), devClock())[op](OWNER_ME, body));
}
const holidayApi = (op, body = {}) => (ord.dev ? devHolidays(op, body) : ordCall(op, body));
async function devReqs(op, body) {
  // Photos stay in this browser: the address is the picture itself.
  const P = await import('../cloud/stock/photos.js');
  P.PHOTO_RULE.ok = (u) => typeof u === 'string' && u.startsWith('data:image/jpeg;base64,');
  if (op === 'photo') return { url: `data:image/jpeg;base64,${body.data}` };
  if (!devReqOps) {
    const RQ = await import('../cloud/stock/requests.js');
    const saved = JSON.parse(localGet('dev-requests') ?? '{}');
    devReqOps = RQ.requestOps(RQ.memoryRequests(saved, () => localSet('dev-requests', JSON.stringify(saved))), async () => {}, {}, async (key, m) => { console.log('employee told:', m); return { name: 'נועה', phones: 1 }; });
  }
  return structuredClone(await devReqOps[op](OWNER_ME, body));
}
const shiftApi = (op, body) => (ord.dev ? devShifts(op, body) : ordCall(op, body));
const reqApi = (op, body) => (ord.dev ? devReqs(op, body) : ordCall(op, body));
/** Drawn again when something comes, unless a dialog is open. */
const empRedraw = () => { if (empPath(location.hash) && !document.querySelector('dialog[open]')) render(); };
/** A short message at the bottom (as the employees' page's). */
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

const SLOTS = [['morning', 'בוקר'], ['evening', 'ערב']];
const slotName = (slot) => SLOTS.find(([x]) => x === slot)[1];
const ROSTER_ERRORS = {
  'nothing to copy': 'בשבוע הקודם אין סידור להעתיק.', 'unknown person': 'אחד העובדים כבר לא ברשימה. רענן.', 'too many': 'במשמרת יש רק עובד אחד.',
  'bad time': 'השעה לא תקינה.', 'bad hours': 'השעות לא תקינות: שעת הסיום צריכה להיות אחרי שעת ההתחלה.', 'no person': 'אין אף אחד במשמרת: קודם בוחרים מי בה.',
};
const roster = { week: null, w: undefined, loading: false, busy: false };
function rosterLoad() {
  if (roster.loading || !ordConfigured()) return;
  roster.loading = true;
  shiftApi('shifts', roster.week ? { week: roster.week } : {}).then((r) => { roster.w = r.shifts; roster.week = r.shifts.week; }, (e) => { roster.w = { error: e.message }; })
    .finally(() => { roster.loading = false; empRedraw(); });
}
/** Sends a change; the answer is the week again. False when refused. */
async function rosterAct(op, body) {
  if (roster.busy) return false;
  roster.busy = true;
  try { const r = await shiftApi(op, { week: roster.week, ...body }); roster.w = r.shifts; roster.week = r.shifts.week; cashState.days = {}; delete cashState.misc.shutDays; return true; }
  catch (e) { alert(ROSTER_ERRORS[e.message] ?? e.message); return false; }
  finally { roster.busy = false; }
}
const goWeek = (week) => { roster.week = week; roster.w = null; render(); rosterLoad(); };
/** The same people in the morning and the evening: one box over both, from the morning's start to the evening's end. */
const shiftBoxes = (d) => {
  const m = d.slots.morning, e = d.slots.evening, keys = (c) => c.people.map((p) => p.key).sort().join('\n');
  if (!m.people.length || keys(m) !== keys(e)) return SLOTS.map(([slot, name]) => [slot, name, d.slots[slot], false]);
  return [['morning', 'בוקר וערב', { ...m, to: e.to, note: [m.note, e.note].filter(Boolean).join(' · ') }, true]];
};
/** A morning starting later than the store opens, an evening ending earlier than it closes. */
const shiftTags = (d, slot, double) => {
  const m = d.slots.morning, e = d.slots.evening, tags = [];
  if ((double || slot === 'morning') && m.people.length && m.from && m.usual?.from && m.from > m.usual.from) tags.push('התחלה מאוחרת');
  if ((double || slot === 'evening') && e.people.length && e.to && e.usual?.to && e.to < e.usual.to) tags.push('סיום מוקדם');
  return tags;
};
const shiftHours = (from, to) => (from && to ? ltr(`${from}–${to}`) : from ? ['מ-', ltr(from)] : to ? ['עד ', ltr(to)] : null);
const NOTE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z"/></svg>';

// --- the holidays (owner, 2026-12-26; cloud/stock/holidays.js): in the shifts, and the owner's list of them ---
const holChip = (e, tail = '') => h('span', { class: `hol hk ${e.kind}` }, h('span', { 'aria-hidden': 'true' }, e.icon), e.name + tail);
const holStore = (status, text) => (text ? h('span', { class: `hol-store ${status}` }, text) : null);
/** A day of the shifts; one with a holiday is a frame holding the day, the holiday and what the store does, and the shifts. A closed one can be opened by putting someone in ([put]; owner, 2026-12-26). */
const holDay = (d, day, cells, put) => {
  const add = () => h('button', { class: 'rs-open', type: 'button', 'aria-label': `שיבוץ ביום ${d.name}`, onclick: put }, '+ שיבוץ');
  if (!d.events?.length) return [day, ...(d.closed ? [h('div', { class: 'rs-cell double closed' }, 'סגור', add())] : cells())];
  const store = d.closed ? [holStore('closed', 'סגור'), add()] : holStore(d.store.status, d.store.text);
  const name = (e) => h('span', { class: `hol-name hk ${e.kind}` }, h('span', { 'aria-hidden': 'true' }, e.icon), h('span', {}, e.name));
  return [h('div', { class: `hol-day hk ${d.events[0].kind}${d.closed ? ' shut' : ''}` }, day,
    h('div', { class: 'hol-line' }, h('div', { class: 'hol-names' }, d.events.map(name)), store), d.closed ? null : cells())];
};
const HOL_STATUS = [['closed', 'סגור'], ['early', 'נסגר מוקדם'], ['regular', 'פתוח כרגיל'], ['none', 'בלי ציון']];
const HOL_ERRORS = { 'bad time': 'השעה לא תקינה.', 'unknown holiday': 'החג לא נמצא. רענן.', 'bad move': 'אפשר להזיז עד יומיים.' };
const holidays = { data: undefined, loading: false, all: false };
function holidaysLoad() {
  if (holidays.loading || !ordConfigured()) return;
  holidays.loading = true;
  // An older server has no such list: the card is not shown.
  holidayApi('holidays').then((r) => { holidays.data = r.holidays; }, (e) => { holidays.data = { error: e.message }; })
    .finally(() => { holidays.loading = false; empRedraw(); });
}
async function holidaySet(body) {
  try { holidays.data = (await holidayApi('holidaySet', body)).holidays; rosterLoad(); return true; }
  catch (e) { alert(HOL_ERRORS[e.message] ?? e.message); return false; }
}
/** The hours the store may close at, every half an hour; none: not said. */
function closeSelect(value, none, onchange) {
  const hours = Array.from({ length: 25 }, (_, i) => `${String(8 + (i >> 1)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
  if (value && !hours.includes(value)) hours.push(value);
  return h('select', { class: 'search hol-hour', onchange: (e) => onchange(e.target.value) }, h('option', { value: '' }, none), hours.sort().map((x) => h('option', { value: x, selected: x === value || null }, x)));
}
function holidaysBody() {
  const d = holidays.data;
  if (!d) return h('p', { class: 'muted' }, 'טוען…');
  const on = d.list.filter((x) => !x.off), off = d.list.filter((x) => x.off), few = holidays.all ? on : on.slice(0, 8);
  const row = (x) => h('button', { class: `hol-item hk ${x.kind}`, type: 'button', onclick: () => holidayDialog(x) },
    h('span', { class: 'ic', 'aria-hidden': 'true' }, x.icon),
    h('span', { class: 'grow' }, h('b', {}, x.name), h('span', { class: 'mn-small muted' }, x.end ? `${shortDate(x.date)} עד ${shortDate(x.end)}` : shortDate(x.date), ' · ', d.kinds[x.kind], x.move && !x.exact ? ' · התאריך משוער' : '')),
    x.end ? null : x.off ? h('span', { class: 'hol-store' }, 'מוסתר') : holStore(x.status, x.status === 'early' && x.close ? `נסגר ב-${x.close}` : x.status === 'none' ? 'בלי ציון' : HOL_STATUS.find(([k]) => k === x.status)[1]));
  return [
    h('p', { class: 'muted' }, 'כולם מופיעים במסך הבית של העובדים בשבוע שלפניהם, עם המלצה לברכה. בסידור המשמרות מופיעים רק חגי ישראל, ימי הזיכרון, וכל יום שהחנות סגורה בו או נסגרת מוקדם. לחיצה על יום משנה אותו, לכל השנים.'),
    field('שעת סגירה בכל ערב חג', closeSelect(d.eveClose, 'שעה לפני כניסת החג', async (v) => { if (await holidaySet({ eveClose: v })) toast('נשמר'); render(); })),
    d.eveClose ? null : h('p', { class: 'mn-small muted' }, 'השעה מחושבת לכל ערב חג לפי השקיעה בחיפה. ביום שישי לא יאוחר מ-15:30.'),
    h('div', { class: 'hol-list' }, few.map(row)),
    on.length > 8 ? h('button', { class: 'text', type: 'button', onclick: () => { holidays.all = !holidays.all; render(); } }, holidays.all ? 'הצג פחות' : `הצג את כל ${on.length} הימים`) : null,
    off.length ? h('details', { class: 'emp-off' }, h('summary', {}, h('span', { class: 'muted' }, `מוסתרים (${off.length})`)), h('div', { class: 'hol-list' }, off.map(row))) : null];
}
/** One holiday: what the store does on it, its own closing hour, whether it shows; a Muslim one is moved with the moon. */
function holidayDialog(x) {
  let dlg = null, status = x.status, close = x.own, by = x.moved ?? 0;
  const show = h('input', { type: 'checkbox', role: 'switch', checked: !x.off || null });
  const hourRow = field('שעת סגירה', closeSelect(close, 'כמו בכל ערב חג', (v) => { close = v; }));
  const draw = () => { hourRow.style.display = status === 'early' ? '' : 'none'; };
  const save = async () => {
    const changed = { ...(status !== x.status ? { status } : {}), ...(close !== x.own ? { close } : {}), ...(show.checked === x.off ? { off: !show.checked } : {}) };
    if (Object.keys(changed).length && !(await holidaySet({ id: x.id, ...changed }))) return;
    if (by !== (x.moved ?? 0) && !(await holidaySet({ move: x.move, days: by }))) return;
    dlg.close(); toast('נשמר'); render();
  };
  draw();
  dlg = ordDialog(`${x.icon} ${x.name}`, h('div', { class: 'mn-form' },
    h('div', { class: 'mn-small muted' }, shortDate(x.date)),
    x.greet ? h('p', {}, `ברכה מומלצת ל${x.greet.to}: `, h('b', {}, `״${x.greet.text}״`)) : null, x.note ? h('p', { class: 'muted' }, x.note) : null,
    x.end ? null : [h('div', { class: 'mn-small muted' }, 'החנות ביום הזה:'), segRow(HOL_STATUS, status, (v) => { status = v; draw(); }), hourRow],
    x.move ? [h('div', { class: 'mn-small muted' }, 'התאריך לפי הירח, ואפשר להזיז אותו השנה:'), segRow([[-1, 'יום קודם'], [0, 'כמו בלוח'], [1, 'יום אחרי']], by, (v) => { by = v; })] : null,
    h('label', { class: 'emp-check' }, show, h('span', { class: 'grow' }, 'להציג לעובדים'))),
  [closeBtn('ביטול'), h('button', { class: 'button primary', type: 'button', onclick: save }, 'שמור')]);
}

function rosterTab() {
  const w = roster.w;
  if (w === undefined) rosterLoad();
  const card = (...body) => h('section', { class: 'card cc-card' },
    h('div', { class: 'card-title cc-title' }, h('span', { class: 'card-icon' }, micon('calendar')), h('h2', {}, 'סידור משמרות')), ...body);
  if (!w) return card(h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })));
  if (w.error) return card(h('p', { class: 'error' }, ROSTER_ERRORS[w.error] ?? w.error), h('button', { class: 'text', type: 'button', onclick: () => goWeek(null) }, 'לשבוע הזה'));
  const rel = w.week === w.now ? 'השבוע' : Date.parse(w.week) - Date.parse(w.now) === 7 * 864e5 ? 'שבוע הבא' : Date.parse(w.week) < Date.parse(w.now) ? 'שבוע שעבר' : 'שבוע עתידי';
  // Saturday, or a holiday it is closed on, with no one put in: one row.
  const cells = w.days.flatMap((d, i) => holDay(d,
    h('div', { class: 'rs-day' + (d.today ? ' today' : '') }, d.name, h('span', {}, shortDate(d.date))),
    () => shiftBoxes(d).map(([slot, name, c, double]) => {
      const hrs = shiftHours(c.from, c.to);
      const ic = c.note ? h('span', { class: 'rs-note', title: c.note, 'aria-label': c.note }) : null;
      if (ic) ic.innerHTML = NOTE_SVG;
      return h('button', { class: 'rs-cell' + (d.today ? ' today' : '') + (double ? ' double' : '') + (!c.people.length ? ' empty' : ''), type: 'button', 'aria-label': `${name} ${d.name}`,
        onclick: () => shiftDialog(i, slot) },
        c.people.map((p) => h('span', { class: 'rs-who' + (p.mine ? ' me' : '') }, p.name)),
        shiftTags(d, slot, double).map((t) => h('span', { class: 'rs-tag' }, h('span', {}, t))),
        hrs || ic ? h('span', { class: 'rs-nt' }, hrs ? h('span', {}, hrs) : null, ic) : null);
    }), () => shiftDialog(i, 'morning')));
  return card(
    h('div', { class: 'rs-week' },
      h('button', { class: 'text', type: 'button', 'aria-label': 'שבוע קודם', onclick: () => goWeek(w.prev) }, '→'),
      h('div', { class: 'grow rs-week-t' }, h('b', {}, ltr(w.title)), h('span', { class: 'mn-small muted' }, rel)),
      h('button', { class: 'text', type: 'button', 'aria-label': 'שבוע הבא', onclick: () => goWeek(w.next) }, '←')),
    w.week !== w.now ? h('button', { class: 'text', type: 'button', onclick: () => goWeek(w.now) }, 'חזרה לשבוע הזה') : null,
    w.spans?.length ? h('div', { class: 'hol-band' }, w.spans.map((e) => holChip(e, ` · עד ${shortDate(e.end)}`))) : null,
    h('div', { class: 'rs-grid' }, h('div', {}), SLOTS.map(([, name]) => h('div', { class: 'rs-hd' }, name)), cells),
    h('p', { class: 'mn-small muted' }, w.changed ? `עודכן לאחרונה ע"י ${w.changed.mine ? 'אותך' : w.changed.name}, ${whenText(w.changed.at)}` : 'הסידור של השבוע הזה עוד ריק. לחץ על משמרת כדי לשבץ.'),
    h('button', { class: 'button outlined ord-wide', type: 'button', onclick: async () => {
      if (!w.empty && !confirm(`להעתיק את הסידור מהשבוע הקודם? מה שכבר כתוב בשבוע ${w.title} יוחלף.`)) return;
      if (await rosterAct('shiftCopy', {})) { toast('הסידור הועתק מהשבוע הקודם'); render(); }
    } }, 'העתק מהשבוע הקודם'),
    );
}
// --- when the register was opened each morning (owner, 2026-12-29; cloud/stock/openings.js), as the employees see it.
const opening = { month: null, asked: 0 };
/** How late a morning's opening was: a bar, by the month's latest ([most]), and the time. */
const openingLate = (late, most) => (late ? h('div', { class: 'op-late' }, h('i', { style: `width:max(3px, calc((100% - 62px) * ${late / Math.max(60, most)}))` }), late < 60 ? `${late} דק׳` : `${Math.floor(late / 60)}:${String(late % 60).padStart(2, '0')} שעות`) : h('span', { class: 'ok' }, '✓ בזמן'));
const openingName = (p) => (p ? h('span', { class: `op-who c${p.color}` }, p.name) : h('span', { class: 'op-who none', 'aria-label': 'לא ידוע' }));
/** Today, above the table (owner, 2026-12-31): while it is open only its first sale is known, and its opening once the Z is closed. A color and a mark to each state. */
const OPEN_MARKS = { open: 'M6,12.5l4,4l8,-9', ok: 'M6,12.5l4,4l8,-9', late: 'M12,4a8,8 0 1 0 0.01,0zM12,7.5V12l3,2', not: 'M7,7l10,10M17,7L7,17', wait: 'M7,12h0.01M12,12h0.01M17,12h0.01' };
const openingToday = (t) => {
  if (!t) return null;
  const long = (m) => (m < 60 ? `${m} דק׳` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} שעות`), day = (d) => `${+d.slice(8)}.${+d.slice(5, 7)}`;
  const early = t.sale && t.sale <= '08:00';
  // Before 08:00 it isn't late yet; and with a Z left open there is no saying.
  const is = t.open ? (t.late ? 'late' : 'ok') : early ? 'ok' : t.sale ? 'open' : t.late && !t.since ? 'not' : 'wait';
  const [title, more] = t.open ? [`היום הקופה נפתחה ב-${t.open}`, t.late ? `באיחור של ${long(t.late)}` : 'בזמן']
    : t.sale ? [early ? 'היום הקופה נפתחה בזמן' : 'היום הקופה פתוחה', `מכירה ראשונה ב-${t.sale}. שעת הפתיחה תופיע אחרי סגירת היום`]
      : t.since ? ['אין עדיין נתון להיום', `לא נסגר Z מאז ${day(t.since)}. נבדק ב-${t.checked}`]
        : ['היום עוד אין מכירות בקופה', `${t.late ? 'ייתכן שעוד לא נפתחה. ' : ''}נבדק ב-${t.checked}`];
  return h('div', { class: `op-today ${is}` }, Object.assign(document.createElement('i'), { innerHTML: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${OPEN_MARKS[is]}"/></svg>` }), h('div', {}, h('b', {}, title), h('span', {}, more)));
};
/** The month's mornings ([o]: the server's answer) as a table, each week a part of its own color, and each one's percents below. [who](row): the name's cell. */
function openingsTable(o, who) {
  const weeks = [], week = (d) => Math.floor((Date.parse(d) / 864e5 + 4) / 7), most = Math.max(...o.rows.map((r) => r.late));
  for (const r of o.rows) { if (!weeks.length || week(weeks.at(-1)[0].date) !== week(r.date)) weeks.push([]); weeks.at(-1).push(r); }
  return [
    h('p', { class: 'op-sum' }, `נפתחה אחרי 08:00 ב-${o.late} מתוך ${o.total} בקרים (${o.pct}%)${o.over ? `, מתוכם ${o.over} ביותר מ-10 דקות` : ''}`),
    h('table', { class: 'op' }, h('thead', {}, h('tr', {}, ['תאריך', 'יום', 'נפתחה', 'אחרי 08:00', 'מי פתח'].map((x) => h('th', {}, x)))),
      weeks.map((rows, i) => h('tbody', { class: `w${i % 5}` }, rows.map((r) => h('tr', {},
        h('td', { class: 'n' }, `${+r.date.slice(8)}.${+r.date.slice(5, 7)}`), h('td', {}, `${'אבגדהוש'[new Date(r.date + 'T12:00:00Z').getUTCDay()]}׳`),
        h('td', { class: 't' }, r.open), h('td', { class: 'g' }, openingLate(r.late, most)), h('td', {}, who(r))))))),
    o.people.length ? h('div', { class: 'op-ppl' }, h('h3', {}, 'אחוז האיחורים'), o.people.map((p) => h('div', {}, openingName(p), h('span', {}, `${p.late} איחורים מתוך ${p.days} בקרים`), h('b', {}, `${p.pct}%`)))) : null,
  ];
}
/** The mornings' card; the owner says who opened by choosing in the name itself. */
function openingsCard() {
  const k = `openings ${opening.month ?? ''}`, { r: o, busy, failed, final } = cashReading('misc', k, 'openings', opening.month ? { month: opening.month } : {});
  if (!o) return h('p', { class: 'muted' }, 'טוען…');
  if (o.error || !o.rows) return sectionCard({ tone: 'warning' }, h('p', {}, o.error ?? 'עוד אין נתונים מ-Nayax.'));
  // Not opened yet: looked at again when the screen is drawn later, the old answer shown meanwhile.
  if (!busy && o.now && !o.now.open && !o.now.sale && Date.now() - Math.max(o.at, opening.asked) > 2 * 60e3) {
    opening.asked = Date.now();
    cashCall('openings', opening.month ? { month: opening.month } : {}).then((r) => { cashState.misc[k] = r; keepRead('openings', opening.month ? { month: opening.month } : {}, r); if (empPath(location.hash) && !document.querySelector('dialog[open]')) render(); }, () => {});
  }
  const say = (r) => h('select', { class: `op-who ${r.who ? `c${r.who.color}` : 'none'}`, 'aria-label': `מי פתח ב-${shortDate(r.date)}`, onchange: async (e) => {
    try { cashState.misc[k] = await cashCall('openingWho', { date: r.date, key: e.target.value === 'auto' ? null : e.target.value }); toast('נשמר'); } catch (x) { alert(x.message); }
    render();
  } }, r.who ? null : h('option', { value: '', selected: true, disabled: true }, ''),
  r.who && !o.staff.some((p) => p.key === r.who.id) ? h('option', { value: r.who.id, selected: true }, r.who.name) : null,
  o.staff.map((p) => h('option', { value: p.key, selected: p.key === r.who?.id || null }, p.name)),
  o.chosen.includes(r.date) ? h('option', { value: 'auto' }, 'לפי השעון והסידור') : null);
  return h('section', { class: 'card' },
    h('div', { class: 'mn-row' }, h('h2', { class: 'mn-card-title grow' }, micon('store'), 'פתיחת הקופה'),
      o.months.length ? h('select', { class: 'select mn-month', 'aria-label': 'חודש', onchange: (e) => { opening.month = e.target.value; render(); } }, o.months.map((x) => h('option', { value: x, selected: x === o.month || null }, monthName(x)))) : null),
    registerLine(busy, failed, final, () => readNow('misc', k, 'openings', opening.month ? { month: opening.month } : {})),
    openingToday(o.now),
    o.rows.length ? [openingsTable(o, say), h('p', { class: 'mn-small muted' }, 'מתעדכן לבד מ-Nayax אחרי סגירת היום. לחיצה על שם משנה מי פתח.')] : h('p', { class: 'muted' }, 'עוד אין נתונים מ-Nayax.'));
}

/** The shifts' two tabs (owner, 2026-12-29: the opening times apart from the roster): the week, and when the register was opened. */
const shiftsTab = (link, sub) => [
  segLinks([['סידור', link(1), sub !== 'openings'], ['פתיחת הקופה', `${link(1)}&s=openings`, sub === 'openings']]),
  sub === 'openings' ? openingsCard() : [rosterTab(), rosterMore()]];
/** Under the week: the holidays, the weekly reminder and what changed, each folded to a row (owner, 2026-12-28). */
function rosterMore() {
  const on = ord.employees.filter((e) => e.active !== false), log = roster.w?.log ?? [], last = log[0];
  if (holidays.data === undefined) holidaysLoad();
  const reminded = on.filter((e) => e.remind).length;
  return h('section', { class: 'card fold-card' },
    holidays.data?.error ? null : foldRow('holidays', 'חגים וימים מיוחדים', 'מתי החנות סגורה, ומתי נסגרת מוקדם', null, holidaysBody),
    on.some((e) => typeof e.remind === 'boolean') ? foldRow('reminder', 'תזכורת להכין משמרות', `מוצאי שבת ב-21:00 · ${reminded === 1 ? 'עובד אחד מקבל' : reminded ? `${reminded} עובדים מקבלים` : 'אף אחד לא מקבל'}`, null, () => reminderBody(on)) : null,
    last ? foldRow('log', 'שינויים אחרונים', `${last.mine ? 'אתה' : last.name}, ${whenText(last.at)}`, null, () =>
      h('div', { class: 'rs-log' }, log.slice(0, 12).map((x) => h('div', {}, h('b', {}, x.mine ? 'אתה' : x.name), ` · ${whenText(x.at)}: ${x.text}`)))) : null);
}

/**
 * A shift's dialog, as the employees' page's sheet: one employee a shift. The main button chooses me in,
 * me off, or whoever is chosen off; "שמור" does it. A merged box opens as the double it is (who, the
 * start and the end, a note); a double shift can be chosen for a single one, Sunday to Thursday.
 */
function shiftDialog(dayIdx, slotKey) {
  const w = roster.w;
  const d = w?.days?.[dayIdx];
  if (!d) return;
  let dlg = null;
  const close = () => dlg?.close();
  const names = (c) => c.people.map((p) => p.name).join(', ');
  const merged = shiftBoxes(d)[0][3];
  // People to choose from: one only, or no one; one who left and is still in the shift too.
  const radios = (c, group, onChange) => {
    const list = [...w.people, ...c.people.filter((p) => !w.people.some((x) => x.key === p.key))];
    const now = c.people[0]?.key ?? '';
    const items = [...list.map((p) => [p.key, p.me ? `${p.name} (אני)` : p.name]), ['', 'אף אחד']].map(([key, label]) => {
      const box = h('input', { type: 'radio', name: group, value: key, onchange: () => onChange?.() });
      box.checked = key === now;
      return { key, box, el: h('label', { class: 'check-row rs-radio' }, box, h('span', { class: 'check-title' }, label)) };
    });
    return { els: items.map((x) => x.el), chosen: () => items.find((x) => x.box.checked)?.key ?? now, now, set: (k) => items.forEach((x) => { x.box.checked = x.key === k; }) };
  };
  const done = (msg) => { close(); toast(msg); render(); };
  const unchanged = () => done('לא היה שינוי');
  const pendingEl = h('div', { class: 'rs-pending' });
  const pending = (text) => { pendingEl.textContent = text; };
  /** Asks before putting [who] in instead of those in the day's shifts ([slots]); false: not to. */
  const replaceOk = (slots, who) => {
    const taken = slots.map((slot) => [slot, d.slots[slot].people.filter((p) => p.key !== who)]).filter(([, ps]) => ps.length);
    if (!taken.length) return true;
    const nm = (ps) => ps.map((p) => p.name).join(', ');
    if (taken.length === 1) return confirm(slots.length === 1 ? `${nm(taken[0][1])} משובץ/ת במשמרת הזו. להחליף?` : `המשמרת של ${nm(taken[0][1])} ב${slotName(taken[0][0])} תוחלף. להמשיך?`);
    const [[, a], [, b]] = taken;
    return confirm(nm(a) === nm(b) ? `המשמרות של ${nm(a)} בבוקר ובערב יוחלפו. להמשיך?` : `${nm(a)} בבוקר ו-${nm(b)} בערב יוחלפו. להמשיך?`);
  };
  const double = async (person, off) => {
    if (!off && !replaceOk(['morning', 'evening'], person)) return;
    if (await rosterAct('shiftDouble', { day: dayIdx, person, ...(off ? { off: true } : {}) })) {
      done(off ? (person === w.me.key ? 'הוסרת מהמשמרת הכפולה' : 'המשמרת הכפולה נמחקה') : person === w.me.key ? 'שובצת למשמרת כפולה' : 'המשמרת הכפולה נשמרה');
    }
  };
  // An empty hour opens where the shifts change hands: 14:00, on Sunday 13:00.
  const hoursField = (init, guess) => hourPicker(init, (k) => (guess && (guess === 'morning') === (k === 'to') ? (dayIdx === 0 ? '13:00' : '14:00') : ''));
  const noteField = (value) => h('input', { class: 'search', type: 'text', value, maxlength: 80, placeholder: 'למשל: חצי יום', autocomplete: 'off' });
  const open = (title, body, save) => {
    dlg = ordDialog(title, h('div', { class: 'mn-form rs-form' }, h('div', { class: 'mn-small muted' }, shortDate(d.date)),
      d.closed ? h('div', { class: 'mn-small muted' }, 'החנות סגורה ביום הזה. שיבוץ עובד פותח את היום, וגם את הקופה שלו.') : null, body),
      [closeBtn('סגור'), h('button', { class: 'button primary', type: 'button', onclick: save }, 'שמור')], 'rs-dialog');
  };
  const mainBtn = h('button', { class: 'button outlined rs-main', type: 'button' });
  const paint = (k, text) => { mainBtn.className = 'button outlined rs-main ' + (k ? 'take' : 'put'); mainBtn.textContent = text; };

  if (merged) {
    const m = d.slots.morning, e = d.slots.evening;
    const pick = radios(m, 'both', () => { drawMain(); pending(''); });
    const who = (k) => [...w.people, ...m.people].find((p) => p.key === k)?.name ?? '';
    const drawMain = () => { const k = pick.chosen(); paint(k, !k ? 'שבץ אותי במשמרת הכפולה' : k === w.me.key ? 'הסר אותי מהכפולה' : `הסר את ${who(k)} מהכפולה`); };
    mainBtn.addEventListener('click', () => {
      const k = pick.chosen(), now = pick.now;
      if (k && k === now && k === w.me.key) return double(w.me.key, true);
      if (k && k === now) { pick.set(''); pending(`בלחיצה על שמור: הסרה של ${who(k)} מהכפולה, בוקר וערב.`); }
      else if (k) { pick.set(now); pending(''); }
      else { pick.set(w.me.key); pending(now === w.me.key ? '' : now ? `בלחיצה על שמור: שיבוץ שלך במקום ${names(m)}, בוקר וערב.` : 'בלחיצה על שמור: משמרת כפולה שלך, בוקר וערב.'); }
      drawMain();
    });
    const hf = hoursField({ from: m.from, to: e.to }, null);
    const noteWas = [m.note, e.note].filter(Boolean).join(' · ');
    const noteIn = noteField(noteWas);
    const save = async () => {
      const k = pick.chosen(), note = noteIn.value.trim();
      if (!k) return double(pick.now, true);
      if (!hf.ok()) return;
      const start = hf.hours.from !== (m.from ?? ''), end = hf.hours.to !== (e.to ?? ''), noted = note !== noteWas;
      if (k === pick.now && !start && !end && !noted) return unchanged();
      if (k !== pick.now && !replaceOk(['morning', 'evening'], k)) return;
      if (k !== pick.now && !(await rosterAct('shiftDouble', { day: dayIdx, person: k }))) return;
      // The note goes on the morning, the evening's is cleared: the box shows them together.
      if ((start || noted) && !(await rosterAct('shiftCell', { day: dayIdx, slot: 'morning', ...(start ? { from: hf.hours.from } : {}), ...(noted ? { note } : {}) }))) return;
      if ((end || (noted && e.note)) && !(await rosterAct('shiftCell', { day: dayIdx, slot: 'evening', ...(end ? { to: hf.hours.to } : {}), ...(noted ? { note: '' } : {}) }))) return;
      done('הסידור נשמר');
    };
    drawMain();
    return open(`משמרת כפולה, יום ${d.name}`, [mainBtn, pendingEl,
      h('div', { class: 'mn-small muted' }, 'או בחר מי בשתי המשמרות:'), pick.els,
      h('div', { class: 'mn-small muted' }, 'שעת התחלה (בוקר) ושעת סיום (ערב):'), h('div', { class: 'emp-hours' }, hf.els),
      field('הערה (לא חובה)', noteIn)], save);
  }

  const c = d.slots[slotKey];
  const meIn = c.people.some((p) => p.mine);
  let dbl = false;
  const personName = (k) => [...w.people, ...c.people].find((p) => p.key === k)?.name ?? '';
  const pick = radios(c, 'who', () => { drawMain(); if (dbl && pick.chosen()) return pendingDouble(); if (dbl) leaveDouble(); pending(''); });
  const noteIn = noteField(c.note);
  // Empty, the hours start as usual, as the server works them out.
  const single = { from: c.from || c.usual?.from, to: c.to || c.usual?.to };
  const m = d.slots.morning, e = d.slots.evening;
  const doubleHours = { from: m.people.length ? m.from : m.usual?.from, to: e.people.length ? e.to : e.usual?.to };
  const hf = hoursField(single, slotKey);
  const hours = hf.hours;
  const changedHours = () => ({ ...(hours.from !== (c.from ?? '') ? { from: hours.from } : {}), ...(hours.to !== (c.to ?? '') ? { to: hours.to } : {}) });
  const save = async () => {
    if (dbl) {
      const who = pick.chosen();
      if (!hf.ok() || !replaceOk(['morning', 'evening'], who)) return;
      if (!(await rosterAct('shiftDouble', { day: dayIdx, person: who }))) return;
      const nd = roster.w.days[dayIdx].slots;
      if (hours.from !== nd.morning.from && !(await rosterAct('shiftCell', { day: dayIdx, slot: 'morning', from: hours.from }))) return;
      if (hours.to !== nd.evening.to && !(await rosterAct('shiftCell', { day: dayIdx, slot: 'evening', to: hours.to }))) return;
      return done(who === w.me.key ? 'שובצת למשמרת כפולה' : `המשמרת הכפולה של ${personName(who)} נשמרה`);
    }
    const k = pick.chosen();
    if (!k) {
      if (!pick.now) return close();
      if (await rosterAct('shiftCell', { day: dayIdx, slot: slotKey, person: '' })) done(meIn ? 'הוסרת מהמשמרת' : 'המשמרת נמחקה');
      return;
    }
    if (k === pick.now && noteIn.value.trim() === c.note && !Object.keys(changedHours()).length) return unchanged();
    if (k !== pick.now && !replaceOk([slotKey], k)) return;
    if (!hf.ok()) return;
    // Instead of someone, the shift keeps its hours and note unless changed here.
    const instead = k !== pick.now && pick.now;
    const body = instead ? { ...changedHours(), ...(noteIn.value.trim() !== c.note ? { note: noteIn.value.trim() } : {}) } : { note: noteIn.value.trim(), from: hours.from, to: hours.to };
    if (await rosterAct('shiftCell', { day: dayIdx, slot: slotKey, person: k, ...body })) done(k === w.me.key && k !== pick.now ? (instead ? `שובצת במקום ${names(c)}` : 'שובצת במשמרת') : 'הסידור נשמר');
  };
  const drawMain = () => { const k = pick.chosen(); paint(k, !k ? 'שבץ אותי במשמרת' : k === w.me.key ? 'הסר אותי מהמשמרת' : `הסר את ${personName(k)} מהמשמרת`); };
  mainBtn.addEventListener('click', () => {
    if (dbl) leaveDouble();
    const k = pick.chosen();
    pick.set(k ? (k === pick.now ? '' : pick.now) : w.me.key);
    drawMain();
    if (k) pending(k !== pick.now ? '' : k === w.me.key ? 'בלחיצה על שמור: הסרה שלך מהמשמרת.' : `בלחיצה על שמור: הסרה של ${personName(k)} מהמשמרת.`);
    else pending(pick.now === w.me.key ? '' : pick.now ? `בלחיצה על שמור: שיבוץ שלך במקום ${names(c)}.` : 'בלחיצה על שמור: שיבוץ שלך במשמרת.');
  });
  const meBoth = SLOTS.every(([slot]) => d.slots[slot].people.some((p) => p.mine));
  const dblBtn = h('button', { class: 'button outlined', type: 'button', onclick: () => {
    if (meBoth) return double(w.me.key, true);
    if (dbl) { leaveDouble(); pending(''); return; }
    dbl = true;
    hf.set(doubleHours);
    if (!pick.chosen()) pick.set(w.me.key);
    drawMain();
    pendingDouble();
  } }, meBoth ? 'הסר אותי מהמשמרת הכפולה' : 'משמרת כפולה (בוקר וערב)');
  const pendingDouble = () => {
    const k = pick.chosen();
    dblBtn.textContent = 'ביטול משמרת כפולה';
    pending(k === w.me.key ? 'בלחיצה על שמור: משמרת כפולה שלך, בוקר וערב.' : `בלחיצה על שמור: משמרת כפולה ל${personName(k)}, בוקר וערב.`);
  };
  const leaveDouble = () => { dbl = false; hf.set(single); dblBtn.textContent = 'משמרת כפולה (בוקר וערב)'; };
  drawMain();
  open(`משמרת ${slotName(slotKey)}, יום ${d.name}`, [mainBtn, d.double ? dblBtn : null, pendingEl,
    h('div', { class: 'mn-small muted' }, 'או בחר מי במשמרת:'), pick.els,
    h('div', { class: 'emp-hours' }, hf.els),
    field('הערה (לא חובה)', noteIn)], save);
}

// The customers' requests and the suggestions: one inbox of three. A request: what a customer asked for,
// ordered for them, and when it arrives they get a WhatsApp message. A suggestion (a product, or a way to
// work better): the employees add them, with "+1" each time; the owner comments and decides.
const ORDER_STEPS = [['new', 'חדשה'], ['ok', 'אפשר להביא'], ['ordered', 'הוזמנה מהספק'], ['arrived', 'הגיעה'], ['told', 'הלקוח עודכן'], ['collected', 'נאספה']];
/** Closed without it: can't be brought, or cancelled. */
const ORDER_ENDS = [['cant', 'אי אפשר להביא'], ['cancelled', 'בוטלה']];
const IDEA_STEPS = [['open', 'פתוחה'], ['taken', 'הוכנס לחנות'], ['no', 'לא מתאים']];
const IMPROVE_STEPS = [['open', 'פתוחה'], ['done', 'יושם'], ['no', 'לא מתאים']];
const ORDER_NEXT = { ok: ['ordered', 'הוזמן מהספק'], ordered: ['arrived', 'הסחורה הגיעה'], told: ['collected', 'הלקוח אסף'] };
const REQ_TONE = { ok: 'success', cant: 'neutral', new: 'info', ordered: 'warning', arrived: 'danger', told: 'primary', collected: 'success', cancelled: 'neutral', open: 'info', taken: 'success', done: 'success', no: 'neutral' };
// The two times of a request (owner, 2026-12-31), as on the employees' page: by when the customer gets an
// answer, and, only once it can be brought, by when it is in the shop.
const REQ_TERM = { answer: 'תשובה ללקוח', arrive: 'הגעה לחנות' };
const REQ_TIMES = { answer: [['היום', 0], ['עד מחר', 1], ['תוך 3 ימים', 3], ['תוך שבוע', 7]], arrive: [['תוך 3 ימים', 3], ['תוך שבוע', 7], ['תוך שבועיים', 14], ['תוך חודש', 30]] };
const REQ_TIME_OUT = { answer: 'תשובה עד ', arrive: 'צפוי להגיע עד ' };
const isoIn = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);
const nDays = (n) => (n === 1 ? 'יום אחד' : `${n} ימים`);
/** "יום חמישי, 7.1", as in the messages to the customer. */
const dayComma = (iso) => { const d = new Date(`${iso}T12:00:00`).getDay(); return `${d === 6 ? '' : 'יום '}${DAY_NAME[d]}, ${+iso.slice(8)}.${+iso.slice(5, 7)}`; };
/** The bar of a request's time: the days gone out of those given, green, then orange near the end, red when late; [short] in the list. */
function reqTermBar(t, short = false) {
  if (!t) return null;
  const today = isoIn(0), same = t.start === t.due, total = Math.max(1, daysFrom(t.start, t.due)), gone = Math.max(0, daysFrom(t.start, today)), left = daysFrom(today, t.due);
  const late = left < 0 ? -left : 0;
  const cls = late ? ' late' : left <= 2 || gone / total >= 0.75 ? ' warn' : '';
  const when = late ? `באיחור ${nDays(late)}` : left === 0 ? 'היום האחרון' : left === 1 ? 'נשאר יום אחד' : `נשארו ${nDays(left)}`;
  const words = short ? `${REQ_TERM[t.kind]}: ${same && !late ? '' : `${gone} מתוך ${total} ימים · `}${when}`
    : `${same && !late ? '' : gone ? `עברו ${nDays(gone)} מתוך ${total} · ` : 'נקבע היום · '}${late ? `${when} (המועד היה ${dayComma(t.due)})` : left === 0 ? 'היום היום האחרון' : `${when}, עד ${dayComma(t.due)}`}`;
  return h('div', { class: `rq-term${cls}` },
    h('div', { class: 'rq-bar' }, h('i', { style: `width:${same && !late ? 100 : Math.min(100, Math.round((gone / total) * 100))}%` })), h('div', { class: 'txt' }, words));
}
/** Quick picks of a day for [kind] and any other day, starting at [by]; .value() the day. [onPick] gets each change. */
function timePick(kind, by, onPick) {
  const opts = h('div', { class: 'opts' }), out = h('div', { class: 'muted' });
  const dateIn = h('input', { class: 'search', type: 'date', min: isoIn(0), max: isoIn(366), 'aria-label': 'תאריך אחר', onchange: () => { if (dateIn.value >= isoIn(0)) set(dateIn.value); } });
  let other = !REQ_TIMES[kind].some(([, n]) => isoIn(n) === by);
  const set = (d) => { by = d; draw(); onPick?.(by); };
  const draw = () => {
    opts.replaceChildren(...REQ_TIMES[kind].map(([t, n]) => { const d = isoIn(n), on = !other && d === by;
      return h('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => { other = false; set(d); } }, t); }),
    h('button', { type: 'button', class: other ? 'on' : '', 'aria-pressed': String(other), onclick: () => { other = true; draw(); try { dateIn.showPicker(); } catch { dateIn.focus(); } } }, 'תאריך אחר'));
    dateIn.hidden = !other;
    dateIn.value = by;
    out.replaceChildren(REQ_TIME_OUT[kind], h('b', {}, dayComma(by)));
  };
  draw();
  return { el: h('div', { class: 'rq-times' }, opts, dateIn, out), value: () => by };
}
const REQ_ERRORS = { 'bad date': 'התאריך לא תקין. בחר יום מהיום והלאה.', 'no time now': 'מצב הבקשה השתנה בינתיים. רענן את הדף.', 'no what': 'כתוב מה הבקשה.', 'no name': 'כתוב את שם הלקוח.', 'bad phone': 'מספר הטלפון לא תקין.', 'bad amount': 'הסכום לא תקין.',
  'no note': 'צריך לכתוב הערה.', 'unknown request': 'הבקשה לא נמצאה (אולי נמחקה).', 'unknown note': 'ההערה השתנתה בינתיים. רענן את הדף.',
  'bad image': 'התמונה לא תקינה. נסה תמונה אחרת.', 'unknown photo': 'התמונה כבר לא בבקשה. רענן את הדף.', 'bad photo': 'אחת התמונות לא תקינה. הסר אותה ונסה שוב.' };

// Photos on a request or a suggestion (owner, 2026-12-17; the employees' page has its own copy):
// taken or picked, made small here (at most 1600px, JPEG), sent alone ("photo", cloud/stock/photos.js);
// the save carries the addresses.
const MAX_PHOTOS = 6;
const PHOTO_ICON = '<svg viewBox="0 0 24 24"><path d="M5 7h1a2 2 0 0 0 2 -2a1 1 0 0 1 1 -1h6a1 1 0 0 1 1 1a2 2 0 0 0 2 2h1a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-9a2 2 0 0 1 2 -2"/><path d="M9 13a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/></svg>';
const GALLERY_ICON = '<svg viewBox="0 0 24 24"><path d="M15 8h.01"/><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12z"/><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5"/><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3"/></svg>';
/** A picked picture, opened. */
async function openPicture(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('התמונה לא נפתחה')); i.src = URL.createObjectURL(file); });
  }
}
/** A picked picture as a small JPEG, base64. */
async function shrinkPhoto(file) {
  const MAX = 1600;
  const img = await openPicture(file);
  const k = Math.min(1, MAX / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  for (const q of [0.82, 0.7, 0.55]) {
    const url = c.toDataURL('image/jpeg', q);
    if (url.length < 2.6e6) return url.slice(url.indexOf(',') + 1);
  }
  throw new Error('התמונה גדולה מדי');
}
/** A photo opened large, with the others of the same thing next to it. */
function showPhotos(list, at = 0, texts = [], edit = null) {
  let i = at;
  const img = h('img', { alt: 'תמונה' });
  const cap = h('div', { class: 'cap' });
  const go = (d) => { i = (i + d + list.length) % list.length; img.src = list[i]; cap.textContent = texts[i] ?? ''; cap.hidden = !texts[i] && !edit; if (edit) cap.append(h('button', { class: 'write', type: 'button', onclick: () => { close(); edit(i); } }, texts[i] ? 'עריכת הטקסט' : 'הוספת טקסט')); };
  const close = () => { box.remove(); removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } else if (e.key === 'ArrowLeft') go(1); else if (e.key === 'ArrowRight') go(-1); };
  const box = h('div', { class: 'ph-viewer', role: 'dialog', 'aria-label': 'תמונה', onclick: (e) => { if (e.target === box || e.target === img) close(); } },
    img, cap,
    h('button', { class: 'close', type: 'button', 'aria-label': 'סגור', onclick: close }, '✕'),
    list.length > 1 ? h('button', { class: 'prev', type: 'button', 'aria-label': 'הקודמת', onclick: () => go(-1) }, '›') : null,
    list.length > 1 ? h('button', { class: 'next', type: 'button', 'aria-label': 'הבאה', onclick: () => go(1) }, '‹') : null);
  go(0);
  addEventListener('keydown', key, true);
  // Over an open dialog too: inside it, or it would sit under the dialog's top layer.
  (document.querySelector('dialog[open]') ?? document.body).append(box);
}
/** The photos of a thing, small; a click opens them large. */
const photoStrip = (list, texts = []) => (list?.some((_, i) => !texts[i]) ? h('div', { class: 'ph-strip' }, list.map((u, i) => (texts[i] ? null :
  h('button', { class: 'ph', type: 'button', 'aria-label': `תמונה ${i + 1}`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); showPhotos(list, i, texts); } }, h('img', { src: u, alt: '', loading: 'lazy' }))))) : null);
/** A request's photos (owner, 2026-12-31): each with its text under it, where [edit](its place) writes it; a tap on the photo opens it large. */
const photoSaid = (list, texts = [], edit = null) => (!list?.length ? null : h('div', { class: 'said-show' }, list.map((u, i) => h('div', {},
  h('button', { class: 'pic', type: 'button', 'aria-label': `תמונה ${i + 1}`, onclick: () => showPhotos(list, i, texts, edit) }, h('img', { src: u, alt: '', loading: 'lazy' })),
  edit ? h('button', { class: texts[i] ? 'say' : 'say none', type: 'button', 'aria-label': texts[i] ? `עריכת הטקסט: ${texts[i]}` : `הוספת טקסט לתמונה ${i + 1}`, onclick: () => edit(i) },
    h('span', {}, texts[i] || 'הוספת טקסט'), PENCIL()) : texts[i] ? h('p', { class: 'say' }, texts[i]) : null))));
const PENCIL = () => { const n = h('span', { class: 'pen', 'aria-hidden': 'true' }); n.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10.5 -10.5a2.8 2.8 0 0 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/></svg>'; return n; };
/** Markup of an icon in a span. */
const svgSpan = (cls, svg) => { const n = h('span', { class: cls }); n.innerHTML = svg; return n; };
/** The first photo of a thing, small, next to it in a list (owner, 2026-12-17), with how many if more; a click opens them large. */
const picThumb = (list, texts) => (list?.length ? h('span', { class: 'ph-thumb', role: 'img', 'aria-label': list.length > 1 ? `${list.length} תמונות` : 'תמונה',
  onclick: (e) => { e.preventDefault(); e.stopPropagation(); showPhotos(list, 0, texts); } }, h('img', { src: list[0], alt: '', loading: 'lazy' }), list.length > 1 ? h('i', {}, String(list.length)) : null) : null);
/** The photos of a form: what it has, and buttons for the camera and for files. {els, photos(), busy()}; [changed] is called when they change. With [texts], a text beside each photo (owner, 2026-12-31): texts(), in the photos' order. */
function photoField(start = [], changed = () => {}, texts = null) {
  const photos = [...start];
  const words = Object.fromEntries((texts ?? []).map((t, i) => [start[i], t])), said = () => photos.map((u) => words[u] ?? '');
  let sending = 0;
  const strip = h('div', { class: texts ? 'ph-strip said' : 'ph-strip' });
  const add = h('div', { class: 'ph-add' });
  const saidRow = (u, i) => {
    const t = h('textarea', { class: 'search', rows: 2, maxlength: 200, 'aria-label': `טקסט לתמונה ${i + 1}`, placeholder: 'מה רואים בתמונה? (לא חובה)', oninput: () => { words[u] = t.value; } });
    t.value = words[u] ?? '';
    return h('div', { class: 'said-row' },
      h('button', { class: 'ph', type: 'button', 'aria-label': `תמונה ${i + 1}`, onclick: () => showPhotos(photos, i, said()) }, h('img', { src: u, alt: '' })), t,
      h('button', { class: 'rm', type: 'button', 'aria-label': `הסר תמונה ${i + 1}`, onclick: () => { photos.splice(i, 1); draw(); changed(); } }, '×'));
  };
  const draw = () => {
    // A photo that lands while a text is written: the writing goes on where it was.
    const at = strip.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null, sel = at ? document.activeElement.selectionStart : 0;
    strip.replaceChildren(...photos.map((u, i) => texts ? saidRow(u, i) : h('div', { class: 'ph' },
      h('img', { src: u, alt: '', onclick: () => showPhotos(photos, i) }),
      h('button', { class: 'x', type: 'button', 'aria-label': 'הסר תמונה', onclick: () => { photos.splice(i, 1); draw(); changed(); } }, '×'))),
      ...Array.from({ length: sending }, () => h('div', { class: 'ph wait' }, 'שולח…')));
    add.hidden = photos.length + sending >= MAX_PHOTOS;
    const back = at ? [...strip.querySelectorAll('textarea')].find((t) => t.getAttribute('aria-label') === at) : null;
    if (back) { back.focus(); back.setSelectionRange(sel, sel); }
  };
  async function take(files) {
    const list = [...files].filter((f) => f.type.startsWith('image/') || !f.type).slice(0, Math.max(0, MAX_PHOTOS - photos.length - sending));
    if (files.length > list.length) toast(`אפשר עד ${MAX_PHOTOS} תמונות`);
    sending += list.length; draw(); changed();
    await Promise.all(list.map(async (f) => {
      try { photos.push((await reqApi('photo', { data: await shrinkPhoto(f) })).url); }
      catch (e) { toast(`התמונה לא נשלחה: ${REQ_ERRORS[e.message] ?? e.message}`); }
      finally { sending--; draw(); changed(); }
    }));
  }
  const picker = (camera) => {
    const input = h('input', { type: 'file', accept: 'image/*', hidden: true, capture: camera ? 'environment' : null, multiple: camera ? null : true,
      onchange: (e) => { take(e.target.files); e.target.value = ''; } });
    return h('button', { class: 'button outlined', type: 'button', onclick: () => input.click() }, svgSpan('ph-ic', camera ? PHOTO_ICON : GALLERY_ICON), camera ? 'צילום' : 'מהמחשב או מהגלריה', input);
  };
  add.append(picker(true), picker(false));
  draw();
  return { els: h('div', { class: 'ph-field' }, h('span', { class: 'mn-small muted' }, 'תמונות (לא חובה)'), strip, add), photos: () => [...photos], texts: said, busy: () => sending > 0 };
}

// A recording on a message to the employees (owner, 2026-12-28): made here, sent alone ("voice",
// cloud/stock/voice.js); the message carries its address and length.
const VOICE_SECS = 180;
const MIC_ICON = '<svg viewBox="0 0 24 24"><path d="M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1 -6 0z"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg>';
/** What this browser records: AAC first, which every phone plays. */
const voiceKind = () => ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => window.MediaRecorder?.isTypeSupported(t));
const lengthText = (secs) => `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;
const voicePlayer = (v) => (v ? h('div', { class: 'vc-play' }, h('audio', { controls: true, preload: 'none', src: v.url }), h('span', { class: 'mn-small muted' }, lengthText(v.secs))) : null);
/**
 * A recording's words, under it (owner, 2027-01-01): a button writes them (cloud/stock/messages.js messageText;
 * the first time takes a few seconds, then they are kept) and hides them. What is open stays so when the page is
 * drawn again, and the same message drawn twice (the list, and it opened) changes together.
 */
const saidNow = new Map(); // by the recording's address: {open, busy, text, error, draws}
function voiceSaid(m) {
  if (!m.voice) return null;
  const { url } = m.voice, st = saidNow.get(url) ?? { open: false, draws: [] };
  saidNow.set(url, st);
  st.text = m.voice.text ?? st.text;
  const box = h('div', { class: 'said' });
  const all = () => { st.draws = st.draws.filter((d) => d.box.isConnected); for (const d of st.draws) d.draw(); };
  const tap = async () => {
    st.open = !st.open || !!st.error; st.error = null;
    if (!st.open || st.text != null || st.busy) return all();
    st.busy = true; all();
    try { st.text = (await ordCall('messageText', { id: m.id })).text; }
    catch (e) { st.error = `התמלול לא הצליח: ${e.message}`; }
    st.busy = false; all();
  };
  const draw = () => box.replaceChildren(...[
    h('button', { class: 'text', type: 'button', 'aria-expanded': String(st.open), onclick: tap }, st.open && !st.error ? 'הסתרת התמלול' : 'הצגת תמלול'),
    !st.open ? null : h('div', { class: 'said-text' + (st.text ? '' : ' muted'), role: 'status' }, st.busy ? 'מתמלל… זה לוקח כמה שניות' : st.error ?? (st.text || 'לא זוהו מילים בהקלטה')),
  ].filter(Boolean));
  st.draws.push({ box, draw });
  draw();
  return box;
}
/** The recording of a form: {els, voice(), busy(): being recorded or sent, cancel()}; [changed] is called when it changes. */
function voiceField(start = null, changed = () => {}) {
  let voice = start, state = 'idle', rec = null; // idle | asking | on | sending
  const els = h('div', { class: 'ph-field' });
  const set = (s) => { state = s; draw(); changed(); };
  const cancel = () => { const r = rec; rec = null; r?.stop(); if (state !== 'idle') set('idle'); };
  const button = (label, onclick, cls = 'outlined') => h('button', { class: `button ${cls}`, type: 'button', onclick }, svgSpan('ph-ic', MIC_ICON), label);
  async function record() {
    set('asking');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { set('idle'); toast(e.name === 'NotFoundError' ? 'לא נמצא מיקרופון' : 'אין גישה למיקרופון. צריך לאשר אותו בדפדפן.'); return; }
    if (state !== 'asking') { stream.getTracks().forEach((t) => t.stop()); return; }
    const type = voiceKind(), parts = [], began = Date.now();
    const mr = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 48000 });
    const me = { stop() { clearInterval(tick); if (mr.state !== 'inactive') mr.stop(); stream.getTracks().forEach((t) => t.stop()); }, secs: () => (Date.now() - began) / 1000 };
    // Left the screen: the microphone goes off.
    const tick = setInterval(() => {
      if (!els.isConnected) return cancel();
      if (me.secs() >= VOICE_SECS) return me.stop();
      const t = els.querySelector('.vc-time'); if (t) t.textContent = lengthText(me.secs());
    }, 250);
    mr.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    mr.onstop = async () => {
      if (rec !== me) return; // cancelled
      const secs = Math.max(1, Math.round(me.secs()));
      set('sending');
      try {
        const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(new Blob(parts, { type: type.split(';')[0] })); });
        const url = ord.dev ? data : (await ordCall('voice', { data: data.slice(data.indexOf(',') + 1), type: type.split(';')[0] })).url;
        if (rec === me) voice = { url, secs };
      } catch (e) { toast(`ההקלטה לא נשלחה: ${e.message}`); }
      if (rec === me) { rec = null; set('idle'); }
    };
    rec = me;
    mr.start(1000);
    set('on');
  }
  const draw = () => els.replaceChildren(...[
    state === 'on' ? h('div', { class: 'vc-on' }, h('i', { class: 'vc-dot' }), h('span', { class: 'vc-time grow' }, lengthText(rec.secs())),
      h('button', { class: 'text', type: 'button', onclick: cancel }, 'ביטול'), button('סיום', () => rec?.stop(), 'primary'))
      : state !== 'idle' ? h('span', { class: 'muted' }, state === 'asking' ? 'מחכה למיקרופון…' : 'ההקלטה עולה…')
        : voice ? h('div', { class: 'vc-on' }, voicePlayer(voice), h('button', { class: 'text', type: 'button', onclick: () => { voice = null; draw(); changed(); } }, 'הסר'))
          : voiceKind() && navigator.mediaDevices ? h('div', { class: 'ph-add' }, button('הקלטה קולית', record)) : null].filter(Boolean));
  draw();
  return { els, voice: () => voice, busy: () => state !== 'idle', cancel };
}
const byWho = (x) => (x.mine ? 'אתה' : x.name);
const reqs = { list: undefined, loading: false, all: false, decided: false, got: {}, busy: false };
function reqsLoad() {
  if (reqs.loading || !ordConfigured()) return;
  reqs.loading = true;
  reqApi('requests').then((d) => { reqs.list = d; }, (e) => { reqs.list = { error: e.message }; })
    .finally(() => { reqs.loading = false; empRedraw(); });
}
function reqFetch(id) {
  if (id in reqs.got || !ordConfigured()) return reqs.got[id];
  reqs.got[id] = undefined;
  reqApi('request', { id }).then((r) => { reqs.got[id] = r.request; }, (e) => { reqs.got[id] = { error: e.message }; }).finally(empRedraw);
  return undefined;
}
/** A change of a request or a suggestion; the answer (it again) shows at once, the list is read again. Null when refused. */
async function reqAct(op, body) {
  if (reqs.busy) return null;
  reqs.busy = true;
  try {
    const r = await reqApi(op, body);
    reqs.got[r.request.id] = r.request;
    reqApi('requests').then((d) => { reqs.list = d; empRedraw(); }, () => {});
    return r;
  } catch (e) { alert(REQ_ERRORS[e.message] ?? e.message); return null; }
  finally { reqs.busy = false; }
}
/** A suggestion for working better is the employees', under the messages; the rest are the customers' (owner, 2026-12-28). */
const reqLink = (link, id, type) => `${link(type === 'improve' ? 3 : 4)}&r=${encodeURIComponent(id)}`;

/**
 * The suggestions for working better (owner, 2026-12-28): each is what a person said, in full, with who and when
 * above it and the last note under it as an answer; the decided ones are folded, a line each.
 */
function improvesTab(link) {
  const d = reqs.list;
  if (d === undefined) reqsLoad();
  const card = (...body) => h('section', { class: 'card cc-card imp-card' },
    h('div', { class: 'imp-head' }, h('h2', { class: 'grow' }, 'הצעות פתוחות'),
      h('button', { class: 'text emp-add', type: 'button', onclick: () => reqSaveDialog(link, 'improve', null) }, oicon('add'), 'הצעה חדשה')), ...body);
  if (!d) return card(h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })));
  if (d.error) return card(h('p', { class: 'error' }, d.error));
  const all = [...(d.improves ?? [])];
  const open = all.filter((r) => !r.done).sort((a, b) => b.created.at - a.created.at), done = all.filter((r) => r.done);
  const item = (r) => h('a', { class: 'imp', href: reqLink(link, r.id, r.type) },
    h('span', { class: 'imp-av', 'aria-hidden': 'true' }, [...r.created.name][0]),
    h('span', { class: 'imp-body' },
      h('span', { class: 'imp-who' }, h('b', { class: 'grow' }, byWho(r.created)), h('span', {}, daysAgoText(r.created.at))),
      h('span', { class: 'imp-text' }, r.what),
      r.note ? h('span', { class: 'imp-note' }, r.note) : null,
      picThumb(r.photos, r.photoTexts),
      r.last?.kind === 'note' ? h('span', { class: 'imp-answer' }, h('b', {}, r.last.mine ? 'התשובה שלך' : r.last.name), r.last.text) : null));
  return [
    card(open.length ? h('div', { class: 'imp-list' }, open.map(item))
      : h('p', { class: 'muted' }, 'אין הצעות שמחכות להחלטה. הצעה שעובד יכתוב תופיע כאן.')),
    decidedFold(link, done)];
}

/** The suggestions already decided, of either kind, folded under the open ones. */
function decidedFold(link, done) {
  if (!done.length) return null;
  const yes = (r) => ['done', 'taken'].includes(r.status);
  const row = (r) => h('a', { class: `imp-done${yes(r) ? ' yes' : ''}`, href: reqLink(link, r.id, r.type) },
    h('span', { class: 'imp-mark', 'aria-hidden': 'true' }, yes(r) ? '✓' : '✕'),
    h('span', { class: 'grow' }, h('span', { class: 'imp-text' }, r.what), h('span', { class: 'imp-meta' }, `${r.statusText}, ${byWho(r.created)}`)));
  return h('details', { class: 'section emp-off imp-off', open: reqs.decided, ontoggle: (e) => { reqs.decided = e.currentTarget.open; } }, h('summary', {}, 'הצעות שהוחלט עליהן'),
    h('section', { class: 'card cc-card' }, h('div', { class: 'imp-dones' }, done.map(row))));
}

/**
 * The suggestions for products (owner, 2026-12-28: no counts, and not a plain list): a board of cards,
 * the newest first. The photo is the card; without one, the product's name is.
 */
function ideasTab(link) {
  const d = reqs.list;
  if (d === undefined) reqsLoad();
  const card = (...body) => h('section', { class: 'card cc-card imp-card' },
    h('div', { class: 'imp-head' }, h('h2', { class: 'grow' }, 'הצעות למוצרים'),
      h('button', { class: 'text emp-add', type: 'button', onclick: () => reqSaveDialog(link, 'idea', null) }, oicon('add'), 'הצעה חדשה')), ...body);
  if (!d) return card(h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })));
  if (d.error) return card(h('p', { class: 'error' }, d.error));
  const all = d.ideas ?? [];
  const open = all.filter((r) => !r.done).sort((a, b) => b.created.at - a.created.at);
  const tile = (r) => h('a', { class: `idea${r.photos?.length ? '' : ' plain'}`, href: reqLink(link, r.id, r.type) },
    r.photos?.length ? h('img', { src: r.photos[0], alt: '', loading: 'lazy' }) : null,
    h('span', { class: 'idea-body' },
      h('span', { class: 'idea-name' }, r.what),
      r.note ? h('span', { class: 'idea-note' }, r.note) : null,
      h('span', { class: 'idea-by' }, `${byWho(r.created)}, ${daysAgoText(r.created.at)}`)));
  return [
    card(open.length ? h('div', { class: 'ideas' }, open.map(tile))
      : h('p', { class: 'muted' }, 'אין הצעות פתוחות. מוצר שלקוח ביקש ואין בחנות יופיע כאן.')),
    decidedFold(link, all.filter((r) => r.done))];
}

/** What customers asked for: the open requests, and the closed ones under them. */
function requestsTab(link) {
  const d = reqs.list;
  if (d === undefined) reqsLoad();
  const card = (...body) => h('section', { class: 'card cc-card' },
    h('div', { class: 'card-title cc-title' }, h('span', { class: 'card-icon' }, oicon('cart')), h('h2', {}, 'בקשות לקוחות')), ...body);
  if (!d) return card(h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })));
  if (d.error) return card(h('p', { class: 'error' }, d.error));
  const all = d.orders ?? [];
  const list = all.filter((r) => !r.done), done = all.filter((r) => r.done);
  const waiting = list.filter((r) => r.status === 'arrived').length;
  const row = (r) => h('div', { class: 'rq-row' },
    h('a', { class: 'rq-main', href: reqLink(link, r.id, r.type) },
      picThumb(r.photos, r.photoTexts),
      h('div', { class: 'grow' }, h('div', { class: 'strong' }, r.name),
        h('div', { class: 'mn-small muted' }, [r.what, r.item?.kindText, r.deposit ? `מקדמה ${money(r.deposit)}` : null,
          `${byWho(r.created)}, ${daysAgoText(r.created.at)}`].filter(Boolean).join(' · ')), reqTermBar(r.term, true)),
      pill(r.statusText, REQ_TONE[r.status] ?? 'neutral')),
    r.phone && !r.done ? reqReach(r) : null);
  return card(
    waiting ? sectionCard({ tone: 'info' }, h('p', {}, waiting === 1 ? 'בקשה אחת הגיעה וצריך לעדכן את הלקוח' : `${waiting} בקשות הגיעו וצריך לעדכן את הלקוחות`)) : null,
    h('button', { class: 'button outlined ord-wide', type: 'button', onclick: () => reqSaveDialog(link, 'order', null) }, oicon('add'), 'בקשה חדשה מלקוח'),
    h('div', { class: 'rq-head' }, h('h3', { class: 'grow' }, 'בקשות פתוחות')),
    list.length ? list.map(row) : h('p', { class: 'muted' }, 'אין בקשות פתוחות.'),
    done.length ? [h('h3', {}, 'סגורות'),
      (reqs.all ? done : done.slice(0, 5)).map(row),
      done.length > 5 && !reqs.all ? h('button', { class: 'text', type: 'button', onclick: () => { reqs.all = true; render(); } }, `הצג את כל ${done.length}`) : null] : null);
}

/** WhatsApp to the customer, its words by where the request stands (the server's "message"); that it arrived is written down as "the customer was told". */
function messageCustomer(r, message) {
  const digits = r.phone.replace(/\D/g, '');
  const intl = r.phone.startsWith('+') ? digits : digits.startsWith('0') ? '972' + digits.slice(1) : digits;
  window.open(`https://wa.me/${intl}?text=${encodeURIComponent(message ?? '')}`, '_blank');
}
function tellCustomer(r) {
  messageCustomer(r, r.message);
  if (r.status !== 'arrived') return;
  reqAct('requestStatus', { id: r.id, status: 'told', note: 'נשלחה הודעה בוואטסאפ' }).then((x) => { if (x) { toast('נרשם שהלקוח עודכן'); render(); } });
}
/** The customer's number, a call and WhatsApp (owner, 2026-12-31). */
const reqReach = (r) => h('div', { class: 'reach' }, h('span', { class: 'num' }, r.phone.replace(/^(05\d)(\d{7})$/, '$1-$2')),
  h('a', { class: 'button outlined', href: `tel:${r.phone}` }, debtIcon('call'), 'חיוג'),
  h('button', { class: 'button outlined', type: 'button', onclick: () => tellCustomer(r) }, debtIcon('whatsapp'), 'וואטסאפ'));

/** One request or suggestion: its steps, the actions, and its history. */
function requestCard(link, id) {
  const r = reqFetch(id);
  const back = h('a', { href: r?.type === 'improve' ? `${link(3)}&s=improves` : `${link(4)}&s=${r?.type === 'idea' ? 'ideas' : 'orders'}` }, r?.type === 'order' ? '→ כל הבקשות' : '→ כל ההצעות');
  if (!r) return h('section', { class: 'card cc-card' }, back, h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })));
  if (r.error) return h('section', { class: 'card cc-card' }, back, h('p', { class: 'error' }, REQ_ERRORS[r.error] ?? r.error));
  const order = r.type === 'order', improve = r.type === 'improve';
  const steps = order ? ORDER_STEPS : improve ? IMPROVE_STEPS : IDEA_STEPS;
  const at = steps.findIndex(([v]) => v === r.status);
  const step = async (status, note) => { if (await reqAct('requestStatus', { id: r.id, status, note })) { toast('נשמר'); render(); } };
  const next = order ? ORDER_NEXT[r.status] : null;
  const waits = !order ? null : r.status === 'new' ? 'answer' : ['ok', 'ordered'].includes(r.status) ? 'arrive' : null;
  const notes = r.log.filter((x) => x.note);
  const btn = (label, onclick, cls = 'button outlined') => h('button', { class: cls, type: 'button', onclick }, label);
  const actions = order ? [
    r.status === 'arrived' && r.phone ? btn([debtIcon('whatsapp'), 'שלח ללקוח הודעה בוואטסאפ'], () => tellCustomer(r), 'button primary') : null,
    r.status === 'arrived' ? btn(r.phone ? 'עדכנתי אותו בדרך אחרת' : 'הלקוח עודכן (בטלפון או בחנות)', () => step('told'), r.phone ? 'button outlined' : 'button primary') : null,
    next ? btn(next[1], () => step(next[0]), 'button primary') : null,
  ] : [
    !r.done ? (improve ? btn('יושם', () => step('done')) : btn('הוכנס לחנות', () => step('taken'))) : null,
    !r.done ? btn('לא מתאים', () => step('no')) : null,
  ];
  return h('section', { class: 'card cc-card' },
    back,
    h('div', { class: 'card-title cc-title' }, h('h2', { class: 'grow' }, order ? r.name : r.what), btn('עריכה', () => reqSaveDialog(link, r.type, r), 'text')),
    order ? (r.phone ? reqReach(r) : h('p', { class: 'muted' }, 'אין טלפון'))
      : h('p', { class: 'muted' }, r.created.mine ? 'ההצעה שלך' : `הציע ${r.created.name}`),
    order ? h('p', {}, 'מה ביקש: ', h('b', {}, r.what), r.item ? [' · ', pill(r.item.kindText, r.item.kind === 'unheld' ? 'info' : 'danger')] : null, r.deposit ? [' · מקדמה ששולמה: ', h('b', {}, money(r.deposit))] : null) : null,
    r.note ? h('p', { class: 'mn-small muted' }, r.note) : null,
    photoSaid(r.photos, r.photoTexts, r.deleted ? null : (i) => reqPhotoDialog(r, i)),
    waits ? h('div', { class: 'rq-ask' },
      waits === 'answer' && !r.deleted ? h('h3', {}, 'אפשר להביא לו את זה?') : null,
      h('div', { class: 'rq-ask-top' }, h('b', { class: 'grow' }, r.term ? REQ_TERM[waits] : waits === 'answer' ? 'לא נקבע מתי נחזיר תשובה' : 'לא נקבע מתי זה יגיע'),
        r.deleted ? null : btn(r.term ? 'שינוי' : 'קביעת מועד', () => reqTimeDialog(r, waits), 'text')),
      reqTermBar(r.term),
      waits === 'answer' && !r.deleted ? h('div', { class: 'debt-actions' }, btn('אפשר להביא', () => reqAnswerDialog(r, true), 'button primary'), btn('אי אפשר', () => reqAnswerDialog(r, false))) : null) : null,
    h('div', { class: 'rq-steps' }, (at < 0 ? ORDER_ENDS.filter(([v]) => v === r.status) : steps).map(([v, label], i) =>
      h('span', { class: 'rq-step' + (v === r.status ? ' on' : i < at && order ? ' past' : '') }, label))),
    h('div', { class: 'debt-actions' }, actions.filter(Boolean),
      btn('הוספת הערה', () => reqNoteDialog(r)),
      btn('שינוי מצב', () => reqStatusDialog(r))),
    notes.length ? [h('h3', {}, 'הערות'), h('div', { class: 'rq-notes' }, notes.map((x) => h('div', { class: 'rq-note' },
      h('div', { class: 'rq-note-top' }, h('b', {}, byWho(x)), h('span', { class: 'grow' }, whenText(x.at) + (x.edited ? ', נערכה' : '')),
        x.mayEdit ? h('button', { class: 'text', type: 'button', 'aria-label': `עריכת ההערה: ${x.note}`, onclick: () => reqNoteDialog(r, x) }, 'עריכה') : null),
      h('div', { class: 'rq-note-text' }, x.note))))] : null,
    h('h3', {}, 'היסטוריה'),
    h('div', { class: 'rs-log' }, r.log.filter((x) => x.kind !== 'note' || !x.note).map((x) => h('div', {}, h('b', {}, byWho(x)), ` · ${whenText(x.at)}: ${x.text}`))));
}

/** A new customer's request, or a request or a suggestion changed. */
function reqSaveDialog(link, type, ex) {
  const order = type === 'order', improve = type === 'improve';
  const nameIn = h('input', { class: 'search', value: ex?.name ?? '', placeholder: 'שם הלקוח' });
  const phoneIn = h('input', { class: 'search', type: 'tel', inputmode: 'tel', value: ex?.phone ?? '', placeholder: 'להודעה בוואטסאפ כשזה מגיע', dir: 'ltr' });
  const whatIn = improve ? h('textarea', { class: 'search', rows: 3 }) : h('input', { class: 'search', value: ex?.what ?? '', placeholder: order ? 'למשל: כפפות טקטיות מידה L, שחור' : 'למשל: פודים ל-Xros 4' });
  if (improve) whatIn.value = ex?.what ?? '';
  const depositIn = amountInput(ex?.deposit, 'לא חובה');
  const noteIn = h('input', { class: 'search', value: ex?.note ?? '', placeholder: order ? 'לא חובה, למשל: מאיזה ספק' : 'לא חובה' });
  const pics = photoField(ex?.photos, undefined, ex?.photoTexts ?? []);
  const answerIn = order && !ex ? timePick('answer', isoIn(1)) : null;
  const save = async (e) => {
    if (pics.busy()) { toast('רגע, התמונות עוד נשלחות'); return; }
    const what = whatIn.value.trim();
    if (order && !nameIn.value.trim()) { nameIn.focus(); toast('כתוב את שם הלקוח'); return; }
    if (!what) { whatIn.focus(); toast(order ? 'כתוב מה הלקוח מבקש' : 'כתוב מה ההצעה'); return; }
    const deposit = num(depositIn.value);
    if (order && (Number.isNaN(deposit) || deposit < 0)) { depositIn.focus(); toast('הסכום לא תקין'); return; }
    if (order && !ex && !phoneIn.value.trim() && !confirm('בלי טלפון אי אפשר לשלוח ללקוח הודעה כשזה מגיע. להמשיך בכל זאת?')) return;
    const dlg = e.currentTarget.closest('dialog');
    const x = await reqAct('requestSave', { id: ex?.id, type, what, note: noteIn.value.trim(), photos: pics.photos(), photoTexts: pics.texts(), ...(order ? { name: nameIn.value.trim(), phone: phoneIn.value.trim(), deposit, answerBy: answerIn?.value() } : {}) });
    if (!x) return;
    dlg.close();
    toast(ex ? 'נשמר' : x.merged ? 'ההצעה כבר קיימת' : order ? 'הבקשה נרשמה' : improve ? 'הצעת הייעול נוספה' : 'ההצעה נוספה');
    if (!ex) location.hash = reqLink(link, x.request.id, type); else render();
  };
  ordDialog(ex ? 'עריכה' : order ? 'בקשה חדשה מלקוח' : improve ? 'הצעת ייעול חדשה' : 'הצעה חדשה למוצר', h('div', { class: 'mn-form' },
    !ex && !order ? h('p', { class: 'mn-small muted' }, improve ? 'איך לעבוד טוב יותר.'
      : 'משהו שאין בחנות ושווה להכניס. אם כבר יש הצעה כזו, היא לא תירשם פעמיים.') : null,
    order ? field('שם הלקוח', nameIn) : null,
    order ? field('טלפון', phoneIn) : null,
    field(order ? 'מה הוא מבקש' : improve ? 'מה ההצעה' : 'איזה מוצר', whatIn),
    answerIn ? h('div', { class: 'form-row' }, h('span', { class: 'muted' }, 'תוך כמה זמן נחזיר לו תשובה'), answerIn.el) : null,
    order ? field('מקדמה', depositIn) : null,
    field('הערה', noteIn),
    pics.els),
  [closeBtn(), h('button', { class: 'button primary', type: 'button', onclick: save }, ex ? 'שמור' : 'הוסף')]);
  setTimeout(() => (ex ? null : (order ? nameIn : whatIn).focus()), 50);
}
/** What to say after a note: whether the one who suggested the product got it on their phone. */
const toldText = (x) => (!x.told ? 'נרשם' : x.told.phones ? `נרשם, ונשלחה התראה אל ${x.told.name}` : `נרשם. אצל ${x.told.name} ההתראות לא מופעלות בטלפון`);
/** The answer to the customer (owner, 2026-12-31): it can be brought, with by when; or it can't, which closes the request. */
function reqAnswerDialog(r, can) {
  const say = h('div', { class: 'rq-say' });
  const words = () => (!can ? r.answers?.cant : r.answers?.ok.replace('{day}', () => dayComma(pick.value())));
  const pick = can ? timePick('arrive', isoIn(7), () => { say.textContent = words() ?? ''; }) : null;
  say.textContent = words() ?? '';
  const save = (send) => async (e) => {
    if (reqs.busy) return;
    const dlg = e.currentTarget.closest('dialog');
    if (send) messageCustomer(r, words());
    if (await reqAct('requestStatus', { id: r.id, status: can ? 'ok' : 'cant', arriveBy: pick?.value(), note: send ? 'נשלחה הודעה בוואטסאפ' : '' })) { dlg.close(); toast('נשמר'); render(); }
  };
  ordDialog(can ? 'אפשר להביא' : 'אי אפשר להביא', h('div', { class: 'mn-form' }, h('p', { class: 'mn-small muted' }, `${r.name}: ${r.what}${can ? '' : '. הבקשה תיסגר.'}`),
    pick ? h('div', { class: 'form-row' }, h('span', { class: 'muted' }, 'תוך כמה זמן זה יגיע לחנות'), pick.el) : null,
    r.answers ? h('div', { class: 'form-row' }, h('span', { class: 'muted' }, 'ההודעה ללקוח'), say) : null,
    r.answers ? h('button', { class: 'button primary', type: 'button', onclick: save(true) }, debtIcon('whatsapp'), 'שמור ושלח בוואטסאפ') : null),
  [closeBtn(), h('button', { class: r.answers ? 'button outlined' : 'button primary', type: 'button', onclick: save(false) }, r.answers ? 'שמור בלי לשלוח' : 'שמור')]);
}
/** The time a request waits for ([kind]), set or changed. */
function reqTimeDialog(r, kind) {
  const pick = timePick(kind, r.term && r.term.due >= isoIn(0) ? r.term.due : isoIn(kind === 'answer' ? 1 : 7));
  const save = async (e) => {
    const dlg = e.currentTarget.closest('dialog');
    if (await reqAct('requestTime', { id: r.id, by: pick.value() })) { dlg.close(); toast('נשמר'); render(); }
  };
  ordDialog(kind === 'answer' ? 'תוך כמה זמן נחזיר לו תשובה' : 'תוך כמה זמן זה יגיע לחנות', h('div', { class: 'mn-form' }, h('p', { class: 'mn-small muted' }, `${r.name}: ${r.what}`), pick.el),
    [closeBtn(), h('button', { class: 'button primary', type: 'button', onclick: save }, 'שמור')]);
}
/** What is written of one photo, from the photo itself (owner, 2026-12-31). */
function reqPhotoDialog(r, i) {
  const textIn = h('textarea', { class: 'search', rows: 3, maxlength: 200, placeholder: 'למשל: הדגם, המידה, הצבע' });
  textIn.value = r.photoTexts?.[i] ?? '';
  const save = async (e) => {
    const dlg = e.currentTarget.closest('dialog');
    if (await reqAct('requestPhotoText', { id: r.id, url: r.photos[i], text: textIn.value.trim() })) { dlg.close(); toast('נשמר'); render(); }
  };
  ordDialog('הטקסט של התמונה', h('div', { class: 'mn-form' }, h('img', { class: 'said-one', src: r.photos[i], alt: '' }), field('מה רואים בתמונה', textIn)),
    [closeBtn(), h('button', { class: 'button primary', type: 'button', onclick: save }, 'שמור')]);
  setTimeout(() => textIn.focus(), 50);
}
/** A new note, or [old] one's words put right (owner, 2026-12-28). */
function reqNoteDialog(r, old = null) {
  const noteIn = h('textarea', { class: 'search', rows: 3, placeholder: r.type === 'order' ? 'למשל: הספק אמר שיגיע ביום חמישי' : 'למשל: ננסה את זה בשבוע הבא' });
  const save = async (e) => {
    if (!noteIn.value.trim()) { noteIn.focus(); toast('כתוב הערה'); return; }
    const dlg = e.currentTarget.closest('dialog');
    const note = noteIn.value.trim();
    const x = await (old ? reqAct('requestNoteEdit', { id: r.id, at: old.at, was: old.note, note }) : reqAct('requestNote', { id: r.id, note }));
    if (x) { dlg.close(); toast(old ? 'נשמר' : toldText(x)); render(); }
  };
  if (old) noteIn.value = old.note;
  ordDialog(old ? 'עריכת הערה' : 'הערה', h('div', { class: 'mn-form' }, h('p', { class: 'mn-small muted' }, 'כולם יראו אותה ומי כתב.'), field('מה לרשום', noteIn)),
    [closeBtn(), h('button', { class: 'button primary', type: 'button', onclick: save }, old ? 'שמור' : 'רשום')]);
  setTimeout(() => noteIn.focus(), 50);
}
function reqStatusDialog(r) {
  const steps = r.type === 'order' ? [...ORDER_STEPS, ...ORDER_ENDS] : r.type === 'improve' ? IMPROVE_STEPS : IDEA_STEPS;
  let pick = r.status;
  const noteIn = h('input', { class: 'search', placeholder: 'לא חובה, למשל: הלקוח ביטל' });
  const save = async (e) => {
    const dlg = e.currentTarget.closest('dialog');
    if (await reqAct('requestStatus', { id: r.id, status: pick, note: noteIn.value.trim() })) { dlg.close(); toast('נשמר'); render(); }
  };
  ordDialog('שינוי מצב', h('div', { class: 'mn-form' }, h('p', { class: 'mn-small muted' }, 'אפשר גם לחזור אחורה אם משהו נרשם בטעות.'),
    steps.map(([v, label]) => {
      const box = h('input', { type: 'radio', name: 'rq-st', onchange: () => { pick = v; } });
      box.checked = v === r.status;
      return h('label', { class: 'check-row rs-radio' }, box, h('span', { class: 'check-title' }, label));
    }),
    field('הערה', noteIn)),
  [closeBtn(), h('button', { class: 'button primary', type: 'button', onclick: save }, 'שמור')]);
}

// --- alerts -----------------------------------------------------------------------------------
/** What the employees wrote in [days] (today and yesterday) after [seenAt]. (The phone's core/ShiftAlerts.kt.) */
function empAlerts(days, seenAt) {
  return days.filter((d) => d && !d.error).flatMap((d) => d.entries.filter((e) => !e.mine && (e.at ?? 0) > seenAt).map((entry) => ({ date: d.date, entry })));
}
/** The newest entry's time in [days] (the server's clock): what is seen up to it. */
const newestEntry = (days) => Math.max(0, ...days.flatMap((d) => (d && !d.error ? d.entries ?? [] : []).map((e) => e.at ?? 0)));
/** Today and yesterday, as read (read if not yet). */
function alertDays() {
  const today = M.todayIso();
  return [cashDay(M.addDays(today, -1)), cashDay(today)];
}
/** When the employees' screen was last looked at; the first time, what is there now counts as seen. */
function empSeenAt(days) {
  let v = localGet(EMP_SEEN);
  if (v == null && days.every((d) => d && !d.error)) { v = String(newestEntry(days)); localSet(EMP_SEEN, v); }
  return +(v ?? Number.MAX_SAFE_INTEGER);
}
function empNavBadge() {
  if (!ordConfigured()) return null;
  const days = alertDays();
  const n = empAlerts(days, empSeenAt(days)).length;
  return n ? h('span', { class: 'badge' }, String(n)) : null;
}
function empBadgeUpdate() {
  const a = document.querySelector('.top nav a.emp-nav');
  if (!a) return;
  a.querySelector('.badge')?.remove();
  const b = empNavBadge();
  if (b) a.append(b);
}
// Read again every five minutes (the count on the tab), unless a dialog is open.
setInterval(() => {
  if (!ordConfigured() || document.querySelector('dialog[open]')) return;
  const today = M.todayIso();
  delete cashState.days[today]; delete cashState.days[M.addDays(today, -1)];
  alertDays();
}, 5 * 60000);

const emp = { since: null };
/** The bell on the employees' screen: what is new since it was last opened. */
function empBell(link) {
  const days = alertDays();
  const list = empAlerts(days, emp.since ?? empSeenAt(days));
  const when = (date) => (date === M.todayIso() ? 'היום' : `אתמול ${shortDate(date)}`);
  const row = (a) => h('a', { class: 'row', href: moneyDayLink(a.date), onclick: () => dlg.close() },
    h('div', { class: 'row-main' },
      h('div', { class: 'row-title' }, `${a.entry.by}: ${cashKind(a.entry)} ${money(a.entry.amount)}`),
      h('div', { class: 'muted' }, when(a.date), a.entry.note ? ` · ${a.entry.note}` : '')));
  const dlg = h('dialog', { class: 'alerts' }, h('h2', {}, 'התראות עובדים'),
    list.length ? list.map(row) : h('p', { class: 'muted' }, 'אין התראות.'),
    h('div', { class: 'actions' }, h('button', { class: 'text', onclick: () => dlg.close() }, 'סגור')));
  return h('span', { class: 'bell-wrap' },
    h('button', { class: 'bell', 'aria-label': 'התראות', title: 'התראות', onclick: () => dlg.showModal() }, '🔔',
      list.length ? h('span', { class: 'badge' }, String(list.length)) : null),
    dlg);
}
/** The screen is opened: what was new stays marked while it is open, and counts as seen. */
function empEnter() {
  cashRefresh();
  emp.since = null;
  if (!state.money && state.data) loadMoney(); // for "into the book" beside the close
}

// --- the screen ---------------------------------------------------------------------------------
function employeesView(query) {
  const today = M.todayIso();
  // Five tabs, each for one thing (owner, 2026-12-28): the team, the shifts, the pay, the messages and
  // the customers (their debts and requests together). The month's days are on the money tab's register.
  const TABS = ['', 'shifts', 'pay', 'messages', 'customers'];
  const asked = query.get('tab') ?? '';
  const tab = Math.max(0, TABS.indexOf(query.get('pay') ? 'pay' : { debts: 'customers', requests: 'customers' }[asked] ?? asked)); // links kept from before
  const day = /^\d{4}-\d{2}-\d{2}$/.test(query.get('d') ?? '') && query.get('d') <= today ? query.get('d') : today;
  const ym = /^\d{4}-\d{2}$/.test(query.get('m') ?? '') ? query.get('m') : today.slice(0, 7);
  const link = (t, d = day, mm = ym) => `#/employees?${t ? `tab=${TABS[t]}&` : ''}m=${mm}&d=${d}`;
  if (!ordConfigured()) {
    return page('employees', 'עובדים', null, null, signInExpired()
      ? sectionCard({ tone: 'warning' }, h('p', {}, 'החיבור ל-Google פג (הוא תקף שעה). כדי לראות כאן את העובדים, התחבר מחדש.'),
        h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => signIn() }, 'התחבר מחדש')))
      : sectionCard({ tone: 'warning' },
        h('p', {}, 'חסר מפתח לרשימה המשותפת. פתחו פעם אחת בדפדפן הזה את הקישור לדף המלאי עם המפתח של הבעלים.')));
  }
  if (!state.money && state.data) loadMoney(); // for "into the book" beside the close
  const person = query.get('p');
  // What was new when the screen opened stays marked; it is seen from now on.
  const days = alertDays();
  if (emp.since == null && days.every((d) => d && !d.error)) {
    emp.since = empSeenAt(days);
    localSet(EMP_SEEN, String(Math.max(emp.since, newestEntry(days))));
  }
  pageAlerts = empBell(link);
  const tabs = tabRow([[micon('person'), 'צוות'], [micon('calendar'), 'משמרות'], [micon('wallet'), 'שכר'], [oicon('send'), 'הודעות'], [micon('card'), 'לקוחות']], tab, (i) => { location.hash = link(i); });
  const sub = query.get('s'), req = query.get('r');
  const body = h('div', { class: 'mn' }, tab === 0 ? teamTab(person, ym, today, link, query.get('v')) : tab === 1 ? shiftsTab(link, query.get('s'))
    : tab === 2 ? empMonthCard(ym, day, today, link) : req ? requestCard(link, req) : tab === 3 ? messagesTab(link, sub) : customersTab(link, sub, query.get('c')));
  if (!person) onMoneySwipe(body, (dir) => { const t = Math.max(0, Math.min(TABS.length - 1, tab + (dir ? 1 : -1))); if (t !== tab) location.hash = link(t); });
  return page('employees', null, null, tabs, body);
}
/** A row of choices that are links: [label, href, on]. */
const segLinks = (items) => h('nav', { class: 'emp-tabs' }, items.map(([label, href, on]) => h('a', { href, class: on ? 'on' : '', 'aria-current': on ? 'page' : null }, label)));
const openCount = (list) => { const n = (list ?? []).filter((r) => !r.done).length; return n ? ` (${n})` : ''; };
/** The customers (owner, 2026-12-28): their debts, their requests and what they asked the shop to bring. */
function customersTab(link, sub, customer) {
  if (customer) return debtCustomerCard(link, customer);
  const at = ['orders', 'ideas'].includes(sub) ? sub : 'debts';
  if (reqs.list === undefined) reqsLoad();
  const to = (s) => `${link(4)}&s=${s}`;
  return [segLinks([['חובות', to('debts'), at === 'debts'], [`בקשות${openCount(reqs.list?.orders)}`, to('orders'), at === 'orders'], [`הצעות${openCount(reqs.list?.ideas)}`, to('ideas'), at === 'ideas']]),
    at === 'debts' ? debtsTab(link) : at === 'ideas' ? ideasTab(link) : requestsTab(link)];
}
/** Rows that open in place: which are open, kept while the screen is drawn again. */
const folds = new Set();
function foldRow(id, title, sub, end, body) {
  const open = folds.has(id);
  return h('div', { class: 'fold-row' },
    h('button', { class: 'fold-btn', type: 'button', 'aria-expanded': String(open), onclick: () => { if (open) folds.delete(id); else folds.add(id); render(); } },
      h('span', { class: 'grow' }, h('b', {}, title), sub ? h('span', { class: 'muted' }, sub) : null), end, h('span', { class: 'chev small' }, open ? '▲' : '▼')),
    open ? h('div', { class: 'fold-body' }, body()) : null);
}

// --- the day, as the employees' "קופה" tab, with the owner's rights ----------------------------
const hhmm = (ms) => (ms ? new Date(ms).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : '');
const hoursText = (x) => `${Number(x).toLocaleString('he-IL', { maximumFractionDigits: 2 })} שעות`;
/** A day's wage: the hours from–to at [rate], rounded to a shekel (cloud/stock/cash.js wageOf). */
const wageOf = (from, to, rate) => { const x = (toMinutes(to) - toMinutes(from)) / 60; return { hours: Math.round(x * 100) / 100, amount: Math.round(x * rate) }; };
const toMinutes = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const entryHours = (e) => (e.from ? ltr(`${e.from}–${e.to}`) : null);

/**
 * Asks before money paid not out of the register is written twice for one the same day
 * (owner, 2026-12-16: the server's 'dup off'); → whether to write it all the same.
 */
const askSure = (text) => new Promise((done) => {
  let ok = false;
  const dlg = moneyDialog('לרשום בכל זאת?', h('p', {}, text),
    [closeBtn(), h('button', { class: 'text', onclick: () => { ok = true; dlg.close(); } }, 'רשום')], () => done(ok));
});
const DUP_OFF = 'לעובד הזה כבר נרשם באותו יום כסף מהסוג הזה שלא מהקופה (או מקדמה ידנית). אולי זה אותו כסף פעמיים?';

/** Sends a change of [date]; the answer is the day again, shown at once (the month is read again). */
async function empDayCall(date, op, body) {
  try {
    try { cashState.days[date] = await cashCall(op, { date, ...body }); } catch (e) {
      if (e.message !== 'dup off') throw e;
      if (!(await askSure(DUP_OFF))) return false;
      cashState.days[date] = await cashCall(op, { date, ...body, sure: true });
    }
    delete cashState.months[date.slice(0, 7)]; delete cashState.misc['z' + date.slice(0, 7)];
    // The comparison with the Z was of the day as it was before.
    keepRead('day', { date }, cashState.days[date]); localDel(lastName('zCheck', { month: date.slice(0, 7) }));
    render();
    return true;
  } catch (e) {
    moneyDialog('לא נשמר', h('p', {}, CASH_ERRORS[e.message] ?? e.message), [h('button', { class: 'text', onclick: (ev) => ev.currentTarget.closest('dialog').close() }, 'סגור')]);
    return false;
  }
}

/** A row of choices, one on. */
function segRow(options, now, pick) {
  const el = h('div', { class: 'segmented emp-seg' }, options.map(([v, label]) => h('button', { class: 'seg' + (now === v ? ' on' : ''), type: 'button', onclick: (e) => {
    pick(v); for (const b of el.children) b.classList.toggle('on', b === e.currentTarget);
  } }, label)));
  return el;
}
const field = (label, el) => h('label', { class: 'form-row' }, h('span', { class: 'muted' }, label), el);
const amountInput = (v, placeholder = '') => h('input', { class: 'search', inputmode: 'decimal', placeholder, value: amountText(v) });
const closeBtn = (label = 'ביטול') => h('button', { class: 'text', type: 'button', onclick: (e) => e.currentTarget.closest('dialog').close() }, label);

/** The clock (owner, 2026-12-16): the hours as on a phone, 1–12 outside, 13–23 and 00 inside; the minutes only by quarters of an hour. */
const two = (n) => String(n).padStart(2, '0');
const HOUR_MARKS = Array.from({ length: 24 }, (_, hr) => ({ value: hr, label: hr === 0 ? '00' : String(hr), at: hr % 12, inner: hr === 0 || hr > 12, strong: true }));
const MINUTE_MARKS = [0, 15, 30, 45].map((m) => ({ value: m, label: two(m), at: m / 5, inner: false, strong: true }));
/** The hour at [angle] (degrees from 12 o'clock, clockwise). */
const hourAt = (angle, inner) => { const i = Math.round(angle / 30) % 12; return inner ? (i === 0 ? 0 : i + 12) : (i === 0 ? 12 : i); };
/** The quarter of an hour nearest [angle]. */
const minuteAt = (angle) => (Math.round(angle / 90) % 4) * 15;
/** The store's day (owner, 2026-12-16): shifts start at 06:30 at the earliest and end at 21:00 at the latest; the rest of the clock is greyed out. */
const hourOpen = (hr) => hr >= 6 && hr <= 21;
const minuteOpen = (hr, m) => (hr === 6 ? m >= 30 : hr === 21 ? m === 0 : true);
const fitMinute = (hr, m) => (hr === 6 ? Math.max(m, 30) : hr === 21 ? 0 : m);
const svgEl = (tag, attrs = {}, text) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
};
/** A clock face: tap a number or drag the hand; [onChange] follows the finger, [onDone] gets where it was let go. */
function clockDial(marks, selected, valueAt, onChange, onDone, ok = () => true) {
  const C = 130, rings = marks.some((m) => m.inner);
  const pos = (m) => { const a = (m.at * Math.PI) / 6, r = m.inner ? 68 : 104; return [C + r * Math.sin(a), C - r * Math.cos(a)]; };
  const svg = svgEl('svg', { viewBox: '0 0 260 260', class: 'dial' });
  const draw = (sel) => {
    const m = marks.find((x) => x.value === sel);
    svg.replaceChildren(svgEl('circle', { cx: C, cy: C, r: C, class: 'face' }));
    if (!rings) marks.filter((x) => x.strong && ok(x.value)).forEach((x) => { const [px, py] = pos(x); svg.append(svgEl('circle', { cx: px, cy: py, r: 19, class: 'q' })); });
    if (m) {
      const [px, py] = pos(m);
      svg.append(svgEl('line', { x1: C, y1: C, x2: px, y2: py, class: 'hand' }), svgEl('circle', { cx: C, cy: C, r: 4, class: 'dot' }), svgEl('circle', { cx: px, cy: py, r: 20, class: 'dot' }));
    }
    marks.forEach((x) => {
      const [px, py] = pos(x);
      svg.append(svgEl('text', { x: px, y: py, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: (x.inner ? 'in' : x.strong ? 'st' : 'wk') + (x === m ? ' on' : ok(x.value) ? '' : ' off') }, x.label));
    });
  };
  draw(selected);
  let down = null, moved = false, cur = selected;
  const at = (e, drag) => {
    const b = svg.getBoundingClientRect();
    const x = ((e.clientX - b.left) * 260) / b.width - C, y = ((e.clientY - b.top) * 260) / b.height - C;
    let a = (Math.atan2(x, -y) * 180) / Math.PI;
    if (a < 0) a += 360;
    return valueAt(a, rings && Math.hypot(x, y) < 86, drag);
  };
  svg.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; moved = false; svg.setPointerCapture(e.pointerId); e.preventDefault(); });
  svg.addEventListener('pointermove', (e) => {
    if (!down || (!moved && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 8)) return;
    moved = true;
    const v = at(e, true);
    if (ok(v)) { cur = v; draw(cur); onChange(cur); }
  });
  svg.addEventListener('pointerup', (e) => {
    if (!down) return;
    down = null;
    const v = moved ? cur : at(e, false);
    if (v == null || !ok(v)) return;
    draw(v); onDone(v);
  });
  svg.addEventListener('pointercancel', () => { down = null; });
  return svg;
}
/**
 * Hours from–to on a clock (owner, 2026-12-16): a tap opens it under them, the hour, then by itself
 * the minutes. [guess](k): where it opens when that hour is empty; [empty]: shown for none; [onSet]: after a change.
 * As on the employees' page (web/stock.html), for a day's wage (owner, 2026-12-16).
 */
function hourPicker(init, guess = () => "", empty = "לא חובה", onSet = () => {}) {
  const hours = { from: init.from ?? '', to: init.to ?? '' };
  let picking = null, pH = null, pM = 0, mode = 'h';
  const hoursEl = h('div', { class: 'hours' }), pickerEl = h('div', {});
  const openHour = (k) => {
    picking = picking === k ? null : k;
    const t = /^(\d\d):(\d\d)$/.exec(hours[k] || guess(k));
    pH = t ? +t[1] : null; pM = t ? (Math.round(+t[2] / 15) % 4) * 15 : 0; mode = 'h';
    draw();
  };
  const draw = () => {
    hoursEl.replaceChildren(...[['from', 'מ-'], ['to', 'עד']].map(([k, label]) => h('button', {
      class: 'hour-btn' + (hours[k] ? ' set' : '') + (picking === k ? ' open' : ''), type: 'button', onclick: () => openHour(k),
    }, h('span', { class: 'l' }, label), h('span', { class: 'v' }, hours[k] ? ltr(hours[k]) : empty))));
    if (!picking) { pickerEl.replaceChildren(); return; }
    const hh = h('button', { class: 'part' + (mode === 'h' ? ' on' : ''), type: 'button', onclick: () => { mode = 'h'; draw(); } }, pH == null ? '--' : two(pH));
    const mm = h('button', { class: 'part' + (mode === 'm' ? ' on' : ''), type: 'button', onclick: () => { mode = 'm'; draw(); } }, two(pM));
    const dial = mode === 'h'
      ? clockDial(HOUR_MARKS, pH, hourAt, (v) => { hh.textContent = two(v); }, (v) => { pH = v; pM = fitMinute(v, pM); mode = 'm'; draw(); }, hourOpen)
      : clockDial(MINUTE_MARKS, pM, minuteAt, (v) => { mm.textContent = two(v); }, (v) => { pM = v; mm.textContent = two(v); }, (m) => minuteOpen(pH, m));
    pickerEl.replaceChildren(h('div', { class: 'picker' },
      h('div', { class: 'row' }, h('span', { class: 't' }, picking === 'from' ? 'מאיזו שעה?' : 'עד איזו שעה?'),
        hours[picking] ? h('button', { class: 'link danger-text', type: 'button', onclick: () => { hours[picking] = ''; picking = null; draw(); onSet(); } }, 'בלי שעה') : null),
      h('div', { class: 'readout', dir: 'ltr' }, hh, h('span', {}, ':'), mm),
      dial,
      h('div', { class: 'acts' },
        h('button', { class: 'primary', type: 'button', disabled: !(pH != null && hourOpen(pH) && minuteOpen(pH, pM)), onclick: () => { hours[picking] = `${two(pH)}:${two(pM)}`; picking = null; draw(); onSet(); } }, 'אישור'),
        h('button', { class: 'ghost', type: 'button', onclick: () => { picking = null; draw(); } }, 'ביטול'))));
  };
  draw();
  // The end after the start (owner, 2026-12-16): said here before anything is sent.
  const ok = () => (hours.from && hours.to && hours.to <= hours.from ? (alert('השעות לא תקינות: שעת הסיום צריכה להיות אחרי שעת ההתחלה.'), false) : true);
  const set = (v) => { hours.from = v.from ?? ''; hours.to = v.to ?? ''; picking = null; draw(); };
  return { hours, els: [hoursEl, pickerEl], ok, set };
}
/**
 * Money taken out of the register: a new one, or one changed or deleted (anyone's, as the owner).
 * An advance or a wage is an employee's, written for them; a wage is their hours at their rate.
 */
function entryDialog(d, ex) {
  if (ex?.goods) return goodsDialog(d, ex);
  let type = ex?.type ?? 'advance';
  const amountIn = amountInput(ex?.type === 'wage' ? null : ex?.amount, '0'), noteIn = h('input', { class: 'search', value: ex?.note ?? '' });
  // The hours on a clock, as on the employees' page (owner, 2026-12-16): hours, then quarter hours.
  const hp = hourPicker({ from: ex?.from ?? '', to: ex?.to ?? '' }, () => '', 'בחר שעה', () => { typed = true; shiftNote.style.display = 'none'; showWage(); });
  const fromIn = { get value() { return hp.hours.from; }, focus() {} }, toIn = { get value() { return hp.hours.to; }, focus() {} };
  const noteLabel = h('span', { class: 'muted' }), who = h('div', { class: 'mn-small muted' }), wageLine = h('div', { class: 'emp-wage' });
  // No advance or wage for the shop's owner on the list (owner, 2026-12-16).
  const staff = payStaff();
  if (ex && !ex.mine && ex.key && ex.type !== 'other' && !staff.some((w) => w.key === ex.key)) staff.push({ key: ex.key, name: ex.by });
  const first = ex && !ex.mine ? ex.key ?? '' : '';
  const whoSel = h('select', { class: 'select' }, h('option', { value: '' }, 'בחר עובד'),
    staff.map((w) => h('option', { value: w.key, selected: w.key === first || null }, w.name)));
  const whoRow = field('של מי', whoSel), amountRow = field('סכום', amountIn);
  // A new day's wage starts from the employee's hours in the day's shifts, to change (owner, 2026-12-16):
  // filled when one is chosen, unless the hours were typed.
  const shiftNote = h('div', { class: 'mn-small muted' }, 'השעות מהסידור של היום. אפשר לשנות.');
  const hoursRow = h('div', { class: 'emp-hours' }, ...hp.els, shiftNote);
  let typed = !!ex;
  const fromShift = () => {
    const sh = typed ? null : d.shifts?.[whoSel.value];
    const ok = !!(sh?.from && sh?.to);
    if (!typed) hp.set(ok ? sh : { from: '', to: '' });
    shiftNote.style.display = ok ? '' : 'none';
  };
  fromShift();
  // The rate it was written at stays for the same employee; another's is theirs.
  const same = () => ex?.type === 'wage' && whoSel.value === (ex.key ?? '');
  const rateFor = () => (same() && ex.rate ? ex.rate : d.rates?.[whoSel.value] ?? null);
  // Travel added to a day's wage, for one paid by the day (owner, 2026-12-16): as written, else theirs now.
  const travelFor = () => {
    if (same() && ex.travel) return ex.travel;
    const s = d.staff?.[whoSel.value];
    return s?.kind === 'daily' && s.travelPaid && s.travel > 0 ? s.travel : null;
  };
  const travelBox = h('input', { type: 'checkbox', checked: !(ex?.type === 'wage' && ex.travel == null && travelFor()) || null });
  const travelRow = h('label', { class: 'emp-check' }, travelBox, h('span', {}));
  const showWage = () => {
    const r = rateFor(), t = travelFor();
    // No day's wage: paid by the month, or not paid (the owner on the list).
    const monthly = ['monthly', 'none'].includes(d.staff?.[whoSel.value]?.kind) && !same();
    wageLine.classList.toggle('warn', !!whoSel.value && (!r || monthly));
    travelRow.style.display = type === 'wage' && whoSel.value && r && !monthly && t ? '' : 'none';
    travelRow.lastChild.textContent = `כולל דמי נסיעה (${money(t)})`;
    const hours = fromIn.value && toIn.value && toIn.value > fromIn.value ? wageOf(fromIn.value, toIn.value, r) : null;
    const plus = t && travelBox.checked;
    // Products they took come off the wage (owner, 2026-12-28; cash.js openGoods).
    const less = Math.min(hours?.amount ?? 0, (same() ? ex.offset : d.owed?.[whoSel.value]) ?? 0);
    wageLine.textContent = !whoSel.value ? 'בחר עובד.' : monthly ? CASH_ERRORS[d.staff[whoSel.value].kind === 'none' ? 'no pay' : 'monthly'] : !r ? CASH_ERRORS['no rate']
      : hours ? `${hoursText(hours.hours)} × ${money(r)} = ${money(hours.amount)}${less ? ` − מוצרים שלקח ${money(less)}` : ''}${plus ? ` + נסיעות ${money(t)}` : ''}${plus || less ? ` = ${money(Math.round((hours.amount - less + (plus ? t : 0)) * 100) / 100)}` : ''}` : `${money(r)} לשעה`;
  };
  whoSel.onchange = () => { fromShift(); showWage(); };
  travelBox.onchange = showWage;
  // Where the money came from (owner, 2026-12-16): a source each, a choice needed. All but Dror's
  // transfer are the business's income and in the shortages; "another source" asks, with who or how.
  // One written before (no source) keeps its {off}.
  let src = ex?.src ?? null, biz = ex?.src === 'other' ? !ex.off : null;
  const srcSeg = srcTiles(src, (v) => { src = v; show(); });
  const srcRow = field('מאיפה הכסף?', srcSeg);
  const bizRow = field('הכסף יצא מהכנסות העסק?', segRow([['yes', 'כן'], ['no', 'לא']], biz == null ? null : biz ? 'yes' : 'no', (v) => { biz = v === 'yes'; show(); }));
  const srcWarn = h('div', { class: 'emp-wage warn' });
  const offNow = () => (src ? src === 'dror' || (src === 'other' && biz === false) : !!ex?.off);
  const title = h('span', {});
  const show = () => {
    const wage = type === 'wage', away = offNow() && type !== 'other', otherSrc = src === 'other' && type !== 'other';
    title.textContent = ex ? 'תיקון רישום' : away ? 'כסף ששולם לא מהקופה' : 'כסף שיצא מהקופה';
    noteLabel.textContent = otherSrc ? 'ממי / איך' : away ? 'ממי / איך (לא חובה)' : wage ? 'הערה (לא חובה)' : 'סיבה (לא חובה)';
    noteIn.placeholder = otherSrc ? 'למשל: מזומן מספק, כסף מהבית' : away ? 'למשל: העברה בנקאית, מזומן ממני' : type === 'advance' ? 'למשל: על חשבון המשכורת' : type === 'other' ? 'למשל: תשלום לשליח, חלב למטבח' : '';
    who.textContent = (wage ? 'כל העובדים רואים את הסכום. את השעות רואים רק העובד ואתה.' : 'כל העובדים יראו את זה באותו יום.') + (away ? ' לא נכנס לחוסרים של הקופה.' : '');
    const vis = (el, on) => { el.style.display = on ? '' : 'none'; };
    vis(whoRow, type !== 'other'); vis(srcRow, type !== 'other'); vis(bizRow, otherSrc); vis(srcWarn, false);
    vis(amountRow, !wage); vis(hoursRow, wage); vis(wageLine, wage); vis(travelRow, false);
    if (wage) showWage();
  };
  show();
  /** The source as sent, or null (with why) when not chosen yet. */
  const source = () => {
    const no = (text) => { srcWarn.textContent = text; srcWarn.style.display = ''; return null; };
    if (type === 'other') return { off: false };
    if (!src && !ex) return no('בחר מאיפה הכסף.');
    if (src === 'other' && biz == null) return no('בחר אם הכסף יצא מהכנסות העסק.');
    if (src === 'other' && !noteIn.value.trim()) { noteIn.focus(); return no('כתוב ממי או איך.'); }
    return src ? { src, off: src === 'other' ? biz === false : src === 'dror' } : { off: !!ex.off };
  };
  const save = h('button', { class: 'text', onclick: async () => {
    const w = type === 'other' ? null : staff.find((x) => x.key === whoSel.value);
    if (type !== 'other' && !w && !(ex?.mine && !whoSel.value)) { whoSel.focus(); return; }
    const from = source();
    if (!from) return;
    const base = { id: ex?.id, type, note: noteIn.value.trim(), ...from, ...(w ? { key: w.key, name: w.name } : {}) };
    if (type === 'wage') {
      if (!fromIn.value || !toIn.value || toIn.value <= fromIn.value) { fromIn.focus(); return; }
      if (await empDayCall(d.date, 'entry', { ...base, from: fromIn.value, to: toIn.value, travel: !travelFor() || travelBox.checked })) dlg.close();
      return;
    }
    const amount = num(amountIn.value);
    if (!amount || Number.isNaN(amount) || amount < 0) { amountIn.focus(); return; }
    if (await empDayCall(d.date, 'entry', { ...base, amount })) dlg.close();
  } }, ex ? 'שמור' : 'רשום');
  const del = ex ? h('button', { class: 'text danger', onclick: () => {
    dlg.close();
    moneyDialog('למחוק את הרישום?', h('p', {}, `${CASH_TYPE[ex.type]} ${money(ex.amount)} של ${ex.by}`),
      [closeBtn(), h('button', { class: 'text danger', onclick: (e) => { e.currentTarget.closest('dialog').close(); empDayCall(d.date, 'entryDelete', { id: ex.id }); } }, 'מחק')]);
  } }, 'מחק') : null;
  const dlg = moneyDialog(title, h('div', { class: 'mn-form' },
    segRow([['advance', 'מקדמה'], ['wage', 'שכר יומי'], ['other', 'אחר']], type, (v) => { type = v; show(); }), who,
    whoRow, srcRow, bizRow, amountRow, hoursRow, travelRow, wageLine, h('label', { class: 'form-row' }, noteLabel, noteIn), srcWarn),
  [del, h('span', { class: 'grow' }), closeBtn(), save]);
  if (!ex) whoSel.focus();
}

/** Products an employee took on the pay (owner, 2026-12-28): what they are, and the amount, to correct or delete. */
function goodsDialog(d, ex) {
  const amountIn = amountInput(ex.amount, '0'), noteIn = h('input', { class: 'search', value: ex.note ?? '' });
  const save = h('button', { class: 'text', onclick: async () => {
    const amount = num(amountIn.value);
    if (!amount || Number.isNaN(amount) || amount < 0) { amountIn.focus(); return; }
    if (await empDayCall(d.date, 'entry', { id: ex.id, type: 'advance', amount, note: noteIn.value.trim() })) dlg.close();
  } }, 'שמור');
  const del = h('button', { class: 'text danger', onclick: () => {
    dlg.close();
    moneyDialog('למחוק את הרישום?', h('p', {}, `מוצרים ב-${money(ex.amount)} של ${ex.by}`),
      [closeBtn(), h('button', { class: 'text danger', onclick: (e) => { e.currentTarget.closest('dialog').close(); empDayCall(d.date, 'entryDelete', { id: ex.id }); } }, 'מחק')]);
  } }, 'מחק');
  const dlg = moneyDialog(`המוצרים של ${ex.by}`, h('div', { class: 'mn-form' },
    goodsRows(ex.goods), h('div', { class: 'mn-small muted' }, ex.daily ? 'מקוזז מהשכר בסוף המשמרת. לא נכנס לחוסרים של הקופה.' : 'יורד מהשכר כמו מקדמה. לא נכנס לחוסרים של הקופה.'),
    field('סכום לניכוי', amountIn), field('הערה (לא חובה)', noteIn)),
  [del, h('span', { class: 'grow' }), closeBtn(), save]);
}

/** The register closed, or its close corrected: its total and of it the cash, debts, a note. */
function closeDialog(d) {
  const c = d.close;
  const totalIn = amountInput(c?.register), cashIn = amountInput(c?.cash);
  const debtsIn = amountInput(c?.debts, 'לא חובה');
  const noteIn = h('input', { class: 'search', placeholder: 'לא חובה', value: c?.note ?? '' });
  const save = h('button', { class: 'text', onclick: async () => {
    const fields = [totalIn, cashIn, debtsIn];
    const vals = fields.map((x) => num(x.value));
    const bad = vals.findIndex((v) => Number.isNaN(v) || v < 0);
    if (bad >= 0) { fields[bad].focus(); return; }
    const [register, cash, debts] = vals;
    if (register == null) { totalIn.focus(); return; }
    if (cash != null && cash > register) { cashIn.focus(); return; }
    if (await empDayCall(d.date, 'close', { register, cash, debts, note: noteIn.value.trim() })) dlg.close();
  } }, c ? 'שמור' : 'סגור קופה');
  const dlg = moneyDialog(c ? 'תיקון סגירת הקופה' : 'סגירת קופה', h('div', { class: 'mn-form' },
    h('div', { class: 'emp-two' }, field('סה"כ קופה', totalIn), field('מתוכם מזומן', cashIn)),
    field('חובות', debtsIn), field('הערה', noteIn)),
  [h('span', { class: 'grow' }), closeBtn(), save]);
  if (!c) totalIn.focus();
}

/** The employees on the list. */
const empStaff = () => ord.employees.filter((e) => e.active !== false).map((e) => ({ key: e.key, name: e.name, role: e.role ?? null }));
/** The shop's owner on the list (owner, 2026-12-16): a role of its own, its rules in each feature (no pay; the register: only "other"). */
const isBoss = (key) => ord.employees.some((e) => e.key === key && e.role === 'owner');
/** Those who take out advances and wages: not the shop's owner. */
const payStaff = () => empStaff().filter((e) => e.role !== 'owner');

// --- the month ------------------------------------------------------------------------------
const lastMonths = (today) => {
  const out = [];
  for (let i = 0, y = +today.slice(0, 4), mo = +today.slice(5, 7); i < 12; i++, mo--) { if (!mo) { mo = 12; y--; } out.push(`${y}-${String(mo).padStart(2, '0')}`); }
  return out;
};
const personLink = (name, ym) => `#/employees?p=${encodeURIComponent(name)}&m=${ym}`;

/** Whose pay is open on the pay tab, or its settings: kept when the month changes. */
let payWho = null;
const PAY_SETTINGS = '\u0000settings';
/** The pay tab (owner, 2026-12-29: a tab per employee): the month, then the chosen one's month as on their page. The attendance is in a tab of its own, unlike the names. */
function empMonthCard(ym, day, today, link) {
  const pick = h('select', { class: 'select mn-month', onchange: (e) => { location.hash = link(2, day, e.target.value); } },
    lastMonths(today).map((x) => h('option', { value: x, selected: x === ym || null }, monthName(x))));
  const first = h('div', { class: 'mn-row' }, h('h2', { class: 'mn-card-title grow' }, micon('wallet'), 'שכר'), pick);
  const scr = payScreen(ym), settings = () => h('section', { class: 'card mn-history' }, h('h2', { class: 'mn-card-title' }, micon('gear'), 'הגדרות נוכחות'), payPart(ym));
  const m = cashMonth(ym), cols = Object.values(scr?.sent?.people ?? {});
  // Everyone paid, and whoever left the list but has something in this month.
  const kinds = cashStaff()?.staff ?? {};
  const had = [...cols, ...(m?.people ?? []).filter((p) => personTotal(p))];
  const people = payStaff().filter((e) => kinds[e.key]?.kind !== 'none' || had.some((p) => p.key === e.key)).map(({ key, name }) => ({ key, name }));
  for (const p of had) if (!people.some((x) => (p.key ? x.key === p.key : x.name === p.name))) people.push({ key: p.key ?? null, name: p.name });
  if (!people.length) return [first, settings(), m?.error ? h('section', { class: 'card' }, h('p', { class: 'error' }, m.error)) : h('p', { class: 'muted' }, ord.state ? 'אין עובדים ברשימה.' : 'טוען…')];
  const who = payWho === PAY_SETTINGS ? null : people.find((x) => (x.key ?? x.name) === payWho) ?? people[0];
  const warns = (x) => cols.some((c) => c.key === x.key && (!c.rate || c.missing));
  const tabs = h('nav', { class: 'emp-tabs pay-tabs', role: 'tablist' }, people.map((x) => h('button', { type: 'button', role: 'tab', class: x === who ? 'on' : null, 'aria-selected': String(x === who),
    onclick: () => { payWho = x.key ?? x.name; render(); } }, x.name, warns(x) ? h('span', { class: 'pay-warn', title: 'חסר פרט בשכר' }, ' ⚠') : null)));
  queueMicrotask(() => { const on = tabs.querySelector('.on'); if (on && tabs.isConnected && tabs.scrollWidth > tabs.clientWidth) tabs.scrollLeft += on.getBoundingClientRect().left - tabs.getBoundingClientRect().left - (tabs.clientWidth - on.offsetWidth) / 2; });
  // A name of the clock that is nobody's yet is matched there.
  const gear = h('button', { type: 'button', class: `pay-gear${who ? '' : ' on'}`, 'aria-pressed': String(!who), onclick: () => { payWho = PAY_SETTINGS; render(); } }, micon('gear'), 'הגדרות',
    scr?.lines?.some((l) => !l.key) ? h('span', { class: 'pay-warn', title: 'יש שם בשעון בלי עובד' }, ' ⚠') : null);
  return [first, h('div', { class: 'pay-bar' }, tabs, gear), who ? personMonth(who.key ? who : null, who.name, ym, today, false) : settings()];
}
/** The month's days in the register, in a tab of the money tab's register (owner, 2026-12-30). A day tapped opens in the tab beside it. */
function registerDaysCard(ym, day, today) {
  const read = cashReading('months', ym, 'cashMonth', { month: ym }), m = read.r, z = m?.days?.length ? cashReading('misc', 'z' + ym, 'zCheck', { month: ym }) : null, zs = z?.r?.days;
  const cell = (v) => h('td', { class: 'num' }, wholeAmount(v));
  return h('section', { class: 'card mn-history' },
    h('div', { class: 'mn-row' }, h('h2', { class: 'mn-card-title grow' }, micon('list'), 'ימי הקופה'),
      h('select', { class: 'select mn-month', 'aria-label': 'חודש', onchange: (e) => { location.hash = `#/money?tab=register&m=${e.target.value}&d=${day}&s=days`; } },
        [...new Set([...lastMonths(today), ym])].map((x) => h('option', { value: x, selected: x === ym || null }, monthName(x))))),
    m && !m.error ? registerLine(read.busy || !!z?.busy, read.failed || !!z?.failed, !!z?.final, z ? () => readNow('misc', 'z' + ym, 'zCheck', { month: ym }) : null) : null,
    !m ? h('p', { class: 'muted' }, 'טוען…') : m.error ? h('p', { class: 'error' }, m.error)
      : m.days.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'money-table' },
        h('thead', {}, h('tr', {}, ['תאריך', 'יום', 'סה"כ קופה', 'מזומן', 'חובות', 'חוסרים', zs ? 'מול ה-Z' : null, 'נסגרה על ידי'].filter(Boolean).map((x) => h('th', {}, x)))),
        h('tbody', {}, m.days.map((x) => h('tr', { class: x.date === day ? 'on' : '', onclick: () => { location.hash = moneyDayLink(x.date); } },
          h('td', {}, +x.date.slice(8, 10)), h('td', {}, dayLetter(x.date)), cell(x.register), cell(x.cash), cell(x.debts), cell(x.taken), zs ? zCell(zs[x.date]) : null, h('td', {}, x.closedBy ?? ''))))))
        : h('p', { class: 'muted' }, 'העובדים עוד לא רשמו כלום בחודש הזה.'));
}

/** One employee's advances and daily wages, month by month (no attendance: that is in the register's system). */
function personBody(who, name, ym, today, link, view) {
  const e = ord.employees.find((x) => x.key === who?.key);
  const at = view === 'details' ? 'details' : 'month';
  const to = (v) => `${personLink(name, ym)}&v=${v}`;
  return h('div', { class: `mn emp-person ${at}` },
    h('div', { class: 'mn-row' }, h('a', { class: 'text emp-back', href: link(0) }, '‹ צוות'), h('h1', { class: 'grow emp-name' }, name)),
    h('div', { class: 'emp-seg-nav' }, segLinks([['החודש', to('month'), at === 'month'], ['פרטים והגדרות', to('details'), at === 'details']])),
    h('div', { class: 'mn emp-month' }, personMonth(who, name, ym, today)),
    h('div', { class: 'mn emp-details' }, e ? personDetails(e) : h('p', { class: 'muted' }, ord.state ? 'העובד כבר לא ברשימה.' : 'טוען…')));
}
/** The month: what they took, the manual advances, and each day's row. [months]: with the choice of the month (the pay tab has its own). */
function personMonth(who, name, ym, today, months = true) {
  const pick = h('select', { class: 'select mn-month', onchange: (ev) => { location.hash = personLink(name, ev.target.value); } },
    lastMonths(today).map((x) => h('option', { value: x, selected: x === ym || null }, monthName(x))));
  const m = cashMonth(ym);
  const p = m && !m.error ? m.people.find((x) => (who?.key ? x.key === who.key : x.name === name)) ?? m.people.find((x) => x.name === name) : null;
  const tile = (label, v) => h('div', { class: 'mn-wm-tile' }, h('div', { class: 'mn-label' }, label), h('strong', {}, v));
  // The month's parts, a tab each (owner, 2026-12-29).
  const at = personPart ?? (p?.wage ? 'days' : 'pay');
  const none = (text) => h('section', { class: 'mn-card' }, h('p', { class: 'muted' }, text));
  const body = () => {
    if (at === 'pay' || at === 'hours') {
      const scr = who && payScreen(ym), c = who && scr?.sent?.people?.[who.key];
      if (who && !scr) return none('טוען…');
      if (scr?.error) return none(scr.error);
      return (at === 'pay' ? c && personPay(c, scr, ym) : c && attendancePart(c)) || none(at === 'pay' ? `ל${name} אין סיכום שכר בחודש הזה.` : `ל${name} אין דוח נוכחות בחודש הזה.`);
    }
    if (!m || m.error) return m ? null : none('טוען…');
    // None for the shop's owner on the list, unless some were written before (owner, 2026-12-16).
    const manual = manualItems(p ? [p] : []);
    if (at === 'manual') return who && !(isBoss(who.key) && !manual.length) ? manualCard(manual, ym, { key: who.key, name: who.name }) : none('אין מקדמות ידניות בחודש הזה.');
    return p && (p.advance || p.wage) ? h('section', { class: 'mn-card mn-stack' },
      h('h2', { class: 'mn-card-title' }, micon('cash'), 'מקדמות ושכר יומי'),
      personTable(p, (date) => { location.hash = moneyDayLink(date); })) : none(`ל${name} אין מקדמות או שכר יומי בחודש הזה.`);
  };
  return [h('section', { class: 'mn-card mn-stack' },
    h('div', { class: 'mn-row' }, h('h2', { class: 'mn-card-title grow' }, micon('list'), months ? 'החודש' : name), months ? pick : null),
    !m ? h('p', { class: 'muted' }, 'טוען…') : m.error ? h('p', { class: 'error' }, m.error) : [
      // From the register, not out of it (written in the day as such, and the manual advances), and both (owner, 2026-12-16).
      h('div', { class: 'mn-wm three' }, tile('מהקופה', money(Math.round(((p?.advance ?? 0) + (p?.wage ?? 0) - (p?.off ?? 0)) * 100) / 100)),
        tile('לא מהקופה', money(Math.round(((p?.off ?? 0) + (p?.manual ?? 0)) * 100) / 100)), tile('סה"כ', money(p ? personTotal(p) : 0))),
      // How many days they were paid by the day, and the hours (owner, 2026-12-16: the month's summary).
      p?.hours ? h('div', { class: 'mn-small muted' }, (() => { const n = new Set(p.items.filter((it) => it.type === 'wage').map((it) => it.date)).size; return n === 1 ? 'יום אחד · ' : `${n} ימים · `; })(),
        `${hoursText(p.hours)} בשכר יומי`, p.travel ? ` · מתוכו נסיעות ${money(p.travel)}` : '') : null,
    ]),
  partTabs(at), body()];
}
/** Which of the month's parts is open on an employee's page, the same for all once chosen; null: by how they are paid. */
let personPart = null;
const PERSON_PARTS = [['pay', 'שכר לחודש'], ['hours', 'דוח נוכחות'], ['manual', 'מקדמות ידניות'], ['days', 'מקדמות ושכר יומי']];
const partTabs = (at) => h('nav', { class: 'part-tabs', role: 'tablist' }, PERSON_PARTS.map(([k, label]) => h('button', { type: 'button', role: 'tab', class: k === at ? 'on' : null, 'aria-selected': String(k === at),
  onclick: () => { personPart = k; render(); } }, label)));
/** Everything set for an employee, a row each, a tap changes it (owner, 2026-12-28; before, a card each and buttons on the team's list). */
function personDetails(e) {
  const who = { key: e.key, name: e.name }, boss = isBoss(e.key), active = e.active !== false;
  const row = (label, value, act, { warn, button } = {}) => h(act ? 'button' : 'div', { class: 'set-row', ...(act ? { type: 'button', onclick: act } : {}) },
    h('span', { class: 'grow muted' }, label), h('b', { class: warn ? 'mn-bad' : button ? 'set-act' : null }, value), act && !button ? h('span', { class: 'set-go', 'aria-hidden': 'true' }, '‹') : null);
  const group = (title, ...rows) => [h('h2', { class: 'set-title' }, title), h('section', { class: 'card set-card' }, rows)];
  const st = active ? cashStaff() : null, s = st && !st.error ? st.staff[e.key] ?? {} : null, rate = st && !st.error ? st.rates[e.key] : null;
  const edit = () => staffDialog(who, st);
  const pay = boss || !active ? null : !st ? group('שכר', row('הגדרות שכר', 'טוען…')) : st.error ? group('שכר', h('p', { class: 'error' }, st.error)) : group('שכר',
    row('סוג', KIND_TEXT[s.kind] ?? 'לא הוגדר', edit, { warn: !s.kind }),
    s.kind === 'none' ? null : row('שכר שעתי', rate ? money(rate) : 'לא הוגדר', edit, { warn: !rate }),
    s.kind === 'daily' ? row('נסיעות ליום', s.travelPaid ? money(s.travel) : 'לא משולמות', edit) : null,
    s.kind === 'monthly' ? row('נסיעות לחודש (בתלוש)', st.travel[e.key] != null ? money(st.travel[e.key]) : 'לא הוגדר', edit) : null);
  return [pay,
    group('פרטים',
      row('תפקיד', boss ? 'בעלים' : 'עובד', active ? () => roleDialog(who) : null),
      e.birthday === undefined ? null : row('יום הולדת', e.birthday ? [ltr(e.birthday.split('-').reverse().map(Number).join('.')), e.hebrew ? h('span', { class: 'muted' }, ` · ${e.hebrew}`) : null] : 'הוסף תאריך', () => birthdayDialog(e))),
    boss ? h('p', { class: 'mn-small muted' }, 'לבעלים אין שכר. בקופה הוא רושם רק "אחר", בלי מקדמה ובלי שכר יומי.') : null,
    active ? group('הטלפון',
      e.push === undefined ? null : row('התראות', pill(e.push ? 'פעילות' : 'עוד לא הופעלו', e.push ? 'success' : 'warning')),
      typeof e.remind === 'boolean' ? row('תזכורת להכין משמרות', e.remind ? 'פעילה' : 'כבויה', () => { e.remind = !e.remind; render(); ordChange('shiftReminder', { key: e.key, on: e.remind }); }) : null,
      row('קישור אישי לאפליקציה', 'שלח שוב', () => shareLink(e.name, e.link ?? e.key), { button: true }),
      // An older server doesn't say, and can't replace it (security, 2026-12-29).
      e.link ? row(e.linkAt ? `החלפת הקישור · הוחלף ב-${shortDate(new Date(e.linkAt).toLocaleDateString('sv', { timeZone: 'Asia/Jerusalem' }))}` : 'החלפת הקישור', 'החלף', () => relinkDialog(e), { button: true }) : null) : null,
    // A status, not a delete (owner, 2026-12-22): "לא פעיל" keeps the link, the pay settings and the history.
    active ? h('button', { class: 'button outlined ord-wide', type: 'button', onclick: () =>
      ordDialog(`לשנות את ${e.name} ללא פעיל?`, h('p', {}, 'הקישור יפסיק לעבוד ולא יהיה אפשר לשבץ במשמרות. השכר, המקדמות וההיסטוריה נשמרים, ואפשר להחזיר לפעיל בכל רגע, עם אותו קישור.'),
        [dlgButton('ביטול'), dlgButton('שנה ללא פעיל', () => ordChange('revoke', { key: e.key }))]) }, 'שנה ללא פעיל')
      : h('button', { class: 'button primary ord-wide', type: 'button', onclick: () => ordChange('activate', { key: e.key }) }, 'החזר לפעיל')];
}

/** Replaces the personal link: the one they have stops working at once, so the new one is sent right after. */
const relinkDialog = (e) => ordDialog(`להחליף את הקישור של ${e.name}?`,
  h('p', {}, 'הקישור הנוכחי יפסיק לעבוד מיד, בכל טלפון. תקבל קישור חדש לשלוח. השכר, השעות וההיסטוריה נשמרים.'),
  [dlgButton('ביטול'), dlgButton('החלף ושלח', async () => {
    try {
      ord.employees = (await ordCall('relink', { key: e.key })).employees ?? ord.employees; ord.error = null;
      const now = ord.employees.find((x) => x.key === e.key);
      render();
      ordDialog('הקישור הוחלף', h('p', {}, `שלח עכשיו ל${e.name} את הקישור החדש. עד שהוא ייפתח בטלפון, האפליקציה של ${e.name} לא תעבוד.`),
        [dlgButton('אחר כך'), dlgButton('שלח קישור', () => shareLink(now.name, now.link), 'text strong')]);
    } catch (x) { ord.error = x.message || String(x); render(); }
  }, 'text strong')]);

/** An employee's advances and wages as a table (owner, 2026-12-14): by date, a row each, the totals below. A row opens its day. */
function personTable(p, openDay) {
  const open = (it) => openDay(it.date);
  const noteOf = (it) => [goodsNames(it.goods), it.note].filter(Boolean).join(' · ');
  const items = p.items.filter((it) => it.type !== 'manual').sort((a, b) => a.date.localeCompare(b.date));
  const hours = items.some((it) => it.from);
  return h('div', { class: 'table-wrap' }, h('table', { class: 'money-table emp-table' },
    h('thead', {}, h('tr', {}, ['תאריך', 'יום', 'סוג', 'סכום', hours ? 'שעות' : null].filter(Boolean).map((x) => h('th', {}, x)))),
    // A note on a line of its own under its row, so the table fits a phone.
    h('tbody', {}, items.map((it) => [
      h('tr', { class: noteOf(it) ? 'has-note' : '', onclick: () => open(it) },
        h('td', { class: 'nowrap' }, ltr(shortDate(it.date))), h('td', {}, dayLetter(it.date)),
        h('td', {}, pill(cashKind(it), CASH_TONE[it.type]), it.src && it.src !== 'goods' ? h('div', { class: 'mn-small muted' }, CASH_SRC[it.src]) : it.off ? h('div', { class: 'mn-small muted' }, 'לא מהקופה') : null),
        // A wage with travel: the whole, and under it the wage and the travel (owner, 2026-12-16).
        h('td', { class: 'num strong' }, money(it.amount), it.travel ? h('div', { class: 'mn-small muted' }, `שכר ${money(it.amount - it.travel)} + נסיעות ${money(it.travel)}`) : null, it.offset ? h('div', { class: 'mn-small muted' }, `אחרי קיזוז מוצרים ${money(it.offset)}`) : null),
        hours ? h('td', { class: 'nowrap' }, it.from ? [entryHours(it), h('div', { class: 'muted' }, hoursText(it.hours))] : '') : null),
      noteOf(it) ? h('tr', { class: 'emp-note-row', onclick: () => open(it) }, h('td', { colspan: hours ? 5 : 4 }, noteOf(it))) : null])),
    h('tfoot', {},
      // The wage without its travel, the travel on a row of its own.
      [['advance', 'מקדמות', Math.round((p.advance - (p.goods ?? 0)) * 100) / 100], ['goods', 'מוצרים', p.goods ?? 0], ['wage', 'שכר יומי', Math.round((p.wage - (p.travel ?? 0)) * 100) / 100], ['travel', 'נסיעות', p.travel ?? 0]].filter(([, , v]) => v).map(([t, label, v]) => h('tr', {},
        h('td', { colspan: 3 }, label), h('td', { class: 'num' }, money(v)), hours ? h('td', {}, t === 'wage' && p.hours ? hoursText(p.hours) : '') : null)),
      h('tr', {}, h('td', { colspan: 3 }, 'סה"כ'), h('td', { class: 'num' }, money(Math.round((p.advance + p.wage) * 100) / 100)), hours ? h('td', {}) : null),
      // Of it, paid not out of the register (owner, 2026-12-16).
      p.off ? h('tr', {}, h('td', { colspan: 3 }, 'מתוכם לא מהקופה'), h('td', { class: 'num' }, money(p.off)), hours ? h('td', {}) : null) : null)));
}

/** The manual advances of [people] (cashMonth's), each with whose it is, by date. */
const manualItems = (people) => people.flatMap((p) => p.items.filter((it) => it.type === 'manual').map((it) => ({ ...it, key: it.key ?? p.key, name: p.name })))
  .sort((a, b) => a.date.localeCompare(b.date));

/**
 * The manual advances (owner, 2026-12-16: paid not out of the register, a section of their own,
 * standing out): a row each with its date, whose, amount, note, and whether it is taken off the pay
 * and shown to the employee; the totals; one tapped is changed. [person] the employee's page's.
 */
function manualCard(list, ym, person, folded = false) {
  const sum = (xs) => Math.round(xs.reduce((x, it) => x + it.amount, 0) * 100) / 100;
  const total = sum(list), notDeducted = sum(list.filter((it) => !it.deduct));
  const names = [...new Set(list.map((it) => it.name))];
  return h('section', { class: 'manual-card' },
    folded ? null : h('div', { class: 'mn-row' },
      h('h2', { class: 'mn-card-title grow' }, micon('wallet'), 'מקדמות ידניות'),
      list.length ? h('div', { class: 'manual-total' }, money(total)) : null),
    h('div', { class: 'mn-small manual-hint' }, folded ? 'לא נכללות בחוסרים של הקופה.' : 'ששולמו לא מהקופה (למשל בהעברה). לא נכללות בחוסרים של הקופה.'),
    list.length ? h('div', { class: 'manual-list' }, list.map((it) =>
      h('div', { class: 'manual-row', role: 'button', tabindex: 0, onclick: () => manualDialog(it, { key: it.key, name: it.name }, ym) },
        h('div', { class: 'manual-date' }, h('b', {}, ltr(shortDate(it.date))), h('span', { class: 'mn-small muted' }, `יום ${dayLetter(it.date)}'`)),
        h('div', { class: 'grow' },
          person ? null : h('div', { class: 'strong' }, it.name),
          it.note ? h('div', {}, it.note) : null,
          h('div', { class: 'manual-tags' }, it.deduct ? pill('מנוכה מהשכר', 'success') : pill('לא מנוכה מהשכר', 'warning'),
            it.show ? pill('מוצג לעובד', 'neutral') : pill('לא מוצג לעובד', 'neutral'))),
        h('b', { class: 'manual-amount' }, money(it.amount)))))
      : h('p', { class: 'mn-small muted' }, 'אין מקדמות ידניות בחודש הזה.'),
    // Each employee's total when there are several; what is not taken off the pay.
    !person && names.length > 1 ? h('div', { class: 'manual-sums' }, names.map((n) => h('span', {}, `${n}: `, h('b', {}, money(sum(list.filter((it) => it.name === n))))))) : null,
    notDeducted ? h('div', { class: 'mn-small' }, 'מנוכה מהשכר ', h('b', {}, money(total - notDeducted)), ' · לא מנוכה ', h('b', {}, money(notDeducted))) : null,
    h('button', { class: 'button outlined', type: 'button', onclick: () => manualDialog(null, person, ym) }, oicon('add'), 'מקדמה ידנית'));
}

/** All an employee had in the month: advances (from the register and manual) and daily wages. */
const personTotal = (p) => Math.round((p.advance + p.wage + (p.manual ?? 0)) * 100) / 100;

/**
 * An advance paid not out of the register (owner, 2026-12-16: a bank transfer, say): new ([ex]
 * null; [person] chosen or not), changed or deleted. Whether it is taken off the month's pay and
 * shown on the employee's page is chosen each time (both by default).
 */
function manualDialog(ex, person, ym) {
  const today = M.todayIso();
  const staff = payStaff();
  if (person && !staff.some((w) => w.key === person.key) && (ex || !isBoss(person.key))) staff.push({ key: person.key, name: person.name });
  const whoSel = h('select', { class: 'select' }, h('option', { value: '' }, 'בחר עובד'),
    staff.map((w) => h('option', { value: w.key, selected: w.key === (ex?.key ?? person?.key) || null }, w.name)));
  const dateIn = h('input', { class: 'search', type: 'date', max: today, value: ex?.date ?? (ym === today.slice(0, 7) ? today : `${ym}-01`) });
  const amountIn = amountInput(ex?.amount, '0'), noteIn = h('input', { class: 'search', value: ex?.note ?? '', placeholder: 'למשל: העברה בנקאית' });
  const check = (label, on) => { const box = h('input', { type: 'checkbox', checked: on || null }); return [box, h('label', { class: 'emp-check' }, box, label)]; };
  const [deduct, deductRow] = check('לנכות מהשכר החודשי', ex ? ex.deduct : true);
  const [show, showRow] = check('להציג לעובד בדף שלו', ex ? ex.show : true);
  const done = (m) => { cashState.months[m.month] = m; payStale(); dlg.close(); render(); };
  const fail = (e) => moneyDialog('לא נשמר', h('p', {}, CASH_ERRORS[e.message] ?? e.message), [closeBtn('סגור')]);
  const save = h('button', { class: 'text', onclick: async () => {
    const w = staff.find((x) => x.key === whoSel.value);
    if (!w) { whoSel.focus(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIn.value) || dateIn.value > today) { dateIn.focus(); return; }
    const amount = num(amountIn.value);
    if (!amount || Number.isNaN(amount) || amount < 0) { amountIn.focus(); return; }
    try {
      const body = { id: ex?.id, was: ex?.date, date: dateIn.value, key: w.key, name: w.name, amount, note: noteIn.value.trim(), deduct: deduct.checked, show: show.checked };
      // The employee wrote it already as paid not out of the register (owner, 2026-12-16).
      let m;
      try { m = await cashCall('manualAdvance', body); } catch (e) {
        if (e.message !== 'dup off') throw e;
        if (!(await askSure('העובד כבר רשם באותו יום מקדמה שלא מהקופה. אולי זה אותו כסף פעמיים?'))) return;
        m = await cashCall('manualAdvance', { ...body, sure: true });
      }
      done(m);
      if (ex && ex.date.slice(0, 7) !== dateIn.value.slice(0, 7)) { delete cashState.months[ex.date.slice(0, 7)]; render(); }
    } catch (e) { fail(e); }
  } }, ex ? 'שמור' : 'רשום');
  const del = ex ? h('button', { class: 'text danger', onclick: () => {
    dlg.close();
    moneyDialog('למחוק את המקדמה?', h('p', {}, `מקדמה ידנית ${money(ex.amount)} של ${person?.name ?? ''}`),
      [closeBtn(), h('button', { class: 'text danger', onclick: async (e) => {
        e.currentTarget.closest('dialog').close();
        try { const m = await cashCall('manualAdvanceDelete', { date: ex.date, id: ex.id }); cashState.months[m.month] = m; payStale(); render(); } catch (err) { fail(err); }
      } }, 'מחק')]);
  } }, 'מחק') : null;
  const dlg = moneyDialog(ex ? 'תיקון מקדמה ידנית' : 'מקדמה ידנית', h('div', { class: 'mn-form' },
    h('div', { class: 'mn-small muted' }, 'מקדמה ששולמה לא מהקופה (למשל בהעברה). היא לא נרשמת כחוסר בקופה של אותו יום.'),
    field('של מי', whoSel), h('div', { class: 'emp-two' }, field('תאריך', dateIn), field('סכום', amountIn)),
    field('הערה (לא חובה)', noteIn), deductRow, showRow),
  [del, h('span', { class: 'grow' }), closeBtn(), save]);
  if (!ex && !person) whoSel.focus(); else if (!ex) amountIn.focus();
}

// --- the month's pay, for the accountant and each employee (owner, 2026-12-14) ----------------
// The attendance system's Excel gives each one's hours; the app their hourly rate and what they took
// (the advance). The rest (travel, days off, sick days) is written on the employee's page. All of it
// is kept and added up in the cloud (cloud/stock/cash.js payMonth), so the phone shows the same, and
// each employee sees their part from the moment the file is read, always as it is now (owner,
// 2026-12-28; before, sent to each). The accountant gets a picture of the table (no Excel: owner,
// 2026-12-14). Those paid by the day get no payslip and are left out.
function payScreen(ym) {
  const scr = cashFetch('misc', 'pay' + ym, 'payMonth', { month: ym });
  // The hours as they are in Nayax now (owner, 2026-12-29), once a visit, after what is kept is shown.
  // Not when today was closed, or the month ended, since they were read: then only by the button (owner, 2027-01-01).
  const at = scr?.file?.source === 'nayax' && (scr.file.checkedAt ?? scr.file.loadedAt), now = M.todayIso();
  const final = !!at && (ym < now.slice(0, 7) ? dateOf(at).slice(0, 7) > ym : dayFinal(now, at));
  if (scr && !scr.error && !final && !cashState.misc['fresh' + ym]) {
    cashState.misc['fresh' + ym] = true;
    cashCall('payFresh', { month: ym }).then(({ pay }) => {
      if (!pay || cashState.misc['pay' + ym] !== scr) return;
      cashState.misc['pay' + ym] = pay;
      if (empPath(location.hash) && !document.querySelector('dialog[open]') && !document.activeElement?.matches?.('input, select')) render();
    }, () => {});
  }
  return scr;
}
/** An advance or a rate changed: the months' pay is read again. */
const payStale = () => { for (const k of Object.keys(cashState.misc)) if (/^pay\d/.test(k)) delete cashState.misc[k]; };
const payError = (e) => ordDialog('לא נשמר', h('p', {}, CASH_ERRORS[e.message] ?? e.message), [dlgButton('סגור')]);
/** Changes the month's pay in the cloud; the answer is the month's pay again. */
async function payCall(op, body) {
  try { cashState.misc['pay' + body.month] = await cashCall(op, body); } catch (e) { payError(e); }
  render();
}
const SKIP = 'skip';
localDel('pay-draft'); // the file as kept in this browser before 2026-12-28
/** The attendance file's name as worth showing: without .xlsx, none for the attendance system's long code (owner, 2026-12-21). */
function payFileTitle(name) {
  const base = String(name ?? '').replace(/\.[^.]+$/, '').trim();
  const code = /^[0-9a-f_-]{12,}$/i.test(base) || base.replace(/\D/g, '').length * 2 > base.length;
  return base && !code && base.toLowerCase() !== 'attendance' ? base : null;
}

/** Reads the attendance Excel (the month is the file's) and keeps it in the cloud. */
async function payFile(file, ym, link) {
  try {
    const XLSX = await loadXlsx();
    const wb = XLSX.read(await file.arrayBuffer());
    const att = Pay.parseAttendance(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true }));
    const month = att.month ?? ym;
    // A file of another month, that has one: what was changed there by hand would be lost.
    if (month !== ym && (await cashCall('payMonth', { month })).file && !(await askSure(`הקובץ הוא של ${monthName(month)}, ולחודש הזה כבר יש קובץ. להחליף אותו? מה ששונה שם ביד יימחק.`))) return;
    await payCall('payFile', { month, fileName: file.name, people: att.people });
    if (month !== ym) location.hash = link(2, undefined, month);
  } catch (e) { payError(e); }
}

/** The month's hours straight from Nayax (owner, 2026-12-29), in place of the file; what was written by hand stays. */
async function payFromNayax(ym, btn) {
  btn.disabled = true; btn.lastChild.textContent = 'קורא מ-Nayax…';
  try {
    const r = await cashCall('payNayax', { month: ym });
    if (r.off || r.refused) nayaxDialog(() => payFromNayax(ym, btn));
    else cashState.misc['pay' + ym] = r;
  } catch (e) {
    ordDialog('השעות לא עודכנו', h('p', {}, e.message === 'empty file' ? `ב-Nayax אין עדיין שעות ל${monthName(ym)}.` : 'לא הצלחתי לקרוא את הנוכחות מ-Nayax. נסה שוב עוד מעט.'), [dlgButton('סגור')]);
  }
  render();
}

const payMissing = (p, where) => (p?.missing ? h('div', { class: 'mn-small pay-warn pay-full' }, `⚠ ${p.missing === 1 ? 'החתמה אחת' : `${p.missing} החתמות`} בלי יציאה: `,
  p.shifts.filter((s) => !s.to).map((s) => `${shortDate(s.date)} כניסה ${s.from}`).join(', '), '. השעות שלהן לא בסה"כ: אפשר לתקן את השעות ', where, '.') : null);

/** The attendance file, in the settings of the pay tab: read or deleted, who is who in it. The accountant gets it with the report (accLoadPay; owner, 2026-12-29: not from here too). */
function payPart(ym) {
  const scr = payScreen(ym);
  if (!scr) return h('p', { class: 'muted' }, 'טוען…');
  if (scr.error) return h('p', { class: 'error' }, scr.error);
  const link = (t, d, mm) => `#/employees?tab=pay&m=${mm}`;
  const input = h('input', { type: 'file', accept: '.xlsx,.xls', hidden: true, onchange: (e) => e.target.files[0] && payFile(e.target.files[0], ym, link) });
  const upload = h('button', { class: 'button outlined', type: 'button', onclick: () => input.click() }, oicon('add'), 'העלה קובץ נוכחות (Excel)');
  const nayax = h('button', { class: `button ${scr.file ? 'outlined' : 'primary'}`, type: 'button', onclick: (e) => payFromNayax(ym, e.currentTarget) }, scr.file ? 'עדכן מ-Nayax' : 'הבא שעות מ-Nayax');
  if (!scr.file) return h('div', { class: 'mn-stack' }, input,
    h('p', { class: 'muted' }, `השעות של ${monthName(ym)} יגיעו ישר משעון הנוכחות ב-Nayax. כל עובד יראה מיד את הסיכום שלו באזור האישי.`),
    h('div', { class: 'mn-row' }, nayax, upload));
  const fromNayax = scr.file.source === 'nayax';
  const del = () => ordDialog(fromNayax ? 'למחוק את הנוכחות?' : 'למחוק את קובץ הנוכחות?',
    h('p', {}, `${fromNayax ? 'הנוכחות' : 'קובץ הנוכחות'} של ${monthName(ym)} ${fromNayax ? 'תימחק' : 'יימחק'}, וגם מה ששונה בטבלה ביד. העובדים לא יראו את הסיכום של החודש עד שהשעות יובאו שוב.`),
    [dlgButton('ביטול'), dlgButton('מחק', () => payCall('payFileDelete', { month: ym }), 'text strong pay-del')]);
  const staff = empStaff();
  const n = scr.lines.length;
  const at = new Date(scr.file.checkedAt ?? scr.file.loadedAt);
  const fileLine = fromNayax ? `${n === 1 ? 'עובד אחד' : `${n} עובדים`} · מ-Nayax, נכון ל-${at.getDate()}.${at.getMonth() + 1} ב-${hhmm(at)}`
    : [n === 1 ? 'עובד אחד בקובץ' : `${n} עובדים בקובץ`, `עלה ב-${shortDate(at.toISOString().slice(0, 10))}`, payFileTitle(scr.file.fileName)].filter(Boolean).join(' · ');
  const body = h('div', { class: 'mn-stack' },
    h('div', { class: 'mn-row' }, nayax, fromNayax ? null : upload,
      h('button', { class: 'button outlined pay-del', type: 'button', onclick: del }, oicon('delete'), fromNayax ? 'מחק' : 'מחק קובץ')),
    h('div', { class: 'mn-small muted' }, 'של מי השעות של כל שם בשעון. "לא לכלול": בלי שכר חודשי, למשל עובד יומי.'),
    h('div', { class: 'pay-whos' }, scr.lines.map(({ code, name, hours, key, kind, pay: p }) => h('div', { class: 'pay-who' },
      h('div', { class: 'grow' }, h('div', { class: 'strong' }, name),
        h('div', { class: 'mn-small muted' }, `${Pay.cellText(p?.hours ?? hours, 'num')} שעות`, !key ? ' · לא נמצא עובד מתאים' : '')),
      h('select', { class: 'select', 'aria-label': `מי זה ${name}`, onchange: (e) => payCall('payEdit', { month: ym, code, key: e.target.value }) },
        h('option', { value: '', selected: !key || null, disabled: true }, 'בחר עובד'),
        staff.map((e) => h('option', { value: e.key, selected: e.key === key || null }, e.name)),
        p && !staff.some((e) => e.key === key) ? h('option', { value: key, selected: true }, p.name) : null,
        h('option', { value: SKIP, selected: key === SKIP || null }, 'לא לכלול')),
      p && kind === 'daily' ? h('div', { class: 'mn-small pay-warn pay-full' }, `${p.name} מוגדר עובד יומי. נבחר כאן ידנית, ולכן נכלל בסיכום.`) : null))));
  return h('div', { class: 'mn-stack' }, input, h('div', { class: 'mn-small muted' }, fileLine), body);
}

/** An employee's own part of the month's table (owner, 2026-12-28), on their page: what is written by hand is changed here. */
const PAY_EDIT = { 'שכר שעתי': 'rate', 'שעות עבודה': 'hours', 'נסיעות': 'travel', 'ניצול ימי חופש': 'vacUsed', 'ניצול ימי מחלה': 'sickUsed', 'צבירת ימי חופש': 'vacAcc', 'צבירת ימי מחלה': 'sickAcc' };
function personPay(p, scr, ym) {
  const box = (label, f) => h('input', { class: 'pay-in', inputmode: 'decimal', 'aria-label': label, value: String(p[f] || (f === 'rate' ? '' : 0)), onchange: (e) => {
    const v = num(e.target.value);
    if (v == null || Number.isNaN(v) || v < 0) { e.target.value = String(p[f] ?? ''); return; }
    payCall('payEdit', { month: ym, code: p.code, [f]: v });
  } });
  return h('section', { class: 'mn-card mn-stack' },
    h('h2', { class: 'mn-card-title' }, micon('wallet'), `שכר - חודש ${+ym.slice(5, 7)}`),
    h('table', { class: 'money-table pay-table pay-one' }, h('tbody', {}, Pay.PAY_ROWS.map(([label, get, kind]) => h('tr', { class: kind === 'sum' ? 'pay-sum' : null },
      h('td', { class: 'strong' }, label),
      h('td', { class: 'num' + (kind === 'sum' && get(p) < 0 ? ' mn-bad' : '') },
        scr.file && PAY_EDIT[label] ? box(label, PAY_EDIT[label]) : ltr(Pay.cellText(get(p), kind)),
        label === 'שעות עבודה' && scr.file && p.hours !== p.fileHours ? h('div', { class: 'mn-small muted' }, `בדוח הנוכחות ${Pay.cellText(p.fileHours, 'num')}`) : null))))),
    p.rate ? null : h('div', { class: 'mn-small error' }, `ל${p.name} אין שכר שעתי, ולכן הסיכום עוד לא מוצג אצלו. כותבים אותו בטבלה.`),
    payMissing(p, 'בטבלה'),
    h('div', { class: 'mn-small muted' }, scr.file ? 'העובד רואה את אותו סיכום באזור האישי שלו, תמיד לפי מה שרשום כאן עכשיו. שינוי בשכר השעתי כאן הוא רק לחודש הזה.' : 'כפי שנשלח לעובד.'));
}

/** The employee's punches of the month (owner, 2026-12-29), as on their own page. */
function attendancePart(p) {
  if (!p.shifts?.length) return null;
  return h('section', { class: 'mn-card mn-stack' },
    h('h2', { class: 'mn-card-title' }, micon('calendar'), 'דוח נוכחות'),
    h('table', { class: 'money-table' },
      h('thead', {}, h('tr', {}, ['תאריך', 'יום', 'כניסה', 'יציאה', 'שעות'].map((x) => h('th', {}, x)))),
      h('tbody', {}, p.shifts.map((x) => h('tr', {},
        h('td', { class: 'nowrap' }, ltr(shortDate(x.date))), h('td', {}, dayLetter(x.date)), h('td', {}, ltr(x.from ?? '')),
        h('td', {}, x.to ? ltr(x.to) : pill('בלי יציאה', 'warning')), h('td', { class: 'num' }, x.hours == null ? '' : Pay.cellText(x.hours, 'num'))))),
      h('tfoot', {}, h('tr', { class: 'pay-sum' }, h('td', { class: 'strong', colspan: 4 }, 'סה"כ שעות'), h('td', { class: 'num strong' }, Pay.cellText(p.fileHours ?? p.hours, 'num'))))));
}

// --- the team: the employees, their personal links and hourly rates ---------------------------
/** The employees and their personal links: sent again, cancelled, or a new one; each one's hourly rate; a name opens their page. */
const shareLink = (name, key) => ordShare(`היי ${name}, זה הקישור האישי שלך לאפליקציה של החנות (קופה ומלאי):\n${ORD_PAGE}#k=${key}\nכדאי להוסיף אותו למסך הבית (בתפריט הדפדפן: "הוסף למסך הבית").`);
/** The team (owner, 2026-12-28): a row each with the month's sum, and no shifts (their own tab); on a wide window the one chosen is open beside it. */
function teamTab(person, ym, today, link, view) {
  const hire = () => {
    const input = h('input', { class: 'search' });
    // Paid by the day or the month, chosen when hired (owner, 2026-12-16); the rest on their page.
    let kind = 'daily';
    const send = dlgButton('צור ושלח קישור', async () => {
      const n = input.value.trim();
      try {
        const { key } = await ordCall('hire', { name: n });
        shareLink(n, key); ord.error = null;
        cashState.misc.staff = await cashCall('staffSet', { key, kind }).catch(() => undefined);
        if (!cashState.misc.staff) delete cashState.misc.staff;
      } catch (e) { ord.error = e.message; }
      await ordLoading;
      await ordLoad(false);
    });
    send.disabled = true;
    input.addEventListener('input', () => { send.disabled = !input.value.trim(); });
    ordDialog('הוסף עובד', h('div', { class: 'mn-form' }, h('label', { class: 'form-row' }, h('span', { class: 'muted' }, 'שם'), input),
      segRow(KIND_SEG, kind, (v) => { kind = v; }),
      h('div', { class: 'mn-small muted' }, 'השכר השעתי ודמי הנסיעה: בדף של העובד, בלחיצה על השם.')), [dlgButton('ביטול'), send]);
    input.focus();
  };
  const st = cashStaff();
  const ok = st && !st.error ? st : null;
  const now = today.slice(0, 7), month = cashMonth(now);
  // The shop's owner is no employee (owner, 2026-12-28): with the folded ones, so their link and role can still be reached.
  const isOwner = (e) => e.role === 'owner' && e.active !== false;
  const on = ord.employees.filter((e) => e.active !== false && e.role !== 'owner'), owners = ord.employees.filter(isOwner);
  const off = [...owners, ...ord.employees.filter((e) => e.active === false)];
  const sumOf = (e) => { const p = month && !month.error ? month.people.find((x) => x.key === e.key) ?? month.people.find((x) => x.name === e.name) : null; return p ? personTotal(p) : 0; };
  const paid = !!month && !month.error;
  // Nobody chosen: the first one is beside the list, where there is room for it.
  const name = person ?? on[0]?.name ?? null;
  const row = (e) => {
    const kind = KIND_SEG.find(([k]) => k === ok?.staff[e.key]?.kind)?.[1];
    return h('a', { class: 'team-row' + (e.name === name ? ' on' : ''), href: personLink(e.name, person ? ym : now) },
      h('span', { class: 'grow' }, h('span', { class: 'team-name' }, h('b', {}, e.name),
        ok && !ok.rates[e.key] && ok.staff[e.key]?.kind !== 'none' ? pill('חסר שכר שעתי', 'warning') : null),
      h('span', { class: 'muted' }, [kind, e.birthday && e.birthday.slice(5) === today.slice(5) ? 'יום הולדת היום' : null].filter(Boolean).join(' · '))),
      paid ? h('b', { class: 'team-sum' }, money(sumOf(e))) : null, h('span', { class: 'set-go', 'aria-hidden': 'true' }, '‹'));
  };
  const who = ord.employees.find((e) => e.name === name);
  return h('div', { class: 'emp-split' + (person ? ' chosen' : '') },
    h('div', { class: 'mn emp-list' },
      h('div', { class: 'mn-row' }, h('h2', { class: 'grow emp-h' }, 'הצוות'), h('button', { class: 'text', type: 'button', onclick: hire }, oicon('add'), ' הוסף עובד')),
      ord.error ? h('p', { class: 'error' }, ord.error) : null,
      st?.error ? h('p', { class: 'error' }, st.error) : null,
      !ord.state && ord.loading ? h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' })) : null,
      on.length ? h('section', { class: 'card team-card' }, on.map(row)) : null,
      on.length && paid ? h('p', { class: 'mn-small muted' }, 'הסכום ליד כל שם: מקדמות ושכר יומי מתחילת החודש.') : null,
      // The inactive ones, folded under the list (owner, 2026-12-22); their page turns them back on.
      off.length ? h('details', { class: 'emp-off', open: teamOffOpen, ontoggle: (ev) => { teamOffOpen = ev.target.open; } },
        h('summary', {}, h('span', { class: 'muted' }, owners.length ? (off.length > owners.length ? `בעלים ולא פעילים (${off.length})` : 'בעלים') : `לא פעילים (${off.length})`)),
        h('section', { class: 'card team-card' }, off.map((e) => h('a', { class: 'team-row off', href: `${personLink(e.name, now)}&v=details` }, h('b', { class: 'grow' }, e.name), isOwner(e) ? h('span', { class: 'muted' }, 'בעלים') : null, h('span', { class: 'set-go', 'aria-hidden': 'true' }, '‹'))))) : null),
    name ? personBody(who ? { key: who.key, name } : null, name, person ? ym : now, today, link, view) : null);
}
/** What the owner is writing: kept while the screen is drawn again. [off]: those not to get it; null until touched. [pics], [said]: the fields of its photos and its recording (owner, 2026-12-28), the same ones each time. */
const msgNew = () => ({ id: null, text: '', pics: null, said: null, off: null, sending: false, error: null, done: null });
let msgDraft = msgNew();
let msgWriting = false;
/** The list of those sent is open, and the one whose details are. */
let msgListAll = false, msgOpenId = null;
/** How many of those it was sent to marked it read. */
const msgReadText = (to) => { const n = to.filter((p) => p.seen).length; return n === to.length ? (n === 1 ? '✓ נקראה' : '✓ כולם קראו') : n ? `קראו ${n} מתוך ${to.length}` : 'עוד לא נקראה'; };
const MSG_MAX = 500; // cloud/stock/messages.js
/**
 * Every employee by a message sent (owner, 2026-12-28), also those it wasn't sent to: "read", "unread",
 * "quiet" (no phone of theirs got a notification), "unknown" (whether one did), "none" (not sent to them).
 */
function msgStatus(m, on) {
  const ORDER = ['read', 'unread', 'quiet', 'unknown', 'none'];
  const to = m.to.map((p) => ({ ...p, st: p.seen ? 'read' : p.sent ? 'unread' : p.sent === null ? 'unknown' : 'quiet' }));
  const rest = on.filter((e) => e.role !== 'owner' && !m.to.some((p) => p.key === e.key)).map((e) => ({ key: e.key, name: e.name, st: 'none' }));
  return [...to, ...rest].sort((a, b) => ORDER.indexOf(a.st) - ORDER.indexOf(b.st) || a.name.localeCompare(b.name, 'he'));
}
/** Editing a message sent (owner, 2026-12-27): with a notification again, so it is read again, or only the text. */
function msgEditDialog(m) {
  const text = h('textarea', { class: 'search', rows: 4, maxlength: MSG_MAX, 'aria-label': 'ההודעה' });
  text.value = m.text;
  const again = h('input', { type: 'checkbox', checked: true });
  const err = h('p', { class: 'error' });
  const save = h('button', { class: 'text strong', type: 'button', onclick: async () => {
    save.disabled = true; err.textContent = '';
    try { await ordCall('messageEdit', { id: m.id, text: text.value.trim(), photos: pics.photos(), voice: said.voice(), again: again.checked }); }
    catch (e) { err.textContent = 'ההודעה לא עודכנה: ' + (e.message || e); sync(); return; }
    dlg.close();
    await ordLoading;
    await ordLoad(false);
  } }, 'שמור');
  const sync = () => {
    const t = text.value.trim(), now = pics.photos(), old = m.photos ?? [];
    save.disabled = pics.busy() || said.busy() || (!t && !now.length && !said.voice()) || (t === m.text && said.voice()?.url === m.voice?.url && now.length === old.length && now.every((u, i) => u === old[i]));
  };
  const pics = photoField(m.photos ?? [], sync), said = voiceField(m.voice ?? null, sync);
  text.oninput = sync;
  sync();
  const dlg = ordDialog('עריכת הודעה', h('div', { class: 'mn-form' }, text, pics.els, said.els,
    h('label', { class: 'emp-check' }, again, 'להקפיץ התראה מחדש'),
    h('div', { class: 'mn-small muted' }, 'עם התראה: כולם מקבלים את הנוסח החדש, וצריכים לסמן שוב שקראו. בלי התראה: רק התוכן מתוקן, ומי שכבר קרא לא יראה את השינוי.'),
    err), [dlgButton('ביטול'), save]);
}
/** A message the owner sends to the employees, as a notification (owner, 2026-12-26), and the last ones: who got it, who read it. */
function messageCard(on) {
  if (!ord.messages || !on.length) return null; // an older server
  const d = msgDraft;
  // Everyone, but the shop's owner's own link.
  const off = d.off ?? new Set(on.filter((e) => e.role === 'owner').map((e) => e.key));
  const to = () => on.filter((e) => !off.has(e.key));
  d.pics ??= photoField([], () => d.changed?.());
  d.said ??= voiceField(null, () => d.changed?.());
  d.pics.els.inert = d.said.els.inert = d.sending;
  // Another message has another id: the server sends one id once, also when the answer was lost.
  const changed = () => { d.id = null; d.done = null; d.error = null; sync(); };
  d.changed = changed;
  const send = h('button', { class: 'button primary ord-wide', type: 'button', onclick: async () => {
    const people = to();
    d.id ??= 'm' + crypto.randomUUID();
    d.sending = true; d.error = null; render();
    try {
      await ordCall('message', { id: d.id, text: d.text.trim(), photos: d.pics.photos(), voice: d.said.voice(), to: people.map((e) => e.key) });
      msgDraft = { ...msgNew(), off: d.off, done: 'ההודעה נשלחה' }; msgWriting = false;
    } catch (e) { d.sending = false; d.error = 'ההודעה לא נשלחה: ' + (e.message || e); render(); return; }
    render();
    await ordLoading;
    await ordLoad(false);
  } }, oicon('send'), h('span', {}));
  const sync = () => {
    const n = to().length;
    const wait = d.pics.busy() || d.said.busy();
    send.disabled = d.sending || wait || (!d.text.trim() && !d.pics.photos().length && !d.said.voice()) || !n;
    send.lastChild.textContent = d.sending ? 'שולח…' : d.said.busy() ? 'מחכה להקלטה…' : wait ? 'התמונות עולות…' : !n ? 'לא נבחרו עובדים' : n === 1 ? `שלח ל${to()[0].name}` : n === on.length ? `שלח לכולם (${n})` : `שלח ל-${n} עובדים`;
  };
  const text = h('textarea', { class: 'search', rows: 3, maxlength: MSG_MAX, placeholder: 'למשל: מחר פותחים ב-8:00', 'aria-label': 'ההודעה', disabled: d.sending || null,
    oninput: (ev) => { d.text = ev.target.value; changed(); } });
  text.value = d.text;
  sync();
  const day = (at) => { const x = new Date(at); return x.toDateString() === new Date().toDateString() ? 'היום' : `${x.getDate()}.${x.getMonth() + 1}`; };
  const write = !msgWriting && !d.text ? h('button', { class: 'button primary ord-wide', type: 'button', onclick: () => { msgWriting = true; render(); document.querySelector('.msg-write textarea')?.focus(); } }, oicon('add'), 'הודעה חדשה')
    : h('section', { class: 'card cc-card msg-write' },
    h('div', { class: 'card-title cc-title' }, h('span', { class: 'card-icon' }, oicon('send', 22)), h('h2', {}, 'הודעה חדשה'),
      d.sending ? null : h('button', { class: 'text', type: 'button', onclick: () => { d.said.cancel(); msgWriting = false; msgDraft = msgNew(); render(); } }, 'ביטול')),
    h('p', { class: 'muted' }, 'קופצת מיד כהתראה בטלפון, ונשארת במסך הבית של אפליקציית העובדים עד שמסמנים שקראו.'),
    text, d.pics.els, d.said.els,
    on.map((e) => h('label', { class: 'emp-check' },
      h('input', { type: 'checkbox', checked: !off.has(e.key) || null, disabled: d.sending || null, onchange: (ev) => { if (ev.target.checked) off.delete(e.key); else off.add(e.key); d.off = off; changed(); } }),
      h('span', { class: 'grow' }, e.name),
      h('span', { class: 'emp-rate' + (e.push ? ' muted' : ' missing') }, e.push ? 'ההתראות פעילות' : 'בלי התראה בטלפון'))),
    on.some((e) => !e.push) ? h('p', { class: 'mn-small muted' }, 'מי שבלי התראה יראה את ההודעה רק כשיפתח את האפליקציה. כדי לקבל התראות לוחצים ״הפעלה״ פעם אחת, בכרטיס שמופיע אצלו במסך הבית.') : null,
    d.error ? h('p', { class: 'error' }, d.error) : null,
    send);
  return [write, d.done ? h('p', { class: 'mn-ok' }, '✓ ', d.done) : null, sentCard(on, day)];
}
/** The emojis to answer a message with (cloud/stock/messages.js). */
const EMOJIS = ['👍', '❤️', '😂', '😮', '🙏', '👏'];
/** " · 👍❤️ · 2 תגובות" beside a message in the list. */
const msgAnswers = (m) => {
  const n = m.replies?.length ?? 0, faces = [...new Set((m.reactions ?? []).map((r) => r.emoji))].join('');
  return (faces ? ` · ${faces}` : '') + (n ? ` · ${n === 1 ? 'תגובה אחת' : `${n} תגובות`}` : '');
};
/** Replies being written, by message: kept while the screen is drawn again. */
const msgReplies = new Map();
/** What was answered to a message (owner, 2026-12-28): the emojis by name, the replies, and the owner's own. */
function msgThread(m, when) {
  if (!m.replies) return null; // an older server
  const act = async (op, body) => {
    try { const { message } = await ordCall(op, { id: m.id, ...body }); const now = [...ord.messages, ...ord.updates].find((x) => x.id === m.id); if (now) Object.assign(now, { replies: message.replies, reactions: message.reactions }); render(); return true; }
    catch (e) { toast(`לא נשלח: ${e.message}`); return false; }
  };
  const mine = m.reactions.find((r) => r.mine)?.emoji;
  const draft = msgReplies.get(m.id) ?? { text: '' };
  const input = h('input', { class: 'search grow', maxlength: MSG_MAX, placeholder: 'תגובה…', 'aria-label': 'תגובה', oninput: (e) => { msgReplies.set(m.id, { text: e.target.value }); sync(); } });
  input.value = draft.text;
  const send = h('button', { class: 'icon-button', type: 'submit', title: 'שלח', 'aria-label': 'שלח' }, oicon('send', 20));
  const sync = () => { send.disabled = !input.value.trim(); };
  sync();
  return h('div', { class: 'msg-thread' },
    EMOJIS.filter((x) => m.reactions.some((r) => r.emoji === x)).map((x) => h('div', { class: 'mn-small' }, `${x} `, m.reactions.filter((r) => r.emoji === x).map((r) => (r.mine ? 'אתה' : r.name)).join(', '))),
    m.replies.map((r) => h('div', { class: 'msg-reply' + (r.owner ? ' own' : '') },
      h('div', { class: 'msg-to mn-small muted' }, h('span', { class: 'grow' }, `${r.mine ? 'אתה' : r.name} · ${when(r.at)}`),
        h('button', { class: 'text', type: 'button', onclick: () => ordDialog('למחוק את התגובה?', h('p', {}, r.text), [dlgButton('ביטול'), dlgButton('מחק', () => act('messageReplyOff', { rid: r.id }))]) }, 'מחק')),
      h('div', { class: 'msg-text' }, r.text))),
    h('div', { class: 'msg-emojis' }, EMOJIS.map((x) => h('button', { type: 'button', class: x === mine ? 'on' : '', 'aria-pressed': String(x === mine), onclick: () => act('messageReact', { emoji: x === mine ? null : x }) }, x))),
    h('form', { class: 'msg-to', onsubmit: async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      // The same reply sent again (no answer came) has the same id, and is written once.
      const d = msgReplies.get(m.id) ?? { text };
      const rid = d.rid ?? 'r' + crypto.randomUUID();
      msgReplies.set(m.id, { text, rid });
      send.disabled = true;
      msgReplies.delete(m.id);
      if (!await act('messageReply', { rid, text })) { msgReplies.set(m.id, { text, rid }); sync(); }
    } }, input, send));
}
/** The messages sent (owner, 2026-12-28), folded: a tap opens them as rows, and a tap on a row all of its details. */
function sentCard(on, day) {
  const list = ord.messages;
  if (!list.length) return null;
  const when = (at) => `${day(at)} ${hhmm(at)}`;
  const details = (m) => h('div', { class: 'msg-more' },
    m.text ? h('div', { class: 'msg-text' }, m.text) : null,
    photoStrip(m.photos),
    voicePlayer(m.voice), voiceSaid(m),
    m.edited ? h('div', { class: 'mn-small muted' }, `נערכה ${when(m.edited)}`) : null,
    msgStatus(m, on).map((p) => h('div', { class: 'msg-to' }, h('span', { class: 'grow' }, p.name),
      h('span', { class: `msg-st ${p.st}` }, p.st === 'read' ? `✓ נקראה ${when(p.seen)}`
        : { unread: 'נשלחה, לא נקראה', quiet: 'בלי התראה, לא נקראה', unknown: 'לא נקראה, לא ידוע אם הגיעה התראה', none: 'לא נשלחה' }[p.st]))),
    h('div', {}, h('button', { class: 'text', type: 'button', onclick: () => msgEditDialog(m) }, 'עריכה')),
    msgThread(m, when));
  const shown = msgListAll ? list : list.slice(0, 10);
  return h('section', { class: 'card cc-card' },
    h('h2', {}, 'הודעות שנשלחו'),
    shown.map((m) => {
      const open = msgOpenId === m.id;
      return h('div', { class: 'msg-sent' },
        // Opened: who read it since is read again.
        h('button', { class: 'msg-row', type: 'button', 'aria-expanded': String(open), onclick: () => { msgOpenId = open ? null : m.id; render(); if (!open) ordLoad(false); } },
          picThumb(m.photos),
          h('span', { class: 'grow' },
            h('span', { class: 'msg-line' }, m.text || (m.voice ? '🎤 הודעה קולית' : m.photos.length > 1 ? 'תמונות' : 'תמונה')),
            h('span', { class: 'mn-small muted' }, when(m.at), ' · ', h('span', { class: m.to.every((p) => p.seen) ? 'mn-ok' : '' }, msgReadText(m.to)), msgAnswers(m))),
          h('span', { class: 'chev small' }, open ? '▲' : '▼')),
        open ? details(m) : null);
    }),
    list.length > shown.length ? h('button', { class: 'text', type: 'button', onclick: () => { msgListAll = true; render(); } }, `הודעות קודמות (${list.length - shown.length})`) : null);
}
/** The messages to the employees, in a tab of their own (owner, 2026-12-28; before, a card on the team's tab). */
function messagesTab(link, sub) {
  if (reqs.list === undefined) reqsLoad();
  const improves = sub === 'improves', updates = sub === 'updates';
  // What the employees suggest is beside what is sent to them (owner, 2026-12-28; before, with the customers' requests).
  return [segLinks([['הודעות שלי', link(3), !improves && !updates], ['עדכוני עובדים', `${link(3)}&s=updates`, updates], ['הצעות ייעול', `${link(3)}&s=improves`, improves]]),
    improves ? improvesTab(link) : updates ? updatesCard() : messagesList()];
}
/** What the employees write on their running updates, "עדכונים שוטפים" (owner, 2026-12-28): the owner reads, answers and takes away. */
function updatesCard() {
  if (!ord.state && ord.loading) return h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' }));
  if (ord.error) return h('section', { class: 'card cc-card' }, h('p', { class: 'error' }, ord.error));
  const time = (at) => new Date(at).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
  const drop = (m) => ordDialog(`למחוק את העדכון של ${m.by.name}?`, h('p', {}, 'הוא יימחק גם אצל העובדים, עם התגובות שלו.'), [dlgButton('ביטול'), dlgButton('מחק', async () => {
    try { await ordCall('messageDrop', { id: m.id }); ord.updates = ord.updates.filter((x) => x.id !== m.id); render(); } catch (e) { toast(`לא נמחק: ${e.message}`); }
  })]);
  return h('section', { class: 'card cc-card' },
    h('h2', {}, 'עדכוני העובדים'),
    ord.updates.length ? null : h('p', { class: 'muted' }, 'עוד אין עדכונים. העובדים כותבים אותם ב"עדכונים שוטפים" באפליקציה שלהם.'),
    ord.updates.map((m) => {
      const open = msgOpenId === m.id;
      return h('div', { class: 'msg-sent' },
        h('button', { class: 'msg-row', type: 'button', 'aria-expanded': String(open), onclick: () => { msgOpenId = open ? null : m.id; render(); } },
          picThumb(m.photos),
          h('span', { class: 'grow' },
            h('span', { class: 'msg-line' }, m.text || (m.voice ? '🎤 הודעה קולית' : m.photos.length > 1 ? 'תמונות' : 'תמונה')),
            h('span', { class: 'mn-small muted' }, `${m.by.name} · ${time(m.at)}`, msgAnswers(m))),
          h('span', { class: 'chev small' }, open ? '▲' : '▼')),
        open ? h('div', { class: 'msg-more' }, m.text ? h('div', { class: 'msg-text' }, m.text) : null, photoStrip(m.photos), voicePlayer(m.voice), voiceSaid(m),
          h('div', {}, h('button', { class: 'text', type: 'button', onclick: () => drop(m) }, 'מחיקת העדכון')),
          msgThread(m, time)) : null);
    }));
}
function messagesList() {
  if (!ord.state && ord.loading) return h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' }));
  const cards = messageCard(ord.employees.filter((e) => e.active !== false));
  return cards ?? h('section', { class: 'card cc-card' }, ord.error ? h('p', { class: 'error' }, ord.error) : h('p', { class: 'muted' }, 'אין עובדים פעילים לשלוח להם הודעה.'));
}
/** Who gets the weekly notification to prepare the shifts (owner, 2026-12-26), and whether a phone of theirs is on for it. */
function reminderBody(on) {
  return [
    h('p', { class: 'muted' }, 'התראה לטלפון בכל מוצאי שבת ב-21:00, להכין את הסידור לשבוע שמתחיל. מי מקבל אותה:'),
    on.map((e) => h('label', { class: 'emp-check' },
      h('input', { type: 'checkbox', role: 'switch', checked: e.remind || null, onchange: (ev) => { e.remind = ev.target.checked; ordChange('shiftReminder', { key: e.key, on: e.remind }); } }),
      h('span', { class: 'grow' }, e.name),
      e.remind ? h('span', { class: 'emp-rate' + (e.push ? ' muted' : ' missing') }, e.push ? 'ההתראות פעילות' : 'עוד לא הפעיל/ה בטלפון') : null)),
    h('p', { class: 'mn-small muted' }, 'כל עובד שנבחר מפעיל את ההתראות פעם אחת, בכרטיס שמופיע אצלו במסך הבית של אפליקציית העובדים.')];
}
let teamOffOpen = false;

/**
 * An employee's pay settings (owner, 2026-12-16), on their page: by the day (a day's wage out of the
 * register, and travel added to it if paid) or by the month (a payslip, and its month's travel); the
 * hourly rate for both. Wages written before keep the rate and travel they were written with.
 */
function staffDialog(e, st) {
  const mine = st.staff[e.key] ?? {};
  let kind = mine.kind ?? 'daily';
  const rateIn = amountInput(st.rates[e.key], 'למשל 40');
  const travelIn = amountInput(mine.travel, 'למשל 22.6');
  const monthIn = amountInput(st.travel[e.key], '500');
  const paid = h('input', { type: 'checkbox', checked: mine.travelPaid || null });
  const err = h('div', { class: 'mn-small error' });
  const dailyBox = h('div', { class: 'mn-form' },
    h('label', { class: 'emp-check' }, paid, 'משולמים דמי נסיעה'),
    field('נסיעות ליום (₪)', travelIn),
    h('div', { class: 'mn-small muted' }, 'נוספים לשכר היומי בקופה, בשורה נפרדת, ולסכום שיצא מהקופה.'));
  const noneBox = h('div', { class: 'mn-small muted' }, 'בלי שכר שעתי, בלי שכר יומי ובלי תלוש: לא נכלל בסיכום השכר. אפשר לרשום מקדמות והוצאות מהקופה ולסגור קופה כמו כולם.');
  const rateRow = field('שכר שעתי (₪ לשעה)', rateIn);
  const monthBox = h('div', { class: 'mn-form' }, field('נסיעות לחודש (₪, בתלוש)', monthIn),
    h('div', { class: 'mn-small muted' }, 'עובד חודשי מקבל תלוש: בלי שכר יומי ובלי נסיעות מהקופה. הנסיעות ממלאות את סיכום השכר של העובד.'));
  const show = () => {
    dailyBox.style.display = kind === 'daily' ? '' : 'none';
    monthBox.style.display = kind === 'monthly' ? '' : 'none';
    noneBox.style.display = kind === 'none' ? '' : 'none';
    rateRow.style.display = kind === 'none' ? 'none' : '';
    travelIn.closest('.form-row').style.display = paid.checked ? '' : 'none';
  };
  paid.onchange = () => { show(); if (paid.checked) travelIn.focus(); };
  const bad = (el) => { const v = num(el.value); return Number.isNaN(v) || v < 0; };
  const save = h('button', { class: 'text', onclick: async () => {
    for (const el of [rateIn, travelIn, monthIn]) if (bad(el)) { el.focus(); return; }
    const travelPaid = kind === 'daily' && paid.checked;
    if (travelPaid && !num(travelIn.value)) { travelIn.focus(); err.textContent = CASH_ERRORS['bad travel']; return; }
    try {
      payStale();
      cashState.misc.staff = await cashCall('staffSet', { key: e.key, kind, rate: num(rateIn.value), travelPaid, travel: num(travelIn.value),
        monthTravel: kind === 'monthly' ? num(monthIn.value) : null });
      // The days carry the rates, the pay screen the month's travel.
      cashState.days = {}; cashState.months = {};
      for (const k of Object.keys(cashState.misc)) if (k === 'rates' || k.startsWith('pay')) delete cashState.misc[k];
      dlg.close();
      render();
    } catch (x) { err.textContent = CASH_ERRORS[x.message] ?? x.message; }
  } }, 'שמור');
  const dlg = moneyDialog(`הגדרות שכר · ${e.name}`, h('div', { class: 'mn-form' },
    segRow(KIND_SEG, kind, (v) => { kind = v; show(); }),
    rateRow, dailyBox, monthBox, noneBox, err,
    h('div', { class: 'mn-small muted' }, 'שכר יומי שכבר נרשם נשאר לפי השכר ודמי הנסיעה שהיו כשנרשם.')),
  [h('span', { class: 'grow' }), closeBtn(), save]);
  show();
}

/**
 * The role on the list (owner, 2026-12-16): an employee, or the shop's
 * owner with an employee's link. The owner's rules, feature by feature: no pay (no pay settings, not
 * on the month's pay screen); the register: only "other" taken out, no advance and no daily wage.
 */
function roleDialog(who) {
  const boss = isBoss(who.key);
  ordDialog(boss ? `להחזיר את ${who.name} לעובד רגיל?` : `לסמן את ${who.name} כבעלים?`,
    h('p', {}, boss ? 'יחזרו אצלו הגדרות השכר, ובקופה יוכל לרשום שוב מקדמה ושכר יומי.'
      : 'לבעלים אין שכר: אין לו הגדרות שכר, והוא לא נכלל בסיכום השכר. בקופה הוא רושם רק "אחר", בלי מקדמה ובלי שכר יומי. סגירת קופה וחוסרים כמו אצל כולם.'),
    [dlgButton('ביטול'), dlgButton(boss ? 'החזר לעובד' : 'סמן כבעלים', async () => {
      try {
        ord.employees = (await ordCall('role', { key: who.key, role: boss ? null : 'owner' })).employees ?? ord.employees;
        cashState.days = {}; cashState.months = {};
        for (const k of Object.keys(cashState.misc)) if (k.startsWith('pay')) delete cashState.misc[k];
        ord.error = null;
      } catch (e) { ord.error = e.message; }
      render();
    })]);
}

/** An employee's date of birth (owner, 2026-12-26): the employees see the day itself, never the year. */
function birthdayDialog(e) {
  const set = async (birthday) => {
    try { ord.employees = (await ordCall('birthday', { key: e.key, birthday })).employees ?? ord.employees; ord.error = null; toast('נשמר'); roster.w = undefined; }
    catch (err) { ordDialog('לא נשמר', h('p', {}, err.message === 'bad birthday' ? 'התאריך לא תקין.' : err.message), [dlgButton('סגור')]); }
    render();
  };
  const input = h('input', { class: 'search', type: 'date', min: '1920-01-01', max: M.todayIso(), value: e.birthday ?? '' });
  const save = dlgButton('שמור', () => set(input.value));
  const sync = () => { save.disabled = !input.value || !input.validity.valid; };
  input.addEventListener('input', sync);
  sync();
  ordDialog(`תאריך הלידה של ${e.name}`, h('div', { class: 'mn-form' }, field('תאריך לידה', input), h('div', { class: 'mn-small muted' }, BIRTHDAY_HINT)),
      [e.birthday ? dlgButton('מחק', () => set(null), 'text danger') : null, dlgButton('ביטול'), save]);
  input.focus();
}
const BIRTHDAY_HINT = 'יום ההולדת, הלועזי והעברי, מופיע לכל העובדים בסידור המשמרות ובמסך הבית. שנת הלידה לא מוצגת להם.';

/** This week and this month so far, each against the same days before (inside the day's card). */
function weekAndMonth(b, today) {
  const sum = (from, to) => M.liveDays(b).filter((d) => d.date >= from && d.date <= to).reduce((x, d) => x + M.dayTotal(d), 0);
  const ws = M.weekStart(today);
  const week = [sum(ws, today), sum(M.addDays(ws, -7), M.addDays(today, -7))];
  const monthStart = `${today.slice(0, 7)}-01`;
  const prev = M.addDays(monthStart, -1); // the last day of the month before
  const prevEnd = `${prev.slice(0, 7)}-${String(Math.min(+today.slice(8, 10), +prev.slice(8, 10))).padStart(2, '0')}`;
  const month = [sum(monthStart, today), sum(`${prev.slice(0, 7)}-01`, prevEnd)];
  const tile = (icon, label, [now, before], vs) => {
    const d = before > 0 ? (now - before) / before * 100 : null;
    return h('div', { class: 'mn-wm-tile' }, h('div', { class: 'mn-label' }, micon(icon), label), h('strong', {}, money(now)),
      d == null ? null : h('div', { class: 'mn-small ' + (d >= 0 ? 'mn-ok' : 'mn-bad') }, `${d >= 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(0)}% ${vs}`));
  };
  return h('div', { class: 'mn-wm' }, tile('chart', 'השבוע', week, 'מול השבוע שעבר'), tile('calendar', 'החודש', month, 'מול החודש שעבר'));
}

/**
 * The lines updated often (QuickBalances): business and private apart, each a panel of tiles two by
 * two; a tile tapped turns into its amount, to type and save (Enter, ✓ or leaving it).
 */
function quickBalances(b) {
  const items = M.liveItems(b).filter((i) => i.quick);
  if (!items.length) return null;
  const quickName = (t) => (t.includes('סליקה') ? 'סליקה' : t.includes('2924') ? 'אשראי עסקי' : t.replace(/\s*\(.*\)/g, '').trim());
  const tile = (i) => {
    const incoming = M.section(i.section)?.incoming;
    const value = h('div', { class: 'mn-q-value' + (incoming ? '' : ' out') }, i.amount == null ? '—' : money(i.amount));
    const when = h('div', { class: 'mn-small muted' }, i.at > 1 ? `עודכן ${shortDate(new Date(i.at).toISOString().slice(0, 10))}` : ' ');
    const box = h('div', { class: 'mn-q', tabindex: 0, role: 'button' }, h('div', { class: 'mn-q-name' }, quickName(i.title)), value, when);
    const edit = () => {
      if (box.classList.contains('editing')) return;
      box.classList.add('editing');
      const input = h('input', { class: 'mn-q-input', inputmode: 'decimal', value: amountText(i.amount) });
      let done = false;
      const save = () => {
        if (done) return;
        const v = num(input.value);
        if (Number.isNaN(v)) { input.focus(); return; }
        done = true;
        if (v !== (i.amount ?? null)) saveMoney((bk) => ({ ...bk, items: { ...bk.items, [i.id]: { ...bk.items[i.id], amount: v, at: Date.now() } } }));
        else render();
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { done = true; render(); } });
      input.addEventListener('blur', () => setTimeout(save, 120));
      value.replaceWith(h('div', { class: 'mn-q-edit' }, input, h('button', { class: 'text', onmousedown: (e) => e.preventDefault(), onclick: save }, '✓')));
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    };
    box.addEventListener('click', edit);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === box) edit(); });
    return box;
  };
  const panel = (scope, label) => {
    const mine = items.filter((i) => M.section(i.section)?.scope === scope);
    return mine.length ? h('section', { class: 'mn-card mn-q-panel' }, h('div', { class: 'mn-label strong' }, micon(scope === M.BUSINESS ? 'store' : 'person'), label),
      h('div', { class: 'mn-q-grid' }, mine.map(tile))) : null;
  };
  return [h('h2', { class: 'mn-heading' }, micon('edit'), 'עדכון מהיר'), panel(M.BUSINESS, 'עסק'), panel(M.PRIVATE, 'פרטי')];
}

/** The balance over time (BalanceHistoryCard): business and private together, kept by the phone each day. */
function balanceHistoryCard(b) {
  const points = Object.values(b.balances ?? {}).sort((x, y) => x.date.localeCompare(y.date))
    .map((s) => ({ date: s.date, value: (s.business ?? 0) + (s.private ?? 0), detail: dmy(s.date) }));
  const box = h('div', { class: 'chart' });
  if (points.length) queueMicrotask(() => timeChart(box, points, { mark: 'line', format: money, fromZero: true }));
  const change = points.length >= 2 ? points[points.length - 1].value - points[0].value : null;
  return h('section', { class: 'mn-card mn-stack' },
    h('h2', { class: 'mn-card-title' }, 'מאזן לאורך זמן'),
    h('div', { class: 'mn-small muted' }, 'עסקי ופרטי יחד'),
    points.length < 2 ? h('p', { class: 'muted' }, 'המאזן נשמר מהיום, פעם ביום כשנכנסים לכסף. הקו יתמלא עם הזמן.') : null,
    change == null ? null : h('div', { class: change >= 0 ? 'mn-ok' : 'mn-bad' }, 'מאז ', ltr(`${points[0].date.slice(8, 10)}/${points[0].date.slice(5, 7)}`), `: ${change >= 0 ? '+' : '−'}${money(Math.abs(change))}`),
    points.length ? box : null);
}

/** The last weeks' takings as bars (WeeksChart): oldest at the right, as Hebrew reads; this week darker. */
function weeksChart(weeks) {
  if (!weeks.some((w) => w.totals.total > 0)) return null;
  const max = Math.max(1, ...weeks.map((w) => w.totals.total));
  return h('section', { class: 'card mn-weeks' },
    h('div', { class: 'mn-row' }, h('div', { class: 'mn-label strong grow' }, micon('chart'), `הכנסות לפי שבוע · ${weeks.length} שבועות`),
      h('span', { class: 'mn-small muted' }, `שיא ${money(max)}`)),
    h('div', { class: 'mn-bars' }, weeks.map((w, i) => h('div', { class: 'mn-bar-slot', title: `שבוע ${shortDate(w.start)}–${shortDate(M.addDays(w.start, 6))}: ${money(w.totals.total)}` },
      h('div', { class: 'mn-bar' + (i === weeks.length - 1 ? ' now' : ''), style: `height:${w.totals.total > 0 ? Math.max(2, w.totals.total / max * 96) : 0}px` })))),
    h('div', { class: 'mn-row mn-small' }, h('span', { class: 'grow' }, ltr(shortDate(weeks[0].start))), ltr(shortDate(weeks[weeks.length - 1].start))));
}

/**
 * History: one month (picked from a menu) as a table, as in the owner's Excel (MonthTable): a row a
 * day (תאריך, יום, קופה, חובות, יומי), the week's total in one cell beside its days, the totals below.
 * A day tapped opens on the first tab, to be written or corrected.
 */
function monthHistory(b, ym, today, day, link) {
  const pick = h('select', { class: 'select mn-month', onchange: (e) => { location.hash = link(3, day, e.target.value); } },
    M.months(b, today).map((x) => h('option', { value: x, selected: x === ym || null }, `${monthName(x)}`)));
  const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const dates = Array.from({ length: last }, (_, n) => `${ym}-${String(n + 1).padStart(2, '0')}`).filter((d) => d <= today);
  const weekTotals = new Map(M.weeksOf(b, ym).map((w) => [w.start, w.totals.total]));
  const live = (d) => (b.days[d] && !b.days[d].deleted ? b.days[d] : null);
  const rows = [];
  dates.forEach((date, k) => {
    const d = live(date);
    const first = k === 0 || M.weekStart(date) !== M.weekStart(dates[k - 1]);
    // The week's cell spans its days and their notes.
    let span = 0;
    if (first) for (let j = k; j < dates.length && M.weekStart(dates[j]) === M.weekStart(date); j++) span += live(dates[j])?.note ? 2 : 1;
    const cls = [dayLetter(date) === 'ש' ? 'sat' : '', date === day ? 'on' : '', first ? 'week-start' : ''].join(' ');
    const cell = (v) => h('td', { class: 'num' }, wholeAmount(v));
    rows.push(h('tr', { class: cls + (d?.note ? ' has-note' : ''), onclick: () => { location.hash = link(1, date, date.slice(0, 7)); } },
      h('td', {}, +date.slice(8, 10)), h('td', {}, dayLetter(date)), cell(d?.register), cell(d?.debts), h('td', { class: 'num strong' }, d ? wholeAmount(M.dayTotal(d)) : ''),
      first ? h('td', { class: 'num week', rowspan: span }, wholeAmount(weekTotals.get(M.weekStart(date)) ?? 0)) : null));
    if (d?.note) rows.push(h('tr', { class: 'note-row ' + cls.replace('week-start', ''), onclick: () => { location.hash = link(1, date, date.slice(0, 7)); } }, h('td', { colspan: 5, class: 'note' }, d.note)));
  });
  const t = M.month(b, ym);
  return h('section', { class: 'card mn-history' },
    h('div', { class: 'mn-row' }, h('h2', { class: 'mn-card-title grow' }, micon('list'), 'היסטוריה'), pick),
    h('div', { class: 'table-wrap' }, h('table', { class: 'money-table' },
      h('thead', {}, h('tr', {}, ['תאריך', 'יום', 'קופה', 'חובות', 'יומי', 'שבועי'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows),
      h('tfoot', {}, h('tr', {}, h('td', { colspan: 2 }, 'סה"כ'), h('td', { class: 'num' }, wholeAmount(t.register)), h('td', { class: 'num' }, wholeAmount(t.debts)), h('td', { class: 'num' }, wholeAmount(t.total)), h('td', {}))))));
}

/**
 * VAT and the income tax advance of the current report so far (TaxCard): the VAT to pay with a bar
 * (of the takings' VAT, the input VAT deducted and the rest to pay), the advance as a rate of the turnover.
 */
function taxCard(b, today) {
  const from = `${today.slice(0, 4)}-${String(Math.floor((+today.slice(5, 7) - 1) / 2) * 2 + 1).padStart(2, '0')}`;
  const v = M.vat(b, from, vatPurchases(from), today), adv = M.advance(b, from, today), [net] = M.turnover(b, from, today);
  const share = v.sales > 0 ? Math.max(0, Math.min(1, v.purchases / v.sales)) : 0;
  const rate = M.advanceRate(b);
  return [h('h2', { class: 'mn-heading' }, micon('percent'), 'מע"מ ומקדמת מס לדיווח'),
    h('section', { class: 'mn-card mn-stack' },
      h('div', { class: 'mn-row' }, h('div', { class: 'mn-card-title grow' }, `${periodName(from)} ${from.slice(0, 4)}`),
        pill(v.complete ? 'סופי' : 'עד היום', v.complete ? 'neutral' : 'info')),
      h('div', { class: 'mn-inner' },
        h('div', { class: 'mn-label' }, 'מע"מ לתשלום'),
        h('div', { class: 'mn-big' + (v.payable < 0 ? ' mn-ok' : '') }, money(v.payable)),
        h('div', { class: 'tax-bar' }, share > 0 ? h('span', { class: 'in', style: `flex:${share}` }) : null, share < 1 ? h('span', { class: 'pay', style: `flex:${1 - share}` }) : null),
        h('div', { class: 'mn-small muted' }, `מע"מ עסקאות ${money(v.sales)}: תשומות ${money(v.purchases)} (אפור) · לתשלום (ירוק)`)),
      h('div', { class: 'mn-inner' },
        h('div', { class: 'mn-label' }, 'מקדמת מס הכנסה'),
        h('div', { class: 'mn-big' }, adv == null ? '—' : money(adv)),
        h('div', { class: 'mn-small muted' }, rate == null ? 'לא הוגדר שיעור מקדמה' : `${pctText(rate)} ממחזור של ${money(net)}`)))];
}

/** The balances and payments (BalancesScreen): the balance on top with a meter, a ledger per section, then the taxes and rates. */
function balancesView() {
  const m = state.money;
  if (!m?.book) { if (!m) loadMoney(); return page('money', 'יתרות ותשלומים', null, null, backToMoney(), h('p', { class: m?.error ? 'error' : 'muted' }, m?.error ?? 'טוען…')); }
  const b = m.book, today = M.todayIso(), paid = invoicePaid(), auto = autoAmounts(b, today);
  return page('money', 'יתרות ותשלומים', m.dev ? 'עותק בדיקה מקומי (לא נשמר ל-Drive)' : null, null, backToMoney(),
    h('div', { class: 'mn' },
      m.error ? h('p', { class: 'error mn-small' }, m.error) : null,
      balanceHero(b, today, paid, auto),
      [[M.BUSINESS, 'store', 'עסק'], [M.PRIVATE, 'person', 'פרטי']].map(([scope, icon, label]) => [
        h('h2', { class: 'mn-heading' }, micon(icon), label),
        M.SECTIONS.filter((s) => s.scope === scope).map((s) => ledger(s, b, today, paid, auto))]),
      taxCard(b, today), ratesCard(b)));
}
const backToMoney = () => h('div', { class: 'period-head' }, h('a', { class: 'text', href: '#/money' }, '‹ כסף'));

/** The business balance, large, with a meter of what is left of the accounts after what is still due (BalanceHero). */
function balanceHero(b, today, paid, auto) {
  const bus = M.balance(b, M.BUSINESS, today, paid, auto), prv = M.balance(b, M.PRIVATE, today, paid, auto);
  const liquid = M.incoming(b, M.BUSINESS), due = M.outgoing(b, M.BUSINESS, today, paid, auto).reduce((x, [, r]) => x + r, 0);
  const left = liquid > 0 ? Math.max(0, Math.min(1, bus / liquid)) : 0;
  return h('section', { class: 'mn-entry mn-hero' },
    h('div', { class: 'mn-label strong' }, micon('wallet'), 'מאזן עסק'),
    h('div', { class: 'mn-hero-value' + (bus < 0 ? ' neg' : '') }, money(bus)),
    h('div', { class: 'bal-meter' }, h('span', { style: `width:${(left * 100).toFixed(1)}%` })),
    h('div', { class: 'bal-legend' }, h('span', {}, h('i', { class: 'k1' }), `נזיל ${money(liquid)}`), h('span', {}, h('i', { class: 'k2' }), `עוד ירד ${money(due)}`)),
    h('hr', { class: 'mn-divider' }),
    h('div', { class: 'mn-row' },
      h('div', { class: 'grow' }, h('div', { class: 'mn-label' }, 'מאזן פרטי'), h('div', { class: 'mn-mid' + (prv < 0 ? ' neg' : '') }, money(prv))),
      h('div', { class: 'grow' }, h('div', { class: 'mn-label' }, 'סה"כ'), h('div', { class: 'mn-mid' }, money(bus + prv)))));
}

// The app's tones (no palette of its own) to tell the sections apart (sectionColor).
const SECTION_COLOR = { accounts: 'var(--success)', private_income: 'var(--success)', fixed: 'var(--info)', cards: 'var(--warning)', orders: 'var(--warning)', private_expense: 'var(--danger)', employee: 'var(--neutral)' };

/** One section (Ledger): its icon, name, how many are unpaid, its total; open for its lines and "add". */
function ledger(sec, b, today, paid, auto) {
  const items = M.liveItems(b).filter((i) => i.section === sec.id);
  const total = sec.incoming ? items.reduce((x, i) => x + (i.amount ?? 0), 0) : items.reduce((x, i) => x + M.remaining(b, i, today, paid, auto), 0);
  const unpaid = sec.incoming ? 0 : items.filter((i) => i.amount != null && !M.isPaid(b, i, today, paid)).length;
  const open = state.moneyOpen?.has(sec.id) ?? false;
  const toggle = () => { state.moneyOpen ??= new Set(); open ? state.moneyOpen.delete(sec.id) : state.moneyOpen.add(sec.id); render(); };
  const fresh = () => ({ id: `i-${Date.now()}`, section: sec.id, title: '', amount: null, dueDay: null, note: null, link: null, every: 1, paidFor: null, auto: null, quick: false,
    sort: Math.max(0, ...Object.values(b.items).map((x) => x.sort ?? 0)) + 1, at: Date.now() });
  return h('section', { class: 'lg' + (open ? ' open' : '') },
    h('button', { class: 'lg-head', onclick: toggle },
      h('span', { class: 'lg-icon' }, micon(SECTION_ICON[sec.id] ?? 'home', SECTION_COLOR[sec.id])),
      h('span', { class: 'lg-title' }, sec.title),
      h('span', { class: 'lg-count' }, unpaid ? `${unpaid} לא שולמו` : `${items.length}`),
      h('span', { class: 'lg-total' }, h('small', {}, sec.incoming ? 'יתרה' : 'סכום'), money(total)),
      h('span', { class: 'lg-chevron' }, open ? '▴' : '▾')),
    open ? h('div', { class: 'lg-body' },
      items.map((i) => ledgerRow(i, sec, b, today, paid, auto)),
      h('div', { class: 'lg-row add', onclick: () => itemEditor(fresh(), sec) }, h('span', { class: 'lg-plus' }, '+'), h('div', { class: 'lg-text' }, 'הוסף שורה'))) : null);
}

/** A line (LedgerRow): a round "paid" tick (green and fixed when an invoice paid it), name and details, charge day, amount. */
function ledgerRow(i, sec, b, today, paid, auto) {
  const p = sec.incoming ? null : M.isPaid(b, i, today, paid);
  const next = sec.incoming ? null : M.nextDue(i, today);
  const later = next && next > M.addDays(today, M.HORIZON_DAYS);
  const v = i.auto === M.AUTO_VAT && next ? M.vat(b, M.vatPeriodFor(next), vatPurchases(M.vatPeriodFor(next)), today) : null;
  let adv = null;
  if (i.auto === M.AUTO_INCOME_TAX && next && M.advanceRate(b) != null) {
    const f = M.vatPeriodFor(next), [net, done] = M.turnover(b, f, today);
    adv = `מקדמה ${pctText(M.advanceRate(b))} × מחזור ${periodName(f)}${done ? '' : ' עד היום'} ${money(net)}`;
  }
  const meta = [
    p === 'invoice' ? 'שולם, יש חשבונית' : p === 'hand' ? 'שולם' : later ? 'מעבר ל-30 הימים הקרובים, עוד לא נספר' : null,
    (i.every ?? 1) >= 2 ? 'כל חודשיים' : null,
    adv,
    v ? `${periodName(v.from)}${v.complete ? '' : ', עד היום'}: עסקאות ${money(v.salesForecast)} − תשומות ${money(v.purchases)}` : null,
    i.note,
  ].filter(Boolean).join(' · ');
  const enabled = i.amount != null && p !== 'invoice';
  const put = (item) => saveMoney((bk) => ({ ...bk, items: { ...bk.items, [item.id]: { ...item, at: Date.now() } } }));
  const check = sec.incoming ? h('span', { class: 'lg-dot', style: `background:${SECTION_COLOR[sec.id]}` }) : h('button', {
    class: 'lg-check' + (p ? ' on' : '') + (p === 'invoice' ? ' auto' : ''), disabled: !enabled || null, title: p ? 'שולם' : 'סמן ששולם',
    onclick: (e) => { e.stopPropagation(); const key = M.cycleKey(i, today); put({ ...i, paidFor: i.paidFor === key ? null : key }); },
  }, p ? '✓' : '');
  const shown = M.amountDue(i, today, auto);
  return h('div', { class: 'lg-row' + (p ? ' paid' : ''), onclick: () => itemEditor(i, sec) },
    check,
    h('div', { class: 'lg-text' }, h('div', { class: 'lg-name' }, i.title), meta ? h('div', { class: 'lg-meta' + (p ? ' ok' : '') }, meta) : null),
    next ? h('span', { class: 'lg-day', title: 'החיוב הבא' }, ltr(shortDate(next))) : h('span'),
    amountCell(i, shown));
}

// --- a line's amount, changed in place (owner, 2026-12-28) ------------------------------------
// A tap on the amount turns it into a field; a tap anywhere outside (or Enter) saves, Escape leaves it
// as it was. For 10 seconds after a save an arrow beside the amount takes it back. The edit is kept
// here and not in the page, which is drawn again when an earlier save comes back.
const UNDO_MS = 10000;
let amountEdit = null; // { id, start, input, cell, pressed: null | 'in' | 'out' }
const amountUndo = new Map(); // item id -> { before, after, until }

/** The amount of a line: a tap edits it; a computed one (VAT, the tax advance) opens the line's editor as the rest of the row. */
function amountCell(i, shown) {
  if (amountEdit?.id === i.id) { queueMicrotask(focusAmount); return amountEdit.cell; }
  const text = shown == null ? '—' : money(shown);
  if (i.auto) return h('span', { class: 'lg-amount' }, text);
  const start = (e) => { e.stopPropagation(); editAmount(i.id); };
  return h('span', { class: 'lg-amount-cell' }, undoButton(i.id),
    h('span', { class: 'lg-amount quick', role: 'button', tabindex: 0, title: 'עריכה מהירה של הסכום', onclick: start,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); start(e); } } }, text));
}

function editAmount(id) {
  const item = state.money?.book?.items[id];
  if (!item || item.deleted) return;
  const start = amountText(item.amount);
  const input = h('input', { class: 'lg-amount-input', inputmode: 'decimal', enterkeyhint: 'done', autocomplete: 'off', 'aria-label': `סכום: ${item.title}`, value: start, placeholder: '0' });
  const edit = { id, start, input, pressed: null };
  edit.cell = h('span', { class: 'lg-amount-cell editing', onclick: (e) => { e.stopPropagation(); input.focus(); } }, input);
  input.addEventListener('input', () => edit.cell.classList.remove('bad'));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitAmount(); }
    if (e.key === 'Escape') { amountEdit = null; render(); }
  });
  input.addEventListener('blur', settleAmount);
  amountEdit = edit;
  render();
  focusAmount(); // within the tap itself, or the iPhone doesn't open its keyboard
  input.select();
}

function focusAmount() {
  const input = amountEdit?.input;
  if (!input?.isConnected || document.activeElement === input) return;
  const { selectionStart, selectionEnd } = input;
  input.focus({ preventScroll: true });
  input.setSelectionRange(selectionStart, selectionEnd);
}

/** Ends the edit and saves what changed; false when the text is no amount (the field stays, marked). */
function commitAmount() {
  const { id, start, input, cell } = amountEdit;
  const v = num(input.value);
  if (Number.isNaN(v)) { cell.classList.add('bad'); input.focus(); return false; }
  amountEdit = null;
  const item = state.money?.book?.items[id];
  if (!item || item.deleted || v === num(start)) { render(); return true; }
  amountUndo.set(id, { before: item.amount ?? null, after: v, until: Date.now() + UNDO_MS });
  putAmount(id, v);
  return true;
}
const putAmount = (id, amount) => saveMoney((bk) => ({ ...bk, items: { ...bk.items, [id]: { ...bk.items[id], amount, at: Date.now() } } }));

/** The field left without a tap on the page (the keyboard's "done", Tab): saved, unless the page was only drawn again. */
function settleAmount() {
  const edit = amountEdit;
  setTimeout(() => { if (edit && edit === amountEdit && !edit.pressed && document.activeElement !== edit.input) commitAmount(); }, 300);
}

/** The arrow that takes the last change back, in a ring that runs out with its 10 seconds. */
function undoButton(id) {
  const u = amountUndo.get(id), left = u ? u.until - Date.now() : 0;
  if (left <= 0) { amountUndo.delete(id); return null; }
  const was = u.before == null ? 'ריק' : money(u.before);
  const btn = h('button', { class: 'lg-undo', title: `ביטול השינוי (היה ${was})`, 'aria-label': `ביטול השינוי, חזרה ל-${was}`, onclick: (e) => {
    e.stopPropagation();
    amountUndo.delete(id);
    // Changed again meanwhile (the phone, the line's editor): that one stays.
    if ((state.money?.book?.items[id]?.amount ?? null) === u.after) putAmount(id, u.before); else render();
  } });
  btn.innerHTML = `<svg viewBox="0 0 32 32" aria-hidden="true"><circle class="track" cx="16" cy="16" r="14"/><circle class="left" cx="16" cy="16" r="14" pathLength="100" style="animation-delay:${left - UNDO_MS}ms"/><path d="M13 9.5 9 13.5l4 4M9.5 13.5h8a4.5 4.5 0 0 1 0 9H13"/></svg>`;
  setTimeout(() => btn.remove(), left);
  return btn;
}

document.addEventListener('pointerdown', (e) => { if (amountEdit) amountEdit.pressed = amountEdit.cell.contains(e.target) ? 'in' : 'out'; }, true);
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => { const edit = amountEdit; if (edit) setTimeout(() => { edit.pressed = null; settleAmount(); }); }, true);
}
// A tap outside only ends the edit, so it doesn't also open a line or tick it as paid; another amount
// opens at once, an undo works, and what is outside the ledgers (the menu, "back") does its own.
document.addEventListener('click', (e) => {
  if (!amountEdit || amountEdit.cell.contains(e.target) || amountEdit.pressed === 'in') return;
  const inside = e.target.closest?.('.mn'), own = e.target.closest?.('.lg-amount.quick, .lg-undo');
  if (!commitAmount() || (inside && !own)) { e.preventDefault(); e.stopPropagation(); }
}, true);

/** A line's editor (ItemEditor): a dialog titled by its section, with delete for a line that exists. */
function itemEditor(item, sec) {
  const f = (label, el) => h('label', { class: 'form-row' }, h('span', { class: 'muted' }, label), el);
  const title = h('input', { class: 'search', value: item.title ?? '' });
  const amount = h('input', { class: 'search', inputmode: 'decimal', value: amountText(item.amount) });
  const dueDay = h('input', { class: 'search', inputmode: 'numeric', value: item.dueDay ?? '' });
  const noteIn = h('input', { class: 'search', value: item.note ?? '' });
  const two = h('input', { type: 'checkbox', checked: (item.every ?? 1) >= 2 || null });
  const quickBox = h('input', { type: 'checkbox', checked: item.quick || null });
  const saveBtn = h('button', { class: 'text' }, 'שמור');
  const check = () => {
    const a = num(amount.value), dd = dueDay.value.trim();
    saveBtn.disabled = !(title.value.trim() && !Number.isNaN(a) && (!dd || (/^\d+$/.test(dd) && +dd >= 1 && +dd <= 31)));
  };
  [title, amount, dueDay].forEach((x) => { x.oninput = check; });
  check();
  const put = (it) => saveMoney((bk) => ({ ...bk, items: { ...bk.items, [it.id]: { ...it, at: Date.now() } } }));
  const dlg = moneyDialog(sec.title,
    h('div', { class: 'mn-form' },
      f('שם', title), f(sec.incoming ? 'יתרה' : 'סכום', amount),
      sec.incoming ? null : f('יום חיוב בחודש', dueDay),
      sec.incoming ? null : h('label', { class: 'mn-check' }, two, 'כל חודשיים'),
      f('הערה', noteIn),
      h('label', { class: 'mn-check' }, quickBox, 'הצג בעדכון מהיר')),
    [item.title ? h('button', { class: 'text danger', onclick: () => { dlg.close(); put({ ...item, deleted: true }); } }, 'מחק') : null,
      h('span', { class: 'grow' }),
      h('button', { class: 'text', onclick: () => dlg.close() }, 'ביטול'), saveBtn]);
  saveBtn.onclick = () => {
    if (saveBtn.disabled) return;
    dlg.close();
    put({ ...item, title: title.value.trim(), amount: num(amount.value), dueDay: dueDay.value.trim() ? +dueDay.value : null, note: noteIn.value.trim() || null, link: null, every: two.checked ? 2 : 1, quick: quickBox.checked });
  };
  title.focus();
}

/** The recognition rates per expense group, and the income tax advance rate (RatesCard): folded, each opens a dialog. */
function ratesCard(b) {
  const groups = (state.data.groups ?? []).map((g) => [g.title, g.kind]);
  if (!groups.length) return null;
  const open = state.moneyOpen?.has('rates') ?? false;
  const saveRates = (key, rate) => saveMoney((bk) => ({ ...bk, rates: { ...(bk.rates ?? {}), [key]: { ...rate, at: Date.now() } } }));
  const pctInput = (value) => h('input', { class: 'search', inputmode: 'decimal', value });
  const okPct = (s) => s.trim() !== '' && Number.isFinite(+s) && +s >= 0 && +s <= 100;
  const editAdvance = () => {
    const input = pctInput(M.advanceRate(b) == null ? '' : M.advanceRate(b).toFixed(2));
    const dlg = moneyDialog('שיעור מקדמת מס הכנסה', h('label', { class: 'form-row' }, h('span', { class: 'muted' }, '%'), input),
      [h('button', { class: 'text', onclick: () => dlg.close() }, 'ביטול'),
        h('button', { class: 'text', onclick: () => { if (!okPct(input.value)) return; dlg.close(); saveRates(M.ADVANCE_KEY, { vat: +input.value, tax: 0 }); } }, 'שמור')]);
    input.focus();
  };
  const editGroup = (title, kind) => {
    const r = M.rate(b, title, kind);
    const vat = pctInput(r.vat.toFixed(0)), tax = pctInput(r.tax.toFixed(0));
    const dlg = moneyDialog(title, h('div', { class: 'mn-form' },
      h('label', { class: 'form-row' }, h('span', { class: 'muted' }, 'מע"מ מקוזז (%)'), vat),
      h('label', { class: 'form-row' }, h('span', { class: 'muted' }, 'מוכר למס הכנסה (%)'), tax)),
    [h('button', { class: 'text', onclick: () => dlg.close() }, 'ביטול'),
      h('button', { class: 'text', onclick: () => { if (!okPct(vat.value) || !okPct(tax.value)) return; dlg.close(); saveRates(title, { vat: +vat.value, tax: +tax.value }); } }, 'שמור')]);
    vat.focus();
  };
  return h('section', { class: 'card mn-rates' },
    h('button', { class: 'mn-rates-head', onclick: () => { state.moneyOpen ??= new Set(); open ? state.moneyOpen.delete('rates') : state.moneyOpen.add('rates'); render(); } },
      h('h2', { class: 'grow' }, 'מקדמות ואחוזי הכרה'), h('span', {}, open ? '▴' : '▾')),
    open ? [
      h('div', { class: 'mn-rate-row', onclick: editAdvance },
        h('div', { class: 'grow' }, h('div', { class: 'strong' }, 'שיעור מקדמת מס הכנסה'),
          h('div', { class: 'mn-small muted' }, 'אחוז מהמחזור בלי מע"מ, לפי פנקס המקדמות. חושב בהתחלה ממה שאתה משלם (12,000 לחודשיים).')),
        h('span', { class: 'mn-mid' }, ltr(M.advanceRate(b) == null ? '—' : pctText(M.advanceRate(b))))),
      h('hr', { class: 'mn-divider' }),
      h('p', { class: 'note' }, 'כמה מהמע"מ של החשבוניות מקוזז, וכמה מההוצאה מוכר למס הכנסה. ברירות המחדל: רכב פרטי שמשמש גם לעסק ⅔ מהמע"מ ו-45% למס, כל השאר במלואו. כדאי לאשר מול רואה החשבון.'),
      h('div', { class: 'mn-rate-row head' }, h('span', { class: 'grow' }), h('span', { class: 'mn-rate' }, 'מע"מ'), h('span', { class: 'mn-rate' }, 'מס')),
      groups.map(([title, kind]) => {
        const r = M.rate(b, title, kind);
        return h('div', { class: 'mn-rate-row', onclick: () => editGroup(title, kind) },
          h('div', { class: 'grow' }, h('div', {}, title), b.rates?.[title] ? null : h('div', { class: 'mn-small muted' }, 'ברירת מחדל')),
          h('span', { class: 'mn-rate' }, ltr(pctText(r.vat))), h('span', { class: 'mn-rate' }, ltr(pctText(r.tax))));
      })] : null);
}

// --- orders (the phone's fourth tab: OrdersScreen in StockUi.kt) ----------------------------
// What is running low (reported by the employees on web/stock.html), as an open order per supplier;
// the shared product list by category; the employees and their links. Read and written through the
// "stock" cloud function with the key kept in this browser ('stock-key'), as the phone does with its
// owner key. Read again each minute while the screen is open.
const ORD_PAGE = 'https://dror1levy.github.io/invoice-collector-web/stock.html';
const ORD_SEEN = 'orders-seen-at', ORD_COMPACT = 'orders-compact', ORD_CONTACTS = 'supplier-contacts', ORD_CACHE = 'orders-cache';
const ORD_AS_PICTURE = 'orders-as-picture';
const ORD_DAYS = ["ב'", "ג'", "ד'", "ה'", "ו'", "ש'", "א'"]; // Monday first, as DayOfWeek
const ORD_NO_SUPPLIER = 'בלי ספק (נכתב ידנית)';
const ord = {
  dev: null, started: false, entered: false, state: null, employees: [], messages: null, loading: false, error: null, loadedAt: null, timer: null,
  tab: 0, since: null, page: null, skipped: new Set(), recentOpen: false,
  query: '', cat: null, sub: null, model: null, family: null, pendingCode: null,
};
const ORD_SVG = {
  send: 'M2.01 21L23 12 2.01 3 2 10l15 2-15 2z',
  content_copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
  delete: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
  share: 'M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z',
  cart: 'M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zM1 2v2h2l3.6 7.59-1.35 2.45c-.16.28-.25.61-.25.96 0 1.1.9 2 2 2h12v-2H7.42c-.14 0-.25-.11-.25-.25l.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49A1 1 0 0 0 20 4H5.21l-.94-2H1z',
  barcode: 'M3 5h2v14H3zM7 5h1v14H7zM10 5h2v14h-2zM14 5h1v14h-1zM17 5h1v14h-1zM20 5h1v14h-1z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  more: 'M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
};
function oicon(name, size = 18, cls = '') {
  const span = document.createElement('span');
  span.className = `iicon ${cls}`.trim();
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path fill="currentColor" d="${ORD_SVG[name] ?? MICON[name]}"/></svg>`;
  return span;
}

const ordKey = () => localGet('stock-key');
const ordConfigured = () => !!(ord.dev || ordKey() || savedToken());
const onOrders = () => /^#\/orders/.test(location.hash);
/** The products' own pages: what is missing and on its way is shown there too. */
const onProducts = (hash = location.hash) => /^#\/(products|supplier|product|item|price-asks)\b/.test(hash);

/** The server's refusals, in words. */
const ORD_ERRORS = {
  'unknown report': 'השורה הזו כבר שויכה למוצר או ירדה מההזמנה.', 'product exists': 'כבר יש לספק הזה מוצר בשם הזה. שייך את השורה למוצר הקיים.',
  'unknown product': 'המוצר כבר לא ברשימה.',
};
async function ordCall(op, body = {}) {
  if (ord.dev) return ord.dev.call(op, body);
  const r = await fetch(STOCK_API, { method: 'POST', headers: stockHeaders(), body: JSON.stringify({ op, ...body }) });
  const j = await r.json().catch(() => ({}));
  // Signed out by the hour: whatever the server answered (401, or "not allowed" for a key of an
  // employee kept in this browser), the cause is the sign-in.
  if (!r.ok) throw Object.assign(new Error(r.status === 401 || signInExpired() ? stockRefused() : ORD_ERRORS[j.error] || j.error || `stock ${r.status}`), { onWay: j.onWay });
  return j;
}

/** Draws the screen again; a minute's reading waits while something is typed or a dialog is open. */
function ordRedraw(quiet) {
  ordBadgeUpdate();
  if (!onOrders() && !empPath(location.hash) && !onProducts()) return;
  if (quiet && (document.querySelector('dialog[open], .reader') || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName))) return;
  render();
}

let ordLoading = null;
/** What the employees marked as arrived, and the invoices moved to another order (cloud/stock/deliveries.js). */
function ordReceipts(raw) { ord.receipts = raw.receipts ?? []; ord.moves = raw.moves ?? {}; }
/** Reads the shared list and the employees (StockViewModel.load). */
function ordLoad(quiet = true) {
  if (!ordConfigured()) return Promise.resolve();
  if (ordLoading) return ordLoading;
  ord.loading = true;
  ordLoading = (async () => {
    try {
      const raw = await ordCall('init', { days: RECEIVING_DAYS });
      ord.state = S.stateOf(raw);
      ord.raw = raw;
      // The products' pages show the same list, as new.
      stock.list = indexStock(raw); stock.error = null;
      ordReceipts(raw);
      if (!ord.dev) localSet(ORD_CACHE, JSON.stringify(raw));
      const team = await ordCall('employees');
      ord.employees = team.employees ?? [];
      ord.messages = team.messages?.map((m) => ({ ...m, photos: m.photos ?? [] })) ?? null; // null: an older server
      ord.updates = team.updates ?? [];
      ord.loadedAt = Date.now();
      ord.error = null;
    } catch (e) {
      ord.error = e.message || String(e);
    } finally {
      ord.loading = false;
      ordLoading = null;
    }
    ordRedraw(quiet);
  })();
  return ordLoading;
}

/** Runs an operation on the shared list, then reads it again (StockViewModel.change). */
async function ordChange(op, body) {
  let said = null;
  try { said = (await ordCall(op, body)).onWay; ord.error = null; } catch (e) { ord.error = e.message || String(e); if (e.onWay) said = e.message; }
  await ordLoading;
  await ordLoad(false);
  // Ordered already and waiting in the goods receipt (owner, 2026-12-28): said once, over the list read again.
  if (said) ordDialog('כבר הוזמן', h('p', {}, said), [dlgButton('הבנתי')]);
}

/** The screen is opened: what was new then stays marked while it is open; read again each minute. */
function ordEnter() {
  Object.assign(ord, { entered: true, since: null, page: null, skipped: new Set(), query: '', pendingCode: null });
  if (!ord.state && !ord.dev) { try { const c = JSON.parse(localGet(ORD_CACHE) ?? 'null'); if (c?.products) { ord.raw = c; ord.state = S.stateOf(c); ordReceipts(c); } } catch { /* none kept */ } }
  ordLoad(false);
  if (!ord.timer) ord.timer = setInterval(() => { if (onOrders()) ordLoad(true); else { clearInterval(ord.timer); ord.timer = null; } }, 60000);
}

const latestAt = (s) => s.reports.reduce((m, r) => Math.max(m, r.at ?? 0), 0);
/** When the orders were last looked at; the first time, what is there now counts as seen. */
function ordSeenAt(s) {
  let v = localGet(ORD_SEEN);
  if (v == null && s) { v = String(latestAt(s)); localSet(ORD_SEEN, v); }
  return +(v ?? 0);
}
/** The employees' open reports newer than [since]. */
const ordFresh = (s, since) => new Set(s.reports.filter((r) => !r.closed && (r.at ?? 0) > since && r.by !== s.me).map((r) => r.id));

/** The count on the orders' tab at the top: new reports not seen yet. */
function ordNavBadge() {
  const s = ord.state;
  if (!s || localGet(ORD_SEEN) == null) return null;
  const n = ordFresh(s, ordSeenAt(s)).size;
  return n ? h('span', { class: 'badge' }, String(n)) : null;
}
function ordBadgeUpdate() {
  const a = document.querySelector('.top nav a.ord-nav');
  if (!a) return;
  a.querySelector('.badge')?.remove();
  const b = ordNavBadge();
  if (b) a.append(b);
}

/** "היום 14:20", "ג' 14:20" within the week, else "3.11". */
function whenText(ms) {
  if (ms == null) return '';
  const t = new Date(ms), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 86400000);
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  if (days === 0) return `היום ${hm}`;
  if (days >= 1 && days <= 6) return `${ORD_DAYS[(t.getDay() + 6) % 7]} ${hm}`;
  return `${t.getDate()}.${t.getMonth() + 1}`;
}

const levelPill = (level) => pill(level === 'out' ? 'נגמר' : 'לקראת סיום', level === 'out' ? 'danger' : 'warning');

function ordDialog(title, body, buttons, cls = '') {
  const dlg = h('dialog', { class: `alerts mn-dialog ord-dialog ${cls}`.trim(), onclose: () => dlg.remove() },
    title ? h('h2', {}, title) : null, body, h('div', { class: 'actions' }, h('span', { class: 'grow' }), buttons));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
/** A dialog's button: closes it, then does [act]. */
const dlgButton = (label, act, cls = 'text') => h('button', { class: cls, type: 'button', onclick: (e) => { e.currentTarget.closest('dialog').close(); act?.(); } }, label);

/** A small menu under [button]: [items] are [label, action]. */
function menuButton(button, items) {
  const wrap = h('span', { class: 'more-wrap', onclick: (e) => e.stopPropagation() }, button);
  let menu = null;
  const close = () => { menu?.remove(); menu = null; document.removeEventListener('click', close); };
  button.addEventListener('click', () => {
    if (menu) { close(); return; }
    menu = h('div', { class: 'more-menu', role: 'menu' }, items().map(([label, act]) => h('button', { class: 'menu-item', type: 'button', role: 'menuitem', onclick: () => { close(); act(); } }, label)));
    wrap.append(menu);
    setTimeout(() => document.addEventListener('click', close));
  });
  return wrap;
}

/** A long press (or a right click) on [node] does [fn] instead of its click. */
function onLongPress(node, fn) {
  let timer = null, fired = false;
  node.addEventListener('pointerdown', () => { fired = false; timer = setTimeout(() => { fired = true; fn(); }, 550); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) node.addEventListener(ev, () => clearTimeout(timer));
  node.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(timer); if (!fired) fn(); fired = true; });
  node.addEventListener('click', (e) => { if (fired) { e.stopImmediatePropagation(); e.preventDefault(); fired = false; } }, true);
  return node;
}

/**
 * A product's color as a tag beside its name: a small swatch and the color's name, when its spec or
 * name says one (owner, 2026-12-18); nothing otherwise. Shown with a picture too.
 */
function colorTagView(tag) {
  if (!tag) return null;
  return h('span', { class: 'color-tag' },
    tag.swatches.map((c) => h('span', {
      class: 'ord-cdot' + (c.mix ? ' mix' : c.rgb == null ? ' camo' : ''),
      style: !c.mix && c.rgb != null ? `background:#${c.rgb.toString(16).padStart(6, '0')}` : null,
    })),
    tag.label ? h('span', { class: 'color-name' }, tag.label) : null);
}

/** The suppliers' contacts as named in the phone book, kept in this browser only. */
function ordContacts() { try { return JSON.parse(localGet(ORD_CONTACTS) ?? '{}') ?? {}; } catch { return {}; } }
function ordSetContact(sid, name) {
  const all = ordContacts();
  if (name?.trim()) all[sid] = name; else delete all[sid];
  localSet(ORD_CONTACTS, JSON.stringify(all));
}

/** Text to send on (a link to an employee): the browser's share sheet, else WhatsApp to pick the chat. */
function ordShare(text) {
  if (navigator.share) navigator.share({ text }).catch(() => {});
  else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}

function ordersView() {
  if (!ord.entered) ordEnter();
  const s = ord.state;
  if (s && ord.since == null) ord.since = ordSeenAt(s);
  const fresh = s ? ordFresh(s, ord.since) : new Set();
  // Looking at the orders: the new reports are seen (the tab's count goes).
  if (s) localSet(ORD_SEEN, String(Math.max(latestAt(s), ordSeenAt(s))));
  if (s) pageAlerts = ordersBell(s, fresh);
  const tabs = tabRow([
    [oicon('store'), 'פתוחות', fresh.size ? h('span', { class: 'tab-badge' }, String(fresh.size)) : null],
    [oicon('cart'), 'קבלת סחורה'],
  ], ord.tab, (i) => { ord.tab = i; render(); window.scrollTo(0, 0); });
  const body = [];
  const signInButton = () => h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => signIn() }, signInExpired() ? 'התחבר מחדש' : 'התחבר עם Google'));
  if (!ordConfigured()) {
    body.push(sectionCard({ tone: 'warning' }, h('p', {}, signInExpired()
      ? 'החיבור ל-Google פג. כדי לראות כאן את ההזמנות, התחבר שוב.'
      : 'כדי לראות כאן את ההזמנות, התחבר עם Google.'), signInButton()));
  } else {
    if (ord.error) body.push(sectionCard({ tone: 'danger' }, h('p', {}, `לא הצלחתי להתחבר לרשימה המשותפת: ${ord.error}`), signInExpired() ? signInButton() : null));
    if (!s) { if (ord.loading) body.push(h('div', { class: 'ord-loading' }, h('div', { class: 'spinner' }))); }
    else if (ord.tab === 0) body.push(...openOrdersTab(s, fresh));
    else body.push(...receivingTab(s));
  }
  return page('orders', 'הזמנות', ord.loadedAt ? `עודכן ${whenText(ord.loadedAt)}` : null, tabs, h('div', { class: 'ord stack' }, body));
}

/** The bell: who reported what since last time, what is out, what waits (OrderAlerts). */
function ordersBell(s, fresh) {
  const out = s.reports.filter((r) => !r.closed && r.level === 'out').length;
  const stale = S.staleOrders(s, Date.now());
  const news = s.reports.filter((r) => fresh.has(r.id)).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const on = news.length > 0 || out > 0 || stale.length > 0;
  const dlg = h('dialog', { class: 'alerts ord-alerts' }, h('h2', {}, 'התראות'),
    news.length ? sectionCard({ title: `${news.length} דיווחים חדשים`, tone: 'info' },
      news.slice(0, 6).map((r) => h('div', { class: 'ord-news' }, pill(r.by || '—', 'neutral'),
        h('div', { class: 'grow' }, h('div', { class: 'strong' }, s.product(r.pid) ? S.shown(s.product(r.pid)) : r.text),
          whenText(r.at) ? h('div', { class: 'muted' }, whenText(r.at)) : null),
        levelPill(r.level))),
      news.length > 6 ? h('p', { class: 'small' }, `ועוד ${news.length - 6}…`) : null) : null,
    out || stale.length ? sectionCard({ tone: 'warning' },
      out ? h('p', { class: 'strong' }, `${out} מוצרים אזלו`) : null,
      stale.length ? h('p', {}, `לא נשלחו יותר מיום: ${stale.map((o) => o.supplier?.title ?? '—').join(', ')}`) : null) : null,
    on ? null : h('p', { class: 'muted' }, 'אין התראות.'),
    h('div', { class: 'actions' }, h('button', { class: 'text', onclick: () => dlg.close() }, 'סגור')));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  return h('span', { class: 'bell-wrap' },
    h('button', { class: 'bell', 'aria-label': 'התראות', title: 'התראות', disabled: !on || null, onclick: () => dlg.showModal() }, '🔔',
      fresh.size ? h('span', { class: 'badge' }, String(fresh.size)) : out || stale.length ? h('span', { class: 'badge dot' }) : null),
    dlg);
}

// --- the open orders ---
function openOrdersTab(s, fresh) {
  const orders = S.openOrders(s, packBoxes());
  const out = [];
  // Products are put in an order on the employees' page or from a product's page, not typed.
  out.push(h('a', { class: 'button outlined ord-pick', href: '#/orders/add' }, '+ הוספת מוצר להזמנה'));
  if (s.codeAsks.length) out.push(codeAsksCard(s));
  if (!orders.length) {
    out.push(sectionCard({ tone: 'success' }, h('p', { class: 'ord-empty' }, 'אין כרגע מוצרים שדווחו'),
      h('p', {}, 'מוצרים שהעובדים מסמנים כ"לקראת סיום" או "נגמר" יופיעו כאן, מחולקים לפי ספק.')));
  } else {
    // One supplier's order at a time; the first with new reports opens first.
    if (ord.page == null) ord.page = Math.max(0, orders.findIndex((o) => o.lines.some((l) => fresh.has(l.report.id))));
    ord.page = Math.min(Math.max(ord.page, 0), orders.length - 1);
    const page = ord.page;
    const go = (i) => { ord.page = i; render(); };
    out.push(orderSwitcher(orders, page, fresh, go));
    const node = orderCard(orders[page], s, fresh);
    // Swiped through, as the phone's pages (right to left: the next comes from the left).
    let x0 = null;
    node.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    node.addEventListener('touchend', (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0;
      x0 = null;
      const next = dx > 0 ? page + 1 : page - 1;
      if (Math.abs(dx) >= 60 && next >= 0 && next < orders.length) go(next);
    });
    out.push(node);
  }
  // Only what was ordered from the supplier on screen (owner, 2026-12-23).
  out.push(recentOrdersCard(s, orders[ord.page] ?? null));
  return out;
}

/** The supplier at the top: arrows to the one before and after, its name (a menu of all), "2 of 5 · 7 items", a dot each. */
function orderSwitcher(orders, page, fresh, go) {
  const o = orders[page];
  const title = (x) => x.supplier?.title ?? ORD_NO_SUPPLIER;
  const hasNew = (x) => x.lines.some((l) => fresh.has(l.report.id));
  const menu = () => ordDialog(null, h('div', { class: 'ord-menu' }, orders.map((x, i) => dlgButtonRow(x, i))), [dlgButton('סגור')], 'period-menu');
  const dlgButtonRow = (x, i) => h('button', { class: 'menu-item' + (i === page ? ' on' : ''), type: 'button', onclick: (e) => { e.currentTarget.closest('dialog').close(); go(i); } },
    h('span', { class: 'grow' + (i === page ? ' strong' : '') }, title(x)), hasNew(x) ? h('span', { class: 'ord-new-dot' }) : null, h('span', { class: 'muted' }, String(x.lines.length)));
  return h('div', { class: 'ord-switcher' },
    h('div', { class: 'ord-switch-row' },
      h('button', { class: 'icon-button', type: 'button', 'aria-label': 'הספק הקודם', disabled: page === 0 || null, onclick: () => go(page - 1) }, '›'),
      h('button', { class: 'ord-switch-title', type: 'button', disabled: orders.length < 2 || null, onclick: menu },
        h('span', { class: 'ord-switch-name' }, h('b', {}, title(o)), orders.length > 1 ? h('span', { class: 'chev' }, '▾') : null),
        h('span', { class: 'muted' }, `ספק ${page + 1} מתוך ${orders.length} · ${o.lines.length} פריטים`)),
      h('button', { class: 'icon-button', type: 'button', 'aria-label': 'הספק הבא', disabled: page === orders.length - 1 || null, onclick: () => go(page + 1) }, '‹')),
    orders.length > 1 ? h('div', { class: 'ord-pdots' }, orders.map((x, i) => h('button', {
      class: 'ord-pdot' + (i === page ? ' on' : hasNew(x) ? ' new' : ''), type: 'button', 'aria-label': title(x), title: title(x), onclick: () => go(i),
    }))) : null);
}

/** One supplier's order: its lines (detailed or short), its contact, and one send button above them (owner, 2026-12-23). */
function orderCard(order, s, fresh) {
  const compact = localGet(ORD_COMPACT) === '1';
  const ticked = (id) => !ord.skipped.has(id);
  const newHere = order.lines.filter((l) => fresh.has(l.report.id)).length;
  const count = order.lines.filter((l) => ticked(l.report.id)).length;
  const sup = order.supplier;
  const contact = sup ? ordContacts()[sup.id] : null;
  const trailing = h('span', { class: 'ord-trailing' },
    newHere ? pill(`${newHere} חדשים`, 'info') : null,
    // Short / detailed list: a switch with its name, kept in this browser.
    h('button', { class: 'chip' + (compact ? ' on' : ''), type: 'button', 'aria-pressed': compact ? 'true' : 'false', title: 'תצוגה מקוצרת',
      onclick: (e) => { e.stopPropagation(); localSet(ORD_COMPACT, compact ? '0' : '1'); render(); } }, oicon('list', 16), 'מקוצר'),
    // The supplier's WhatsApp number, set without sending; the contact's name beside it.
    sup ? h('button', { class: 'ord-contact' + (S.whatsappNumber(sup.phone) ? ' on' : ''), type: 'button', title: 'הגדרות הספק: וואטסאפ, שם ומק״ט', 'aria-label': 'הגדרות הספק: וואטסאפ, שם ומק״ט',
      onclick: (e) => { e.stopPropagation(); phoneDialog(sup, false); } }, oicon('person', 20), contact ? h('span', { class: 'ord-contact-name' }, contact) : null) : null);
  const lines = compact
    ? h('div', { class: 'ord-compact' }, order.lines.map((l) => h('button', { class: 'ord-crow', type: 'button', onclick: () => lineDialog(l) },
      linePhoto(l),
      h('span', { class: 'grow' + (fresh.has(l.report.id) ? ' strong' : '') + (ticked(l.report.id) ? '' : ' off') }, l.title, l.report.noStock ? h('small', { class: 'ord-out' }, NO_STOCK) : null),
      h('span', { class: 'ord-cq' + (l.report.qty == null ? ' faint' : '') }, [l.quantity != null ? `× ${S.quantity(l.quantity)}` : '?', sentUnits(l)].filter(Boolean).join(' · ')))))
    : order.lines.map((l) => orderLine(l, order, s, fresh));
  const send = h('button', { class: 'button primary ord-send', type: 'button', disabled: !count || null, onclick: () => {
    const chosen = { ...order, lines: order.lines.filter((l) => ticked(l.report.id)) };
    if (!chosen.lines.length) return;
    if (sup && !S.whatsappNumber(sup.phone)) phoneDialog(sup, true, chosen); else ordSend(chosen);
  } }, oicon('send', 18, 'mirror'), count === order.lines.length ? 'שלח בוואטסאפ' : `שלח ${count} מתוך ${order.lines.length}`);
  return sectionCard({ title: sup?.title ?? ORD_NO_SUPPLIER, trailing }, send, lines);
}

/** The photo an employee took of a product not in the list; a click opens it large. */
const linePhoto = (l) => (!l.product && l.report.photo ? picThumb([l.report.photo]) : null);

/** A line of the order: tick, picture, name, low or out, who and when, its note; − quantity +. */
function orderLine(l, order, s, fresh) {
  const r = l.report, p = l.product, isNew = fresh.has(r.id), on = !ord.skipped.has(r.id);
  const meta = [r.left != null ? `נשאר ${S.quantity(r.left)}` : null, r.by || null, whenText(r.at) || null, r.code ? `‎▮ ${r.code}` : null].filter(Boolean).join(' · ');
  const stop = (e) => e.stopPropagation();
  return h('div', { class: 'ord-line' + (isNew ? ' new' : ''), role: 'button', tabindex: 0, onclick: () => lineDialog(l) },
    h('input', { type: 'checkbox', class: 'ord-check', checked: on || null, 'aria-label': l.title, onclick: stop,
      onchange: (e) => { if (e.target.checked) ord.skipped.delete(r.id); else ord.skipped.add(r.id); render(); } }),
    p?.image ? h('img', { class: 'thumb ord-thumb', src: p.image, alt: '', loading: 'lazy' }) : linePhoto(l),
    h('div', { class: 'ord-line-main' },
      h('div', { class: 'ord-line-head' }, h('span', { class: 'ord-line-title' }, l.title),
        colorTagView(p ? S.productColorTag(p) : S.colorTag(r.text)),
        h('span', { class: 'grow' }), otherSupplierMenu(r, order.supplier?.id ?? null, s)),
      h('div', { class: 'ord-line-pills' }, isNew ? pill('חדש', 'primary') : null, levelPill(r.level), r.noStock ? pill(NO_STOCK, 'warning') : null, meta ? h('span', { class: 'muted ord-meta' }, meta) : null),
      r.note ? h('div', { class: 'muted ord-note' }, r.note) : null,
      p ? supplierSwitch(p, r, order.supplier?.id ?? null, s)
        : h('button', { class: 'text ord-switch', type: 'button', onclick: (e) => { e.stopPropagation(); lineDialog(l); } }, askOf(r, s) ? `הוצע: ${S.shown(askOf(r, s).product)} · לאישור` : 'שייך למוצר')),
    qtyStepper(l));
}

/** − quantity +; a quantity not set yet (the last purchase's) shows faint; − at 1 asks to take it off. */
function qtyStepper(l) {
  const r = l.report, q = l.quantity;
  const set = (v) => {
    r.qty = v; // shown at once; sent in the background
    render();
    ordCall('qty', { id: r.id, qty: v }).catch((e) => { ord.error = e.message; render(); });
  };
  return h('div', { class: 'ord-stepper', onclick: (e) => e.stopPropagation() },
    h('button', { class: 'ord-step', type: 'button', 'aria-label': 'פחות', onclick: () => {
      if ((q ?? 1) <= 1) ordDialog('למחוק את המוצר מההזמנה?', null, [dlgButton('ביטול'), dlgButton('מחק', () => ordChange('cancel', { id: r.id }), 'text danger')]);
      else set(Math.max(1, (q ?? 1) - 1));
    } }, '−'),
    h('span', { class: 'ord-qty' + (r.qty == null ? ' faint' : '') }, q != null ? S.quantity(q) : '—'),
    h('button', { class: 'ord-step', type: 'button', 'aria-label': 'עוד', onclick: () => set((q ?? 0) + 1) }, '+'),
    sentUnits(l) ? h('span', { class: 'ord-sent' }, sentUnits(l)) : null);
}

/** What the supplier is asked for, when it counts the units of a pack and the order counts packs; null: the same. */
const sentUnits = (l) => (l.box > 1 && l.sentQuantity != null ? `${S.quantity(l.sentQuantity)} יח׳ לספק` : null);

/** A quiet ⋮ beside a line's name: the line to any other supplier, or back to its own. */
function otherSupplierMenu(r, current, s) {
  const pick = () => ordDialog('שלח לספק אחר', h('div', { class: 'ord-menu' },
    s.suppliers.filter((x) => x.id !== current).sort((a, b) => a.title.localeCompare(b.title, 'he')).map((x) =>
      h('button', { class: 'menu-item', type: 'button', onclick: (e) => { e.currentTarget.closest('dialog').close(); ordChange('route', { id: r.id, to: x.id }); } }, x.title))),
  [dlgButton('ביטול')], 'period-menu');
  return menuButton(h('button', { class: 'icon-button ord-more', type: 'button', title: 'שלח לספק אחר', 'aria-label': 'שלח לספק אחר' }, oicon('more', 18)),
    () => [['שלח לספק אחר', pick], ...(r.to ? [['החזר לספק הרגיל', () => ordChange('route', { id: r.id, to: null })]] : [])]);
}

/** For a product sold by several suppliers: which one this order goes to; picked from a menu. */
function supplierSwitch(p, r, current, s) {
  const sources = s.sources(p);
  if (sources.length < 2) return null;
  const auto = s.orderSupplier(p);
  return menuButton(h('button', { class: 'text ord-switch', type: 'button' }, `ספק אחר (${sources.length}) ▾`),
    () => sources.filter((src) => s.supplier(src.sid)).map((src) => [
      (src.sid === current ? '✓ ' : '') + s.supplier(src.sid).title + (src.product?.last ? ` · נקנה ${src.product.last}` : '') + (src.product ? '' : ' · רק שם הספק'),
      () => { if (src.sid !== current) ordChange('route', { id: r.id, to: src.sid === auto ? null : src.sid }); },
    ]));
}

// --- a barcode's product: the employees suggest it, the owner approves (owner, 2026-12-28) ---
/** The product suggested for this line's barcode, with who suggested it; null for none. */
const askOf = (r, s) => s.codeAsks.find((a) => a.report?.id === r.id) ?? null;
const approveAsk = (a) => ordChange('link', { pid: a.product.id, code: a.code, keep: a.keep });
const rejectAsk = (a) => ordChange('codeAskOff', { code: a.code });

/** One suggestion: the product, its barcode and who suggested it; approve or turn down. */
function askView(a, done) {
  const act = (f) => (e) => { e.stopPropagation(); done?.(e); f(a); };
  return h('div', { class: 'ord-ask' },
    a.product.image ? h('img', { class: 'thumb', src: a.product.image, alt: '' }) : null,
    h('div', { class: 'grow' }, h('div', { class: 'strong' }, S.shown(a.product)),
      h('div', { class: 'muted small' }, 'ברקוד ', ltr(a.code), a.by ? ` · הציע ${a.by}` : ''),
      a.from ? h('div', { class: 'small ord-ask-from' }, `הברקוד יוסר מ"${S.shown(a.from)}"`) : null),
    h('div', { class: 'ord-ask-acts' }, h('button', { class: 'button primary', type: 'button', onclick: act(approveAsk) }, 'אשר'),
      h('button', { class: 'text danger', type: 'button', onclick: act(rejectAsk) }, 'דחה')));
}

/** All the barcodes waiting for approval; one reported as missing also opens its line. */
function codeAsksCard(s) {
  const few = ord.allAsks ? s.codeAsks : s.codeAsks.slice(0, 4);
  return sectionCard({ title: `ברקודים לאישור (${s.codeAsks.length})`, tone: 'info' },
    h('p', { class: 'muted small' }, 'העובדים הציעו לאיזה מוצר כל ברקוד שייך. הוא יישמר רק אחרי שתאשר.'),
    few.map((a) => h('div', { class: 'ord-ask-row' }, a.report?.photo ? picThumb([a.report.photo]) : null, askView(a))),
    s.codeAsks.length > few.length ? h('button', { class: 'text', type: 'button', onclick: () => { ord.allAsks = true; render(); } }, `הצג את כל ${s.codeAsks.length}`) : null);
}

/** Which product a line of none is: what was suggested, another of the list, or a new one. */
function identifyBox(l, s) {
  const r = l.report, a = askOf(r, s);
  const shut = (e) => e.currentTarget.closest('dialog').close();
  return h('div', { class: 'ord-identify' },
    a ? [h('div', { class: 'field-label' }, 'המוצר שהוצע'), askView(a, shut)] : null,
    h('div', { class: 'ord-identify-acts' },
      h('button', { class: 'button outlined', type: 'button', onclick: (e) => { shut(e); pickProduct(l, s); } }, a ? 'שייך למוצר אחר' : 'שייך למוצר קיים'),
      h('button', { class: 'button outlined', type: 'button', onclick: (e) => { shut(e); newProduct(l, s); } }, 'הוסף כמוצר חדש')));
}

/** What is known of a line of no product: its photo and barcode. */
const lineFacts = (r) => [r.photo ? photoStrip([r.photo]) : null, r.code ? h('p', { class: 'muted small' }, 'ברקוד ', ltr(r.code)) : null];

/** The list's products by a search; the one picked gets the line's barcode, and the line becomes its. */
function pickProduct(l, s) {
  const r = l.report;
  const list = h('div', { class: 'ord-menu ord-pick' });
  const draw = (q) => {
    const found = q.length < 2 ? [] : S.oneEach(s.products.filter((p) => !p.hidden && S.matches(p, q, s.supplier(p.sid)?.title ?? ''))).sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).slice(0, 40);
    list.replaceChildren(...(found.length ? found.map((p) => h('button', { class: 'menu-item', type: 'button', onclick: (e) => { e.currentTarget.closest('dialog').close(); ordChange('identify', { id: r.id, pid: p.id }); } },
      p.image ? h('img', { class: 'thumb', src: p.image, alt: '', loading: 'lazy' }) : null,
      h('span', { class: 'grow' }, h('div', {}, S.shown(p)), h('div', { class: 'muted small' }, s.supplier(p.sid)?.title ?? ''))))
      : [h('p', { class: 'muted small' }, q.length < 2 ? 'כתוב לפחות שתי אותיות.' : 'לא נמצא מוצר כזה.')]));
  };
  const input = h('input', { type: 'search', class: 'search', placeholder: 'חיפוש לפי שם או ספק', oninput: (e) => draw(e.target.value.trim()) });
  draw('');
  ordDialog('לאיזה מוצר לשייך?', h('div', { class: 'mn-form' }, lineFacts(r), input, list,
    h('p', { class: 'muted small' }, r.code ? 'הברקוד יישמר על המוצר שתבחר, והשורה תעבור אליו.' : 'השורה תעבור למוצר שתבחר.')), [dlgButton('ביטול')]);
  input.focus();
}

/** A line of no product becomes a new one of the list, with its barcode and photo. */
function newProduct(l, s) {
  const r = l.report, NEW = '+';
  const opt = (v, t, on) => h('option', { value: v, selected: on || null }, t);
  const name = h('input', { class: 'search', value: r.text.startsWith('מוצר לא מזוהה') ? '' : r.text, maxlength: 80 });
  const known = r.to ?? r.sid ?? '';
  const sup = h('select', { class: 'search' }, opt('', 'בחר ספק'), [...s.suppliers].sort((a, b) => a.title.localeCompare(b.title, 'he')).map((x) => opt(x.id, x.title, x.id === known)), opt(NEW, 'ספק חדש…'));
  const supName = h('input', { class: 'search', placeholder: 'שם הספק החדש', maxlength: 60, hidden: true });
  const cat = h('select', { class: 'search' }, opt('', 'בחר קטגוריה'), s.categories.map((c) => opt(c.name, c.name)));
  const sub = h('select', { class: 'search' });
  const subRow = h('label', { class: 'form-row', hidden: true }, h('span', { class: 'muted' }, 'תת-קטגוריה'), sub);
  const price = h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', placeholder: 'לא חובה' });
  const save = dlgButton('הוסף מוצר', async () => {
    const body = { report: r.id, name: name.value.trim(), sid: sup.value, cat: cat.value, sub: sub.value, price: priceTyped(price.value) };
    if (sup.value === NEW) {
      try { body.sid = (await ordCall('supplier', { title: supName.value.trim() })).id; } catch (e) { ord.error = e.message; render(); return; }
    }
    ordChange('create', body);
  }, 'button primary');
  const sync = () => { save.disabled = !name.value.trim() || !sup.value || !cat.value || (sup.value === NEW && !supName.value.trim()) || Number.isNaN(priceTyped(price.value)); };
  sup.addEventListener('change', () => { supName.hidden = sup.value !== NEW; if (!supName.hidden) supName.focus(); });
  cat.addEventListener('change', () => {
    const subs = s.categories.find((c) => c.name === cat.value)?.subs ?? [];
    sub.replaceChildren(opt('', 'בלי'), ...subs.map((x) => opt(x, x)));
    subRow.hidden = !subs.length;
  });
  const row = (label, ...field) => h('label', { class: 'form-row' }, h('span', { class: 'muted' }, label), field);
  const form = h('div', { class: 'mn-form', oninput: sync, onchange: sync }, lineFacts(r), row('שם המוצר', name), row('ספק', sup), supName, row('קטגוריה', cat), subRow, row('מחיר לצרכן', price));
  sync();
  ordDialog('מוצר חדש', form, [dlgButton('ביטול'), save]);
  if (!name.value) name.focus();
}

/** A line: low or out, how many are left, its note, or out of the order. */
function lineDialog(l) {
  const r = l.report, p = l.product;
  let level = r.level, typed = r.left != null ? S.quantity(r.left) : '';
  const left = h('input', { class: 'search', inputmode: 'decimal', dir: 'ltr', oninput: (e) => { e.target.value = e.target.value.replace(/[^\d.]/g, ''); typed = e.target.value; } });
  const note = h('textarea', { class: 'search', rows: 3 });
  note.value = r.note;
  const segs = h('div', { class: 'segmented ord-levels' });
  const draw = () => {
    left.value = level === 'out' ? '0' : typed;
    left.disabled = level === 'out';
    segs.replaceChildren(...[['low', 'לקראת סיום'], ['out', 'נגמר']].map(([lv, label]) =>
      h('button', { class: 'seg' + (level === lv ? ' on' : ''), type: 'button', onclick: () => { level = lv; draw(); } }, label)));
  };
  draw();
  ordDialog(l.title, h('div', { class: 'mn-form' },
    p ? h('p', { class: 'muted small' }, `בחשבונית: ${p.name}`) : null,
    p ? null : [lineFacts(r), identifyBox(l, ord.state)],
    segs,
    h('label', { class: 'form-row' }, h('span', { class: 'muted' }, 'נשארו על המדף'), left),
    h('label', { class: 'form-row' }, h('span', { class: 'muted' }, 'הערה'), note),
    h('button', { class: 'text', type: 'button', onclick: (e) => { e.currentTarget.closest('dialog').close(); ordChange('noStock', { id: r.id, on: !r.noStock }); } }, r.noStock ? `הסר סיווג "${NO_STOCK}"` : `סווג: ${NO_STOCK}`),
    h('button', { class: 'text ord-remove', type: 'button', onclick: (e) => { e.currentTarget.closest('dialog').close(); ordChange('cancel', { id: r.id }); } }, oicon('delete'), 'הסר מההזמנה')),
  [dlgButton('ביטול'), dlgButton('שמור', () => {
    const v = level === 'out' ? 0 : typed.trim() === '' || !Number.isFinite(+typed) ? null : +typed;
    if (v !== r.left || note.value.trim() !== r.note || level !== r.level) ordChange('note', { id: r.id, left: v, note: note.value, level });
  })]);
}

/** The supplier's WhatsApp number (and its contact's name); [order] is sent after, when given. */
function phoneDialog(sup, sends, order = null) {
  let phone = sup.phone, contact = ordContacts()[sup.id] ?? null, picked = null;
  const named = () => (contact && phone === (picked ?? sup.phone) ? contact : null);
  const supporting = h('div', { class: 'muted small' });
  const input = h('input', { class: 'search', type: 'tel', dir: 'ltr', placeholder: '05X-XXXXXXX', value: phone, oninput: (e) => { phone = e.target.value; sync(); } });
  const save = dlgButton(sends ? 'שמור ושלח' : 'שמור', () => {
    // A number typed by hand (not the contact's) keeps no contact name.
    ordSetContact(sup.id, named());
    ordChange('edit', { sid: sup.id, phone: phone.trim() });
    if (sends) ordSend({ ...order, supplier: { ...sup, phone } });
  });
  const sync = () => { supporting.textContent = named() ?? ''; save.disabled = !S.whatsappNumber(phone); };
  // A number from the phone's contacts, where the browser can pick one (Chrome on Android).
  const pick = navigator.contacts?.select ? h('button', { class: 'button outlined ord-wide', type: 'button', onclick: async () => {
    try {
      const [c] = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (c?.tel?.[0]) { phone = c.tel[0]; picked = phone; input.value = phone; }
      if (c?.name?.[0]) contact = c.name[0];
      sync();
    } catch { /* not picked */ }
  } }, oicon('person'), 'בחר מאנשי הקשר') : null;
  sync();
  // Its orders with its catalog numbers (owner, 2026-12-23), as on the phone's supplier card; kept at once.
  const codes = sends ? null : h('label', { class: 'emp-check' }, h('input', { type: 'checkbox', checked: sup.sendsCodes || null,
    onchange: (e) => ordChange('edit', { sid: sup.id, withCodes: e.target.checked }) }), 'לצרף מק״ט להזמנה (בטקסט ובתמונה)');
  // Which name of a product it is sent (owner, 2027-01-01): the owner's short one, unless switched; kept at once.
  const nameChoice = (on, title, hint) => h('label', { class: 'emp-check' }, h('input', { type: 'radio', name: 'ord-names', checked: !!sup.invoiceNames === on || null,
    onchange: () => ordChange('edit', { sid: sup.id, invoiceNames: on }) }), h('span', {}, title, h('small', { class: 'muted ord-names-hint' }, hint)));
  const names = sends ? null : h('fieldset', { class: 'ord-names' }, h('legend', {}, 'השם שנשלח לספק בהזמנה'),
    nameChoice(false, 'השם הקצר', 'כמו שהוא מופיע אצלך ואצל העובדים.'),
    nameChoice(true, 'השם המקורי מהחשבונית', 'כמו שהספק כותב אותו. מוצר שאין לו שם בחשבוניות של הספק נשלח בשם הקצר.'));
  ordDialog(sends ? `וואטסאפ של ${sup.title}` : `הגדרות הספק · ${sup.title}`, h('div', { class: 'mn-form' },
    h('p', {}, "עם מספר, ההזמנה תיפתח ישר בצ'אט של הספק. בלי מספר, תבחר את איש הקשר בעצמך."), pick, input, supporting, names, codes),
  [dlgButton(sends ? 'שלח בלי מספר' : 'סגור', sends ? () => ordSend(order) : null), save]);
}

/**
 * The order to send (owner, 2026-12-21): as words or as a table picture (the choice kept), seen
 * first, with "העתק" for either; "שלח בוואטסאפ" opens the supplier's chat (when it has a number),
 * then asks whether it was sent.
 */
function ordSend(order) {
  const withCodes = !!order.supplier?.sendsCodes;
  const words = S.orderMessage(order.lines, withCodes);
  const number = order.supplier ? S.whatsappNumber(order.supplier.phone) : null;
  let asPicture = localGet(ORD_AS_PICTURE) === '1', canvas = null;
  const preview = h('div', { class: 'ord-send-preview' });
  const msg = h('p', { class: 'muted small' });
  const sw = h('div');
  const show = () => {
    msg.textContent = '';
    sw.replaceChildren(modes(['טקסט', 'תמונה'], asPicture ? 1 : 0, (i) => { asPicture = i === 1; localSet(ORD_AS_PICTURE, asPicture ? '1' : '0'); show(); }));
    if (asPicture) {
      canvas ??= drawOrder(order.supplier?.title, order.lines, withCodes);
      preview.replaceChildren(h('img', { src: canvas.toDataURL('image/png'), alt: 'טבלת ההזמנה' }));
    } else preview.replaceChildren(h('div', { class: 'ord-send-text', dir: 'rtl' }, words));
  };
  show();
  const blob = () => new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  const copyPicture = () => navigator.clipboard.write([new ClipboardItem({ 'image/png': blob() })]);
  const copy = h('button', { class: 'button outlined', type: 'button', onclick: async () => {
    try {
      if (asPicture) { await copyPicture(); msg.textContent = 'התמונה הועתקה.'; } else { await navigator.clipboard.writeText(words); msg.textContent = 'הטקסט הועתק.'; }
    } catch (err) { msg.textContent = 'ההעתקה נכשלה: ' + (err.message ?? err); }
  } }, oicon('content_copy'), 'העתק');
  const asked = () => ordDialog('ההזמנה נשלחה?', h('p', {}, `אם שלחת את ההזמנה ל${order.supplier?.title ?? ''}, המוצרים יעברו ל"הוזמנו לאחרונה".`),
    [dlgButton('עדיין לא'), dlgButton('כן, נשלחה', () => ordChange('ordered', { ids: order.lines.map((l) => l.report.id) }))]);
  const send = h('button', { class: 'primary', type: 'button', onclick: async (e) => {
    const dlg = e.currentTarget.closest('dialog');
    if (!asPicture) {
      if (number) window.open(`https://wa.me/${number}?text=${encodeURIComponent(words)}`, '_blank', 'noopener');
      else ordShare(words);
      dlg.close(); asked(); return;
    }
    // On a phone, the share sheet takes the picture with a few words.
    const file = new File([await blob()], 'order.png', { type: 'image/png' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], text: S.orderPictureText }); dlg.close(); asked(); } catch (err) { if (err.name !== 'AbortError') msg.textContent = 'השיתוף נכשל: ' + (err.message ?? err); }
      return;
    }
    // On a computer: the picture on the clipboard, and the chat open, to paste it in.
    try { await copyPicture(); } catch { /* the chat still opens */ }
    window.open(`https://wa.me/${number ?? ''}?text=${encodeURIComponent(S.orderPictureText)}`, '_blank', 'noopener');
    dlg.close();
    ordDialog('הדבק את הטבלה', h('p', {}, 'הטבלה הועתקה: הדבק אותה בצ׳אט (Ctrl+V) ושלח.'), [dlgButton('הבנתי', asked)]);
  } }, oicon('send'), 'שלח בוואטסאפ');
  ordDialog(`הזמנה ל${order.supplier?.title ?? 'ספק'}`, h('div', { class: 'mn-form ord-send' }, sw, preview, msg,
    h('p', { class: 'muted small' }, number ? 'יישלח לצ׳אט של הספק.' : 'אין מספר לספק: בוואטסאפ תבחר למי לשלוח.')),
  [dlgButton('ביטול'), copy, send], 'ord-send-dialog');
}

/** Ordered lately (closed by default), each back to the order with a tap. */
function recentOrdersCard(s, order) {
  const recent = S.recentOrders(s, order);
  if (!recent.length) return null;
  return sectionCard({ title: `הוזמנו לאחרונה (${recent.length})`, trailing: h('span', { class: 'chev' }, ord.recentOpen ? '▴' : '▾'),
    onclick: () => { ord.recentOpen = !ord.recentOpen; render(); } },
  ord.recentOpen ? recent.map((l) => h('div', { class: 'row' },
    h('div', { class: 'row-main grow' }, h('div', { class: 'row-title cc-ellipsis' }, l.title),
      h('div', { class: 'muted' }, [s.supplier(s.reportSupplier(l.report))?.title, l.quantity != null ? `× ${S.quantity(l.quantity)}` : null, whenText(l.report.orderedAt)].filter(Boolean).join(' · '))),
    h('button', { class: 'text', type: 'button', onclick: () => ordChange('reopen', { id: l.report.id }) }, 'החזר להזמנה'))) : null);
}

// --- goods receipt (receiving.js): of each order, what was ordered, what the invoice says and what came ---
const dayText = (iso) => (iso ? `${+iso.slice(8, 10)}.${+iso.slice(5, 7)}` : '');
const RCV_SETTLED = { cancelled: 'ויתרת', again: 'הוזמן שוב', arrived: 'סומן שהגיע', nostock: 'לא במלאי אצל הספק' };
const NO_STOCK = 'לא במלאי אצל הספק';
/** What a product's three numbers say, in words (receiving.js verdictOf). */
const VERDICT = {
  waiting: () => null, ok: () => 'תקין', asOrdered: () => 'כמו ההזמנה',
  charged: (n) => (n === '1' ? 'חויבת על אחד שלא הגיע' : `חויבת על ${n} שלא הגיעו`),
  moreThanBill: (n) => (n === '1' ? 'הגיע אחד יותר מבחשבונית' : `הגיעו ${n} יותר מבחשבונית`),
  notOnBill: () => 'הגיע, ולא מופיע בחשבונית', neither: () => 'הגיע, אבל לא הוזמן ולא חויב',
  extraBoth: () => 'הגיע וחויב, אבל לא הוזמן', extraCame: () => 'הגיע, אבל לא הוזמן', extraBill: () => 'בחשבונית, אבל לא הוזמן',
  notSent: () => 'הספק לא שלח', sentLess: (n) => `הספק שלח ${n} פחות`, sentMore: (n) => `הספק שלח ${n} יותר`,
  notOnInvoice: () => 'הוזמן ולא מופיע בחשבונית', billLess: (n) => `בחשבונית ${n} פחות`, billMore: (n) => `בחשבונית ${n} יותר`,
  notCame: () => 'לא הגיע', missing: (n) => (n === '1' ? 'חסר אחד' : `חסרים ${n}`), cameMore: (n) => (n === '1' ? 'הגיע אחד יותר' : `הגיעו ${n} יותר`),
};
/** The same against a delivery note, whose invoice didn't come yet (owner, 2026-12-28): nothing was charged. */
const NOTE_VERDICT = {
  charged: (n) => (n === '1' ? 'אחד מהתעודה לא הגיע' : `${n} מהתעודה לא הגיעו`),
  moreThanBill: (n) => (n === '1' ? 'הגיע אחד יותר מבתעודה' : `הגיעו ${n} יותר מבתעודה`),
  notOnBill: () => 'הגיע, ולא מופיע בתעודה', neither: () => 'הגיע, אבל לא הוזמן ולא מופיע בתעודה',
  extraBoth: () => 'הגיע ומופיע בתעודה, אבל לא הוזמן', extraBill: () => 'בתעודה, אבל לא הוזמן',
  notOnInvoice: () => 'הוזמן ולא מופיע בתעודה', billLess: (n) => `בתעודה ${n} פחות`, billMore: (n) => `בתעודה ${n} יותר`,
};
// What the label says already is not said again.
const verdictText = (v, note) => (['ok', 'missing', 'cameMore'].includes(v.kind) ? null : ((note && NOTE_VERDICT[v.kind]) || VERDICT[v.kind])(v.n == null ? null : S.quantity(v.n)));
function receivingTab(s) {
  if (!state.data) return [sectionCard({ tone: 'info' }, h('p', {}, 'החשבוניות עוד לא נטענו.'))];
  const r = receiving(s, state.data.catalog(), state.data.mergeTargets(), Date.now(), ord.receipts ?? [], ord.moves ?? {});
  sendMovedBills(r);
  const live = r.deliveries.filter((d) => d.state !== 'done'), done = r.deliveries.filter((d) => d.state === 'done').slice(0, 30);
  const d = r.deliveries.find((x) => x.id === ord.delivery) ?? live[0] ?? done[0];
  const byHandButton = () => h('button', { class: 'text', type: 'button', onclick: () => openByHand(s, r) }, '+ לפתוח קבלת סחורה ידנית');
  if (!d) return [sectionCard({}, h('p', { class: 'muted' }, 'כשתישלח הזמנה לספק, או כשתתקבל ממנו חשבונית, היא תופיע כאן: מה הזמנת, מה בחשבונית ומה הגיע.'), byHandButton()), comparedCard(s)];
  const open = (x) => { ord.delivery = x.id; render(); if (window.innerWidth < 900) window.scrollTo(0, 0); };
  const item = (x) => h('button', { type: 'button', class: 'rcv-item' + (x === d ? ' on' : ''), 'aria-current': x === d ? 'true' : null, onclick: () => open(x) },
    h('span', { class: 'grow' }, h('b', {}, x.supplier ?? ORD_NO_SUPPLIER), h('span', {}, deliverySub(x)), billPill(x)), deliveryDots(x));
  return [h('div', { class: 'rcv' },
    deliveryView(d, r),
    h('aside', {}, h('h2', {}, 'משלוחים'), live.length ? live.map(item) : h('p', { class: 'muted' }, 'אין משלוחים פתוחים.'),
      byHandButton(),
      noStockList(r, open),
      done.length ? h('details', { open: ord.rcvDone || d.state === 'done' || null, ontoggle: (e) => { ord.rcvDone = e.target.open; } }, h('summary', {}, `הסתיימו (${done.length})`), done.map(item)) : null,
      comparedCard(s)))];
}

/** What the suppliers were out of, in all the deliveries (owner, 2027-01-01): each leads to its delivery, where it can be ordered again. */
function noStockList(r, open) {
  const list = r.deliveries.flatMap((d) => d.rows.filter((x) => x.settled === 'nostock').map((x) => ({ d, x })));
  return list.length ? h('details', { open: ord.rcvOut || null, ontoggle: (e) => { ord.rcvOut = e.target.open; } }, h('summary', {}, `${NO_STOCK} (${list.length})`),
    list.map(({ d, x }) => h('button', { type: 'button', class: 'rcv-item', onclick: () => open(d) },
      h('span', { class: 'grow' }, h('b', {}, x.title), h('span', {}, `${d.supplier ?? ORD_NO_SUPPLIER}, הוזמן ${dayText(d.day)}`))))) : null;
}

const isBilled = (d) => d.invoices.length > 0;
/** Counted by a delivery note only: the invoice didn't come yet. */
const isNoted = (d) => !!d.invoices.at(-1)?.note;
/** What opened it: an order that was sent, the invoice alone, or the owner (2027-01-01). */
const openedBy = (d) => (d.byBill ? `${isNoted(d) ? 'תעודת משלוח' : 'חשבונית'} מ-${dayText(d.day)}` : d.byHand ? `נפתח ידנית ${dayText(d.day)}` : `הוזמן ${dayText(d.day)}`);
/** A delivery in one line. */
function deliverySub(d) {
  const n = d.rows.filter((x) => x.problem).length;
  if (d.state === 'problem') return `${n === 1 ? 'מוצר אחד לא תואם' : `${n} מוצרים לא תואמים`}, ${openedBy(d)}`;
  if (d.closed) return `${openedBy(d)}, טופל`;
  if (d.came) return `${openedBy(d)}, הגיע`;
  if (d.byBill) return `${openedBy(d)}, בדרך`;
  return `${openedBy(d)}${!d.compares ? ', בדרך' : isNoted(d) ? ', תעודת המשלוח התקבלה' : !isBilled(d) && d.unread ? ', המוצרים בחשבונית לא נקראו' : ''}`;
}
/** Whether its invoice came, as a label: green or red (owner, 2026-12-29). A delivery note is not an invoice. */
function billPill(d) {
  if (!d.compares || d.closed || d.byHand) return null;
  const came = (isBilled(d) && !isNoted(d)) || !!d.unread;
  return h('span', { class: `pill ${came ? 'success' : 'danger'} rcv-bill` }, came ? 'החשבונית התקבלה' : 'החשבונית עוד לא התקבלה');
}
/** Its stages, as small dots: ordered, on the invoice, came; red where something doesn't match. */
function deliveryDots(d) {
  const bad = (f) => d.state === 'problem' && d.rows.some((r) => r.problem && f(r));
  const dot = (on, red) => h('i', { class: red ? 'bad' : on ? 'on' : null });
  return h('span', { class: 'rcv-dots', 'aria-hidden': 'true' }, dot(!d.fills || d.rows.some((r) => r.line)),
    d.compares ? dot(isBilled(d), isBilled(d) && bad((r) => !r.unknown && (r.ordered ?? 0) !== r.billed)) : null,
    dot(!!d.came, !!d.came && bad((r) => r.arrived != null && r.arrived !== (r.billed ?? r.ordered ?? 0))));
}

function deliveryView(d, r) {
  const n = d.rows.filter((x) => x.problem).length;
  const say = n ? (d.came ? `${n} מתוך ${d.rows.length} מוצרים לא תואמים` : `${n === 1 ? 'הבדל אחד' : `${n} הבדלים`}, עוד לפני שהסחורה הגיעה`)
    : d.came ? (d.compares && !isBilled(d) ? 'סומן מה הגיע. כשתיכנס חשבונית, היא תושווה לבד.' : isNoted(d) ? 'הכול תואם לתעודת המשלוח. כשתיכנס החשבונית, היא תושווה לבד.' : 'הכול תואם') : d.byHand && !d.rows.length ? 'כאן רושמים מה הוזמן. העובדים רושמים מה הגיע.' : d.byBill && !d.rows.some((x) => x.line) ? `סופרים לפי ה${isNoted(d) ? 'תעודה' : 'חשבונית'}. מה שהזמנת ריק עד שתמלא אותו.` : isNoted(d) ? 'תעודת המשלוח כמו ההזמנה, מחכים לסחורה' : isBilled(d) ? 'החשבונית כמו ההזמנה, מחכים לסחורה' : 'מחכים לסחורה';
  const missing = missingRows(d), units = Math.round(missing.reduce((t, x) => t + againNow(d, x), 0) * 100) / 100, unsaved = Object.keys(cameEdits(d)).length > 0;
  const filled = Object.keys(wasEdits(d)).length > 0, empty = d.fills && !d.closed ? d.rows.filter((x) => x.billed && wasNow(d, x) == null) : [];
  const movable = [...d.invoices, d.unread].filter((x) => x?.documentId != null);
  return h('article', { class: 'rcv-main' },
    h('header', {}, h('div', {}, h('h2', {}, d.supplier ?? ORD_NO_SUPPLIER), h('p', {}, say), billPill(d)),
      movable.length ? h('div', { class: 'rcv-move' }, movable.map((x) => h('button', { class: 'text', type: 'button', onclick: () => moveInvoice(d, x, r) },
        d.byBill ? 'שייכת להזמנה ששלחת? לחבר' : movable.length > 1 ? `${x.note ? 'תעודה' : 'חשבונית'} ${x.number ?? dayText(x.date)} לא נכונה? העבר` : `${x.note ? 'תעודת משלוח' : 'חשבונית'} לא נכונה? העבר להזמנה אחרת`))) : null),
    d.unread ? h('p', { class: 'rcv-note' }, h('a', { href: `#/doc/${d.unread.documentId}` }, `חשבונית ${d.unread.number ?? ''} מ-${dayText(d.unread.date)}`), ' נקלטה, אבל המוצרים שלה לא נקראו.') : null,
    d.photo?.failed && !isBilled(d) ? h('p', { class: 'rcv-note' }, `${d.photo.by} העלה חשבונית שלא נקראה. היא תיקלט בטלפון שלך כרגיל.`) : null,
    deliveryTable(d),
    d.pages.length ? h('div', { class: 'rcv-pages' }, h('h3', {}, 'צילום הדף של הספק'), d.pages.map((f) => pageThumb(d, f))) : null,
    d.fills && !d.closed ? h('div', { class: 'rcv-main-acts' },
      filled ? h('button', { class: 'primary', type: 'button', onclick: () => saveWas(d) }, 'שמור מה הזמנתי') : null,
      empty.length ? h('button', { class: 'text', type: 'button', onclick: () => { for (const x of empty) wasEdits(d)[x.key] = x.billed; render(); } }, `הזמנתי בדיוק מה שב${isNoted(d) ? 'תעודה' : 'חשבונית'}`) : null,
      filled ? h('button', { class: 'text', type: 'button', onclick: () => { delete ord.wasEdits[d.id]; render(); } }, 'בטל שינויים') : null,
      h('button', { class: 'text', type: 'button', onclick: () => addWas(d) }, '+ הזמנתי עוד מוצר')) : null,
    h('div', { class: 'rcv-main-acts' },
      canCount(d) && d.rows.length && !filled && (!d.came || unsaved) ? h('button', { class: 'primary', type: 'button', onclick: () => saveCame(d) }, 'שמור מה הגיע') : null,
      unsaved ? h('button', { class: 'text', type: 'button', onclick: () => { delete ord.cameEdits[d.id]; render(); } }, 'בטל שינויים') : null,
      missing.length > 1 && !unsaved && !d.closed ? h('button', { class: d.came ? 'primary rcv-again' : 'text rcv-again', type: 'button', onclick: () => orderAgain(d, missing) }, `להזמין שוב את כל מה שחסר (${S.quantity(units)})`) : null),
    h('div', { class: 'rcv-foot' },
      d.state === 'problem' ? h('button', { class: 'text', type: 'button', onclick: () => ordChange('deliveryClose', { id: d.id, done: true }) }, 'טיפלתי בהבדלים') : null,
      d.fills && !d.came && !d.closed ? h('button', { class: 'text', type: 'button', onclick: () => ordChange('deliveryClose', { id: d.id, done: true }) }, d.byHand ? 'לסגור בלי ספירה' : 'לא צריך לספור, הבאתי בעצמי') : null,
      d.closed ? h('button', { class: 'text', type: 'button', onclick: () => ordChange('deliveryClose', { id: d.id, done: false }) }, 'פתח שוב') : null));
}

/** Opens a row's product: its page among the suppliers, or what the shared list has of it. Null when neither knows it. */
function productOpener(pid) {
  if (!pid) return null;
  const s = ord.state, ids = [pid, s.product(pid)?.id];
  for (const sup of state.data?.catalog() ?? []) for (const p of [...sup.products, ...(sup.pending ?? [])]) {
    if ([p.key, ...(p.formerKeys ?? [])].some((k) => ids.includes(`${sup.groupId}:${k.slice(0, 100)}`))) return () => { location.hash = `#/product/${sup.groupId}/${encodeURIComponent(p.key)}`; };
  }
  const p = s.product(pid);
  return p ? () => { location.hash = `#/item/${encodeURIComponent(p.id)}`; } : null;
}

/** The numbers changed in a delivery's "came" column and not saved yet: {row's key: how many}. */
const cameEdits = (d) => ((ord.cameEdits ??= {})[d.id] ??= {});
/** A picture of the supplier's page, tapped to be seen whole: private, so read from the server, once. */
function pageThumb(d, f) {
  const src = ((ord.pageFiles ??= new Map()).get(f.path) ?? ord.pageFiles.set(f.path, ordCall('pageFile', { id: d.id, path: f.path }).then((x) => URL.createObjectURL(new Blob([Uint8Array.from(atob(x.data), (c) => c.charCodeAt(0))], { type: x.type })))).get(f.path));
  const link = h('a', { target: '_blank', rel: 'noopener', 'aria-label': 'צילום הדף בגודל מלא' }, f.type === 'application/pdf' ? 'קובץ PDF' : 'טוען…');
  src.then((url) => { link.href = url; if (f.type !== 'application/pdf') link.replaceChildren(h('img', { src: url, alt: '' })); }, () => { ord.pageFiles.delete(f.path); link.textContent = 'לא נטען'; });
  return h('figure', {}, link, h('figcaption', { class: 'muted' }, `${f.by}, ${dayText(dayOf(f.at))}`));
}
/** The numbers typed in what was ordered and not saved yet, of a delivery that no order opened (owner, 2027-01-01). */
const wasEdits = (d) => ((ord.wasEdits ??= {})[d.id] ??= {});
const wasNow = (d, x) => (x.key in wasEdits(d) ? wasEdits(d)[x.key] : x.line ? x.ordered : null);
/** They are saved; what was typed of what came stays, by the rows' new keys. */
async function saveWas(d, items = Object.entries(wasEdits(d)).map(([key, qty]) => ({ key, title: d.rows.find((x) => x.key === key)?.title, qty }))) {
  try {
    await tellBill(d);
    const { keys = {} } = await ordCall('wasOrdered', { id: d.id, items });
    const e = cameEdits(d);
    for (const [was, now] of Object.entries(keys)) if (was in e) { e[now] = e[was]; delete e[was]; }
    for (const i of items) delete wasEdits(d)[i.key];
  } catch (e) { ordDialog('לא נשמר', h('p', {}, e.message || String(e)), [dlgButton('הבנתי')]); return; }
  await ordLoading;
  await ordLoad(false);
}
/** A delivery opened by its invoice that the server was not told of yet: told before it is changed. */
async function tellBill(d) {
  if (!d.byBill || (ord.receipts ?? []).some((x) => x.id === d.id && x.bill)) return;
  const bills = billsToSend({ deliveries: [d], known: new Set() }, []);
  if (bills.length) await ordCall('bills', { bills });
}
/** A product that was ordered and is not in the rows: found in the list, or by the name typed. */
function addWas(d) {
  const s = ord.state, list = h('div', { class: 'rcv-pick' });
  const qty = h('input', { type: 'number', inputmode: 'decimal', min: '0', value: '1', 'aria-label': 'כמה הזמנתי' });
  const add = (o) => dlgButton(h('span', {}, o.label), () => { const n = +qty.value; if (n > 0) saveWas(d, [{ pid: o.pid, title: o.title, qty: n }]); }, 'rcv-item');
  const draw = (q) => {
    const text = q.trim(), found = text.length < 2 ? [] : s.products.filter((p) => !p.ignored && S.matches(p, text, s.supplier(p.sid)?.title ?? '')).sort((a, b) => (b.sid === d.sid) - (a.sid === d.sid)).slice(0, 6);
    list.replaceChildren(...found.map((p) => add({ pid: p.id, title: S.shown(p), label: S.shown(p) })), ...(text.length < 2 ? [] : [add({ pid: null, title: text.slice(0, 120), label: `לא ברשימה: ${text}` })]));
  };
  ordDialog('מה עוד הזמנתי?', h('div', { class: 'rcv-add' }, h('label', {}, 'כמות', qty), h('label', {}, 'מוצר', h('input', { type: 'search', placeholder: 'שם המוצר', autocomplete: 'off', oninput: (e) => draw(e.target.value) })), list), [dlgButton('ביטול')]);
}
/** Opened by hand (owner, 2027-01-01), also of a supplier that is switched off: an order that was sent to it, or an empty one. */
function openByHand(s, r) {
  const open = (body) => async () => {
    try { ord.delivery = (await ordCall('deliveryOpen', body)).id; } catch (e) { ordDialog('לא נפתח', h('p', {}, e.message || String(e)), [dlgButton('הבנתי')]); return; }
    await ordLoading;
    await ordLoad(false);
  };
  const row = (title, sub, run) => dlgButton(h('span', {}, h('b', {}, title), sub ? h('span', { class: 'muted' }, sub) : null), run, 'rcv-item');
  const all = [...s.suppliers].sort((a, b) => a.compares - b.compares || a.title.localeCompare(b.title, 'he'));
  ordDialog('לפתוח קבלת סחורה', h('div', { class: 'rcv-pick' },
    r.off.length ? [h('p', {}, 'הזמנות ששלחת לספקים כבויים:'), r.off.map((x) => row(s.supplier(x.sid)?.title ?? '', `הוזמן ${dayText(x.day)}: ${x.titles.slice(0, 3).join(', ')}`, open({ id: x.id })))] : null,
    h('p', {}, 'בלי הזמנה באפליקציה. רושמים ידנית את המוצרים והכמויות:'), all.map((x) => row(x.title, x.compares ? null : 'ספק כבוי', open({ sid: x.id })))), [dlgButton('ביטול')]);
}
/** What the column holds now, the changes with it. */
const gotNow = (d, x) => { const e = cameEdits(d); return x.key in e ? e[x.key] : gotOf(x, d.came); };
/** Older than that, the server doesn't take a count any more. */
const canCount = (d) => !d.closed && d.day >= dayOf(Date.now() - 45 * 864e5);
/** How many more to order of a row: what is missing and not in the open order yet, unless the owner changed it (2026-12-29). */
const againEdits = () => (ord.againEdits ??= {});
const againNow = (d, x) => (x.key in againEdits() ? againEdits()[x.key] : leftOf(x, gotNow(d, x)));
/** To order again: missing, not dealt with, and not all of it in the open order already. */
const missingRows = (d) => d.rows.filter((x) => !x.settled && leftOf(x, gotNow(d, x)) > 0 && againNow(d, x) > 0);

/** One at a time, and not right after: the rows move up when one is dealt with, so a second tap would fall on the next one's button. */
async function settling(run) {
  if (ord.settling) return;
  ord.settling = true;
  try { await run(); await ordLoading; await ordLoad(false); } finally { setTimeout(() => { ord.settling = false; }, 700); }
}

/** What is missing of [rows] is given up. */
async function giveUpRows(rows) {
  let told = null;
  await settling(async () => {
    try { for (const x of rows) { if (x.dropped) await ordCall('settle', { id: x.key, how: null }); await ordCall('settle', { id: x.key, how: 'cancelled' }); } } catch (e) { told = e.message || String(e); }
  });
  if (told) ordDialog('לא נשמר', h('p', {}, told), [dlgButton('הבנתי')]);
}

/** The supplier is out of these, or not any more. */
async function markNoStock(rows, on) {
  let told = null;
  await settling(async () => { try { for (const x of rows) await ordCall('noStock', { id: x.key, on }); } catch (e) { told = e.message || String(e); } });
  if (told) ordDialog('לא נשמר', h('p', {}, told), [dlgButton('הבנתי')]);
}

/**
 * Ordered again, how many more of each: added to what the open order has. One whose quantity there was changed
 * meanwhile is left as it is, to be looked at again; pressed twice, it is added once. Like the app's orderAgain.
 */
async function orderAgain(d, rows) {
  const list = rows.map((x) => ({ x, more: againNow(d, x) })).filter((r) => r.more > 0);
  let told = null;
  await settling(async () => {
    for (const { x } of list) delete againEdits()[x.key];
    try {
      const now = list.some(({ x }) => x.next) ? new Map((await ordCall('init')).reports.filter((r) => !r.closed).map((r) => [r.id, r])) : null;
      for (const { x, more } of list) {
        if (x.next && (!now.has(x.next.id) || (now.get(x.next.id).qty ?? null) !== x.next.qty)) { told = 'הכמות בהזמנה השתנתה בינתיים, ולכן לא הוספתי לה. המספרים כאן כבר מעודכנים.'; continue; }
        const total = Math.round(((x.next?.quantity ?? 0) + more) * 100) / 100;
        if (x.next) await ordCall('qty', { id: x.next.id, qty: total });
        if (x.dropped) await ordCall('settle', { id: x.key, how: null });
        if (!x.settled || x.settled === 'nostock') await ordCall('settle', { id: x.key, how: 'again', qty: total });
      }
    } catch (e) { told = e.message || String(e); }
  });
  if (told) ordDialog('לא נוסף להזמנה', h('p', {}, told), [dlgButton('הבנתי')]);
}

/** What came is saved: asked first when nothing was changed, as a save without counting says all of it came (owner, 2026-12-26). */
function saveCame(d) {
  const all = d.rows.map((x) => ({ x, qty: gotNow(d, x) })), due = all.filter((r) => r.qty !== 0), blind = due.filter((r) => r.qty == null).length;
  const save = async () => {
    // Not saved: the numbers stay as they were typed, and it is said.
    try { await tellBill(d); await ordCall('arrived', { id: d.id, items: all.map(({ x, qty }) => ({ key: x.key, qty })),
      others: all.filter(({ x, qty }) => !x.line && qty).map(({ x, qty }) => ({ title: x.title, pid: x.key.startsWith('u:') ? x.key.slice(2) : null, qty })) }); } catch (e) { ordDialog('לא נשמר', h('p', {}, e.message || String(e)), [dlgButton('הבנתי')]); return; }
    delete ord.cameEdits[d.id];
    await ordLoading;
    await ordLoad(false);
  };
  if (d.came) { save(); return; }
  const units = Math.round(due.reduce((t, r) => t + (r.qty ?? 0), 0) * 100) / 100;
  ordDialog('לשמור מה הגיע?', h('p', {}, `${units === 1 ? 'יחידה אחת' : `${S.quantity(units)} יחידות`}, ${due.length === 1 ? 'מוצר אחד' : `${due.length} מוצרים`}.`,
    blind ? (blind === 1 ? ' למוצר אחד אין כמות.' : ` ל-${blind} מוצרים אין כמות.`) : '', ' לשמור רק אחרי שספרו.'),
  [dlgButton('ביטול'), dlgButton('שמור מה הגיע', save, 'primary')]);
}

/** A delivery as a table (owner, 2026-12-28): what was ordered, on the invoice or added by an employee, a product a row; the number that is off is colored. */
/** [past]: of a supplier's history, only to read: what nobody marked is not guessed, and nothing is ordered from it. */
function deliveryTable(d, past = false) {
  const now = (x) => (past ? (d.came ? x.arrived : null) : gotNow(d, x));
  const fill = !past && d.fills && !d.closed;
  const billed = isBilled(d), edit = !past && canCount(d), cols = billed ? 4 : 3;
  const opened = (ord.rcvOpen ??= {}), toggle = (k, was) => () => { opened[k] = !was; render(); };
  const q = (v) => (v == null ? '?' : S.quantity(v)), sum = (list) => Math.round(list.reduce((t, v) => t + (v ?? 0), 0) * 100) / 100;
  const total = (rows) => (past && !d.came ? '–' : S.quantity(sum(rows.map(now))));
  const less = (a, b) => a != null && b != null && a < b;
  const cell = (v, cls) => h('td', { class: `q ${cls ?? ''}` }, h('b', {}, v));
  const tone = (x) => {
    const got = now(x), due = billed && !x.unsure ? x.billed : x.ordered ?? (x.line ? null : 0);
    if (past ? x.settled === 'arrived' : x.settled && !(x.key in cameEdits(d))) return { bill: '', got: '' };
    // What was ordered is not known: what came stands only against the invoice.
    if (x.unknown) { const on = billed && !x.unsure ? x.billed : null; return { bill: '', got: less(got, on) ? 'short' : less(on, got) ? 'over' : '' }; }
    return { bill: x.unsure ? '' : less(x.billed, x.ordered) ? 'short' : less(x.line ? x.ordered : 0, x.billed) ? 'over' : '',
      got: less(got, x.ordered) || less(got, due) ? 'short' : less(due, got) || (!x.line && got) ? 'over' : '' };
  };
  const stepper = (x) => {
    const got = now(x), set = (v) => { cameEdits(d)[x.key] = v; }, by = (n) => () => { set(Math.max(0, Math.round(((now(x) ?? 0) + n) * 100) / 100)); render(); };
    const read = (e) => { const v = e.target.value.trim(); set(v === '' ? null : Math.max(0, +v || 0)); };
    return h('div', { class: 'rcv-step' }, h('button', { type: 'button', 'aria-label': `פחות ${x.title}`, onclick: by(-1) }, '−'),
      h('input', { type: 'number', inputmode: 'decimal', min: '0', 'aria-label': `כמה הגיעו: ${x.title}`, value: got ?? '', placeholder: '?', onfocus: (e) => e.target.select(), oninput: read, onchange: () => render() }),
      h('button', { type: 'button', 'aria-label': `עוד ${x.title}`, onclick: by(1) }, '+'));
  };
  // What was ordered, of a delivery that no order opened: empty until the owner fills it in (2027-01-01).
  const wasCell = (x) => h('td', { class: 'q was' }, h('input', { type: 'number', inputmode: 'decimal', min: '0', 'aria-label': `כמה הזמנתי: ${x.title}`, value: wasNow(d, x) ?? '', onfocus: (e) => e.target.select(),
    oninput: (e) => { const v = e.target.value.trim(); wasEdits(d)[x.key] = v === '' ? null : Math.max(0, +v || 0); }, onchange: () => render() }));
  const image = (x) => { const src = ord.state.product(x.pid)?.image; return src ? h('img', { class: 'thumb', src, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }); };
  // Out at the supplier is said by the label under the row; a closed delivery has none.
  const noteOf = (x) => [x.settled && (x.settled !== 'nostock' || d.closed || past) ? RCV_SETTLED[x.settled] : x.wasOut ? `כשהוזמן: ${NO_STOCK}` : null,
    x.line || (x.unknown && (x.billed || d.byHand)) ? null : x.billed ? (isNoted(d) ? 'רק בתעודה' : 'רק בחשבונית') : 'נוסף בספירה', x.handwritten ? 'נכתב ידנית' : null, x.unnamed && x.billed != null ? `הסוג לא כתוב ב${isNoted(d) ? 'תעודה' : 'חשבונית'}` : null].filter(Boolean).join(' · ');
  // Something to say or do about it: missing, or ordered again and still in the open order.
  const isDue = (x) => !past && (x.out || (!x.settled || x.follow) && shortOf(x, now(x)) > 0);
  const againStep = (x) => {
    const n = againNow(d, x), set = (v) => { againEdits()[x.key] = v; }, by = (k) => () => { set(Math.max(0, Math.round(((againNow(d, x) ?? 0) + k) * 100) / 100)); render(); };
    return h('div', { class: 'rcv-step' }, h('button', { type: 'button', 'aria-label': `פחות להזמין שוב: ${x.title}`, onclick: by(-1) }, '−'),
      h('input', { type: 'number', inputmode: 'decimal', min: '0', 'aria-label': `כמה להזמין שוב: ${x.title}`, value: n ?? '', placeholder: '?', onfocus: (e) => e.target.select(),
        oninput: (e) => { const v = e.target.value.trim(); set(v === '' ? null : Math.max(0, +v || 0)); }, onchange: () => render() }),
      h('button', { type: 'button', 'aria-label': `עוד להזמין שוב: ${x.title}`, onclick: by(1) }, '+'));
  };
  const acts = (rows, all = false) => {
    const due = rows.filter(isDue), left = due.filter((x) => leftOf(x, now(x)) > 0), one = due.length === 1 ? left[0] : null, n = sum(left.map((x) => againNow(d, x))), drop = due.filter((x) => !x.settled), mark = due.filter((x) => !x.out), named = (t) => (due.length > 1 ? null : `${t}: ${due[0].title}`);
    return [left.length ? h('button', { class: 'primary rcv-again', type: 'button', disabled: !(n > 0) || null, 'aria-label': one ? `להזמין ${one.next ? 'עוד' : 'שוב'} ${S.quantity(n)}: ${one.title}` : null, onclick: () => orderAgain(d, left) },
      one ? (one.next ? 'להזמין עוד' : 'להזמין שוב') : all ? `להזמין שוב את כולם (${S.quantity(n)})` : `להזמין שוב ${S.quantity(n)}`) : null,
    one ? againStep(one) : null,
    mark.length ? h('button', { class: 'text', type: 'button', 'aria-label': named(NO_STOCK), onclick: () => markNoStock(mark, true) }, NO_STOCK)
      : due.length ? h('button', { class: 'text', type: 'button', 'aria-label': named('הסר סיווג'), onclick: () => markNoStock(due, false) }, 'הסר סיווג') : null,
    drop.length ? h('button', { class: 'text', type: 'button', 'aria-label': drop.length > 1 ? null : `לוותר: ${drop[0].title}`, onclick: () => giveUpRows(drop) }, 'לוותר') : null];
  };
  /** How many the open order has now: changed there, it changes here. */
  const inNext = (rows) => {
    const next = rows.filter(isDue).map((x) => x.next).filter(Boolean);
    const due = rows.filter(isDue), out = due.filter((x) => x.out).length;
    return next.length || out ? h('div', { class: 'rcv-next' }, out ? pill(out === due.length ? NO_STOCK : `${NO_STOCK}: ${out} מתוך ${due.length} סוגים`, 'warning') : null, !next.length ? null : pill(next.every((n) => n.quantity == null) ? 'בהזמנה הבאה, בלי כמות' : `בהזמנה הבאה: ${S.quantity(sum(next.map((n) => n.quantity)))}`, 'success')) : null;
  };
  const more = (open, rows, says, page, pick) => h('tr', { class: open ? 'more on' : 'more' }, h('td', { colspan: cols }, says ? h('p', {}, says) : null, inNext(rows),
    h('div', { class: 'acts' }, acts(rows, open), pick ? h('button', { class: 'text', type: 'button', onclick: pick }, 'לבחור סוגים') : null, page ? h('button', { class: 'text', type: 'button', onclick: page }, 'לדף המוצר') : null)));
  const row = (x, sub) => {
    const key = `${d.id}|${x.key}`, open = !!opened[key], t = tone(x), note = noteOf(x), page = productOpener(x.pid), says = (!past && x.key in cameEdits(d)) || (x.unknown && x.verdict.good) ? null : verdictText(x.verdict, isNoted(d));
    // What is missing is dealt with in plain sight, each product by itself (owner, 2026-12-28); a tap tells the rest.
    const due = isDue(x), plain = due && !d.closed, has = says || page || (due && !plain);
    const name = [h('span', { class: 'name' }, sub ? x.title.slice(sub.length).replace(/^[\s·(]+|\)$/g, '') : x.title), note ? h('small', {}, note) : null];
    return [h('tr', { class: [open ? 'open' : '', sub ? 'sub' : ''].join(' ') },
      h('th', { scope: 'row' }, h('div', {}, sub ? null : image(x), has ? h('button', { type: 'button', 'aria-expanded': String(open), onclick: toggle(key, open) }, name) : h('div', {}, name))),
      fill && !x.settled ? wasCell(x) : cell(x.line ? q(x.ordered) : x.unknown ? '' : '–', x.line ? '' : 'none'), billed ? cell(!x.line && !x.billed && !x.unsure ? '–' : x.unsure ? '?' : q(x.billed ?? 0), t.bill) : null,
      h('td', { class: `in ${t.got}` }, edit && !x.settled ? stepper(x) : h('b', {}, now(x) == null ? '–' : q(now(x))))),
    plain || (open && has) ? more(open, [x], open ? says : null, open ? page : null) : null];
  };
  const body = modelsOf(d.rows).flatMap((g) => {
    if (!g.model) return row(g.rows[0]);
    const key = `${d.id}|${g.model}`, open = opened[key] ?? (!g.same || fill), tones = g.rows.map(tone), pick = (k) => (['short', 'over'].find((t) => tones.some((x) => x[k] === t)) ?? '');
    return [h('tr', { class: open ? 'open' : null },
      h('th', { scope: 'row' }, h('div', {}, image(g.rows[0]), h('button', { type: 'button', 'aria-expanded': String(open), onclick: toggle(key, open) }, h('span', { class: 'name' }, g.model), h('small', {}, `${g.rows.length} סוגים ${open ? '▴' : '▾'}`)))),
      cell(g.rows.every((x) => x.unknown && wasNow(d, x) == null) ? '' : S.quantity(sum(g.rows.map((x) => (d.fills ? wasNow(d, x) : x.ordered))))), billed ? cell(S.quantity(sum(g.rows.map((x) => x.billed))), pick('bill')) : null,
      h('td', { class: `in ${pick('got')}` }, h('b', {}, total(g.rows)))),
    (open || !d.closed) && g.rows.some(isDue) ? more(open, g.rows, null, null, open ? null : toggle(key, open)) : null, ...(open ? g.rows.flatMap((x) => row(x, g.model)) : [])];
  });
  const inv = d.invoices.at(-1);
  const invText = inv && (inv.number || (inv.date ? dayText(inv.date) : inv.note ? '' : 'לחשבונית'));
  const head = (title, sub, cls) => h('th', { scope: 'col', class: cls }, title, h('small', {}, sub));
  return h('table', { class: 'rcv-table' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'מוצר'), head('הזמנתי', fill ? 'ממלאים כאן' : dayText(d.day), 'q'),
      billed ? head(inv.note ? 'תעודת משלוח' : 'חשבונית', inv.documentId > 0 ? h('a', { href: `#/doc/${inv.documentId}` }, invText, d.invoices.length > 1 ? ` +${d.invoices.length - 1}` : null) : inv.photo ? `צילום של ${d.photo.by}` : invText, 'q') : null,
      head('הגיע', d.came ? `${d.came.by}, ${dayText(dayOf(d.came.at))} ${new Date(d.came.at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}` : 'עוד לא סומן', 'in'))),
    h('tbody', {}, body),
    h('tfoot', {}, h('tr', {}, h('td', {}, 'סה"כ יחידות'), h('td', { class: 'q' }, d.rows.every((x) => x.unknown && wasNow(d, x) == null) ? '' : S.quantity(sum(d.rows.map((x) => (d.fills ? wasNow(d, x) : x.ordered))))), billed ? h('td', { class: 'q' }, S.quantity(sum(d.rows.map((x) => x.billed)))) : null,
      h('td', { class: 'in' }, total(d.rows)))));
}

/** The invoice was matched to the wrong order: the owner picks the right one, of the same supplier. */
function moveInvoice(d, inv, r) {
  const others = r.deliveries.filter((x) => x.sid === d.sid && x.id !== d.id);
  const move = (id) => async () => {
    ord.moved = new Set([...(ord.moved ?? []), d.id, id].filter(Boolean));
    if (id) ord.delivery = id;
    await ordChange('billMove', { invoice: inv.documentId, id });
  };
  ordDialog(`${inv.note ? 'תעודת משלוח' : 'חשבונית'} ${inv.number ?? ''} מ-${dayText(inv.date)}`,
    h('div', { class: 'rcv-pick' }, h('p', {}, others.length ? 'לאיזו הזמנה היא שייכת?' : 'אין הזמנה אחרת לספק הזה.'),
      others.map((x) => dlgButton(h('span', {}, h('b', {}, openedBy(x)), h('span', { class: 'muted' }, x.rows.filter((y) => y.line || y.unknown).slice(0, 3).map((y) => y.title).join(', '))), move(x.id), 'rcv-item')),
      // Ordered by phone, and put with an order it is not of.
      d.byBill || !inv.date ? null : dlgButton(h('span', {}, h('b', {}, 'לאף הזמנה'), h('span', { class: 'muted' }, 'לפתוח לה קבלת סחורה נפרדת')), move(ownDelivery(d.sid, inv)), 'rcv-item'),
      ord.moves?.[inv.documentId] ? dlgButton('לפי ההתאמה האוטומטית', move(null)) : null),
    [dlgButton('ביטול')]);
}
/** After a move the server is told at once what each of the two is counted by; all else is told by the phone, whose copy is the newest. */
function sendMovedBills(r) {
  if (!ord.moved || ord.loading) return;
  const ids = ord.moved;
  ord.moved = null;
  const bills = billsToSend(r, ord.receipts ?? []).filter((x) => ids.has(x.id));
  if (bills.length) ordCall('bills', { bills }).catch((e) => { ord.moved = ids; console.warn('bills', e); });
}

/** With which suppliers there is a goods receipt (owner, 2027-01-01): a switch for each; one that is off has none, for the employees too. */
function comparedCard(s) {
  const all = [...s.suppliers].sort((a, b) => a.title.localeCompare(b.title, 'he'));
  return sectionCard({}, h('details', { class: 'rcv-sups', open: ord.rcvSups || null, ontoggle: (e) => { ord.rcvSups = e.target.open; } },
    h('summary', {}, `ספקים עם קבלת סחורה (${all.filter((x) => x.compares).length} מתוך ${all.length})`),
    h('p', { class: 'muted small' }, 'בספק דלוק קבלת סחורה נפתחת לבד, מהזמנה ששלחת או מחשבונית שהתקבלה. בספק כבוי היא לא נפתחת, גם לא אצל העובדים, אלא אם פותחים אותה ידנית.'),
    all.map((sup) => h('label', { class: 'emp-check' }, h('input', { type: 'checkbox', role: 'switch', checked: sup.compares || null,
      onchange: (e) => ordChange('edit', { sid: sup.id, compare: e.target.checked }) }), sup.title))));
}

// --- the products ---
const ORD_OTHER = 'לא מסווג', ORD_HIDDEN = 'מוסתרים מהעובדים', ORD_ALL = 'הכל', ORD_NO_SUB = 'בלי תת-קטגוריה';

/** Like the employees' page: category → sub-category → family → model (series) → the products. */
function ordBrowse(s) {
  const groupOf = (p) => (p.hidden || p.byVariants ? ORD_HIDDEN : !p.cat ? ORD_OTHER : p.cat);
  const groups = new Map();
  for (const p of s.products) { const g = groupOf(p); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); }
  const order = [...s.categories.map((c) => c.name), ORD_OTHER, ORD_HIDDEN];
  const isCat = (c) => s.categories.some((x) => x.name === c);
  const cat = ord.cat != null && (groups.has(ord.cat) || isCat(ord.cat)) ? ord.cat : null;
  const go = (o) => { Object.assign(ord, o); render(); };
  if (cat == null) {
    // Every category, also a new empty one; a long press renames it.
    const keys = [...s.categories.map((c) => c.name), ...order.slice(s.categories.length).filter((k) => groups.has(k)), ...[...groups.keys()].filter((k) => !order.includes(k))];
    return [ordTiles(keys, (k) => groups.get(k)?.length ?? 0, {
      onLong: (c) => { if (isCat(c)) nameDialog(s, null, c); },
      onPick: (k) => go({ cat: k, sub: null, model: null, family: null }),
    })];
  }
  const inCat = groups.get(cat) ?? [];
  const subs = s.categories.find((c) => c.name === cat)?.subs ?? [];
  const subKeys = [...subs, ...[...new Set(inCat.map((p) => p.sub))].filter((x) => x && !subs.includes(x))];
  const sub = ord.sub;
  const list = !subKeys.length || sub === '*' ? inCat : sub != null ? inCat.filter((p) => p.sub === sub) : null;
  // The family's own series ("Nexlim" under Nexlim) reads "Nexlim Pod" beside Nexlim Go and Nexlim 2 Mini.
  const raw = list ? S.models(list) : [];
  const models = raw.map((m) => (!m.label.includes(' ') && raw.some((x) => x !== m && x.label.startsWith(m.label + ' ') && !x.label.startsWith(m.label + S.FAMILY)) ? { ...m, label: m.label + ' Pod' } : m));
  // A model's sizes and colors are one row, not a folder (owner, 2027-01-01).
  const sized = models.filter((m) => isSized(m.products));
  const series1 = models.filter((m) => !sized.includes(m));
  const model = ord.model != null ? models.find((m) => m.label === ord.model) ?? null : null;
  // Families: the maker's name the series start with ("Xlim Go", "Xlim Pro" → Xlim), or one named by hand before " / ".
  const familyOf = (label) => (label.includes(S.FAMILY) ? label.slice(0, label.indexOf(S.FAMILY)) : /[a-z]/i.test(label.split(' ')[0]) ? label.split(' ')[0] : label);
  const byFamily = new Map();
  for (const m of series1) { const f = familyOf(m.label); if (!byFamily.has(f)) byFamily.set(f, []); byFamily.get(f).push(m); }
  const families = new Map();
  for (const series of byFamily.values()) {
    let key;
    if (series.length === 1 || series.some((x) => x.label.includes(S.FAMILY))) key = familyOf(series[0].label);
    else {
      const words = series.map((x) => x.label.split(' '));
      let n = 1;
      while (words.every((w) => w.length > n && w[n].toLowerCase() === words[0][n].toLowerCase())) n++;
      key = words[0].slice(0, n).join(' ');
    }
    families.set(key, series);
  }
  const familyKeys = [...families.keys()].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
  const family = ord.family != null && families.has(ord.family) ? [ord.family, families.get(ord.family)] : null;
  const subLabel = (k) => (k === '*' ? ORD_ALL : k === '' ? ORD_NO_SUB : k);
  // Where we are, each step a way back.
  const crumb = (text, onclick, enabled) => h('button', { class: 'text', type: 'button', disabled: !enabled || null, onclick }, text);
  const sep = () => h('span', { class: 'chev' }, '›');
  const out = [h('div', { class: 'ord-crumbs' },
    crumb('כל הקטגוריות', () => go({ cat: null, sub: null, model: null, family: null }), true), sep(),
    crumb(cat, () => go({ sub: null, model: null, family: null }), sub != null || model != null),
    sub != null && subKeys.length ? [sep(), crumb(subLabel(sub), () => go({ model: null, family: null }), model != null || family != null)] : null,
    family ? [sep(), crumb(family[0], () => go({ model: null }), model != null)] : null,
    model ? [sep(), h('b', { class: 'ord-here' }, S.seriesLabel(model.label))] : null)];
  if (list == null) {
    out.push(ordTiles(subKeys, (k) => inCat.filter((p) => p.sub === k).length, {
      label: subLabel, onLong: (x) => { if (subs.includes(x)) nameDialog(s, cat, x); }, onPick: (k) => go({ sub: k, model: null, family: null }),
    }));
    // Products with no sub-category show right here, beside the sub-categories.
    const loose = inCat.filter((p) => !p.sub);
    if (loose.length) out.push(seriesProducts(loose));
  } else if (model) {
    out.push(seriesProducts(model.products));
  } else if (family) {
    // Products whose series is the family's own name sit loose under its folders.
    const folders = family[1].filter((m) => m.label !== family[0]);
    const own = family[1].filter((m) => m.label === family[0]).flatMap((m) => m.products);
    const of = (l) => folders.find((m) => m.label === l).products;
    out.push(ordTiles(folders.map((m) => m.label), (l) => S.oneEach(of(l)).length, { label: S.seriesLabel, image: (l) => S.folderImage(of(l)), onPick: (l) => go({ model: l }) }));
    if (own.length) out.push(seriesProducts(own));
  } else if (families.size >= 2 && [...families.values()].some((v) => v.length > 1)) {
    out.push(ordTiles(familyKeys, (f) => S.oneEach(families.get(f).flatMap((m) => m.products)).length, {
      // A family of one series opens its products at once.
      onPick: (f) => { const series = families.get(f); if (series.length > 1) go({ family: f }); else go({ model: series[0].label }); },
    }));
    if (sized.length) out.push(seriesProducts(sized.flatMap((m) => m.products)));
  } else if (series1.filter((m) => m.products.length > 1).length >= 2) {
    const multi = series1.filter((m) => m.products.length > 1);
    const of = (l) => multi.find((m) => m.label === l).products;
    out.push(ordTiles(multi.map((m) => m.label), (l) => of(l).length, { label: S.seriesLabel, image: (l) => S.folderImage(of(l)), onPick: (l) => go({ model: l }) }));
    const singles = models.filter((m) => m.products.length === 1 || sized.includes(m)).flatMap((m) => m.products);
    if (singles.length) out.push(seriesProducts(singles));
  } else {
    out.push(seriesProducts(list));
  }
  return out;
}

/** Choices as big buttons, two in a row, each its own pastel, with how many products it has. */
function ordTiles(keys, count, { label = (k) => k, image = () => '', onLong = null, onPick }) {
  return h('div', { class: 'tiles ord-tiles' }, keys.map((k) => {
    const l = label(k), img = image(k);
    const b = h('button', { class: 'ord-tile', type: 'button', style: pastelVars(l), onclick: () => onPick(k) },
      img ? h('img', { class: 'thumb ord-thumb', src: img, alt: '' }) : null,
      h('span', { class: 'ord-tile-text' }, h('b', {}, l), h('span', {}, `${count(k)} מוצרים`)));
    return onLong ? onLongPress(b, () => onLong(k)) : b;
  }));
}

/** Products by name, one per name shown, the sizes from small to big. */
function seriesProducts(products) {
  const list = S.oneEach(products).sort((a, b) => (S.sizeRank(S.shown(a)) - S.sizeRank(S.shown(b))) || (S.shown(a).toLowerCase() < S.shown(b).toLowerCase() ? -1 : S.shown(a).toLowerCase() > S.shown(b).toLowerCase() ? 1 : 0));
  return card(null, itemRows(itemsOf(list)));
}

/** A category's or sub-category's new name; an empty one can be removed. */
function nameDialog(s, cat, was) {
  const input = h('input', { class: 'search', value: was ?? '' });
  const canRemove = was != null && !s.products.some((p) => !p.hidden && (cat == null ? p.cat === was : p.cat === cat && p.sub === was));
  const save = dlgButton('שמור', () => {
    const name = input.value.trim();
    ordChange('arrange', { cat: cat ?? '', was: was ?? '', name });
    if (cat == null && was != null && ord.cat === was) ord.cat = name;
    if (cat != null && was != null && ord.sub === was) ord.sub = name;
  });
  const sync = () => { const v = input.value.trim(); save.disabled = !v || v === (was ?? ''); };
  input.addEventListener('input', sync);
  sync();
  ordDialog(cat == null ? 'שם הקטגוריה' : 'שם תת-הקטגוריה', h('div', { class: 'mn-form' }, input,
    canRemove ? dlgButton([oicon('delete'), 'מחק (ריקה)'], () => {
      ordChange('arrange', { cat: cat ?? '', was, remove: true });
      if (cat == null && ord.cat === was) ord.cat = null;
      if (cat != null && ord.sub === was) ord.sub = null;
    }, 'text ord-remove') : null),
  [dlgButton('ביטול'), save]);
}

// Scanning a barcode with the camera (the employees' page's scanner, html5-qrcode).
const ORD_SCANNER = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';
const ORD_SCANNER_SHA = 'sha384-c9d8RFSL+u3exBOJ4Yp3HUJXS4znl9f+z66d1y54ig+ea249SpqR+w1wyvXz/lk+';
let ordScannerLoaded = null;
function ordLoadScanner() {
  ordScannerLoaded ??= new Promise((ok, fail) => {
    const sc = h('script', { src: ORD_SCANNER, integrity: ORD_SCANNER_SHA, crossorigin: 'anonymous' });
    sc.onload = ok;
    sc.onerror = () => { ordScannerLoaded = null; fail(new Error('לא הצלחתי לטעון את הסורק')); };
    document.head.append(sc);
  });
  return ordScannerLoaded;
}
/** A known barcode opens its product; an unknown one waits for the product it is linked to. */
async function ordScan(s) {
  const overlay = h('div', { class: 'reader' }, h('div', { id: 'cam' }),
    h('div', { class: 'bar' }, h('span', {}, 'כוון את המצלמה לברקוד'), h('button', { type: 'button', onclick: () => stop() }, 'סגור')));
  document.body.append(overlay);
  let cam = null, done = false;
  async function stop(code) {
    if (done) return;
    done = true;
    try { await cam?.stop(); } catch { /* stopped */ }
    overlay.remove();
    if (!code) return;
    const c = code.replace(/\D/g, '') || code;
    const p = S.byCode(s, c);
    if (p) { ord.pendingCode = null; location.hash = pageOf(p); } else { ord.pendingCode = c; render(); }
  }
  try {
    await ordLoadScanner();
    const F = window.Html5QrcodeSupportedFormats;
    cam = new window.Html5Qrcode('cam', { formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF],
      experimentalFeatures: { useBarCodeDetectorIfSupported: true }, verbose: false });
    await cam.start({ facingMode: 'environment' }, { fps: 12, qrbox: (w, hh) => ({ width: Math.min(300, w * 0.85), height: Math.min(160, hh * 0.35) }) },
      (text) => { navigator.vibrate?.(60); stop(text); }, () => {});
  } catch (e) {
    await stop();
    alert(`הסריקה לא הצליחה: ${e?.message ?? e?.name ?? e}`);
  }
}

// --- the bimonthly report to the accountant (owner, 2026-12-21), as on the phone (AccountantUi.kt) --
// One send: the words, the link to the report's Drive folder (the accountant may view it), the Z
// summary's Excel the owner adds, and the latest pay picture only. The accountant's details, the
// words' template and what was sent are kept in Drive (חשבוניות/גיבוי/accountant.json), shared
// with the phone; the Z file stays in this browser.
const ACC_ROLE = 'accountant';
const ACC_PERIOD = '{חודשי דיווח}', ACC_Z = '{Z}', ACC_Z_WORDS = '\n• סיכום ה-Z (אקסל) נמצא בתיקיית הדרייב יחד עם החשבוניות';
// A line each, with bullets (owner, 2026-12-21); kept as "template2": the one-line "template" before it is left behind.
const ACC_FIRST = `היי ליאור, חודש דיווח ${ACC_PERIOD}:\n• מצורף סיכום שכר לאלמוג${ACC_Z}\n• קישור לתיקיית החשבוניות בדרייב:`;
const GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';
const ACC_VIA = { whatsapp: 'וואטסאפ', mail: 'מייל', copy: 'קישור הועתק', drive: 'שיתוף ב-Drive' };
const acc = { me: undefined, shared: undefined, fileId: null, error: null, access: {}, pays: {}, z: {}, zRead: {}, receipts: {}, words: {}, busy: false };

const accLabel = (folder) => { const p = parsePeriod(folder); return p ? `${p.label}/${p.year}` : folder; };
const accClean = (s) => String(s ?? '').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').trim();
/** The words for the report [label], from the template as last sent: the months filled in, the Z named only [withZ], and the proofs of payment of [proofs] (months). */
const accWords = (label, withZ, proofs = []) => withReceipt((acc.shared?.template2?.replace('הדיווח לחודשים', 'חודש דיווח') ?? ACC_FIRST).replaceAll(ACC_PERIOD, label).replaceAll(ACC_Z, withZ ? ACC_Z_WORDS : ''), proofs);

/** The shared details from Drive (once per visit; again after each change). */
async function accLoad() {
  if (acc.loading) return;
  acc.loading = true;
  try {
    const f = (await driveList(`appProperties has { key='role' and value='${ACC_ROLE}' } and trashed=false`, 'id'))[0];
    acc.fileId = f?.id ?? null;
    acc.shared = f ? await (await drive(`${DRIVE}/${f.id}?alt=media`)).json() : {};
    acc.error = null;
  } catch (e) { acc.error = e.message; acc.shared ??= {}; }
  acc.loading = false;
  if (accPath()) render();
}
const accPath = () => /^#\/accountant\//.test(location.hash);

/** Reads the file again, applies [change] to it and writes it back (the phone may have written meanwhile). */
async function accSave(change) {
  const f = (await driveList(`appProperties has { key='role' and value='${ACC_ROLE}' } and trashed=false`, 'id'))[0];
  const data = f ? await (await drive(`${DRIVE}/${f.id}?alt=media`)).json() : { ...(acc.shared ?? {}) };
  change(data);
  const body = new Blob([JSON.stringify(data)], { type: 'application/json' });
  let r;
  if (f) r = await fetch(`${UPLOAD_API}/${f.id}?uploadType=media&fields=id`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token }, body });
  else {
    const parent = await folder('גיבוי', await folder('חשבוניות', 'root'));
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({ name: 'accountant.json', parents: [parent], appProperties: { role: ACC_ROLE } })], { type: 'application/json' }));
    form.append('file', body);
    r = await fetch(`${UPLOAD_API}?uploadType=multipart&fields=id`, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token }, body: form });
  }
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  acc.fileId = (await r.json()).id;
  acc.shared = data;
}

/** Keeps the words as sent as the template (as on the phone): its months, and the Z's words when the Z went with it. The proofs' line is never kept: it is written anew for each report. */
function accTemplate(data, sentText, label, withZ) {
  const text = withoutReceipt(sentText);
  if (!withZ && text === accWords(label, false)) return;
  let t = text.replaceAll(label, ACC_PERIOD);
  if (withZ) t = t.replaceAll(ACC_Z_WORDS, ACC_Z);
  data.template2 = t;
}

function accRecord(data, folder, via, text) {
  data.sent ??= {};
  data.sent[folder] = [{ at: Date.now(), via, text }, ...(data.sent[folder] ?? [])].slice(0, 20);
}

const accFolderId = (folder) => state.data.periods().find((x) => x.folder_name === folder)?.drive_folder_id;
const accFolderUrl = (folder) => `https://drive.google.com/drive/folders/${accFolderId(folder)}`;
/**
 * The folder as the owner opens it: in the Google account signed in here (authuser), so Google
 * doesn't ask which account (owner, 2026-12-21). Not the link sent to the accountant.
 */
const accMine = (url) => url + (acc.me ? `?authuser=${encodeURIComponent(acc.me)}` : '');
const accOwnUrl = (folder) => accMine(accFolderUrl(folder));
function accLoadMe() {
  if (acc.me !== undefined || !state.token) return;
  acc.me = null;
  drive('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)').then((r) => r.json())
    .then((r) => { acc.me = r.user?.emailAddress ?? null; if (acc.me) render(); }, () => { acc.me = undefined; });
}

/** Lets the accountant view the folder; Drive's own email only when [notify] (or when Drive insists on it). */
async function accShare(folder, notify) {
  const email = accClean(acc.shared?.email);
  const send = (n) => fetch(`https://www.googleapis.com/drive/v3/files/${accFolderId(folder)}/permissions?sendNotificationEmail=${n}`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'user', emailAddress: email }) });
  let r = await send(notify);
  if (r.status === 400 && !notify) r = await send(true);
  if (r.status === 401) throw new Error(EXPIRED);
  if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 200)}`);
  acc.access[folder] = true;
}

async function accCheckAccess(folder) {
  const email = accClean(acc.shared?.email).toLowerCase();
  if (!email || folder in acc.access) return;
  acc.access[folder] = null;
  try {
    const r = await (await drive(`https://www.googleapis.com/drive/v3/files/${accFolderId(folder)}/permissions?fields=permissions(emailAddress,role)`)).json();
    acc.access[folder] = (r.permissions ?? []).some((p) => p.emailAddress?.toLowerCase() === email);
  } catch { acc.access[folder] = undefined; }
  if (accPath()) render();
}

/** The month of the report that is shown and sent ("2026-12"), in a list; none before the report begins. */
function accMonths(folder) {
  const p = parsePeriod(folder), months = [];
  for (let m = p?.start; p && m <= p.end; m++) months.push(`${p.year}-${String(m).padStart(2, '0')}`);
  return [lastMonth(months, M.todayIso().slice(0, 7))].filter(Boolean);
}

/**
 * The pay of the report's last month (accMonths; owner, 2027-01-01: not of the month before), as a picture.
 * The accountant gets it every month (owner, 2026-12-29), sent from this screen only, and with the report.
 */
async function accLoadPay(folder) {
  if (acc.pays[folder] !== undefined) return;
  acc.pays[folder] = null;
  const pays = acc.pays, thisMonth = M.todayIso().slice(0, 7);
  pays[folder] = await Promise.all(accMonths(folder).map(async (ym) => {
    try {
      // The hours as they are in Nayax now, also when the pay tab was not opened since; failing, as kept.
      const fresh = await cashCall('payFresh', { month: ym }).catch(() => null);
      const scr = fresh?.pay ?? await cashCall('payMonth', { month: ym });
      const cols = Object.values(scr.sent?.people ?? {}).map((c) => ({ ...c, ...Pay.payOf(c) }));
      if (!cols.length) return { ym, note: 'אין סיכום שכר' };
      const blob = await new Promise((r) => Pay.drawPayTable(accPayTitle(ym), cols).toBlob(r, 'image/png'));
      const ready = cols.every((c) => c.rate) && (scr.lines ?? []).every((l) => l.key);
      return { ym, blob, url: URL.createObjectURL(blob), ready, note: ready ? ym === thisMonth ? 'החודש עוד לא נגמר' : null : 'חסר עובד לשם או שכר שעתי, במסך השכר' };
    } catch (e) { console.warn('pay', ym, e); return { ym, note: 'לא נקרא, רענן את הדף' }; }
  }));
  if (accPath()) render();
}
const accPayTitle = (ym) => `שכר - חודש ${+ym.slice(5, 7)}`;
const accPayFile = (pay) => ({ name: `שכר ${monthName(pay.ym)}.png`, type: 'image/png', blob: pay.blob });
/** When a month's pay was sent by itself, kept beside the reports' (accountant.json sent), so the phone shows it too. */
const accPayKey = (ym) => `pay-${ym}`;

// The Z file of each report (role=accountant-z, folder=<report>), shared with the phone. It sits in the
// report's own Drive folder beside the invoices, so the accountant has it through the folder's link and
// it is not sent on WhatsApp (owner, 2026-12-21); one kept before in חשבוניות/גיבוי/רואה חשבון is moved there.
//
// It comes by itself (owner, 2026-12-29): the Z's of the report's months from the register's back office
// (cloud/stock/zs.js), written again when this screen is opened and there are new ones. Such a file
// carries the mark of what is in it (auto) and which Z's those are; one the owner added has no mark, and is left as it is.
const accZQuery = (folder) => `appProperties has { key='role' and value='accountant-z' } and appProperties has { key='folder' and value='${esc(folder)}' } and trashed=false`;
async function accLoadZ(folder) {
  if (folder in acc.z) return;
  acc.z[folder] = null;
  try {
    const f = (await driveList(accZQuery(folder), 'id,name,mimeType,parents,appProperties'))[0];
    if (f) {
      acc.z[folder] = { id: f.id, name: f.name, type: f.mimeType, auto: f.appProperties?.auto ?? null, zs: f.appProperties?.zs, until: f.appProperties?.until };
      const target = accFolderId(folder);
      if (target && !(f.parents ?? []).includes(target)) {
        await fetch(`${DRIVE}/${f.id}?addParents=${target}&removeParents=${(f.parents ?? []).join(',')}&fields=id`, {
          method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
      }
    }
    accReadZ(folder);
  } catch (e) { console.warn('z', e); acc.zRead[folder] = 'failed'; }
  if (accPath()) render();
}
/** The report's Z's brought from the register into its folder, unless the owner added a file. acc.zRead: 'reading', or why there is none. */
async function accReadZ(folder) {
  const p = parsePeriod(folder), had = acc.z[folder];
  if (!p || (had && !had.auto) || acc.zRead[folder] === 'reading') return;
  acc.zRead[folder] = 'reading';
  let how = null;
  try {
    const month = (m) => `${p.year}-${String(m).padStart(2, '0')}`;
    const r = await cashCall('zFile', { from: `${month(p.start)}-01`, to: `${month(p.end)}-${new Date(p.year, p.end, 0).getDate()}`, have: had?.auto });
    if (r.off || r.refused) how = r.off ? 'off' : 'refused';
    else if (!r.count) how = 'none';
    else {
      if (r.stale) how = 'stale';
      // Meanwhile the owner may have added a file of theirs, or removed this one.
      if (r.data && acc.z[folder] === had) {
        const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        const file = new File([Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))], `סיכום Z ${p.year} ${p.label}.xlsx`, { type });
        await accSetZ(folder, file, { auto: r.mark, zs: `${r.first}-${r.last}`, until: r.until });
      }
    }
  } catch (e) { console.warn('z', e); how = 'failed'; }
  acc.zRead[folder] = how;
  if (accPath()) render();
}
// The proof of each month's bank transfer to the accountant for his services (owner, 2027-01-01): a
// screenshot or a PDF the owner adds, kept in Drive (חשבוניות/גיבוי/רואה חשבון; role=accountant-receipt,
// month=YYYY-MM), shared with the phone. It goes by itself with that month's pay and with the report,
// named in the words; a month without one only says so, and sends without it.
const ACC_RECEIPT_ROLE = 'accountant-receipt';
const accReceiptQuery = (ym) => `appProperties has { key='role' and value='${ACC_RECEIPT_ROLE}' }${ym ? ` and appProperties has { key='month' and value='${ym}' }` : ''} and trashed=false`;
let pdfLoading = null;
/** The reader of PDFs, brought once, its content checked as the rest's. */
function loadPdf() {
  const local = async ([url, integrity]) => URL.createObjectURL(new Blob([await (await fetch(url, { integrity })).arrayBuffer()], { type: 'text/javascript' }));
  pdfLoading ??= (async () => {
    const [main, worker] = await Promise.all([local(PDF_JS), local(PDF_WORKER)]);
    const lib = await import(main);
    lib.GlobalWorkerOptions.workerSrc = worker;
    return lib;
  })().catch((e) => { pdfLoading = null; console.warn('pdf', e); throw new Error('לא הצלחתי לטעון את רכיב ה-PDF'); });
  return pdfLoading;
}
/** A PDF's pages as JPEG pictures. */
async function pdfPictures(blob) {
  const lib = await loadPdf();
  let doc;
  try { doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise; }
  catch (e) { throw new Error(e.name === 'PasswordException' ? 'ה-PDF נעול בסיסמה. אפשר להעלות צילום מסך שלו' : 'ה-PDF לא נפתח'); }
  try {
    if (doc.numPages > 5) throw new Error(`ב-PDF יש ${doc.numPages} עמודים. אפשר להעלות עד 5`);
    const out = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const pg = await doc.getPage(n), size = pg.getViewport({ scale: 1 }), viewport = pg.getViewport({ scale: 1800 / Math.max(size.width, size.height) });
      const c = document.createElement('canvas');
      c.width = Math.round(viewport.width); c.height = Math.round(viewport.height);
      await pg.render({ canvasContext: c.getContext('2d'), viewport, background: '#fff' }).promise;
      out.push(await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.9)));
    }
    return out;
  } finally { doc.destroy(); }
}
const isPdf = async (blob) => new TextDecoder('latin1').decode(await blob.slice(0, 1024).arrayBuffer()).includes('%PDF-');
/** acc.receipts[month]: undefined not read yet, null none, {failed}, or {blob: the file itself, pdf, pictures: of its pages, url: of the first}. */
async function accLoadReceipts(folder) {
  const all = acc.receipts, months = accMonths(folder).filter((ym) => !(ym in all));
  if (!months.length) return;
  months.forEach((ym) => { all[ym] = undefined; });
  let files = null;
  try { files = await driveList(accReceiptQuery(), 'id,appProperties'); } catch (e) { console.warn('receipts', e); }
  await Promise.all(months.map(async (ym) => {
    let got = { failed: true };
    try {
      const f = files?.find((x) => x.appProperties?.month === ym);
      if (files) got = f ? await accReceipt(await (await drive(`${DRIVE}/${f.id}?alt=media`)).blob()) : null;
    } catch (e) { console.warn('receipt', ym, e); }
    if (all[ym] === undefined) all[ym] = got; // Not over one added meanwhile.
  }));
  if (accPath()) render();
}
async function accReceipt(file) {
  const pdf = await isPdf(file), blob = new Blob([file], { type: pdf ? 'application/pdf' : 'image/jpeg' });
  const pictures = pdf ? await pdfPictures(blob) : [blob];
  return { blob, pdf, pictures, url: URL.createObjectURL(pictures[0]) };
}
/** The proof as it goes by email: the file itself. */
const accReceiptFile = (ym) => { const r = acc.receipts[ym]; return { name: `אסמכתא ${monthName(ym)}.${r.pdf ? 'pdf' : 'jpg'}`, type: r.blob.type, blob: r.blob }; };
/** A picked picture as it is kept: large enough to read, a JPEG. */
async function accJpeg(file) {
  const img = await openPicture(file), k = Math.min(1, 2400 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.9));
}
/** Puts [file], a picture or a PDF (kept as it is), as the proof of the month [ym], in place of the one before. */
async function accSetReceipt(ym, file) {
  const receipt = await accReceipt(await isPdf(file) ? file : await accJpeg(file));
  const olds = await driveList(accReceiptQuery(ym), 'id');
  const parent = await folder('רואה חשבון', await folder('גיבוי', await folder('חשבוניות', 'root')));
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name: `אסמכתת תשלום ${ym}.${receipt.pdf ? 'pdf' : 'jpg'}`, parents: [parent], appProperties: { role: ACC_RECEIPT_ROLE, month: ym } })], { type: 'application/json' }));
  form.append('file', receipt.blob);
  const r = await fetch(`${UPLOAD_API}?uploadType=multipart&fields=id`, { method: 'POST', headers: { Authorization: 'Bearer ' + state.token }, body: form });
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  acc.receipts[ym] = receipt;
  for (const old of olds) await accTrash(old.id);
}
async function accRemoveReceipt(ym) {
  for (const old of await driveList(accReceiptQuery(ym), 'id')) { const r = await accTrash(old.id); if (!r.ok) throw new Error(`Drive ${r.status}`); }
  acc.receipts[ym] = null;
}
/** Does [act] on the proofs with the screen's buttons off, then shows the screen again. */
async function accReceiptDo(act, after) {
  acc.busy = true; render();
  let ok = true;
  try { await act(); } catch (e) { ok = false; toast(e.message); }
  acc.busy = false;
  if (accPath()) { render(); if (ok) after?.(); }
}
/** Picks the month's proof from the device's pictures and files. */
function accPickReceipt(ym, after) {
  const input = h('input', { type: 'file', accept: 'image/*,application/pdf', hidden: true, onchange: () => { const f = input.files[0]; input.remove(); if (f) accReceiptDo(() => accSetReceipt(ym, f), after); } });
  document.body.append(input);
  input.click();
}
function accReceiptDialog(ym) {
  ordDialog(`אסמכתת תשלום · ${monthName(ym)}`, h('div', { class: 'stack' }, acc.receipts[ym].pictures.map((p) => h('img', { class: 'acc-pay-big', src: URL.createObjectURL(p), alt: '' }))),
    [acc.receipts[ym].pdf ? dlgButton('פתח PDF', () => window.open(URL.createObjectURL(acc.receipts[ym].blob), '_blank')) : null, dlgButton('הסר', () => accReceiptDo(() => accRemoveReceipt(ym))), dlgButton('החלף', () => accPickReceipt(ym)), dlgButton('סגור', null, 'text strong')].filter(Boolean), 'acc-pay-dialog');
}
/** "No proof of payment for this month", with a button to add it. */
const accMissing = (ym, after, close) => h('div', { class: 'acc-missing' },
  h('span', {}, 'חסרה אסמכתת תשלום לחודש ', ltr(monthShort(ym)), '. אפשר לשלוח גם בלעדיה.'),
  h('button', { class: 'button outlined small acc-act', type: 'button', disabled: acc.busy || null, onclick: (e) => { if (close) e.currentTarget.closest('dialog').close(); accPickReceipt(ym, after); } }, 'הוסף אסמכתא'));
/**
 * The pay picture [pay] (or null) and the proofs of [months] side by side, as one picture: WhatsApp takes
 * one with the words under it, and the clipboard holds one. A PDF is in it as pictures of its pages. → a PNG; one alone stays as it is.
 */
async function accPicture(pay, months) {
  if (!months.length) return pay?.blob ?? null;
  const imgs = await Promise.all([...(pay ? [pay.blob] : []), ...months.flatMap((ym) => acc.receipts[ym].pictures)].map((b) => createImageBitmap(b)));
  const gap = 24, size = imgs.map((i) => { const k = Math.min(1, 1600 / i.height, 1600 / i.width); return [Math.round(i.width * k), Math.round(i.height * k)]; });
  const c = document.createElement('canvas');
  c.width = size.reduce((w, [x]) => w + x + gap, gap); c.height = Math.max(...size.map(([, y]) => y)) + gap * 2;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  let right = c.width - gap;
  imgs.forEach((img, i) => { const [w, y] = size[i]; g.drawImage(img, right - w, gap, w, y); right -= w + gap; });
  return new Promise((ok) => c.toBlob(ok, 'image/png'));
}

const accTrash = (id) => fetch(`${DRIVE}/${id}`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
/** Puts [file] as the report's Z summary; [made]: the marks of one that came by itself. Over the same kind the file stays the same one, so its link does too. */
async function accSetZ(folder, file, made = null) {
  const type = file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const olds = await driveList(accZQuery(folder), 'id,appProperties'), over = made ? olds.find((x) => x.appProperties?.auto) : null;
  // The owner's own file, added meanwhile on the phone, is not written over.
  if (made && olds.some((x) => !x.appProperties?.auto)) { delete acc.z[folder]; return; }
  for (const old of olds) if (old !== over) await accTrash(old.id);
  const parent = accFolderId(folder);
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name: file.name, ...(over ? {} : { parents: [parent] }), appProperties: { role: 'accountant-z', folder, ...made } })], { type: 'application/json' }));
  form.append('file', file);
  const r = await fetch(`${UPLOAD_API}${over ? `/${over.id}` : ''}?uploadType=multipart&fields=id`, { method: over ? 'PATCH' : 'POST', headers: { Authorization: 'Bearer ' + state.token }, body: form });
  if (!r.ok) throw new Error(`Drive ${r.status}`);
  acc.z[folder] = { id: (await r.json()).id, name: file.name, type, ...made };
}
async function accRemoveZ(folder) {
  for (const old of await driveList(accZQuery(folder), 'id')) await accTrash(old.id);
  // The one from the register takes its place.
  acc.z[folder] = null;
  accReadZ(folder);
}

/** The accountant's details: name, email (a Google account, to view the folder) and WhatsApp number. */
function accDetailsDialog(after) {
  const s = acc.shared ?? {};
  const field = (label, value, attrs = {}) => {
    const input = h('input', { class: 'search', value: value ?? '', ...attrs });
    return [h('label', { class: 'form-row' }, h('span', { class: 'muted small' }, label), input), input];
  };
  const [nameRow, name] = field('שם', s.name);
  const [mailRow, mail] = field('מייל (חשבון Google)', s.email, { type: 'email', dir: 'ltr' });
  const [telRow, tel] = field('מספר וואטסאפ', s.phone, { type: 'tel', dir: 'ltr' });
  ordDialog('פרטי רואה החשבון', h('div', { class: 'mn-form' }, nameRow, mailRow, telRow),
    [dlgButton('ביטול'), dlgButton('שמור', async () => {
      try {
        await accSave((d) => { d.name = accClean(name.value) || null; d.email = accClean(mail.value) || null; d.phone = accClean(tel.value) || null; });
        acc.access = {};
        render();
        after?.();
      } catch (e) { toast(e.message); }
    }, 'text strong')]);
}

/** The pay picture, large, over the page. */
function accPayDialog(pay) {
  ordDialog(`סיכום שכר · ${monthName(pay.ym)}`, h('img', { class: 'acc-pay-big', src: pay.url, alt: '' }),
    [dlgButton('סגור')], 'acc-pay-dialog');
}

/** A month's pay by itself to the accountant, with the month's proof of payment when there is one: the picture as it will go, and how. */
async function accPaySend(pay) {
  const title = accPayTitle(pay.ym), email = accClean(acc.shared.email), receipt = acc.receipts[pay.ym];
  const months = receipt?.blob ? [pay.ym] : [], body = withReceipt(title, months), what = months.length ? 'תמונת השכר והאסמכתא' : 'תמונת השכר';
  const f = { ...accPayFile(pay), blob: await accPicture(pay, months) };
  const record = (via) => accSave((d) => accRecord(d, accPayKey(pay.ym), via, body)).then(() => accPath() && render(), (e) => toast(e.message));
  const whatsapp = () => {
    const file = new File([f.blob], f.name, { type: f.type });
    // A phone's own sharing takes the picture itself; kept as sent only when it went on.
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      navigator.share({ files: [file], title, ...(months.length ? { text: body } : {}) }).then(() => record('whatsapp'), () => {});
      return;
    }
    const copied = navigator.clipboard?.write ? navigator.clipboard.write([new ClipboardItem({ 'image/png': f.blob })]).then(() => true, () => false) : Promise.resolve(false);
    openWhatsApp(S.whatsappNumber(acc.shared.phone), body);
    record('whatsapp');
    copied.then((ok) => ordDialog('נפתח וואטסאפ', h('p', {}, ok ? `התמונה הועתקה (${what}): בשיחה שנפתחה הדבק אותה עם Ctrl+V ושלח.` : `את התמונה (${what}) הדפדפן לא העתיק: צרף אותה מהמחשב.`), [dlgButton('הבנתי', null, 'text strong')]));
  };
  const mail = () => {
    const go = () => ordDialog('לשלוח במייל?', h('p', {}, 'המייל יישלח מהחשבון שלך ב-Google אל ', ltr(email), `, בצירוף השכר${months.length ? ' ואסמכתת התשלום' : ''} של ${monthName(pay.ym)}.`),
      [dlgButton('ביטול'), dlgButton('שלח', async () => {
        try { await accMail(email, title, body, [accPayFile(pay), ...months.map(accReceiptFile)]); } catch (e) { toast(e.message); return; }
        toast('המייל נשלח לרואה החשבון');
        record('mail');
      }, 'text strong')]);
    if ((state.scopes ?? '').includes(GMAIL_SEND)) go();
    else { state.afterSignIn = go; signIn(GMAIL_SEND); }
  };
  ordDialog(`לשלוח ל${acc.shared.name ?? 'רואה החשבון'}?`, h('div', { class: 'stack' },
    receipt === null ? accMissing(pay.ym, () => accPaySend(pay), true) : receipt?.failed ? h('p', { class: 'pay-warn' }, 'אסמכתת התשלום לא נקראה, ולא תצורף. רענן את הדף.') : null,
    h('img', { class: 'acc-pay-big', src: months.length ? URL.createObjectURL(f.blob) : pay.url, alt: body }),
    months.length ? h('p', { class: 'note' }, receiptLine(months).slice(2)) : null),
    [dlgButton('ביטול'), email ? dlgButton('מייל', mail, 'text strong') : null, dlgButton('וואטסאפ', whatsapp, 'text strong')].filter(Boolean), 'acc-pay-dialog');
}

/** Sends by Gmail from the signed-in account: the words with the link, the pay picture and the Z file attached. */
async function accMail(to, subject, body, files) {
  const b64 = (bytes) => bytesToBase64(bytes).replace(/(.{76})/g, '$1\r\n');
  const word = (t) => `=?UTF-8?B?${bytesToBase64(new TextEncoder().encode(t))}?=`;
  const boundary = 'acc' + Math.random().toString(36).slice(2);
  // Right to left (owner, 2026-12-21: the Z, in Latin, threw the words out of order): an HTML part
  // with dir=rtl, and in the plain part a right-to-left mark at the start of each line.
  const enc = (t) => b64(new TextEncoder().encode(t));
  const escHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<div dir="rtl" style="text-align:right">${body.split('\n').map((l) => /^https?:\/\//.test(l) ? `<a href="${escHtml(l)}" dir="ltr">${escHtml(l)}</a>` : escHtml(l)).join('<br>')}</div>`;
  const alt = 'alt' + boundary;
  const parts = [`--${boundary}\r\nContent-Type: multipart/alternative; boundary="${alt}"\r\n\r\n`
    + `--${alt}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${enc(body.split('\n').map((l) => '\u200F' + l).join('\n'))}\r\n`
    + `--${alt}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${enc(html)}\r\n--${alt}--`];
  for (const f of files) {
    parts.push(`--${boundary}\r\nContent-Type: ${f.type}; name="${word(f.name)}"\r\nContent-Disposition: attachment; filename="${word(f.name)}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(new Uint8Array(await f.blob.arrayBuffer()))}`);
  }
  const mime = `To: ${to}\r\nSubject: ${word(subject)}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${parts.join('\r\n')}\r\n--${boundary}--`;
  const raw = bytesToBase64(new TextEncoder().encode(mime)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST',
    headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }) });
  if (!r.ok) throw new Error(`Gmail ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

/** The chat of the number [intl] in WhatsApp, with [text] written: its computer app opens on its own link; a phone's browser goes through wa.me. */
function openWhatsApp(intl, text) {
  const q = `text=${encodeURIComponent(text)}`;
  if (matchMedia('(pointer: coarse)').matches) window.open(`https://wa.me/${intl ?? ''}?${q}`, '_blank', 'noopener');
  else location.href = `whatsapp://send?${intl ? `phone=${intl}&` : ''}${q}`;
}

function accountantView(folder) {
  const p = state.data.periods().find((x) => x.folder_name === folder);
  if (!p) return page('invoices', 'התקופה לא נמצאה', null, null);
  if (!state.token) return page('invoices', 'דיווח לרואה החשבון', accLabel(folder), null, card(null, h('p', {}, 'צריך להתחבר מחדש ל-Google כדי לשתף.'), h('button', { class: 'primary', onclick: () => signIn() }, 'התחבר מחדש')));
  if (acc.shared === undefined) { accLoad(); return page('invoices', 'דיווח לרואה החשבון', accLabel(folder), null, loadingView('טוען את פרטי רואה החשבון…')); }
  accCheckAccess(folder);
  accLoadPay(folder);
  accLoadZ(folder);
  accLoadReceipts(folder);

  const s = acc.shared;
  const label = accLabel(folder);
  const z = acc.z[folder] ?? null;
  const withZ = !!z;
  // The words: as written on this screen, else from the template; the Z added or removed, they follow unless edited.
  // The line of the proof of payment follows it always.
  const months = accMonths(folder), proofs = months.filter((ym) => acc.receipts[ym]?.blob), lacking = months.filter((ym) => acc.receipts[ym] === null);
  const reading = months.some((ym) => acc.receipts[ym] === undefined);
  const w = acc.words[folder];
  if (!w || (w.withZ !== withZ && w.text === accWords(label, w.withZ, w.proofs))) acc.words[folder] = { text: accWords(label, withZ, proofs), withZ, proofs };
  else {
    if (`${w.proofs}` !== `${proofs}`) w.text = withReceipt(w.text, proofs);
    Object.assign(w, { withZ, proofs });
  }
  const count = p.documents.filter((d) => !['not_invoice', 'duplicate'].includes(d.status)).length;
  const access = acc.access[folder];
  const email = accClean(s.email);
  const intl = S.whatsappNumber(s.phone);
  const sent = s.sent?.[folder] ?? [];

  const busy = (on) => { acc.busy = on; document.querySelectorAll('.acc-act').forEach((b) => { b.disabled = on || null; }); };
  /** Lets the accountant view the folder, keeps the words and what was sent, then [how] with the link. */
  const send = async (via, how) => {
    if (!email) { accDetailsDialog(); return; }
    const text = acc.words[folder].text.trim();
    busy(true);
    try {
      await accShare(folder, false);
      const url = accFolderUrl(folder);
      await how(text ? `${text}\n${url}` : url, url);
      await accSave((d) => { if (via !== 'copy') accTemplate(d, text, label, withZ); accRecord(d, folder, via, via === 'copy' ? '' : text); });
    } catch (e) { toast(e.message); }
    busy(false);
    render();
  };
  // The pay picture and the last month's proof of payment go with the words; the Z is in the folder (owner, 2026-12-21, 2027-01-01).
  const pays = acc.pays[folder], pay = pays?.findLast((x) => x.blob) ?? null;
  const files = () => [...(pay ? [accPayFile(pay)] : []), ...proofs.map(accReceiptFile)];
  const attached = [pay ? 'השכר' : null, proofs.length ? 'אסמכתת התשלום' : null].filter(Boolean).join(' ו');

  /**
   * Straight to the accountant's chat in WhatsApp (owner, 2026-12-21: no list of contacts to pick
   * from), the words written there. A link to a chat takes no files, so the picture (the pay, and the
   * proofs of payment beside it) goes on the clipboard, to paste with Ctrl+V. Both on the click itself (the browser allows them only then);
   * the folder is shared with the accountant meanwhile.
   */
  const whatsapp = () => {
    if (!email) { accDetailsDialog(); return; }
    const text = acc.words[folder].text.trim();
    const body = text ? `${text}\n${accFolderUrl(folder)}` : accFolderUrl(folder);
    const copied = attached && navigator.clipboard?.write
      ? navigator.clipboard.write([new ClipboardItem({ 'image/png': proofs.length ? accPicture(pay, proofs) : pay.blob })]).then(() => true, () => false) : Promise.resolve(false);
    openWhatsApp(intl, body);
    send('whatsapp', async () => {
      const note = (await copied) ? `התמונה הועתקה (${attached}): בשיחה שנפתחה הדבק אותה עם Ctrl+V ושלח.`
        : attached ? `את התמונה (${attached}) הדפדפן לא העתיק: צרף אותה מהמחשב.` : '';
      ordDialog('נפתח וואטסאפ', h('p', {}, 'רואה החשבון קיבל הרשאת צפייה בתיקייה. ', note), [dlgButton('הבנתי', null, 'text strong')]);
    });
  };
  const mail = () => {
    if (!email) { accDetailsDialog(); return; }
    const go = () => ordDialog('לשלוח במייל?', h('div', { class: 'stack' },
      h('p', {}, 'המייל יישלח מהחשבון שלך ב-Google אל ', ltr(email), ', עם הקישור לתיקייה' + (files().length ? ' ובצירוף:' : '.')),
      files().length ? h('ul', {}, files().map((f) => h('li', {}, ltr(f.name)))) : null),
    [dlgButton('ביטול'), dlgButton('שלח', () => send('mail', async (body) => {
      await accMail(email, `חשבוניות ${label}`, body, files());
      toast('המייל נשלח לרואה החשבון');
    }), 'text strong')]);
    if ((state.scopes ?? '').includes(GMAIL_SEND)) go();
    else { state.afterSignIn = go; signIn(GMAIL_SEND); }
  };
  const copy = () => send('copy', async (body, url) => { await navigator.clipboard.writeText(url); toast('הקישור לתיקייה הועתק'); });
  const driveOnly = async () => {
    if (!email) { accDetailsDialog(); return; }
    busy(true);
    try {
      await accShare(folder, true);
      await accSave((d) => accRecord(d, folder, 'drive', ''));
      toast('התיקייה שותפה ב-Drive, ו-Google שלח לרואה החשבון מייל עליה');
    } catch (e) { toast(e.message); }
    busy(false);
    render();
  };

  const zRead = acc.zRead[folder];
  const zNote = z?.auto ? [`Z ${z.zs?.replace('-', ' עד ')} · עד ${displayDate(z.until)?.slice(0, 5)}`, ['stale', 'failed', 'off', 'refused'].includes(zRead) ? ' · לא התעדכן עכשיו מנאייקס' : null]
    : z ? 'הקובץ שהעלית'
      : { reading: 'נמשך מנאייקס…', none: 'עוד אין Z סגור בתקופה הזאת', off: 'נאייקס לא מחובר. מתחברים בלשונית קופה יומית', refused: 'נאייקס לא קיבל את הסיסמה. מתחברים שוב בלשונית קופה יומית', failed: 'לא הצלחתי למשוך מנאייקס' }[zRead];
  const zInput = h('input', { type: 'file', accept: '.xlsx,.xls,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', hidden: true,
    onchange: async (e) => { const f = e.target.files[0]; if (!f) return; busy(true); try { await accSetZ(folder, f); } catch (x) { toast(x.message); } busy(false); render(); } });
  const pkgRow = (icon, text, end, onclick) => h('div', { class: 'acc-row' + (onclick ? ' tappable' : ''), onclick },
    h('span', { class: 'acc-icon' }, icon), h('span', { class: 'acc-text' }, text), h('span', { class: 'acc-end' }, end));
  accLoadMe();
  const folderLink = (text, title) => accFolderId(folder)
    ? h('a', { class: 'acc-link', href: accOwnUrl(folder), target: '_blank', rel: 'noopener', title: title ?? 'פתח את התיקייה ב-Drive' }, text) : text;
  const what = card('מה נשלח',
    // The link and the Z open the report's Drive folder (owner, 2026-12-21); the Z's name in a tooltip.
    pkgRow(oicon('share', 20), folderLink(count ? `קישור ל-${count} חשבוניות` : 'קישור לחשבוניות'),
      access === true ? pill('הרשאת צפייה ✓', 'success') : access === false ? pill('אין עדיין הרשאה', 'warning') : email ? h('span', { class: 'spinner small' }) : null),
    pkgRow(iicon('list', 20), [z ? h('a', { class: 'acc-link', href: accMine(`https://drive.google.com/file/d/${z.id}/view`), target: '_blank', rel: 'noopener', title: z.name }, 'סיכום Z בתיקיית החשבוניות') : 'סיכום Z בתיקיית החשבוניות', zNote ? h('div', { class: 'muted small' }, zNote) : null],
      zRead === 'reading' ? h('span', { class: 'spinner small' })
        : z?.auto ? [pill('אוטומטי ✓', 'success')]
        : z ? h('button', { class: 'text acc-act', type: 'button', onclick: async () => { busy(true); try { await accRemoveZ(folder); } catch (x) { toast(x.message); } busy(false); render(); } }, 'הסר את הקובץ')
        : h('button', { class: 'button outlined small', type: 'button', onclick: () => zInput.click() }, 'העלה אקסל'), null),
    pkgRow(micon('cash'), 'סיכום שכר אחרון',
      !pays ? h('span', { class: 'spinner small' }) : !pay ? pill('לא נמצא', 'neutral')
        : h('span', { class: 'acc-pay-link' }, h('span', { class: 'acc-month' }, monthName(pay.ym)), h('img', { class: 'acc-thumb', src: pay.url, alt: '' })),
      pay ? () => accPayDialog(pay) : null),
    pkgRow(iicon('receipt', 20), 'אסמכתת תשלום לרואה החשבון',
      reading ? h('span', { class: 'spinner small' }) : proofs.length ? proofs.map((ym) => pill([ltr(monthShort(ym)), ' ✓'], 'success')) : lacking.length ? pill('חסרה', 'warning') : pill('לא נקראה', 'neutral')),
    zInput);

  // The proof of each month's transfer to the accountant (owner, 2027-01-01): added here, it goes by itself.
  const receipts = card('אסמכתת תשלום לרואה החשבון', months.map((ym) => {
    const r = acc.receipts[ym];
    return pkgRow(iicon('receipt', 20), [r?.blob ? h('button', { class: 'text acc-month acc-pay-name', type: 'button', onclick: () => accReceiptDialog(ym) }, monthName(ym)) : monthName(ym),
      r === null ? h('div', { class: 'mn-small pay-warn' }, 'חסרה. אולי כדאי להוסיף לפני השליחה') : r?.failed ? h('div', { class: 'mn-small pay-warn' }, 'לא נקרא, רענן את הדף') : null],
    r === undefined ? h('span', { class: 'spinner small' })
      : r?.blob ? h('img', { class: 'acc-thumb tappable', src: r.url, alt: '', onclick: () => accReceiptDialog(ym) })
      : r === null ? h('button', { class: 'button outlined small acc-act', type: 'button', disabled: acc.busy || null, onclick: () => accPickReceipt(ym) }, 'הוסף אסמכתא') : null, null);
  }), h('p', { class: 'note' }, 'צילום מסך או PDF של ההעברה הבנקאית של החודש. מצטרף לבד לשכר החודשי ולדיווח, עם שורה בהודעה'));

  // Each month's pay goes by itself when the month ends (owner, 2026-12-29).
  const monthly = card('שכר חודשי', !pays ? h('span', { class: 'spinner small' }) : pays.map((x) => {
    const last = s.sent?.[accPayKey(x.ym)]?.[0], d = last && new Date(last.at);
    return pkgRow(micon('cash'), [x.blob ? h('button', { class: 'text acc-month acc-pay-name', type: 'button', onclick: () => accPayDialog(x) }, monthName(x.ym)) : monthName(x.ym),
      x.note ? h('div', { class: 'mn-small pay-warn' }, x.note) : null,
      last ? h('div', { class: 'mn-small muted' }, `נשלח ב-${d.getDate()}.${d.getMonth() + 1} ב-${hhmm(last.at)} · ${ACC_VIA[last.via] ?? last.via}`) : null],
    x.blob ? h('button', { class: `button ${last ? 'outlined' : 'primary'} small`, type: 'button', disabled: !x.ready || null, onclick: () => accPaySend(x) }, last ? 'שלח שוב' : 'שלח') : null, null);
  }), h('p', { class: 'note' }, 'שליחה של השכר לבד, בלי החשבוניות'));

  const words = h('textarea', { class: 'acc-words', rows: 6, oninput: (e) => { acc.words[folder].text = e.target.value; } });
  words.value = acc.words[folder].text;
  const act = (cls, content, onclick, disabled) => h('button', { class: `${cls} acc-act`, type: 'button', disabled: acc.busy || disabled || null, onclick }, content);
  const message = card('ההודעה', words,
    h('p', { class: 'note' }, 'חודשי הדיווח מתעדכנים לבד בכל דיווח'),
    lacking.map((ym) => accMissing(ym)),
    h('div', { class: 'acc-actions' },
      act('primary', [debtIcon('whatsapp'), 'וואטסאפ'], whatsapp, reading),
      act('primary', [iicon('mail', 18), 'מייל'], mail, reading)),
    h('div', { class: 'acc-actions' },
      act('button outlined', [oicon('content_copy'), 'העתק קישור'], copy),
      act('button outlined', [oicon('share'), 'רק שתף ב-Drive'], driveOnly)));

  const when = (at) => { const d = new Date(at); return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()} ${hhmm(at)}`; };
  const status = card('סטטוס',
    sent.length ? sent.map((x) => h('div', { class: 'acc-sent' },
      h('div', { class: 'acc-sent-head' }, h('span', { class: 'small' }, ltr(when(x.at))), pill(ACC_VIA[x.via] ?? x.via, x.via === 'whatsapp' || x.via === 'mail' ? 'success' : 'info')),
      x.text ? h('div', { class: 'muted small acc-sent-text' }, x.text) : null))
      : h('div', { class: 'acc-sent-head' }, h('span', {}, 'נשלח'), pill('עוד לא', 'warning')),
    h('p', { class: 'note' }, 'נשמר כשההודעה נשלחת בוואטסאפ או במייל, גם מהטלפון'));

  if (!email && !acc.asked) { acc.asked = true; queueMicrotask(() => accDetailsDialog()); }
  return page('invoices', null, null, null,
    h('div', { class: 'period-head' }, h('a', { class: 'text back', href: `#/period/${folder}` }, '‹ ', `תקופה ${parsePeriod(folder)?.label ?? folder}`)),
    h('div', { class: 'stack acc' }, h('div', { class: 'title acc-title' }, h('div', {}, h('h1', {}, 'דיווח לרואה החשבון'), h('p', {}, [label, s.name ?? email].filter(Boolean).join(' · '))),
      h('button', { class: 'text', type: 'button', onclick: () => accDetailsDialog() }, iicon('edit', 18), 'ערוך פרטים')),
    acc.error ? card(null, h('p', { class: 'error' }, acc.error)) : null,
      monthly, receipts, what, message, status));
}

// --- router ---------------------------------------------------------------------------------
function render() {
  // The orders need only the shared list's key, not the backup (as on the phone).
  shop = undefined;
  if (!state.data && !((onOrders() || empPath(location.hash) || /^#\/item\//.test(location.hash)) && ordConfigured())) { show(welcome()); return; }
  const [path, query] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  let view;
  try {
    if (parts[0] === 'period') view = periodView(parts[1]);
    else if (parts[0] === 'accountant') view = accountantView(parts[1]);
    else if (parts[0] === 'doc') view = docView(+parts[1]);
    else if (parts[0] === 'pending') view = pendingFileView(parts[1]);
    else if (parts[0] === 'card') view = cardView(parts[1]);
    else if (parts[0] === 'gmail') view = gmailView(new URLSearchParams(query ?? '').get('period'));
    else if (parts[0] === 'upload') view = uploadView(new URLSearchParams(query ?? '').get('period'));
    else if (parts[0] === 'pricing') view = pricingView();
    else if (parts[0] === 'attrs') view = attrsView();
    else if (parts[0] === 'products') view = productsView(new URLSearchParams(query ?? '').get('q') ?? '');
    else if (parts[0] === 'supplier') view = supplierView(+parts[1], parts[2] === 'order' ? decodeURIComponent(parts[3] ?? '') : null);
    else if (parts[0] === 'new-products') {
      const q = new URLSearchParams(query ?? ''), g = +(q.get('g') ?? 0);
      // The source (or the supplier) in the address once: from then the tabs of the page pick.
      if (g) newProducts.from = 'invoices';
      else if (q.get('from')) newProducts.from = q.get('from') === 'employees' ? 'employees' : 'invoices';
      if (query) history.replaceState(null, '', '#/new-products');
      view = newProductsView(g);
    }
    else if (parts[0] === 'price-asks') view = priceAsksView();
    else if (parts[0] === 'money') view = moneyView(new URLSearchParams(query ?? ''));
    else if (parts[0] === 'balances') view = balancesView();
    else if (parts[0] === 'orders') view = parts[1] === 'add' ? orderPickView(new URLSearchParams(query ?? '').get('q') ?? '') : ordersView();
    else if (parts[0] === 'item') view = itemView(decodeURIComponent(parts.slice(1).join('/')));
    else if (parts[0] === 'employees') view = employeesView(new URLSearchParams(query ?? ''));
    else if (parts[0] === 'product') view = productView(+parts[1], decodeURIComponent(parts.slice(2).join('/')));
    else view = homeView();
  } catch (e) {
    console.error(e);
    view = errorView('שגיאה בהצגת הדף: ' + e.message);
  }
  show(...[view].flat().filter(Boolean));
  watchHead();
  // The orders are read once at the start too, for the count on their tab (as the phone's bottom bar).
  if (!ord.started) { ord.started = true; ordLoad(true); }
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

// The money book is read again when its screens are opened (as the phone's money tab: the phone may have written meanwhile).
const moneyPath = (hash) => /^#\/(money|balances)\b/.test(hash);
window.addEventListener('hashchange', (e) => {
  if (amountEdit && !commitAmount()) amountEdit = null; // left with the browser's "back": saved, if it is an amount
  if (moneyPath(location.hash) && !moneyPath(new URL(e.oldURL).hash)) cashRefresh(); // the employees may have written meanwhile
  if (moneyPath(location.hash) && !moneyPath(new URL(e.oldURL).hash) && state.money?.book && !state.money.dev && !state.money.saving) loadMoney();
  if (!onOrders()) ord.entered = false;
  if (onProducts() && !onProducts(new URL(e.oldURL).hash) && ord.loadedAt && Date.now() - ord.loadedAt > 120e3) ordLoad(true);
  if (empPath(location.hash) && !empPath(new URL(e.oldURL).hash)) empEnter();
  // The accountant's screen reads the shared details and the access again (the phone may have changed them).
  if (accPath() && !/^#\/accountant\//.test(new URL(e.oldURL).hash)) { acc.shared = undefined; acc.access = {}; acc.pays = {}; acc.z = {}; acc.zRead = {}; acc.receipts = {}; }
  const y = sizeSwitch ? window.scrollY : 0;
  sizeSwitch = false;
  render(); window.scrollTo(0, y);
});
// Local testing only: http://localhost:<port>/?dev opens a copy of the database next to the page.
if (['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('dev')) {
  window.__dev = { alreadyHave, periodFor, isTaxDoc, state, render, stock, indexStock, ord, productEditDialog, acc }; // local testing only
  ord.dev = S.devStock(); // the orders from made-up data, changed in this page only
  // The copy's own time (not "now"), so an old copy doesn't look up to date.
  fetch('dev.db', { cache: 'no-store' }).then(async (r) => {
    if (!r.ok) { render(); return; } // no copy here: the orders (made-up) still open
    const time = new Date(r.headers.get('Last-Modified') ?? Date.now()).toISOString();
    await open(new Uint8Array(await r.arrayBuffer()), 'dev', time);
  });
} else {
  start();
}

async function start() {
  state.token = savedToken();
  watchExpiry();
  if (state.token) { loadFromDrive(); return; }
  const last = localGet(SIGNED_IN_KEY) === '1' ? await cache.get() : null;
  if (last) await open(last.bytes, 'cache', last.time);
  else render();
}
