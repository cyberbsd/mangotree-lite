// Minimal in-memory stand-in for the Apps Script services gas/Code.gs uses, so the receiver can be
// tested in Node. `node test/gas-sim.cjs serve [port]` runs it as an HTTP endpoint that behaves like a
// deployed web app (POST → 302 → GET the result), for testing the extension's sync.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const http = require('http');

function makeRuntime() {
  const sheets = new Map(); const order = [];
  const props = {};
  const fmt = {};
  class Range {
    constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
    setValues(v) { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) { (this.sh.d[this.r - 1 + i] ||= [])[this.c - 1 + j] = v[i][j]; } return this; }
    setValue(v) { return this.setValues([[v]]); }
    setFormula(f) { return this.setValues([[f]]); }
    getValues() { return Array.from({ length: this.nr }, (_, i) => Array.from({ length: this.nc }, (_, j) => (this.sh.d[this.r - 1 + i] || [])[this.c - 1 + j] ?? '')); }
    clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) if (this.sh.d[this.r - 1 + i]) this.sh.d[this.r - 1 + i][this.c - 1 + j] = ''; return this; }
    setNumberFormat(f) { fmt[`${this.sh.name}!${this.c}`] = f; return this; }
  }
  const a1 = (s) => { const m = s.match(/^([A-Z]+)(\d+)$/); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return [+m[2], c]; };
  class Sheet {
    constructor(name) { this.name = name; this.d = []; }
    getRange(r, c, nr = 1, nc = 1) { if (typeof r === 'string') { const [R, C] = a1(r); return new Range(this, R, C, 1, 1); } return new Range(this, r, c, nr, nc); }
    getLastRow() { let n = 0; this.d.forEach((row, i) => { if (row && row.some((v) => v !== '' && v != null)) n = i + 1; }); return n; }
    setFrozenRows() {}
  }
  const ss = {
    getName: () => 'MangoTree 加班便當帳',
    getSheetByName: (n) => sheets.get(n) || null,
    insertSheet: (n, idx) => { const s = new Sheet(n); sheets.set(n, s); idx === 0 ? order.unshift(n) : order.push(n); return s; },
  };
  const ctx = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      getUuid: () => require('crypto').randomUUID(),
      parseDate: (s, tz, f) => { const m = s.match(/(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/); return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+08:00`); },
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) },
    Logger: { log: () => {} },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8'), ctx);
  const dump = (name) => { const s = sheets.get(name); return s ? s.d.filter((r) => r && r.some((v) => v !== '' && v != null)) : null; };
  return { ctx, sheets, order, dump, fmt, post: (obj) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(obj) } }).text) };
}

module.exports = { makeRuntime };

if (require.main === module && process.argv[2] === 'serve') {
  const rt = makeRuntime();
  const token = rt.ctx.setup();
  const port = +(process.argv[3] || 3460);
  const results = new Map();
  http.createServer((req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (req.method === 'POST' && req.url.startsWith('/exec')) {
      let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
        const id = String(Math.random()).slice(2);
        results.set(id, rt.ctx.doPost({ postData: { contents: b } }).text);
        res.writeHead(302, { ...cors, location: `/echo?id=${id}` }); res.end();   // like script.google.com → googleusercontent
      });
      return;
    }
    if (req.url.startsWith('/echo')) { const id = new URL(req.url, 'http://x').searchParams.get('id'); res.writeHead(200, { ...cors, 'content-type': 'application/json' }); return res.end(results.get(id) || '{}'); }
    if (req.url === '/dump') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ order: rt.order, 訂單: rt.dump('訂單'), 人員帳: rt.dump('人員帳'), 明細: rt.dump('明細'), 月報: rt.dump('月報'), fmt: rt.fmt })); }
    res.writeHead(404); res.end();
  }).listen(port, () => console.log(JSON.stringify({ port, token })));
}
