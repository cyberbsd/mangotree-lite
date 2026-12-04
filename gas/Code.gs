/**
 * MangoTree Lite → Google Sheets receiver (Apps Script, bound to one spreadsheet).
 *
 * Setup (once):
 *   1. Create a Google Sheet → 擴充功能 → Apps Script → paste this file → Save.
 *   2. Run `setup` once (authorise when asked). The log prints the TOKEN; it is also written to the 設定 sheet.
 *   3. 部署 → 新增部署作業 → 類型「網頁應用程式」→ 執行身分「我」→ 存取權「任何人」→ 部署 → copy the /exec URL.
 *   4. Extension ⚙ 設定 → Google Sheets 網址 = the /exec URL, Token = the TOKEN → 儲存 → 測試連線.
 *
 * The extension sends whole orders (rows already computed). Each push replaces that order's rows in
 * 訂單 / 人員帳 / 明細, so re-sending is safe. 月報 is formulas over 人員帳 and 訂單 and updates by itself.
 * Anyone with the URL but without the token is rejected. Do not edit data rows by hand: the next sync of
 * that order overwrites them. Change people / subsidy in the extension instead.
 */
const SHEETS = { orders: '訂單', persons: '人員帳', lines: '明細' };
const TEXT_COLS = ['訂單號碼', '月份'];      // keep 17-digit order numbers and "2026-12" as text
const DATE_COLS = ['訂單日期'];
const TZ = 'Asia/Taipei';

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('TOKEN');
  if (!token) { token = Utilities.getUuid().replace(/-/g, ''); props.setProperty('TOKEN', token); }
  const cfg = ss.getSheetByName('設定') || ss.insertSheet('設定');
  cfg.getRange(1, 1, 3, 2).setValues([['TOKEN', token], ['說明', '把 TOKEN 和網頁應用程式網址填進擴充功能的設定'], ['時區', TZ]]);
  ensureReport_(ss);
  Logger.log('TOKEN = ' + token);
  return token;
}

function doGet() {
  return json_({ ok: true, app: 'mangotree-lite', hint: 'POST only' });
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad json' }); }
  const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || body.token !== token) return json_({ ok: false, error: 'bad token' });
  if (body.ping) return json_({ ok: true, ping: true, spreadsheet: SpreadsheetApp.getActiveSpreadsheet().getName() });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const upserts = body.upserts || [];
    const drop = {};
    (body.deletes || []).concat(upserts.map(function (u) { return u.orderNo; })).forEach(function (no) { drop[String(no)] = true; });
    Object.keys(SHEETS).forEach(function (k) {
      const headers = (body.headers || {})[k];
      if (!headers) return;
      const rows = [];
      upserts.forEach(function (u) { (u[k] || []).forEach(function (r) { rows.push(r); }); });
      replaceRows_(ss, SHEETS[k], headers, drop, rows);
    });
    ensureReport_(ss);
    return json_({ ok: true, upserted: upserts.length, deleted: (body.deletes || []).length });
  } finally {
    lock.releaseLock();
  }
}

/** Remove rows whose 訂單號碼 is in `drop`, append `rows`, sort by 訂單日期. */
function replaceRows_(ss, name, headers, drop, rows) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const n = headers.length;
  sh.getRange(1, 1, 1, n).setValues([headers]);
  sh.setFrozenRows(1);
  const idx = headers.indexOf('訂單號碼');
  const last = sh.getLastRow();
  const old = last > 1 ? sh.getRange(2, 1, last - 1, n).getValues() : [];
  const keep = old.filter(function (r) { return !drop[String(r[idx])]; });
  const add = rows.map(function (r) {
    return headers.map(function (h, i) {
      const v = r[i] == null ? '' : r[i];
      if (DATE_COLS.indexOf(h) >= 0 && typeof v === 'string' && v) return Utilities.parseDate(v, TZ, 'yyyy-MM-dd HH:mm');
      if (TEXT_COLS.indexOf(h) >= 0) return String(v);
      return v;
    });
  });
  const all = keep.concat(add);
  const di = headers.indexOf('訂單日期');
  if (di >= 0) all.sort(function (a, b) { return new Date(a[di]) - new Date(b[di]); });
  if (last > 1) sh.getRange(2, 1, last - 1, n).clearContent();
  headers.forEach(function (h, i) {
    const col = sh.getRange(2, i + 1, Math.max(all.length, 1), 1);
    if (TEXT_COLS.indexOf(h) >= 0) col.setNumberFormat('@');
    else if (DATE_COLS.indexOf(h) >= 0) col.setNumberFormat('yyyy-mm-dd hh:mm');
    else if (/金額|補助|自付|購物金|運費|實付|單價|小計/.test(h)) col.setNumberFormat('"NT$"#,##0');
  });
  if (all.length) sh.getRange(2, 1, all.length, n).setValues(all);
}

/** 月報: per month, and per person per month. Pure formulas, so they follow the data sheets. */
function ensureReport_(ss) {
  let sh = ss.getSheetByName('月報');
  if (sh) return;
  sh = ss.insertSheet('月報', 0);
  sh.getRange('A1').setValue('每月合計');
  sh.getRange('A2').setFormula("=IFERROR(QUERY('人員帳'!A:G,\"select B, count(C), sum(E), sum(F), sum(G) where B <> '' group by B order by B desc label B '月份', count(C) '人次', sum(E) '金額', sum(F) '公司補助', sum(G) '自付'\",1),\"尚無資料\")");
  sh.getRange('H1').setValue('每人每月');
  sh.getRange('H2').setFormula("=IFERROR(QUERY('人員帳'!A:G,\"select B, D, count(C), sum(E), sum(F), sum(G) where B <> '' group by B, D order by B desc, D label B '月份', D '人員', count(C) '次數', sum(E) '金額', sum(F) '公司補助', sum(G) '自付'\",1),\"尚無資料\")");
  sh.getRange('O1').setValue('購物金 / 實付（訂單）');
  sh.getRange('O2').setFormula("=IFERROR(QUERY('訂單'!A:J,\"select B, count(A), sum(G), sum(H), sum(J) where B <> '' group by B order by B desc label B '月份', count(A) '訂單數', sum(G) '商品金額', sum(H) '購物金折抵', sum(J) '實付'\",1),\"尚無資料\")");
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
