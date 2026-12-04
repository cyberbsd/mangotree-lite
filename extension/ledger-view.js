// 📒 ledger panel in the popup: monthly totals (per person: company subsidy vs self-paid), per-order list
// with who-ordered-what, manual entry, Excel export, JSON backup, Google Sheets sync status.
(() => {
  const $ = (s) => document.querySelector(s);
  const S = chrome.storage.local;
  const NT = (n) => 'NT$' + Number(n || 0).toLocaleString('en-US');
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  let month = null;

  const getLedger = async () => (await S.get('ledger')).ledger || [];
  const setLedger = (ledger) => S.set({ ledger });
  const getSettings = async () => ({ ...MT.defaults, ...((await S.get('settings')).settings || {}) });
  /** Change one order in place and save. */
  async function edit(orderNo, fn) {
    const ledger = await getLedger();
    const i = ledger.findIndex((o) => o.orderNo === orderNo);
    if (i < 0) return;
    const o = structuredClone(ledger[i]);
    fn(o);
    ledger[i] = MTLedger.finalize(o);
    await setLedger(ledger);
  }

  async function renderSync() {
    const st = await getSettings();
    if (!st.sheetUrl) { $('#lg-sync').innerHTML = 'Google Sheets：未設定（⚙ 設定）'; return; }
    const { sheetStatus: s } = await S.get('sheetStatus');
    const when = s ? new Date(s.at).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
    $('#lg-sync').innerHTML = `Google Sheets：${!s ? '尚未同步' : s.ok ? `✅ ${when} 已同步` : `❌ ${when} ${esc(s.error)}`} <button class="sm" id="lg-sync-now">立即同步</button>`;
    $('#lg-sync-now').onclick = () => { $('#lg-sync-now').disabled = true; chrome.runtime.sendMessage({ type: 'sheetSync' }, () => renderSync()); };
  }

  async function render() {
    const [ledger, st] = await Promise.all([getLedger(), getSettings()]);
    renderSync();
    $('#f-people').innerHTML = st.people.map((p) => `<option value="${esc(p)}">`).join('');
    const months = MTLedger.monthSummary(ledger, st.subsidy);
    if (!months.find((m) => m.month === month)) month = months[0]?.month || null;
    $('#lg-months').innerHTML = months.map((m) => `<div class="tab ${m.month === month ? 'active' : ''}" data-m="${m.month}">${m.month} · ${m.orders} 筆 · ${NT(m.subtotal)}</div>`).join('');
    $('#lg-months').querySelectorAll('.tab').forEach((t) => (t.onclick = () => { month = t.dataset.m; render(); }));
    if (!month) { $('#lg-body').innerHTML = '<div class="empty">還沒有訂單紀錄。<br>下單後打開訂單頁面會自動記錄，或按「＋ 手動新增」。</div>'; return; }
    const m = months.find((x) => x.month === month);
    const orders = ledger.filter((o) => (o.month || '未知') === month).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const ppl = Object.values(m.people).sort((a, b) => (a.person === MTLedger.UNASSIGNED) - (b.person === MTLedger.UNASSIGNED) || a.person.localeCompare(b.person));
    const who = (o, l, i) => `<select class="who" data-o="${esc(o.orderNo)}" data-i="${i}">${['', ...new Set([...st.people, l.person || ''])].map((p) => `<option value="${esc(p)}" ${p === (l.person || '') ? 'selected' : ''}>${p ? esc(p) : '未指定'}</option>`).join('')}</select>`;
    $('#lg-body').innerHTML = `
      <div class="sum"><div>訂單<b>${m.orders} 筆</b></div><div>商品金額<b>${NT(m.subtotal)}</b></div><div>實付<b>${NT(m.total)}</b></div>
      <div>公司補助<b>${NT(m.subsidy)}</b></div><div>自付<b>${NT(m.self)}</b></div><div>購物金折抵<b>${NT(m.credit)}</b></div></div>
      ${ppl.length ? `<table class="ppl"><tr><th>人員</th><th>次數</th><th>金額</th><th>補助</th><th>自付</th></tr>${ppl.map((p) => `<tr><td>${esc(p.person)}</td><td>${p.times}</td><td>${NT(p.amount)}</td><td>${NT(p.subsidy)}</td><td class="${p.self ? 'self' : ''}">${NT(p.self)}</td></tr>`).join('')}</table>` : ''}
      ${orders.map((o) => {
        const cap = o.subsidyPer != null ? +o.subsidyPer : st.subsidy;
        const split = MTLedger.personSplit(o, st.subsidy);
        return `<div class="card ord"><div class="vendor"><span>${(o.date || '').slice(5)} <small>#${o.orderNo}${o.status ? ' · ' + esc(o.status) : ''}</small></span>
          <span><label class="q" title="這筆是否套用公司補助（每人上限 ${NT(st.subsidy)}）"><input type="checkbox" data-sub="${esc(o.orderNo)}" ${cap > 0 ? 'checked' : ''}> 補助${cap > 0 ? ' ' + cap : ''}</label> <button class="sm" data-del="${esc(o.orderNo)}" title="刪除這筆">🗑</button></span></div>
        ${o.items.length ? o.items.map((l, i) => `<div class="item">${who(o, l, i)}<span class="n">${l.vendor ? esc(l.vendor) + ' · ' : ''}${esc(l.item)}</span><span class="p">${NT(l.unitPrice)} ×${l.qty}</span>${l.qty > 1 ? `<button class="sm" data-split="${esc(o.orderNo)}" data-i="${i}" title="拆一份給別人">✂</button>` : ''}</div>`).join('') : '<div class="q">（品項未擷取：重新打開這筆訂單的頁面並展開商品清單）</div>'}
        ${split.length && (split.length > 1 || split[0].person !== MTLedger.UNASSIGNED) ? split.map((p) => `<div class="pp"><b>${esc(p.person)}</b> ${NT(p.amount)} · 補助 ${NT(p.subsidy)} · <span class="${p.self ? 'self' : ''}">自付 ${NT(p.self)}</span></div>`).join('') : ''}
        <div class="meta">商品 ${NT(o.subtotal)}${o.credit ? ' · 購物金 −' + NT(o.credit) : ''}${o.shipping ? ' · 運費 ' + NT(o.shipping) : ''} · <b>實付 ${NT(o.total)}</b> · ${o.source === 'page' ? '自動擷取' : '手動'}</div></div>`;
      }).join('')}`;
    const body = $('#lg-body');
    body.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      if (!confirm(`刪除訂單 ${b.dataset.del}？`)) return;
      await setLedger((await getLedger()).filter((o) => o.orderNo !== b.dataset.del));
    }));
    body.querySelectorAll('select.who').forEach((x) => (x.onchange = () => edit(x.dataset.o, (o) => { o.items[+x.dataset.i].person = x.value; })));
    body.querySelectorAll('[data-split]').forEach((b) => (b.onclick = () => edit(b.dataset.split, (o) => {
      // The store merges the same dish into one line; take one portion off so it can go to someone else.
      const i = +b.dataset.i, l = o.items[i], per = l.amount / l.qty;
      o.items.splice(i, 1, { ...l, qty: l.qty - 1, amount: per * (l.qty - 1) }, { ...l, qty: 1, amount: per, person: '' });
    })));
    body.querySelectorAll('[data-sub]').forEach((c) => (c.onchange = () => edit(c.dataset.sub, (o) => { o.subsidyPer = c.checked ? st.subsidy : 0; })));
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
    const data = XLSX.write(MTLedger.buildWorkbook(ledger, XLSX, (await getSettings()).subsidy), { type: 'array', bookType: 'xlsx', compression: true });
    const stamp = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
    download(`mangotree-ledger-${stamp}.xlsx`, new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  };
  $('#lg-backup').onclick = async () => download(`mangotree-ledger-${Date.now()}.json`, new Blob([JSON.stringify({ ledger: await getLedger() }, null, 1)], { type: 'application/json' }));
  $('#lg-import').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const src = JSON.parse(await f.text()); let ledger = await getLedger(), n = 0;
      for (const o of src.ledger || src) { ({ ledger } = MTLedger.upsert(ledger, MTLedger.finalize(o))); n++; }
      await setLedger(ledger); alert(`匯入 ${n} 筆`);
    } catch (err) { alert('匯入失敗：' + err.message); }
    e.target.value = '';
  };

  // Manual entry (orders placed on the phone). Same order number = another line on that order.
  $('#lg-add-btn').onclick = async () => {
    const f = $('#lg-form'); f.hidden = !f.hidden;
    if (!f.hidden) { $('#f-date').value = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 16); $('#f-person').value = (await S.get('who')).who || (await getSettings()).me; }
  };
  $('#f-cancel').onclick = () => { $('#lg-form').hidden = true; };
  $('#lg-form').onsubmit = async (e) => {
    e.preventDefault();
    const st = await getSettings();
    const date = MTLedger.to24($('#f-date').value.replace('T', ' '));
    const orderNo = $('#f-order').value.trim() || `M${date.replace(/\D/g, '')}`;
    let ledger = await getLedger();
    const old = ledger.find((o) => o.orderNo === orderNo);
    const order = MTLedger.finalize({
      orderNo, date: old?.date || date, status: old?.status || '', source: old?.source || 'manual',
      items: [...(old?.items || []), { person: $('#f-person').value.trim(), vendor: $('#f-vendor').value.trim(), item: $('#f-item').value.trim(), unitPrice: +$('#f-price').value, qty: +$('#f-qty').value || 1 }],
      credit: +$('#f-credit').value || old?.credit || 0, shipping: +$('#f-ship').value || old?.shipping || 0,
      subsidyPer: old ? old.subsidyPer : st.subsidy,
    });
    ({ ledger } = MTLedger.upsert(ledger, order));
    await setLedger(ledger);
    month = order.month; $('#lg-form').reset(); $('#lg-form').hidden = true;
  };
  chrome.storage.onChanged.addListener((c) => {
    if (!document.body.classList.contains('ledger-mode')) return;
    if (c.ledger || c.settings) render(); else if (c.sheetStatus) renderSync();
  });
})();
