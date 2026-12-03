// 📒 ledger panel in the popup: monthly totals, per-order list, manual entry, Excel export, JSON backup.
(() => {
  const $ = (s) => document.querySelector(s);
  const S = chrome.storage.local;
  const NT = (n) => 'NT$' + Number(n || 0).toLocaleString('en-US');
  let month = null;

  const getLedger = async () => (await S.get('ledger')).ledger || [];
  const setLedger = (ledger) => S.set({ ledger });

  async function render() {
    const ledger = await getLedger();
    const months = MTLedger.monthSummary(ledger);
    if (!months.find((m) => m.month === month)) month = months[0]?.month || null;
    $('#lg-months').innerHTML = months.map((m) => `<div class="tab ${m.month === month ? 'active' : ''}" data-m="${m.month}">${m.month} · ${m.orders} 筆 · ${NT(m.subtotal)}</div>`).join('');
    $('#lg-months').querySelectorAll('.tab').forEach((t) => (t.onclick = () => { month = t.dataset.m; render(); }));
    if (!month) { $('#lg-body').innerHTML = '<div class="empty">還沒有訂單紀錄。<br>下單後打開訂單頁面會自動記錄，或按「＋ 手動新增」。</div>'; return; }
    const m = months.find((x) => x.month === month);
    const orders = ledger.filter((o) => (o.month || '未知') === month).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    $('#lg-body').innerHTML = `
      <div class="sum"><div>訂單<b>${m.orders} 筆</b></div><div>件數<b>${m.items}</b></div><div>商品金額<b>${NT(m.subtotal)}</b></div>
      <div>購物金折抵<b>${NT(m.credit)}</b></div><div>運費<b>${NT(m.shipping)}</b></div><div>實付<b>${NT(m.total)}</b></div></div>
      ${orders.map((o) => `<div class="card ord"><div class="vendor"><span>${(o.date || '').slice(5)} <small>#${o.orderNo}${o.status ? ' · ' + o.status : ''}</small></span><button class="sm" data-del="${o.orderNo}" title="刪除這筆">🗑</button></div>
        ${o.items.length ? o.items.map((l) => `<div class="item"><span class="n">${l.vendor ? l.vendor + ' · ' : ''}${l.item}</span><span class="p">${NT(l.unitPrice)} ×${l.qty}</span></div>`).join('') : '<div class="q">（品項未擷取：重新打開這筆訂單的頁面並展開商品清單）</div>'}
        <div class="meta">商品 ${NT(o.subtotal)}${o.credit ? ' · 購物金 −' + NT(o.credit) : ''}${o.shipping ? ' · 運費 ' + NT(o.shipping) : ''} · <b>實付 ${NT(o.total)}</b> · ${o.source === 'page' ? '自動擷取' : '手動'}</div></div>`).join('')}`;
    $('#lg-body').querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      if (!confirm(`刪除訂單 ${b.dataset.del}？`)) return;
      await setLedger((await getLedger()).filter((o) => o.orderNo !== b.dataset.del)); render();
    }));
  }

  function download(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  $('#ledger-btn').onclick = () => { const on = document.body.classList.toggle('ledger-mode'); $('#ledger').hidden = !on; if (on) render(); };
  $('#lg-export').onclick = async () => {
    const ledger = await getLedger();
    if (!ledger.length) { alert('帳本是空的'); return; }
    const data = XLSX.write(MTLedger.buildWorkbook(ledger, XLSX), { type: 'array', bookType: 'xlsx', compression: true });
    const stamp = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
    download(`mangotree-ledger-${stamp}.xlsx`, new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  };
  $('#lg-backup').onclick = async () => download(`mangotree-ledger-${Date.now()}.json`, new Blob([JSON.stringify({ ledger: await getLedger() }, null, 1)], { type: 'application/json' }));
  $('#lg-import').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const src = JSON.parse(await f.text()); let ledger = await getLedger(), n = 0;
      for (const o of src.ledger || src) { ({ ledger } = MTLedger.upsert(ledger, MTLedger.finalize(o))); n++; }
      await setLedger(ledger); alert(`匯入 ${n} 筆`); render();
    } catch (err) { alert('匯入失敗：' + err.message); }
    e.target.value = '';
  };

  // Manual entry (for orders placed on the phone). Same order number = another line on that order.
  $('#lg-add-btn').onclick = () => {
    const f = $('#lg-form'); f.hidden = !f.hidden;
    if (!f.hidden) $('#f-date').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16);   // Taipei now
  };
  $('#f-cancel').onclick = () => { $('#lg-form').hidden = true; };
  $('#lg-form').onsubmit = async (e) => {
    e.preventDefault();
    const date = MTLedger.to24($('#f-date').value.replace('T', ' '));
    const orderNo = $('#f-order').value.trim() || `M${date.replace(/\D/g, '')}`;
    let ledger = await getLedger();
    const old = ledger.find((o) => o.orderNo === orderNo);
    const order = MTLedger.finalize({
      orderNo, date: old?.date || date, status: old?.status || '', source: old?.source || 'manual',
      items: [...(old?.items || []), { vendor: $('#f-vendor').value.trim(), item: $('#f-item').value.trim(), unitPrice: +$('#f-price').value, qty: +$('#f-qty').value || 1 }],
      credit: +$('#f-credit').value || old?.credit || 0, shipping: +$('#f-ship').value || old?.shipping || 0,
    });
    ({ ledger } = MTLedger.upsert(ledger, order));
    await setLedger(ledger);
    month = order.month; $('#lg-form').reset(); $('#lg-form').hidden = true; render();
  };
  chrome.storage.onChanged.addListener((c) => { if (c.ledger && document.body.classList.contains('ledger-mode')) render(); });
})();
