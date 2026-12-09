#!/usr/bin/env node
/**
 * 从当班已登录门店拉取美团订单历史，落到本地 SQLite 仓。
 *
 * 用法：
 *   node tools/sync-platform-orders.mjs [--from 2025-08-01] [--to 2026-11-05] [--db <path>] [--stores mw-01,mw-02]
 *
 * 只读平台，不写 ERP；需要门店浏览器已登录。
 */
import path from 'node:path'
import { openWarehouse, syncStoreOrders, ensureWarehouseDir } from '../lib/platform-warehouse.js'

function arg(name, fallback = '') {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
const host = process.env.MERCHANT_WALL_HOST || process.env.DSH_WEB_URL || ''
if (!host) throw new Error('缺少 DSH_WEB_URL / MERCHANT_WALL_HOST；请由 Host 注入当前地址，或显式设置环境变量')
const from = arg('from', '2025-08-01')
const to = arg('to', new Date().toISOString().slice(0, 10))
const chunkMode = arg('chunk', 'month') === 'biweek' ? 'biweek' : arg('chunk', 'month') === 'day' ? 'day' : 'month'
const cooldownMs = Math.max(3000, Number(arg('cooldown', '8000')) || 8000)
const pageSize = Math.max(10, Math.min(50, Number(arg('page-size', '50')) || 50))
const resume = process.argv.includes('--resume')
const filter = (arg('stores', '') || '').split(',').map(item => item.trim()).filter(Boolean)
const health = await (await fetch(host + '/merchant-wall/api/health')).json()
const dataDir = health.dataDir
const dbPath = arg('db', path.join(dataDir, 'platform-orders.db'))
await ensureWarehouseDir(dbPath)
const state = await (await fetch(host + '/merchant-wall/api/state')).json()
const stores = state.stores.filter(store => store.platform === 'meituan' && (filter.length === 0 || filter.includes(store.id)))
if (stores.length === 0) throw new Error('没有匹配的已登录美团门店')
for (const store of stores) {
  if (store.state !== 'running') {
    console.log('启动', store.id, store.name)
    await fetch(host + '/merchant-wall/api/stores/' + encodeURIComponent(store.id) + '/start', { method: 'POST' })
  }
}
// 等 running
for (let attempt = 0; attempt < 60; attempt += 1) {
  const next = await (await fetch(host + '/merchant-wall/api/state')).json()
  const ready = stores.every(store => (next.stores.find(item => item.id === store.id)?.state) === 'running')
  if (ready) break
  await new Promise(resolve => setTimeout(resolve, 1000))
}
const fresh = await (await fetch(host + '/merchant-wall/api/state')).json()
const db = openWarehouse(dbPath)
console.log('数据库', dbPath)
console.log('范围', from, '→', to, '门店', stores.map(store => store.id).join(','), '分片', chunkMode)
function monthRanges(start, end) {
  const ranges = []
  if (chunkMode === 'day') {
    const cursor = new Date(start + 'T00:00:00Z')
    const last = new Date(end + 'T00:00:00Z')
    while (cursor <= last) {
      const day = cursor.toISOString().slice(0, 10)
      ranges.push([day, day])
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
    return ranges
  }
  const [sy, sm] = start.split('-').map(Number)
  const [ey, em] = end.split('-').map(Number)
  let year = sy
  let month = sm
  while (year < ey || (year === ey && month <= em)) {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const pad = value => String(value).padStart(2, '0')
    const monthText = `${year}-${pad(month)}`
    const chunks = chunkMode === 'biweek'
      ? [[monthText + '-01', monthText + '-15'], [monthText + '-16', monthText + '-' + pad(last)]]
      : [[monthText + '-01', monthText + '-' + pad(last)]]
    for (const [chunkStart, chunkEnd] of chunks) {
      const fromDay = chunkStart < start ? start : chunkStart
      const toDay = chunkEnd > end ? end : chunkEnd
      if (fromDay <= toDay) ranges.push([fromDay, toDay])
    }
    month += 1
    if (month > 12) { month = 1; year += 1 }
  }
  return ranges
}
const results = []
for (const store of stores) {
  const current = fresh.stores.find(item => item.id === store.id)
  if (!current || current.state !== 'running') {
    console.error('跳过未运行门店', store.id)
    continue
  }
  console.log('\n同步', store.id, store.name, 'POI', current.platformStoreId)
  let totalOrders = 0
  let failed = 0
  for (const [chunkFrom, chunkTo] of monthRanges(from, to)) {
    const already = db.prepare(`SELECT 1 FROM sync_runs WHERE store_id=? AND from_date=? AND to_date=? AND status='ok' AND orders > 0 LIMIT 1`).get(store.id, chunkFrom, chunkTo)
    if (resume && already) {
      console.log('  跳过已完成', chunkFrom, '→', chunkTo)
      console.log('DSH_SYNC_SKIP', chunkFrom, chunkTo)
      continue
    }
    let done = false
    for (let attempt = 1; attempt <= 3 && !done; attempt += 1) {
      try {
        const result = await syncStoreOrders({
          db,
          store: current,
          from: chunkFrom,
          to: chunkTo,
          pageSize,
          delayMs: 1000,
          log: (storeId, page, pages, orders, total) => {
            if (page === 1 || page % 10 === 0) console.log(`  ${storeId} ${chunkFrom.slice(0, 7)} page=${page} pages=${pages} orders=${orders}/${total}`)
          },
        })
        totalOrders += result.orders
        done = true
        console.log('DSH_SYNC_DONE', chunkFrom, chunkTo, result.orders)
      } catch (error) {
        console.error('同步失败', store.id, chunkFrom.slice(0, 7), 'attempt=' + attempt, error.message.slice(0, 200))
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, cooldownMs * attempt))
      }
    }
    if (!done) {
      failed += 1
      console.log('DSH_SYNC_FAILED', chunkFrom, chunkTo, 'after 3 attempts')
    }
    await new Promise(resolve => setTimeout(resolve, cooldownMs))
  }
  results.push({ storeId: store.id, orders: totalOrders, failedMonths: failed })
}
const stats = db.prepare(`SELECT store_id, COUNT(*) AS orders, MIN(biz_date) AS first, MAX(biz_date) AS last, ROUND(SUM(merchant_income),2) AS income FROM orders GROUP BY store_id ORDER BY store_id`).all()
const items = db.prepare('SELECT COUNT(*) AS count FROM order_items').get()
console.log('\n完成', JSON.stringify(results))
console.log('仓库统计', JSON.stringify(stats))
console.log('商品行', items.count)
db.close()
