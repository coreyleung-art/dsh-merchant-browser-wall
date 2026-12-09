/**
 * 平台订单本地仓（SQLite）。
 *
 * 数据来源：已登录门店浏览器内的美团订单历史接口
 *   POST /gw/api/unified/r/order/list/page/history
 *
 * 只读平台；本地落库，不写 ERP。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ORDER_API_PATH = '/gw/api/unified/r/order/list/page/history'
const DEFAULT_ORDER_REGION_ID = process.env.MEITUAN_ORDER_REGION_ID || '0'

function orderApiUrl() {
  const params = new URLSearchParams({
    region_id: DEFAULT_ORDER_REGION_ID,
    region_version: '1',
    yodaReady: 'h5',
    csecplatform: '4',
    csecversion: '4.3.0',
  })
  return ORDER_API_PATH + '?' + params.toString()
}

function clean(value) {
  return String(value ?? '').replace(/\t/g, '').trim()
}

function parseMoney(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const match = String(value ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)
  return match ? Number(match[0]) : 0
}

function parseJson(value) {
  if (value && typeof value === 'object') return value
  try { return JSON.parse(String(value ?? '')) } catch { return {} }
}

function dayFromPushDay(value) {
  const text = String(value ?? '')
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
  return ''
}

export function openWarehouse(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS stores (
      store_id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      platform_store_id TEXT NOT NULL,
      name TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      platform TEXT NOT NULL,
      store_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      biz_date TEXT,
      order_time TEXT,
      status TEXT,
      total_amount REAL DEFAULT 0,
      user_pay REAL DEFAULT 0,
      merchant_income REAL DEFAULT 0,
      refund_count INTEGER DEFAULT 0,
      refund_amount REAL DEFAULT 0,
      platform_subsidy REAL DEFAULT 0,
      merchant_subsidy REAL DEFAULT 0,
      raw_common TEXT,
      raw_info TEXT,
      synced_at INTEGER NOT NULL,
      PRIMARY KEY (platform, store_id, order_id)
    );
    CREATE TABLE IF NOT EXISTS order_items (
      platform TEXT NOT NULL,
      store_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      line_no INTEGER NOT NULL,
      sku TEXT,
      upc TEXT,
      food_id TEXT,
      name TEXT,
      quantity REAL DEFAULT 0,
      price REAL DEFAULT 0,
      original_price REAL DEFAULT 0,
      actual_pay REAL DEFAULT 0,
      raw_json TEXT,
      PRIMARY KEY (platform, store_id, order_id, line_no)
    );
    CREATE TABLE IF NOT EXISTS sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      from_date TEXT,
      to_date TEXT,
      status TEXT NOT NULL,
      orders INTEGER DEFAULT 0,
      pages INTEGER DEFAULT 0,
      error TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_orders_date ON orders(biz_date);
    CREATE INDEX IF NOT EXISTS idx_orders_store_date ON orders(store_id, biz_date);
    CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(store_id, order_id);
  `)
  const columns = new Set(db.prepare('PRAGMA table_info(orders)').all().map(row => row.name))
  for (const [name, type] of [['refund_count', 'INTEGER DEFAULT 0'], ['refund_amount', 'REAL DEFAULT 0'], ['platform_subsidy', 'REAL DEFAULT 0'], ['merchant_subsidy', 'REAL DEFAULT 0']]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE orders ADD COLUMN ${name} ${type}`)
  }
  return db
}

function upsertStore(db, store) {
  db.prepare(`INSERT INTO stores (store_id, platform, platform_store_id, name, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(store_id) DO UPDATE SET platform=excluded.platform, platform_store_id=excluded.platform_store_id, name=excluded.name, updated_at=excluded.updated_at`)
    .run(store.id, store.platform, String(store.platformStoreId || ''), store.name || '', Date.now())
}

function parseOrder(raw, store) {
  const common = parseJson(raw.commonInfo)
  const info = parseJson(raw.orderInfo)
  const orderId = clean(common.wmOrderViewIdStr || common.wm_order_id_view || '')
  if (!orderId) return null
  const time = Number(common.order_time) || 0
  const orderTime = time ? new Date(time * 1000).toISOString() : ''
  const bizDate = dayFromPushDay(common.poiPushDay) || orderTime.slice(0, 10)
  const charge = info.chargeInfo || {}
  const settlements = Array.isArray(charge.settlementAmounts) ? charge.settlementAmounts : []
  const settlementItems = Array.isArray(charge.settlementItems) ? charge.settlementItems : []
  const income = settlements.find(item => Number(item.type) === 5)?.price
  const total = settlementItems.find(item => Number(item.type) === 111)?.price
  const merchantSubsidy = Number(settlementItems.find(item => Number(item.type) === 211)?.price) || 0
  const userPay = Number(charge.userPayTotalAmount) || 0
  const totalAmount = Number(total) || 0
  // 平台补贴 = 订单金额 - 商家活动支出 - 顾客实付；仅作为对账字段，不反过来改平台。
  const platformSubsidy = Math.max(0, Number((totalAmount - merchantSubsidy - userPay).toFixed(2)))
  const refundInfo = info.refundInfo || {}
  let refundAmount = Number(refundInfo.refundAmount || refundInfo.refundMoney || 0) || 0
  for (const listName of ['refundInfoList', 'refundGoodsInfoList']) {
    for (const entry of Array.isArray(refundInfo[listName]) ? refundInfo[listName] : []) {
      refundAmount += Number(entry?.moneyVO?.price || entry?.moneyVO?.amount || entry?.refundAmount || 0) || 0
    }
  }
  const refundCount = Number(refundInfo.refundCount) || 0
  const items = []
  const carts = info.foodInfo?.cartDetails
  for (const cart of Array.isArray(carts) ? carts : []) {
    for (const detail of Array.isArray(cart?.details) ? cart.details : []) {
      const quantity = Number(detail.count) || 0
      const price = Number(detail.foodPrice) || 0
      const originalPrice = Number(detail.originalFoodPrice) || 0
      const actualPay = parseMoney(detail.foodRealPay) || price * quantity
      items.push({
        sku: clean(detail.skuCode || ''),
        upc: clean(detail.upcCode || ''),
        foodId: clean(detail.foodId || ''),
        name: clean(detail.foodName || ''),
        quantity,
        price,
        originalPrice,
        actualPay,
        raw: JSON.stringify(detail),
      })
    }
  }
  return {
    orderId,
    bizDate,
    orderTime,
    status: String(common.orderStatus ?? ''),
    totalAmount,
    userPay,
    merchantIncome: Number(income) || 0,
    merchantSubsidy,
    platformSubsidy,
    refundAmount: Number(refundAmount.toFixed(2)),
    refundCount,
    items,
    rawCommon: raw.commonInfo || '',
    rawInfo: raw.orderInfo || '',
    store,
  }
}

function getPageTarget(targets) {
  return targets.find(item => item.type === 'page' && /shangoue\.meituan\.com/.test(item.url || '') && !/orderbusiness|order\/history/.test(item.url || ''))
    || targets.find(item => item.type === 'page' && /shangoue\.meituan\.com/.test(item.url || ''))
}

async function openCdp(debugPort) {
  let target = null
  for (let attempt = 0; attempt < 30 && !target; attempt += 1) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
      target = getPageTarget(targets)
    } catch {}
    if (!target) await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (!target) throw new Error('没有找到美团页面 target')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  ws.onmessage = event => {
    const msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
    if (msg.id && pending.has(msg.id)) {
      const item = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? item.reject(new Error(JSON.stringify(msg.error))) : item.resolve(msg.result)
    }
  }
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id
    pending.set(mid, { resolve, reject })
    ws.send(JSON.stringify({ id: mid, method, params }))
  })
  return { ws, send, originalUrl: target.url, close: () => { try { ws.close() } catch {} } }
}

async function ensureOrderPage(send, store) {
  await send('Page.enable')
  await send('Page.navigate', { url: 'https://shangoue.meituan.com/#/page/orderbusiness#/order/history' })
  let last = null
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 700))
    const result = await send('Runtime.evaluate', {
      expression: `(function(){
        const frame=document.getElementById('hashframe');
        let href='', ready='';
        try { href=frame&&frame.contentWindow?frame.contentWindow.location.href:''; ready=frame&&frame.contentDocument?frame.contentDocument.readyState:'' } catch (e) {}
        return { href, ready };
      })()`,
      returnByValue: true,
    })
    last = result?.result?.value || null
    if (last && last.href.includes('wmPoiId=' + String(store.platformStoreId)) && last.ready === 'complete') return last
  }
  throw new Error('订单页未就绪：' + JSON.stringify(last))
}

async function cdpFetchJson(send, store, from, to, pageNum, pageSize) {
  const expression = `(async function(){
    const body = new URLSearchParams({
      tag:'history_all',
      pageParam: JSON.stringify({pageSize:${Number(pageSize) || 100},pageNum:${Number(pageNum) || 1},sort:0,nextLabel:'',lastLabel:'',direction:0,sortField:1}),
      extParam: JSON.stringify({phfRollback:0,requestWmPoiId:${JSON.stringify(String(store.platformStoreId || ''))},searchTag:'14'}),
      startDate:${JSON.stringify(from)},
      endDate:${JSON.stringify(to)}
    }).toString();
    const frame=document.getElementById('hashframe');
    const win=frame&&frame.contentWindow;
    const fn=win&&win.fetch?win.fetch.bind(win):fetch;
    const res = await fn(${JSON.stringify(orderApiUrl())}, {method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body, credentials:'include'});
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text: text.slice(0, 300) };
  })()`
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
  return result?.result?.value || null
}

export async function syncStoreOrders({ db, store, from, to, pageSize = 100, delayMs = 250, log = () => {} }) {
  upsertStore(db, store)
  const run = db.prepare(`INSERT INTO sync_runs (store_id, platform, from_date, to_date, status, started_at) VALUES (?, ?, ?, ?, 'running', ?)`).run(store.id, store.platform, from, to, Date.now())
  const runId = Number(run.lastInsertRowid)
  let orders = 0
  let pages = 0
  const session = await openCdp(store.debugPort)
  try {
    await ensureOrderPage(session.send, store)
    let total = 0
    const first = await cdpFetchJson(session.send, store, from, to, 1, pageSize)
    if (!first || first.status !== 200 || !first.json || first.json.code !== 0) {
      throw new Error('订单接口失败：' + (first?.text || '无响应'))
    }
    const firstData = first.json.data || {}
    const firstList = Array.isArray(firstData.orderList) ? firstData.orderList : []
    total = Number(firstData.pageInfo?.totalCount) || firstList.length
    const pageCount = Math.min(200, Math.max(1, Math.ceil(total / pageSize)))
    const pageResults = new Map([[1, first]])
    let nextPage = 2
    const workers = Array.from({ length: 1 }, async () => {
      while (nextPage <= pageCount) {
        const pageNum = nextPage++
        let result = null
        for (let attempt = 1; attempt <= 4; attempt += 1) {
          result = await cdpFetchJson(session.send, store, from, to, pageNum, pageSize)
          if (result && result.status === 200 && result.json && result.json.code === 0) break
          if (attempt < 4) {
            await new Promise(resolve => setTimeout(resolve, 1500 * attempt))
            try { await ensureOrderPage(session.send, store) } catch {}
          }
        }
        if (!result || result.status !== 200 || !result.json || result.json.code !== 0) {
          throw new Error('订单接口失败（page ' + pageNum + '）：' + (result?.text || '无响应'))
        }
        pageResults.set(pageNum, result)
      }
    })
    await Promise.all(workers)
    for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
      const result = pageResults.get(pageNum)
      const data = result?.json?.data || {}
      const list = Array.isArray(data.orderList) ? data.orderList : []
      pages += 1
      if (list.length === 0) break
      db.exec('BEGIN')
      try {
        const insertOrder = db.prepare(`INSERT INTO orders
          (platform, store_id, order_id, biz_date, order_time, status, total_amount, user_pay, merchant_income, refund_count, refund_amount, platform_subsidy, merchant_subsidy, raw_common, raw_info, synced_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(platform, store_id, order_id) DO UPDATE SET
            biz_date=excluded.biz_date, order_time=excluded.order_time, status=excluded.status,
            total_amount=excluded.total_amount, user_pay=excluded.user_pay, merchant_income=excluded.merchant_income,
            refund_count=excluded.refund_count, refund_amount=excluded.refund_amount,
            platform_subsidy=excluded.platform_subsidy, merchant_subsidy=excluded.merchant_subsidy,
            raw_common=excluded.raw_common, raw_info=excluded.raw_info, synced_at=excluded.synced_at`)
        const deleteItems = db.prepare('DELETE FROM order_items WHERE platform=? AND store_id=? AND order_id=?')
        const insertItem = db.prepare(`INSERT INTO order_items
          (platform, store_id, order_id, line_no, sku, upc, food_id, name, quantity, price, original_price, actual_pay, raw_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        for (const raw of list) {
          const parsed = parseOrder(raw, store)
          if (!parsed) continue
          insertOrder.run(store.platform, store.id, parsed.orderId, parsed.bizDate, parsed.orderTime, parsed.status, parsed.totalAmount, parsed.userPay, parsed.merchantIncome, parsed.refundCount, parsed.refundAmount, parsed.platformSubsidy, parsed.merchantSubsidy, parsed.rawCommon, parsed.rawInfo, Date.now())
          deleteItems.run(store.platform, store.id, parsed.orderId)
          parsed.items.forEach((item, lineNo) => insertItem.run(store.platform, store.id, parsed.orderId, lineNo, item.sku, item.upc, item.foodId, item.name, item.quantity, item.price, item.originalPrice, item.actualPay, item.raw))
          orders += 1
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      log(store.id, pageNum, pages, orders, total)
    }
    db.prepare(`UPDATE sync_runs SET status='ok', orders=?, pages=?, finished_at=? WHERE id=?`).run(orders, pages, Date.now(), runId)
    return { storeId: store.id, orders, pages, total }
  } catch (error) {
    db.prepare(`UPDATE sync_runs SET status='failed', orders=?, pages=?, error=?, finished_at=? WHERE id=?`).run(orders, pages, String(error.message || error), Date.now(), runId)
    throw error
  } finally {
    try {
      if (session.originalUrl) await session.send('Page.navigate', { url: session.originalUrl })
    } catch {}
    session.close()
  }
}

export function importRawOrders({ db, store, rawOrders, log = () => {} }) {
  if (!Array.isArray(rawOrders) || rawOrders.length === 0) return { orders: 0 }
  upsertStore(db, store)
  const insertOrder = db.prepare(`INSERT INTO orders
    (platform, store_id, order_id, biz_date, order_time, status, total_amount, user_pay, merchant_income, refund_count, refund_amount, platform_subsidy, merchant_subsidy, raw_common, raw_info, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform, store_id, order_id) DO UPDATE SET
      biz_date=excluded.biz_date, order_time=excluded.order_time, status=excluded.status,
      total_amount=excluded.total_amount, user_pay=excluded.user_pay, merchant_income=excluded.merchant_income,
      refund_count=excluded.refund_count, refund_amount=excluded.refund_amount,
      platform_subsidy=excluded.platform_subsidy, merchant_subsidy=excluded.merchant_subsidy,
      raw_common=excluded.raw_common, raw_info=excluded.raw_info, synced_at=excluded.synced_at`)
  const deleteItems = db.prepare('DELETE FROM order_items WHERE platform=? AND store_id=? AND order_id=?')
  const insertItem = db.prepare(`INSERT INTO order_items
    (platform, store_id, order_id, line_no, sku, upc, food_id, name, quantity, price, original_price, actual_pay, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  let count = 0
  db.exec('BEGIN')
  try {
    for (const raw of rawOrders) {
      const parsed = parseOrder(raw, store)
      if (!parsed) continue
      insertOrder.run(store.platform, store.id, parsed.orderId, parsed.bizDate, parsed.orderTime, parsed.status, parsed.totalAmount, parsed.userPay, parsed.merchantIncome, parsed.refundCount, parsed.refundAmount, parsed.platformSubsidy, parsed.merchantSubsidy, parsed.rawCommon, parsed.rawInfo, Date.now())
      deleteItems.run(store.platform, store.id, parsed.orderId)
      parsed.items.forEach((item, lineNo) => insertItem.run(store.platform, store.id, parsed.orderId, lineNo, item.sku, item.upc, item.foodId, item.name, item.quantity, item.price, item.originalPrice, item.actualPay, item.raw))
      count += 1
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  log(store.id, count)
  return { orders: count }
}

export async function ensureWarehouseDir(dbPath) {
  await fs.mkdir(path.dirname(dbPath), { recursive: true })
}
