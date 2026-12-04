# mangotree-lite

A thin local wrapper around [mangotree.tw](https://www.mangotree.tw/) that only shows **工業東一區**:
one screen with today's / tomorrow's vendors and dishes, a ⭐ favorites list for one-tap reorders,
and reminders when the ordering window opens or is about to close.

It does not replace the official site. Menu data comes from the public category/product pages;
the actual order still goes through mangotree.tw's own cart and checkout (login enforced there).

## Setup

```bash
npm install
npx playwright install chromium     # once; skip if you set MT_CHROME_PATH to an existing Chrome
cp .env.example .env                # fill MT_EMAIL / MT_PASSWORD, optional NTFY_TOPIC or Telegram
npm start                           # http://localhost:3456
```

First start scrapes the menu (≈1–2 min, roughly 50 page loads), then re-scrapes every
`scrapeEveryMinutes` (config.json) and evaluates reminders every minute while it runs.

## How ordering works

Pick a dish → **訂**. Three ways to finish:

1. **用 Playwright 下單** – opens a visible Chromium using the saved profile (`./profile`), logs in with
   the credentials from `.env` if needed, selects the variation, adds to cart and lands on `/checkout`.
   By default it stops there so you press the final button yourself; tick **自動送出訂單** to let it try.
   Tick **記錄 API** to dump every XHR the storefront makes into `data/netlog-*.jsonl`
   (useful to tighten the selectors / switch to direct API calls later).
2. **複製 Claude in Chrome 指令** – copies a short instruction you paste into Claude in Chrome, which
   then orders inside your own logged-in Chrome (no stored password, no captcha issues). Press
   **我已手動訂好** afterwards so reminders go quiet for that slot.
3. **開官網商品頁** – plain deep link to the vendor page.

## Reminders

`config.json → reminders`:

| key | meaning |
|---|---|
| `meals` | which meals to nag about (`lunch`, `tea`, `dinner-early`, `dinner-late`) |
| `onOpen` | notify when a slot opens (lunch for day D opens at 16:00 on D-1) |
| `minutesBeforeClose` | notify N min before the cutoff (lunch cutoff is 09:50 on day D) if nothing was ordered |
| `quietIfOrdered` | skip when an order for that slot/date is recorded in `data/orders.json` |

Window times are read from each vendor's `available_start_time` / `available_end_time`, so they track
whatever the store sets. Channels: [ntfy](https://ntfy.sh) topic (phone push, zero setup) and/or a
Telegram bot. LINE Notify was shut down in 2025, so it is not an option.

Keep `npm start` running (pm2, a login item, or Task Scheduler) or run `npm run remind` from cron.

## CLI

```bash
npm run scrape -- --meals lunch,tea      # refresh data/menu.json
npm run login                            # one-off interactive login into ./profile
npm run remind                           # evaluate reminders once
node src/cli.js order --url <vendor product url> --item "精緻燒肉飯 $85" --qty 1 [--auto] [--record]
```

## Notes

* Category slugs are stable per weekday (`gongye-e-1-<mon|tues|wed|thur|fri>-<lunch|afternoon-tea|dinner-early|dinner-late>`);
  the actual date is parsed from the page title, e.g. `(午)(工業東一區) 10/30(五)`.
* Plain `curl` gets SHOPLINE's "site busy" shield page, which is why scraping goes through a real browser.
* The store has reCAPTCHA Enterprise on login. If automated login is challenged, finish it once in the
  visible window; the session cookie then lives in `./profile`.
* Checkout selectors in `src/order.js` for the final submit button are best-effort (the checkout page
  needs a login to inspect). Run one order with **記錄 API** and adjust if needed.

## Chrome / Edge extension (one-click order)

`extension/` is a Manifest V3 extension that does the whole thing inside your own logged-in browser:
no stored password, no captcha, no Playwright.

Install: `chrome://extensions` (or `edge://extensions`) → Developer mode → **Load unpacked** → pick the
`extension` folder. Pin the 🥭 icon.

* **Popup**: same one-screen menu (tabs per meal/date, vendors → dishes with stock, ⭐ favorites).
  First open scrapes the menu itself (≈1 min); afterwards every 30 min via `chrome.alarms`.
  In ⚙ settings you can instead point it at the GitHub Pages `menu.json` to skip self-scraping.
* **訂** opens the vendor page with a marker, and the content script drives SHOPLINE's own AngularJS
  controller (`variationName[i]` → `onVariationChanged(i)` → `addItemQuantity` → `addItemToCart()`),
  then goes to `/checkout`, fills the 注意事項 textarea with your note and ticks any agreement box.
  By default it stops there; you press the final button. Enable **自動按最後的送出按鈕** once you've
  seen the flow work.
* **Reminders** are Chrome notifications (works while the browser is running): on window open and
  N minutes before cutoff, silenced once an order for that slot is recorded.
* **記錄官網 API 呼叫** logs the storefront's XHR/fetch calls; **匯出紀錄** downloads them as JSON.
  Send that file if the add-to-cart step misbehaves and the selectors need adjusting.

Phones: Chrome on Android/iOS has no extensions, so colleagues on phones use the GitHub Pages site.

## Weekly rotation

MangoTree publishes the next week's vendors every Saturday, with new product IDs. Favorites are
therefore matched by vendor **name** + dish name with the trailing price ignored, so "精緻燒肉飯 $85"
still matches next week's "精緻燒肉飯 $90". When a new week's menu appears, the reminder job sends one
notice listing which days your favorites are on; `data/state.json` (committed by the workflow) remembers
the last week seen.

## Basket (multiple items per order)

Tap **＋** on any dish (any vendor, same day) to put it in the 🧺 basket; **−** removes. **一次結帳** adds
every line to the mangotree.tw cart vendor by vendor, then opens checkout once. **存成常點組合** saves the
whole basket under a name (e.g. 平常午餐); next week one tap on **放入籃子** refills it, and lines that are
missing that day are flagged instead of silently dropped. The local server's `/api/order` takes the same
`items[]` shape for the Playwright path.

## Slot selection

Tabs are listed in the order they close. Slots whose cutoff has passed are hidden behind an **已截止 N**
chip (tap to show them dimmed). On open, the page and the popup select the open slot that closes
soonest, or, if nothing is open, the one that opens next. The selection is re-evaluated every minute,
so a slot that closes while the page is open drops out. A `#lunch:wed` deep link from a reminder is
honoured once and then removed from the URL. Basket lines for an expired slot are discarded.

## Order ledger (訂單帳本)

Records order number, date, items, price, store credit and amount paid, with a monthly summary.
The ledger stays local (extension storage, or `data/ledger.json` for the CLI). It is never committed:
this repository is public.

* **Automatic:** whenever an order page `www.mangotree.tw/orders/...` opens in Chrome with the extension,
  the order is parsed and stored (toast 📒 at the bottom). That covers the confirmation page after checkout
  and any order opened from the member centre or the confirmation e-mail, so phone orders are picked up
  by opening them once on the desktop. A collapsed item list is filled in as soon as it is expanded.
* **Popup 📒:** month tabs, totals (訂單 / 件數 / 商品金額 / 購物金折抵 / 運費 / 實付), each order with its
  lines, **＋ 手動新增** (same order number adds another line), **匯出 Excel**, JSON backup / import.
* **Excel layout:** `月報` (per month and per person per month, COUNTIF/SUMIF formulas), one sheet per
  month (line items with 人員), `人員帳` (one row per person per order: 金額 / 公司補助 / 自付), `訂單`
  (one row per order), `明細` (one row per item).
  Order numbers are stored as text so Excel keeps all 17 digits.
* **CLI:**

```bash
node src/ledger.js add --order 20261203075952668 --date "2026-12-03 03:59PM" --vendor 祿哥乾拌麵 \
  --item '椒麻有機皮蛋肉臊麵(招牌推薦) $96' --price 96 --credit 96 --status 訂單處理中 --person 阿明 [--subsidy 0]
node src/ledger.js import mangotree-ledger-<ts>.json   # merge a backup exported from the extension
node src/ledger.js list
node src/ledger.js export                              # → data/ledger.xlsx
```

## Shared account: per-person subsidy (加班便當)

For overtime dinners ordered on one shared account, with several people on one order and a company
subsidy per person (default NT$150, the rest self-paid):

1. ⚙ 設定 → **訂餐人員** (one name per line), **預設人員**, **公司補助** (NT$ per person per order) and
   **補助適用餐別** (default 晚餐晚點拿). Also tick 晚餐晚點拿 under the meals to scrape, or it won't show.
2. Popup: a **幫誰點** chip row appears. Pick a person, then ＋ the dishes for them; repeat per person. Each
   basket line has a person drop-down, and the basket header shows each person's amount and self-paid part.
   Saved combos keep the persons.
3. **一次結帳** remembers the basket. When the confirmation page is captured (within 3 h), each line gets its
   person back. The store merges the same dish into one line (雞腿飯 ×2), and the capture splits it again.
4. 📒: change a line's person, ✂ splits a qty > 1 line, the **補助** tick turns the subsidy on or off for that
   order (lunch is off by default). The month view has a per-person table: 次數 / 金額 / 補助 / 自付.

Subsidy rule: per person per order, `補助 = min(上限, 該人金額)` and `自付 = 金額 − 補助`. Shipping is split
equally. Lines with no person get no subsidy, and show as 未指定.

### Google Sheets sync

The extension pushes the ledger to a Google Sheet through a small Apps Script web app (`gas/Code.gs`).
There's no OAuth in the extension. The script runs as the Sheet owner and checks a shared token.

1. Create a Google Sheet → 擴充功能 → Apps Script → replace `Code.gs` with [`gas/Code.gs`](gas/Code.gs) → 儲存.
2. Pick `setup` in the function list → 執行 → authorise. The TOKEN is printed in the log and written to the `設定` sheet.
3. 部署 → 新增部署作業 → 類型 **網頁應用程式**, 執行身分 **我**, 存取權 **任何人** → 部署 → copy the `/exec` URL.
4. Extension ⚙ 設定 → paste the URL and the token → **測試連線** → 儲存.

Every change to the ledger is pushed about 2 s later. Only the changed orders are sent, and failures are
retried every 10 min. 📒 shows the sync state and has a **立即同步** button. **全部重新同步** in 設定 re-sends everything.
The Sheet gets `訂單`, `人員帳`, `明細` (rows replaced per order, so re-sending is safe), and `月報`, which holds
QUERY formulas per month and per person per month. Edit people and subsidy in the extension, not in the
Sheet: the next sync of that order overwrites its rows. Colleagues get read access by sharing the Sheet. If
you change `Code.gs`, deploy a new version (管理部署作業 → 編輯 → 新版本) or the old code keeps running.

`node test/gas-sim.cjs serve 3460` runs `Code.gs` against an in-memory fake of the Apps Script services, as
a local endpoint (`http://localhost:3460/exec`, token printed at start, `/dump` shows the sheets) for testing.

`extension/lib/xlsx.full.min.js` is SheetJS Community Edition 0.18.5 (Apache-2.0, `extension/lib/xlsx.LICENSE`),
used only to write files.
