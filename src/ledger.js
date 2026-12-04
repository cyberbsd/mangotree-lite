// Order ledger CLI. Data lives in data/ledger.json (git-ignored: it is personal order history).
//   node src/ledger.js add --order 20261203075952668 --date "2026-12-03 15:59" --vendor 祿哥乾拌麵 \
//        --item "椒麻有機皮蛋肉臊麵(招牌推薦) $96" --price 96 [--qty 1] [--person 阿明] [--credit 96] [--shipping 0]
//        [--status 訂單處理中] [--subsidy 150]       (--subsidy: per-person cap for this order, 0 = not subsidised)
//   node src/ledger.js import <extension-export.json>    merge orders exported from the extension
//   node src/ledger.js list | export [out.xlsx]      (SUBSIDY=150 sets the default cap for orders without one)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, readJson, writeJson } from './config.js';

const require = createRequire(import.meta.url);
const XLSX = require('../extension/lib/xlsx.full.min.js');
require('../extension/ledger.js');
const { MTLedger } = globalThis;

const [cmd, ...rest] = process.argv.slice(2);
const arg = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : d; };
let ledger = readJson('ledger.json', []);
const SUBSIDY = +(process.env.SUBSIDY ?? 150);

if (cmd === 'add') {
  const date = MTLedger.to24(arg('--date'));
  if (!date || !arg('--item') || arg('--price') == null) { console.error('need --date, --item, --price'); process.exit(1); }
  const orderNo = arg('--order') || `M${date.replace(/\D/g, '')}`;
  const line = { person: arg('--person', ''), vendor: arg('--vendor', ''), item: arg('--item'), unitPrice: +arg('--price'), qty: +arg('--qty', 1) };
  const old = ledger.find((o) => o.orderNo === orderNo);
  const order = MTLedger.finalize({
    orderNo, date, status: arg('--status', old?.status || ''), source: old?.source || 'manual',
    items: [...(old?.items || []), line],
    credit: arg('--credit') != null ? +arg('--credit') : old?.credit || 0,
    shipping: arg('--shipping') != null ? +arg('--shipping') : old?.shipping || 0,
    total: arg('--paid') != null ? +arg('--paid') : null,
    subsidyPer: arg('--subsidy') != null ? +arg('--subsidy') : old?.subsidyPer ?? SUBSIDY,
  });
  ({ ledger } = MTLedger.upsert(ledger, order));
  writeJson('ledger.json', ledger);
  console.log(`saved ${orderNo}: ${order.items.length} item(s), 商品 NT$${order.subtotal}, 實付 NT$${order.total}`);
} else if (cmd === 'import') {
  const src = JSON.parse(fs.readFileSync(rest[0], 'utf8'));
  for (const o of src.ledger || src) ({ ledger } = MTLedger.upsert(ledger, MTLedger.finalize(o)));
  writeJson('ledger.json', ledger);
  console.log(`ledger now has ${ledger.length} orders`);
} else if (cmd === 'list') {
  for (const s of MTLedger.monthSummary(ledger, SUBSIDY)) {
    console.log(`${s.month}  ${s.orders} 筆  ${s.items} 件  商品 NT$${s.subtotal}  購物金 NT$${s.credit}  實付 NT$${s.total}  補助 NT$${s.subsidy}  自付 NT$${s.self}`);
    for (const p of Object.values(s.people)) console.log(`   ${p.person}  ${p.times} 次  NT$${p.amount}  補助 NT$${p.subsidy}  自付 NT$${p.self}`);
  }
} else if (cmd === 'export') {
  const out = path.resolve(rest[0] || path.join(DATA_DIR, 'ledger.xlsx'));
  fs.writeFileSync(out, XLSX.write(MTLedger.buildWorkbook(ledger, XLSX, SUBSIDY), { type: 'buffer', bookType: 'xlsx', compression: true }));
  console.log('wrote', out);
} else {
  console.log('usage: node src/ledger.js <add ...|import file.json|list|export [out.xlsx]>');
}
