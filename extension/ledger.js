// Order ledger: parse a mangotree.tw order page, keep a list of orders, build an .xlsx with monthly sheets.
// Plain script: used by the extension (content script + popup) and by Node (src/ledger.js).
(function (g) {
  const num = (s) => (s == null ? null : Number(String(s).replace(/[^\d.-]/g, '')) || 0);
  const pad = (n) => String(n).padStart(2, '0');

  /** "2026-12-03 03:59PM" / "2026-12-03 15:59" / "2026/12/3 15:59" → "2026-12-03 15:59" (Taipei wall clock). */
  function to24(s) {
    const m = String(s || '').match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*(\d{1,2}):(\d{2})\s*([AP]M)?/i);
    if (!m) return null;
    let h = +m[4]; const ap = (m[6] || '').toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    return `${m[1]}-${pad(m[2])}-${pad(m[3])} ${pad(h)}:${m[5]}`;
  }

  /** Parse the visible text (innerText) of an order confirmation / detail page. */
  function parseOrderText(text) {
    const T = String(text || '').replace(/\r/g, '');
    const flat = T.replace(/\s+/g, ' ');
    const money = (re) => { const m = flat.match(re); return m ? Math.abs(num(m[1])) : null; };
    const orderNo = (flat.match(/訂單號碼[:：]?\s*(\d{8,})/) || [])[1] || null;
    const date = to24((flat.match(/訂單日期[:：]?\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2}\s*\d{1,2}:\d{2}\s*(?:[AP]M)?)/i) || [])[1]);
    const status = (flat.match(/訂單狀態[:：]?\s*([^\s:：]+)/) || [])[1] || '';
    const subtotal = money(/小計[:：]\s*NT\$\s*([\d,]+)/);
    const credit = money(/折抵購物金[:：]\s*-?\s*NT\$\s*([\d,]+)/) || 0;
    const shipping = money(/運費[:：]\s*NT\$\s*([\d,]+)/) || 0;
    const tm = flat.match(/合計\s*[(（]\s*(\d+)\s*件\s*[)）]\s*[:：]?\s*NT\$\s*([\d,]+)/);

    // Line items: "<店家>\n<品項>\nNT$單價\n數量: N\nNT$小計"
    const lines = T.split('\n').map((s) => s.trim()).filter(Boolean);
    const isMoney = (s) => /^-?\s*NT\$\s*[\d,]+/.test(s);
    const stop = (s) => isMoney(s) || /^(合計|小計|數量|訂單|折抵|運費|付款|送貨|顧客|收件|優惠|商品)/.test(s);
    const items = [];
    for (let i = 0; i < lines.length; i++) {
      const q = lines[i].match(/^數量\s*[:：]\s*(\d+)/);
      if (!q) continue;
      const qty = +q[1];
      let j = i - 1, unit = null;
      if (j >= 0 && isMoney(lines[j])) { unit = num(lines[j]); j--; }
      const parts = [];
      while (j >= 0 && !stop(lines[j]) && parts.length < 3) { parts.unshift(lines[j]); j--; }
      const amount = i + 1 < lines.length && isMoney(lines[i + 1]) ? num(lines[i + 1]) : unit != null ? unit * qty : null;
      if (unit == null && amount != null) unit = amount / qty;
      items.push({ vendor: parts.length > 1 ? parts[0] : '', item: parts.length > 1 ? parts.slice(1).join(' ') : parts[0] || '', unitPrice: unit, qty, amount });
    }
    return finalize({
      orderNo, date, status, items, credit, shipping,
      subtotal: subtotal ?? null,
      total: tm ? num(tm[2]) : null,
      itemCount: tm ? +tm[1] : null,
    });
  }

  /** Fill derived fields so every order has month, counts and money totals. */
  function finalize(o) {
    const items = (o.items || []).map((l) => ({ ...l, qty: +l.qty || 1, unitPrice: +l.unitPrice || 0, amount: l.amount != null ? +l.amount : (+l.unitPrice || 0) * (+l.qty || 1) }));
    const sumItems = items.reduce((a, l) => a + l.amount, 0);
    const subtotal = o.subtotal != null ? +o.subtotal : sumItems;
    const credit = +o.credit || 0, shipping = +o.shipping || 0;
    return {
      ...o, items, subtotal, credit, shipping,
      total: o.total != null ? +o.total : Math.max(0, subtotal - credit + shipping),
      itemCount: o.itemCount != null ? +o.itemCount : items.reduce((a, l) => a + l.qty, 0),
      month: o.date ? o.date.slice(0, 7) : '',
      needsItems: items.length === 0,
    };
  }

  /** Insert or update by order number. Returns { ledger, added }. */
  function upsert(ledger, order) {
    const next = [...(ledger || [])];
    const i = next.findIndex((o) => o.orderNo === order.orderNo);
    if (i < 0) { next.push(order); return { ledger: next, added: true }; }
    const old = next[i];
    // Keep earlier details if the new capture is poorer (e.g. item list was collapsed this time).
    next[i] = { ...old, ...order, items: order.items.length ? order.items : old.items, needsItems: order.items.length ? false : old.needsItems };
    return { ledger: next, added: false };
  }

  function monthSummary(ledger) {
    const by = {};
    for (const o of ledger || []) {
      const m = o.month || '未知';
      const s = (by[m] = by[m] || { month: m, orders: 0, items: 0, subtotal: 0, credit: 0, shipping: 0, total: 0 });
      s.orders++; s.items += o.itemCount || 0; s.subtotal += o.subtotal || 0; s.credit += o.credit || 0; s.shipping += o.shipping || 0; s.total += o.total || 0;
    }
    return Object.values(by).sort((a, b) => b.month.localeCompare(a.month));
  }

  /** Excel serial number for a "YYYY-MM-DD HH:mm" wall-clock time (no time-zone shift). */
  function serial(d) {
    const m = String(d || '').match(/(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
    if (!m) return null;
    const days = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
    return days + ((+m[4] || 0) * 60 + (+m[5] || 0)) / 1440;
  }

  /**
   * Build the workbook: 月報 (monthly summary, formulas), one sheet per month (line items + totals),
   * 訂單 (one row per order), 明細 (one row per item).
   */
  function buildWorkbook(ledger, XLSX) {
    const orders = [...(ledger || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const months = [...new Set(orders.map((o) => o.month || '未知'))].sort();
    const NT = '"NT$"#,##0', DT = 'yyyy-mm-dd hh:mm';
    const S = (v) => ({ t: 's', v: v == null ? '' : String(v) });
    const N = (v, z) => (v == null || v === '' ? { t: 's', v: '' } : { t: 'n', v: +v, ...(z ? { z } : {}) });
    const D = (d) => { const v = serial(d); return v == null ? S(d || '') : { t: 'n', v, z: DT }; };
    const F = (f, v, z) => ({ t: 'n', f, v: v || 0, ...(z ? { z } : {}) });
    const B = (v) => ({ t: 's', v, s: { font: { bold: true } } });
    const sheet = (rows, widths, filter) => {
      const ws = {}; let maxC = 0;
      rows.forEach((r, R) => r.forEach((c, C) => { if (c == null) return; ws[XLSX.utils.encode_cell({ r: R, c: C })] = typeof c === 'object' ? c : typeof c === 'number' ? N(c) : S(c); maxC = Math.max(maxC, C); }));
      ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 0), c: maxC } });
      if (widths) ws['!cols'] = widths.map((w) => ({ wch: w }));
      if (filter && rows.length > 1) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: maxC } }) };
      return ws;
    };
    const Q = (name) => `'${name}'`;
    const sum = monthSummary(orders).reduce((a, s) => ((a[s.month] = s), a), {});

    // 訂單: A 訂單號碼 | B 月份 | C 訂單日期 | D 狀態 | E 件數 | F 商品金額 | G 購物金折抵 | H 運費 | I 實付 | J 品項
    const oRows = [['訂單號碼', '月份', '訂單日期', '狀態', '件數', '商品金額', '購物金折抵', '運費', '實付', '品項', '來源']];
    for (const o of orders) oRows.push([S(o.orderNo), S(o.month), D(o.date), S(o.status), N(o.itemCount), N(o.subtotal, NT), N(o.credit, NT), N(o.shipping, NT), N(o.total, NT), S(o.items.map((l) => `${l.vendor ? l.vendor + ' ' : ''}${l.item}×${l.qty}`).join('、') || '（品項未擷取）'), S(o.source || '')]);

    // 明細: A 訂單號碼 | B 訂單日期 | C 月份 | D 店家 | E 品項 | F 單價 | G 數量 | H 小計
    const dRows = [['訂單號碼', '訂單日期', '月份', '店家', '品項', '單價', '數量', '小計']];
    for (const o of orders) for (const l of o.items) dRows.push([S(o.orderNo), D(o.date), S(o.month), S(l.vendor), S(l.item), N(l.unitPrice, NT), N(l.qty), N(l.amount, NT)]);

    // 月報
    const O = Q('訂單');
    const mRows = [['月份', '訂單數', '件數', '商品金額', '購物金折抵', '運費', '實付']];
    months.slice().reverse().forEach((m) => {
      const r = mRows.length + 1, s = sum[m];
      mRows.push([S(m),
        F(`COUNTIF(${O}!B:B,A${r})`, s.orders),
        F(`SUMIF(${O}!B:B,A${r},${O}!E:E)`, s.items),
        F(`SUMIF(${O}!B:B,A${r},${O}!F:F)`, s.subtotal, NT),
        F(`SUMIF(${O}!B:B,A${r},${O}!G:G)`, s.credit, NT),
        F(`SUMIF(${O}!B:B,A${r},${O}!H:H)`, s.shipping, NT),
        F(`SUMIF(${O}!B:B,A${r},${O}!I:I)`, s.total, NT)]);
    });
    const last = mRows.length, tot = (k) => months.reduce((a, m) => a + sum[m][k], 0);
    if (months.length) mRows.push([B('合計'), F(`SUM(B2:B${last})`, tot('orders')), F(`SUM(C2:C${last})`, tot('items')), F(`SUM(D2:D${last})`, tot('subtotal'), NT), F(`SUM(E2:E${last})`, tot('credit'), NT), F(`SUM(F2:F${last})`, tot('shipping'), NT), F(`SUM(G2:G${last})`, tot('total'), NT)]);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet(mRows, [10, 8, 8, 12, 12, 10, 12]), '月報');
    for (const m of months.slice().reverse()) {
      const rows = [['訂單日期', '訂單號碼', '店家', '品項', '單價', '數量', '小計']];
      for (const o of orders.filter((x) => (x.month || '未知') === m)) {
        if (!o.items.length) rows.push([D(o.date), S(o.orderNo), S(''), S('（品項未擷取）'), N(''), N(o.itemCount), N(o.subtotal, NT)]);
        for (const l of o.items) rows.push([D(o.date), S(o.orderNo), S(l.vendor), S(l.item), N(l.unitPrice, NT), N(l.qty), N(l.amount, NT)]);
      }
      const n = rows.length, s = sum[m];
      rows.push([]);
      rows.push([null, null, null, B('商品金額'), null, F(`SUM(F2:F${n})`, s.items), F(`SUM(G2:G${n})`, s.subtotal, NT)]);
      rows.push([null, null, null, B('購物金折抵'), null, null, F(`SUMIF(${O}!B:B,"${m}",${O}!G:G)`, s.credit, NT)]);
      rows.push([null, null, null, B('運費'), null, null, F(`SUMIF(${O}!B:B,"${m}",${O}!H:H)`, s.shipping, NT)]);
      rows.push([null, null, null, B('實付'), null, null, F(`SUMIF(${O}!B:B,"${m}",${O}!I:I)`, s.total, NT)]);
      XLSX.utils.book_append_sheet(wb, sheet(rows, [17, 20, 14, 34, 9, 6, 10]), m);
    }
    XLSX.utils.book_append_sheet(wb, sheet(oRows, [20, 9, 17, 10, 6, 10, 11, 7, 9, 48, 8], true), '訂單');
    XLSX.utils.book_append_sheet(wb, sheet(dRows, [20, 17, 9, 14, 34, 9, 6, 10], true), '明細');
    return wb;
  }

  g.MTLedger = { parseOrderText, finalize, upsert, monthSummary, buildWorkbook, to24, serial };
})(typeof globalThis !== 'undefined' ? globalThis : self);
