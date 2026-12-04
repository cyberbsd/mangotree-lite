const $ = (s) => document.querySelector(s);
const S = chrome.storage.local;
const mealBoxes = (id, sel) => { $('#' + id).innerHTML = Object.entries(MT.meals).map(([k, m]) => `<label><input type="checkbox" name="${id}" value="${k}" ${sel.includes(k) ? 'checked' : ''}> ${m.label}</label>`).join(''); };
const checked = (id) => [...document.querySelectorAll(`input[name="${id}"]:checked`)].map((i) => i.value);
(async () => {
  const st = { ...MT.defaults, ...((await S.get('settings')).settings || {}) };
  mealBoxes('scrapeMeals', st.scrapeMeals); mealBoxes('remindMeals', st.remindMeals); mealBoxes('subsidyMeals', st.subsidyMeals);
  $('#people').value = (st.people || []).join('\n'); for (const k of ['me', 'subsidy', 'sheetUrl', 'sheetToken']) $('#' + k).value = st[k];
  for (const k of ['menuUrl', 'scrapeEveryMin', 'minutesBeforeClose', 'note']) $('#' + k).value = st[k];
  for (const k of ['remindOnOpen', 'autoSubmit', 'recordNet']) $('#' + k).checked = !!st[k];
  $('#save').onclick = async () => {
    const settings = { scrapeMeals: checked('scrapeMeals'), remindMeals: checked('remindMeals'), menuUrl: $('#menuUrl').value.trim(), scrapeEveryMin: +$('#scrapeEveryMin').value || 30, minutesBeforeClose: +$('#minutesBeforeClose').value || 45, note: $('#note').value, remindOnOpen: $('#remindOnOpen').checked, autoSubmit: $('#autoSubmit').checked, recordNet: $('#recordNet').checked,
      people: [...new Set($('#people').value.split(/\n|,|、/).map((x) => x.trim()).filter(Boolean))], me: $('#me').value.trim(), subsidy: $('#subsidy').value === '' ? 150 : +$('#subsidy').value, subsidyMeals: checked('subsidyMeals'), sheetUrl: $('#sheetUrl').value.trim(), sheetToken: $('#sheetToken').value.trim() };
    await S.set({ settings }); $('#msg').textContent = '已儲存'; setTimeout(() => ($('#msg').textContent = ''), 1500);
  };
  const syncMsg = (t) => { $('#sync-msg').textContent = t; };
  $('#test').onclick = () => { syncMsg('連線中…'); chrome.runtime.sendMessage({ type: 'sheetPing', url: $('#sheetUrl').value.trim(), token: $('#sheetToken').value.trim() }, (r) => syncMsg(r && r.ok ? `✅ 已連上「${r.spreadsheet}」` : `❌ ${r ? r.error : '沒有回應'}`)); };
  $('#resync').onclick = () => { syncMsg('同步中…'); chrome.runtime.sendMessage({ type: 'sheetSync', force: true }, (r) => syncMsg(r && r.ok ? `✅ 已同步 ${r.upserted} 筆` : `❌ ${r ? r.error || '未設定網址' : '沒有回應'}`)); };
  $('#dump').onclick = async () => {
    const { netlog = [], pending, orders = [] } = await S.get(['netlog', 'pending', 'orders']);
    const blob = new Blob([JSON.stringify({ netlog, pending, orders }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `mangotree-lite-log-${Date.now()}.json`; a.click();
  };
})();
