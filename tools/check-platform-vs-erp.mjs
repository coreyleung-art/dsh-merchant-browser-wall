#!/usr/bin/env node
/**
 * 本地平台订单仓 vs ERP 销售单 对齐检查（只读）。
 *
 * 用法：
 *   node tools/check-platform-vs-erp.mjs [--db <path>] [--json]
 */
import path from 'node:path'
import { openWarehouse } from '../lib/platform-warehouse.js'
import { loginErp, fetchBinds, fetchOrders, buildStoreMap, resolveStore } from '../lib/erp-sales-checker.js'

function arg(name, fallback = '') {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
const host = process.env.MERCHANT_WALL_HOST || process.env.DSH_WEB_URL || ''
let dbPath = arg('db', '')
if (!dbPath) {
  if (!host) throw new Error('缺少 DSH_WEB_URL / MERCHANT_WALL_HOST；请由 Host 传 --db，或设置环境变量')
  const health = await (await fetch(host + '/merchant-wall/api/health')).json()
  dbPath = path.join(health.dataDir, 'platform-orders.db')
}
const filterFrom = arg('from', '')
const filterTo = arg('to', '')
const filterStore = arg('store', '')
const username = process.env.ERP_USER || ''
const password = process.env.ERP_PASSWORD || ''
const base = arg('base', process.env.ERP_BASE || '')
if (!username || !password) {
  console.error('缺少 ERP_USER / ERP_PASSWORD')
  process.exit(2)
}
if (!base) {
  console.error('缺少 ERP_BASE 环境变量或 --base')
  process.exit(2)
}
const db = openWarehouse(dbPath)
const orders = db.prepare(`SELECT * FROM orders
  WHERE (? = '' OR biz_date >= ?) AND (? = '' OR biz_date <= ?) AND (? = '' OR store_id = ?)
  ORDER BY biz_date, order_id`).all(filterFrom, filterFrom, filterTo, filterTo, filterStore, filterStore)
const items = db.prepare(`SELECT * FROM order_items WHERE order_id IN (SELECT order_id FROM orders
  WHERE (? = '' OR biz_date >= ?) AND (? = '' OR biz_date <= ?) AND (? = '' OR store_id = ?)) ORDER BY order_id, line_no`).all(filterFrom, filterFrom, filterTo, filterTo, filterStore, filterStore)
const stores = db.prepare('SELECT * FROM stores').all()
if (orders.length === 0) throw new Error('平台仓为空，请先运行 sync-platform-orders.mjs')
const dates = orders.map(order => order.biz_date).filter(Boolean).sort()
const session = await loginErp(username, password, base)
const binds = await fetchBinds(session)
const erp = await fetchOrders(session, { from: dates[0], to: dates[dates.length - 1], pageSize: 2000 })
const storeMap = buildStoreMap(binds)
const storeById = new Map(stores.map(store => [store.store_id, store]))
const erpByOrder = new Map()
for (const order of erp.orders) {
  const id = String(order.raw_order_id || order.order_no || '').replace(/^MT-/, '')
  if (!id) continue
  if (!erpByOrder.has(id)) erpByOrder.set(id, { id, quantity: 0, actual: 0, platformSubsidy: 0, merchantSubsidy: 0, refundAmount: 0, refundCount: 0, storeId: order.store_id, orders: [] })
  const item = erpByOrder.get(id)
  item.quantity += Number(order.quantity) || 0
  item.actual += Number(order.actual_revenue ?? order.price) || 0
  item.platformSubsidy += Number(order.platform_subsidy) || 0
  item.merchantSubsidy += Number(order.merchant_subsidy) || 0
  item.refundAmount += Number(order.refund_amt) || 0
  item.refundCount += Number(order.refund_qty) || 0
  item.orders.push(order)
}
const platformByOrder = new Map()
for (const order of orders) platformByOrder.set(order.order_id, { ...order, quantity: 0, items: [] })
for (const item of items) {
  const order = platformByOrder.get(item.order_id)
  if (!order) continue
  order.quantity += Number(item.quantity) || 0
  order.items.push(item)
}
const platformSku = new Map()
for (const item of items) {
  if (!item.sku) continue
  const key = `${item.order_id}|${item.sku}`
  platformSku.set(key, (platformSku.get(key) || 0) + (Number(item.quantity) || 0))
}
const erpSku = new Map()
for (const order of erp.orders) {
  const orderId = String(order.raw_order_id || order.order_no || '').replace(/^MT-/, '')
  const sku = order.sku || order.product_sku || String(order.product_id || '').replace(/^MTP-/, '')
  if (!orderId || !sku) continue
  const key = `${orderId}|${sku}`
  erpSku.set(key, (erpSku.get(key) || 0) + (Number(order.quantity) || 0))
}
const skuMissing = [...platformSku.keys()].filter(key => !erpSku.has(key))
const skuQtyMismatch = [...platformSku.entries()].filter(([key, qty]) => erpSku.has(key) && Number(erpSku.get(key)) !== Number(qty)).map(([key, qty]) => ({ key, platform: qty, erp: erpSku.get(key) }))
const skuExtra = [...erpSku.keys()].filter(key => !platformSku.has(key))
const missing = []
const qtyMismatch = []
const incomeMismatch = []
const subsidyMismatch = []
const refundMismatch = []
const storeMismatch = []
const storeAmbiguous = []
const matchedIds = new Set()
let matched = 0
for (const order of platformByOrder.values()) {
  const target = erpByOrder.get(order.order_id)
  if (!target) { missing.push(order); continue }
  matched += 1
  matchedIds.add(order.order_id)
  if (Number(target.quantity) !== Number(order.quantity)) qtyMismatch.push({ orderId: order.order_id, platform: order.quantity, erp: target.quantity })
  if (Math.abs(Number(target.actual) - Number(order.user_pay)) > 0.01) incomeMismatch.push({
    orderId: order.order_id,
    platform: Number(order.user_pay),
    erp: Number(target.actual),
    diff: Number((target.actual - order.user_pay).toFixed(2)),
    reason: Number(order.user_pay) <= 0 ? 'platform_zero_pay' : Number(order.refund_amount) > 0 ? 'refund' : 'other',
  })
  if (Math.abs(Number(order.platform_subsidy) - Number(target.platformSubsidy)) > 0.01) subsidyMismatch.push({ orderId: order.order_id, field: 'platform', platform: Number(order.platform_subsidy), erp: Number(target.platformSubsidy) })
  if (Math.abs(Number(order.merchant_subsidy) - Number(target.merchantSubsidy)) > 0.01) subsidyMismatch.push({ orderId: order.order_id, field: 'merchant', platform: Number(order.merchant_subsidy), erp: Number(target.merchantSubsidy) })
  if (Math.abs(Number(order.refund_amount) - Number(target.refundAmount)) > 0.01 || Number(order.refund_count) !== Number(target.refundCount)) refundMismatch.push({ orderId: order.order_id, platformAmount: Number(order.refund_amount), erpAmount: Number(target.refundAmount), platformCount: Number(order.refund_count), erpCount: Number(target.refundCount) })
  const store = storeById.get(order.store_id)
  if (store) {
    const resolved = resolveStore(storeMap, { storePoi: String(store.platform_store_id), storeName: store.name, orderTime: order.order_time })
    if (resolved?.ambiguous) storeAmbiguous.push({ orderId: order.order_id, storeId: order.store_id })
    else if (resolved?.storeId && target.storeId && resolved.storeId !== target.storeId) storeMismatch.push({ orderId: order.order_id, platformStore: resolved.storeId, erpStore: target.storeId })
  }
}

const missingClass = { valid: [], canceled: [], zeroPay: [] }
for (const order of missing) {
  const status = String(order.status || '')
  if (/取消|退/.test(status) || status === '9') missingClass.canceled.push(order)
  else if (Number(order.user_pay) <= 0) missingClass.zeroPay.push(order)
  else missingClass.valid.push(order)
}
const summarizeOrders = list => {
  const byDate = {}
  let userPay = 0
  let merchantIncome = 0
  for (const order of list) {
    userPay += Number(order.user_pay) || 0
    merchantIncome += Number(order.merchant_income) || 0
    const day = String(order.biz_date || '')
    byDate[day] = (byDate[day] || 0) + 1
  }
  return { orders: list.length, userPay: Number(userPay.toFixed(2)), merchantIncome: Number(merchantIncome.toFixed(2)), byDate }
}
const missingStats = {
  valid: summarizeOrders(missingClass.valid),
  canceled: summarizeOrders(missingClass.canceled),
  zeroPay: summarizeOrders(missingClass.zeroPay),
}
const incomeClass = { platformZeroPay: 0, refund: 0, other: 0 }
for (const item of incomeMismatch) {
  if (item.reason === 'platform_zero_pay') incomeClass.platformZeroPay += 1
  else if (item.reason === 'refund') incomeClass.refund += 1
  else incomeClass.other += 1
}
const subsidyClass = { platform: subsidyMismatch.filter(item => item.field === 'platform').length, merchant: subsidyMismatch.filter(item => item.field === 'merchant').length }
const refundClass = { amountOnly: 0, countOnly: 0, both: 0 }
for (const item of refundMismatch) {
  const amountDiff = Math.abs(Number(item.platformAmount) - Number(item.erpAmount)) > 0.01
  const countDiff = Number(item.platformCount) !== Number(item.erpCount)
  if (amountDiff && countDiff) refundClass.both += 1
  else if (amountDiff) refundClass.amountOnly += 1
  else if (countDiff) refundClass.countOnly += 1
}

const matchedPlatformSku = new Map()
for (const item of items) {
  if (!item.sku || !matchedIds.has(item.order_id)) continue
  const key = `${item.order_id}|${item.sku}`
  matchedPlatformSku.set(key, (matchedPlatformSku.get(key) || 0) + (Number(item.quantity) || 0))
}
const matchedErpSku = new Map()
for (const order of erp.orders) {
  const orderId = String(order.raw_order_id || order.order_no || '').replace(/^MT-/, '')
  if (!matchedIds.has(orderId)) continue
  const sku = order.sku || order.product_sku || String(order.product_id || '').replace(/^MTP-/, '')
  if (!orderId || !sku) continue
  const key = `${orderId}|${sku}`
  matchedErpSku.set(key, (matchedErpSku.get(key) || 0) + (Number(order.quantity) || 0))
}
const matchedSkuMissing = [...matchedPlatformSku.keys()].filter(key => !matchedErpSku.has(key))
const matchedSkuQtyMismatch = [...matchedPlatformSku.entries()].filter(([key, qty]) => matchedErpSku.has(key) && Number(matchedErpSku.get(key)) !== Number(qty)).map(([key, qty]) => ({ key, platform: qty, erp: matchedErpSku.get(key) }))
const matchedSkuExtra = [...matchedErpSku.keys()].filter(key => !matchedPlatformSku.has(key))
const extras = [...erpByOrder.keys()].filter(id => {
  if (platformByOrder.has(id)) return false
  const order = erpByOrder.get(id)
  const store = stores.find(item => item.store_id === order.storeId)
  return Boolean(store)
})
const result = {
  db: dbPath,
  platform: { orders: platformByOrder.size, items: items.length, stores: stores.length, first: dates[0], last: dates[dates.length - 1] },
  erp: { orders: erp.orders.length, orderKeys: erpByOrder.size },
  compare: { matched, missing: missing.length, qtyMismatch: qtyMismatch.length, incomeMismatch: incomeMismatch.length, subsidyMismatch: subsidyMismatch.length, refundMismatch: refundMismatch.length, storeMismatch: storeMismatch.length, storeAmbiguous: storeAmbiguous.length, extraErpOrders: extras.length, skuMatched: platformSku.size - skuMissing.length, skuMissing: skuMissing.length, skuQtyMismatch: skuQtyMismatch.length, skuExtra: skuExtra.length, matchedSkuMatched: matchedPlatformSku.size - matchedSkuMissing.length, matchedSkuMissing: matchedSkuMissing.length, matchedSkuQtyMismatch: matchedSkuQtyMismatch.length, matchedSkuExtra: matchedSkuExtra.length },
  missingClass: { valid: missingClass.valid.length, canceled: missingClass.canceled.length, zeroPay: missingClass.zeroPay.length },
  missingStats,
  missingExamples: {
    valid: missingClass.valid.slice(0, 10).map(item => ({ orderId: item.order_id, date: item.biz_date, status: item.status, userPay: Number(item.user_pay), merchantIncome: Number(item.merchant_income), qty: item.quantity })),
    canceled: missingClass.canceled.slice(0, 10).map(item => ({ orderId: item.order_id, date: item.biz_date, status: item.status, userPay: Number(item.user_pay), qty: item.quantity })),
    zeroPay: missingClass.zeroPay.slice(0, 10).map(item => ({ orderId: item.order_id, date: item.biz_date, status: item.status, userPay: Number(item.user_pay), merchantIncome: Number(item.merchant_income), qty: item.quantity })),
  },
  incomeClass,
  subsidyClass,
  refundClass,
  matchedSku: { platformKeys: matchedPlatformSku.size, erpKeys: matchedErpSku.size, missing: matchedSkuMissing.length, qtyMismatch: matchedSkuQtyMismatch.length, extra: matchedSkuExtra.length },
  missing: missing.slice(0, 20).map(item => ({ orderId: item.order_id, storeId: item.store_id, date: item.biz_date, userPay: Number(item.user_pay), merchantIncome: Number(item.merchant_income), qty: item.quantity, items: item.items.length })),
  qtyMismatch: qtyMismatch.slice(0, 20),
  incomeMismatch: incomeMismatch.slice(0, 20),
  subsidyMismatch: subsidyMismatch.slice(0, 20),
  refundMismatch: refundMismatch.slice(0, 20),
  storeMismatch: storeMismatch.slice(0, 20),
  storeAmbiguous: storeAmbiguous.slice(0, 20),
  extraErpOrders: extras.slice(0, 20),
  skuMissing: skuMissing.slice(0, 50),
  skuQtyMismatch: skuQtyMismatch.slice(0, 50),
  skuExtra: skuExtra.slice(0, 50),
}
if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2))
else {
  console.log('平台仓:', result.platform.orders, '订单 /', result.platform.items, '商品行 /', result.platform.stores, '门店 /', result.platform.first, '→', result.platform.last)
  console.log('ERP:', result.erp.orders, '订单记录 /', result.erp.orderKeys, '订单键')
  console.log('匹配:', result.compare.matched, '| 缺失:', result.compare.missing, '| 数量差:', result.compare.qtyMismatch, '| 实收差:', result.compare.incomeMismatch, '| 补贴差:', result.compare.subsidyMismatch, '| 退款差:', result.compare.refundMismatch, '| 门店差:', result.compare.storeMismatch, '| 门店歧义:', result.compare.storeAmbiguous, '| ERP 多出:', result.compare.extraErpOrders)
  console.log('缺失分类:', JSON.stringify(result.missingClass), JSON.stringify(result.missingStats))
  console.log('实收差分类:', JSON.stringify(result.incomeClass), '| 补贴差分类:', JSON.stringify(result.subsidyClass), '| 退款差分类:', JSON.stringify(result.refundClass))
  console.log('对上订单 SKU:', JSON.stringify(result.matchedSku))
  console.log('SKU 全量:', result.compare.skuMatched, '匹配 |', result.compare.skuMissing, '缺失 |', result.compare.skuQtyMismatch, '数量差 |', result.compare.skuExtra, 'ERP 多出')
  for (const item of result.missing.slice(0, 5)) console.log('  缺失:', item.orderId, item.date, item.storeId, 'userPay=' + item.userPay, 'qty=' + item.qty)
  for (const key of result.skuMissing.slice(0, 5)) console.log('  SKU缺失:', key)
  for (const item of result.subsidyMismatch.slice(0, 3)) console.log('  补贴差:', item.orderId, item.field, 'platform=' + item.platform, 'erp=' + item.erp)
  for (const item of result.refundMismatch.slice(0, 3)) console.log('  退款差:', item.orderId, 'platform=' + item.platformAmount + '/' + item.platformCount, 'erp=' + item.erpAmount + '/' + item.erpCount)
  for (const item of result.incomeMismatch.slice(0, 5)) console.log('  实收差:', item.orderId, 'platform=' + item.platform, 'erp=' + item.erp)
}
db.close()
