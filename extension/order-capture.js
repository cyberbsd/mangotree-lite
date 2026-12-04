// Runs on https://www.mangotree.tw/orders/* (the confirmation page after checkout, and order pages opened
// from the member centre or the confirmation e-mail). Records the order into the local ledger.
(async () => {
  const S = chrome.storage.local;
  const read = () => MTLedger.parseOrderText(document.body ? document.body.innerText : '');
  let saved = '';

  const toast = (text, ok = true) => {
    let t = document.getElementById('mtl-ledger-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'mtl-ledger-toast';
      t.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:99999;padding:10px 14px;border-radius:10px;font:14px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.3)';
      document.documentElement.appendChild(t);
    }
    t.style.background = ok ? '#2e8b57' : '#b7791f';
    t.textContent = '📒 ' + text;
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.display = 'none'; }, 6000);
    t.style.display = 'block';
  };

  async function save(order) {
    const key = JSON.stringify([order.orderNo, order.items.length, order.total, order.status]);
    if (key === saved) return;
    saved = key;
    order = { ...order, source: 'page', url: location.origin + location.pathname, capturedAt: new Date().toISOString() };
    const { ledger = [], lastBasket, settings = {} } = await S.get(['ledger', 'lastBasket', 'settings']);
    const st = { ...MT.defaults, ...settings };
    const known = ledger.find((o) => o.orderNo === order.orderNo);
    // A basket ordered through the extension in the last 3 hours tells who ordered which line.
    if (!known && lastBasket && Date.now() - lastBasket.at < 3 * 3600e3 && order.items.length) {
      order.items = MTLedger.assignPersons(order.items, lastBasket.items);
      order.meal = (lastBasket.slotKey || '').split(':')[0]; order.mealDate = lastBasket.date;
    }
    if (!known) order.subsidyPer = !order.meal || st.subsidyMeals.includes(order.meal) ? st.subsidy : 0;
    const res = MTLedger.upsert(ledger, order);
    await S.set({ ledger: res.ledger });
    const what = order.items.map((l) => `${l.person ? l.person + '：' : ''}${l.item}×${l.qty}`).join('、');
    if (order.needsItems) toast(`已記錄訂單 ${order.orderNo}（實付 NT$${order.total}）。品項清單是收合的，展開後會自動補上。`, false);
    else toast(`${res.added ? '已記錄' : '已更新'}訂單 ${order.orderNo}：${what}，實付 NT$${order.total}`);
  }

  // The page is rendered client-side: poll until the order number and the item list are there.
  let order = null;
  for (let i = 0; i < 30; i++) {
    order = read();
    if (order.orderNo && order.items.length) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!order || !order.orderNo) return;
  await save(order);
  // Expanding a collapsed item list (or a status change) re-parses and fills in the details.
  let timer = null;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => { const o = read(); if (o.orderNo) save(o); }, 800);
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'aria-expanded'] });
})();
