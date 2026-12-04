// Order ledger: parse a mangotree.tw order page, keep a list of orders, split each order by person,
// apply the per-person company subsidy, build rows for Google Sheets and an .xlsx workbook.
// Plain script: used by the extension (content script, popup, service worker) and by Node (src/ledger.js).
(function (g) {
  const num = (s) => (s == null ? null : Number(String(s).replace(/[^\d.-]/g, '')) || 0);
  const pad = (n) => String(n).padStart(2, '0');
  const UNASSIGNED = '未指定';
  /** Dish name without the trailing "$96" price and without spaces: survives price changes and spacing. */
  const key = (s) => String(s || '').replace(/\s*\$?\s*\d+(\.\d+)?\s*$/, '').replace(/\s+/g, '').trim();

  /** "2026-12-03 03:59PM" / "2026-12-03 15:59" / "2026/12/3 15:59" → "2026-12-03 15:59" (Taipei wall clock). */
  function to24(s) {
    const m = String(s || '').match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})[\sT]*(\d{1,2}):(\d{2})\s*([AP]M)?/i);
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
    const items = (o.items || []).map((l) => ({ ...l, person: l.person || '', qty: +l.qty || 1, unitPrice: +l.unitPrice || 0, amount: l.amount != null ? +l.amount : (+l.unitPrice || 0) * (+l.qty || 1) }));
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

  /**
   * Give each order line a person, using a pool of lines that already know their person
   * (the basket that was ordered, or the previous version of the same order). The store merges the
   * same dish into one line, so a line of qty 2 ordered by two people is split into two lines.
   */
  function assignPersons(items, pool) {
    const left = (pool || []).filter((p) => p.person).map((p) => ({ name: key(p.itemName || p.item), vendor: p.vendorName || p.vendor || '', person: p.person, left: +p.qty || 1 }));
    const out = [];
    for (const l of items) {
      if (l.person) { out.push(l); continue; }
      let need = l.qty;
      const per = l.qty ? l.amount / l.qty : l.unitPrice;
      for (const p of left) {
        if (!need) break;
        if (p.left <= 0 || p.name !== key(l.item) || (p.vendor && l.vendor && p.vendor !== l.vendor)) continue;
        const take = Math.min(need, p.left);
        out.push({ ...l, qty: take, amount: per * take, person: p.person });
        p.left -= take; need -= take;
      }
      if (need) out.push({ ...l, qty: need, amount: per * need, person: '' });
    }
    return out;
  }

  /** Insert or update by order number, keeping what the user already set (people, subsidy, meal). Returns { ledger, added }. */
  function upsert(ledger, order) {
    const next = [...(ledger || [])];
    const i = next.findIndex((o) => o.orderNo === order.orderNo);
    if (i < 0) { next.push(order); return { ledger: next, added: true }; }
    const old = next[i];
    let items = order.items.length ? order.items : old.items;
    if (order.items.length && old.items.some((l) => l.person) && !order.items.some((l) => l.person)) {
      items = assignPersons(order.items, old.items.map((l) => ({ itemName: l.item, vendorName: l.vendor, person: l.person, qty: l.qty })));
    }
    next[i] = {
      ...old, ...order, items,
      needsItems: items.length === 0,
      meal: order.meal || old.meal, mealDate: order.mealDate || old.mealDate,
      subsidyPer: old.subsidyPer != null ? old.subsidyPer : order.subsidyPer,
      source: old.source === 'manual' && order.source === 'page' ? 'page' : order.source || old.source,
    };
    return { ledger: next, added: false };
  }

  /**
   * Per-person split of one order. Shipping is shared equally. The subsidy is per person per order,
   * capped at the order's subsidyPer (0 = not a subsidised meal). Unassigned lines get no subsidy.
   */
  function personSplit(order, defaultSubsidy = 150) {
    const cap = order.subsidyPer != null ? +order.subsidyPer : defaultSubsidy;
    const by = new Map();
    for (const l of order.items) {
      const p = l.person || UNASSIGNED;
      if (!by.has(p)) by.set(p, { person: p, amount: 0, items: [] });
      const r = by.get(p); r.amount += l.amount; r.items.push(`${l.item}×${l.qty}`);
    }
    const rows = [...by.values()];
    const ship = rows.length ? (order.shipping || 0) / rows.length : 0;
    return rows.map((r) => {
      const amount = Math.round((r.amount + ship) * 100) / 100;
      const subsidy = r.person === UNASSIGNED ? 0 : Math.min(cap, amount);
      return { ...r, amount, subsidy, self: Math.round((amount - subsidy) * 100) / 100 };
    });
  }

  function monthSummary(ledger, defaultSubsidy = 150) {
    const by = {};
    for (const o of ledger || []) {
      const m = o.month || '未知';
      const s = (by[m] = by[m] || { month: m, orders: 0, items: 0, subtotal: 0, credit: 0, shipping: 0, total: 0, subsidy: 0, self: 0, people: {} });
      s.orders++; s.items += o.itemCount || 0; s.subtotal += o.subtotal || 0; s.credit += o.credit || 0; s.shipping += o.shipping || 0; s.total += o.total || 0;
      for (const p of personSplit(o, defaultSubsidy)) {
        s.subsidy += p.subsidy; s.self += p.self;
        const q = (s.people[p.person] = s.people[p.person] || { person: p.person, times: 0, amount: 0, subsidy: 0, self: 0 });
        q.times++; q.amount += p.amount; q.subsidy += p.subsidy; q.self += p.self;
      }
    }
    return Object.values(by).sort((a, b) => b.month.localeCompare(a.month));
  }

  // ---------- rows shared by Google Sheets and the .xlsx ----------
  const HEADERS = {
    orders: ['訂單號碼', '月份', '訂單日期', '餐別', '狀態', '件數', '商品金額', '購物金折抵', '運費', '實付', '補助上限/人', '人數', '公司補助', '自付', '品項'],
    persons: ['訂單日期', '月份', '訂單號碼', '人員', '金額', '公司補助', '自付', '品項', '餐別'],
    lines: ['訂單號碼', '訂單日期', '月份', '人員', '店家', '品項', '單價', '數量', '小計'],
  };
  const MEAL = { lunch: '午餐', tea: '下午茶', 'dinner-early': '晚餐早點拿', 'dinner-late': '晚餐晚點拿' };

  /** Row arrays for one order, in HEADERS order. Dates stay "YYYY-MM-DD HH:mm" strings. */
  function rowsFor(o, defaultSubsidy = 150) {
    const split = personSplit(o, defaultSubsidy);
    const cap = o.subsidyPer != null ? +o.subsidyPer : defaultSubsidy;
    const meal = MEAL[o.meal] || '';
    return {
      orders: [[o.orderNo, o.month, o.date, meal, o.status || '', o.itemCount, o.subtotal, o.credit, o.shipping, o.total, cap,
        split.filter((p) => p.person !== UNASSIGNED).length, split.reduce((a, p) => a + p.subsidy, 0), split.reduce((a, p) => a + p.self, 0),
        o.items.map((l) => `${l.person ? l.person + '：' : ''}${l.item}×${l.qty}`).join('、') || '（品項未擷取）']],
      persons: split.map((p) => [o.date, o.month, o.orderNo, p.person, p.amount, p.subsidy, p.self, p.items.join('、'), meal]),
      lines: o.items.map((l) => [o.orderNo, o.date, o.month, l.person || UNASSIGNED, l.vendor, l.item, l.unitPrice, l.qty, l.amount]),
    };
  }

  /** Excel serial number for a "YYYY-MM-DD HH:mm" wall-clock time (no time-zone shift). */
  function serial(d) {
    const m = String(d || '').match(/(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
    if (!m) return null;
    const days = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
    return days + ((+m[4] || 0) * 60 + (+m[5] || 0)) / 1440;
  }

  /**
   * Workbook: 月報 (per month and per person per month, formulas), one sheet per month (lines),
   * 人員帳 (one row per person per order), 訂單, 明細.
   */
  function buildWorkbook(ledger, XLSX, defaultSubsidy = 150) {
    const orders = [...(ledger || [])].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const months = [...new Set(orders.map((o) => o.month || '未知'))].sort().reverse();
    const sum = monthSummary(orders, defaultSubsidy).reduce((a, s) => ((a[s.month] = s), a), {});
    const NT = '"NT$"#,##0', DT = 'yyyy-mm-dd hh:mm';
    const MONEY = new Set(['商品金額', '購物金折抵', '運費', '實付', '補助上限/人', '公司補助', '自付', '金額', '單價', '小計']);
    const DATE = new Set(['訂單日期']);
    const S = (v) => ({ t: 's', v: v == null ? '' : String(v) });
    const cell = (h, v) => {
      if (DATE.has(h)) { const n = serial(v); return n == null ? S(v) : { t: 'n', v: n, z: DT }; }
      if (typeof v === 'number') return { t: 'n', v, ...(MONEY.has(h) ? { z: NT } : {}) };
      return S(v);
    };
    const F = (f, v, money) => ({ t: 'n', f, v: v || 0, ...(money ? { z: NT } : {}) });
    const sheet = (rows, widths, filter) => {
      const ws = {}; let maxC = 0;
      rows.forEach((r, R) => r.forEach((c, C) => { if (c == null) return; ws[XLSX.utils.encode_cell({ r: R, c: C })] = typeof c === 'object' ? c : typeof c === 'number' ? { t: 'n', v: c } : S(c); maxC = Math.max(maxC, C); }));
      ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 0), c: maxC } });
      if (widths) ws['!cols'] = widths.map((w) => ({ wch: w }));
      if (filter && rows.length > 1) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: maxC } }) };
      return ws;
    };
    const table = (name) => {
      const rows = [HEADERS[name].map(S)];
      for (const o of orders) for (const r of rowsFor(o, defaultSubsidy)[name]) rows.push(r.map((v, i) => cell(HEADERS[name][i], v)));
      return rows;
    };
    const P = "'人員帳'", O = "'訂單'";

    // 月報: block 1 per month, block 2 per person per month (both SUMIFS over 人員帳 / 訂單)
    const m = [[S('月份'), S('訂單數'), S('商品金額'), S('購物金折抵'), S('實付'), S('公司補助'), S('自付')]];
    months.forEach((mo) => {
      const r = m.length + 1, s = sum[mo];
      m.push([S(mo), F(`COUNTIF(${O}!B:B,A${r})`, s.orders), F(`SUMIF(${O}!B:B,A${r},${O}!G:G)`, s.subtotal, 1), F(`SUMIF(${O}!B:B,A${r},${O}!H:H)`, s.credit, 1),
        F(`SUMIF(${O}!B:B,A${r},${O}!J:J)`, s.total, 1), F(`SUMIF(${P}!B:B,A${r},${P}!F:F)`, s.subsidy, 1), F(`SUMIF(${P}!B:B,A${r},${P}!G:G)`, s.self, 1)]);
    });
    m.push([]);
    m.push([S('月份'), S('人員'), S('次數'), S('金額'), S('公司補助'), S('自付')]);
    for (const mo of months) for (const p of Object.values(sum[mo].people).sort((a, b) => a.person.localeCompare(b.person))) {
      const r = m.length + 1;
      m.push([S(mo), S(p.person), F(`COUNTIFS(${P}!B:B,A${r},${P}!D:D,B${r})`, p.times), F(`SUMIFS(${P}!E:E,${P}!B:B,A${r},${P}!D:D,B${r})`, p.amount, 1),
        F(`SUMIFS(${P}!F:F,${P}!B:B,A${r},${P}!D:D,B${r})`, p.subsidy, 1), F(`SUMIFS(${P}!G:G,${P}!B:B,A${r},${P}!D:D,B${r})`, p.self, 1)]);
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet(m, [10, 10, 8, 12, 12, 12, 12]), '月報');
    for (const mo of months) {
      const rows = [['訂單日期', '訂單號碼', '人員', '店家', '品項', '單價', '數量', '小計'].map(S)];
      for (const o of orders.filter((x) => (x.month || '未知') === mo)) {
        if (!o.items.length) rows.push([cell('訂單日期', o.date), S(o.orderNo), S(UNASSIGNED), S(''), S('（品項未擷取）'), null, { t: 'n', v: o.itemCount }, cell('小計', o.subtotal)]);
        for (const l of o.items) rows.push([cell('訂單日期', o.date), S(o.orderNo), S(l.person || UNASSIGNED), S(l.vendor), S(l.item), cell('單價', l.unitPrice), { t: 'n', v: l.qty }, cell('小計', l.amount)]);
      }
      const n = rows.length, s = sum[mo];
      rows.push([]);
      rows.push([null, null, null, null, S('商品金額'), null, F(`SUM(G2:G${n})`, s.items), F(`SUM(H2:H${n})`, s.subtotal, 1)]);
      rows.push([null, null, null, null, S('公司補助'), null, null, F(`SUMIF(${P}!B:B,"${mo}",${P}!F:F)`, s.subsidy, 1)]);
      rows.push([null, null, null, null, S('自付'), null, null, F(`SUMIF(${P}!B:B,"${mo}",${P}!G:G)`, s.self, 1)]);
      XLSX.utils.book_append_sheet(wb, sheet(rows, [17, 20, 10, 14, 34, 9, 6, 10]), mo);
    }
    XLSX.utils.book_append_sheet(wb, sheet(table('persons'), [17, 9, 20, 10, 10, 10, 10, 40, 11], true), '人員帳');
    XLSX.utils.book_append_sheet(wb, sheet(table('orders'), [20, 9, 17, 11, 10, 6, 10, 11, 7, 9, 11, 6, 10, 10, 48], true), '訂單');
    XLSX.utils.book_append_sheet(wb, sheet(table('lines'), [20, 17, 9, 10, 14, 34, 9, 6, 10], true), '明細');
    return wb;
  }

  g.MTLedger = { parseOrderText, finalize, assignPersons, upsert, personSplit, monthSummary, rowsFor, buildWorkbook, to24, serial, key, HEADERS, UNASSIGNED };
})(typeof globalThis !== 'undefined' ? globalThis : self);
