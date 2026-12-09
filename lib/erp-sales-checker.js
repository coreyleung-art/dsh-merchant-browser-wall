/**
 * 美团「商品数据」导出 vs ERP 销售单 对齐检查器（只读）。
 *
 * 输入：美团商家后台导出的订单商品行 CSV（GB18030）。
 * 对比：ERP /api/erp/orders 销售单（按订单号 + SKU）。
 *
 * 只读；不写 ERP，不写平台。ERP 地址由调用方传入，不在插件里写死。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_CHANNEL = 'ch-meituan'

function clean(value) {
  return String(value ?? '').replace(/\t/g, '').replace(/\r/g, '').trim()
}

export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (quoted) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch !== '\r') {
      field += ch
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

export function parseMeituanSalesCsv(buffer) {
  const text = new TextDecoder('gb18030').decode(buffer)
  const rows = parseCsv(text).filter(row => row.some(cell => clean(cell) !== ''))
  if (rows.length < 2) throw new Error('CSV 没有数据行')
  const headers = rows[0].map(clean)
  const index = {}
  for (const name of headers) index[name] = headers.indexOf(name)
  const need = ['订单编号', '下单时间', '店铺名称', '店铺ID', '商品SKU码', '商品销售数量', '商品实付销售额']
  const missing = need.filter(name => index[name] === undefined)
  if (missing.length) throw new Error('缺少列：' + missing.join(', '))
  const lines = []
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]
    const orderNo = clean(row[index['订单编号']])
    const sku = clean(row[index['商品SKU码']])
    if (!orderNo) continue
    const quantity = Number(clean(row[index['商品销售数量']]).replace(/,/g, '')) || 0
    const actual = Number(clean(row[index['商品实付销售额']]).replace(/,/g, '')) || 0
    const original = Number(clean(row[index['商品原价销售额']]).replace(/,/g, '')) || 0
    lines.push({
      orderNo,
      date: clean(row[index['日期']]),
      orderTime: clean(row[index['下单时间']]),
      storeName: clean(row[index['店铺名称']]),
      storePoi: clean(row[index['店铺ID']]),
      sku,
      upc: clean(row[index['UPC码']]),
      name: clean(row[index['商品名称']]),
      quantity,
      actual,
      original,
      status: clean(row[index['订单状态']]),
    })
  }
  return { headers, lines }
}

function normalizeName(value) {
  return clean(value)
    .replace(/[（(].*?[）)]/g, '')
    .replace(/店$/, '')
    .replace(/\s+/g, '')
}

export function buildStoreMap(binds) {
  const map = new Map()
  for (const bind of binds || []) {
    const poi = clean(bind.poi_id)
    if (!poi) continue
    if (!map.has(poi)) map.set(poi, [])
    map.get(poi).push({
      storeId: bind.store_id,
      storeName: bind.store_name || '',
      channel: bind.channel_code || '',
      effectiveFrom: clean(bind.effective_from),
      effectiveTo: clean(bind.effective_to),
      isActive: bind.is_active !== false,
    })
  }
  return map
}

export function resolveStore(map, line) {
  const candidates = map.get(line.storePoi) || []
  if (candidates.length === 0) return null
  const orderDate = /^\d{4}-\d{2}-\d{2}/.test(line.orderTime) ? line.orderTime.slice(0, 10) : (line.date || '')
  // 同一 POI 可以因门店搬迁对应多个 ERP 门店；按订单日期落在哪个生效区间判定。
  const valid = candidates.filter(item => {
    if (item.isActive === false) return false
    if (item.effectiveFrom && orderDate && orderDate < item.effectiveFrom) return false
    if (item.effectiveTo && orderDate && orderDate > item.effectiveTo) return false
    return true
  })
  if (valid.length === 1) return { ...valid[0], ambiguous: false, candidates: valid }
  const target = normalizeName(line.storeName)
  const exact = valid.find(item => normalizeName(item.storeName) === target)
  if (exact) return { ...exact, ambiguous: false, candidates: valid }
  if (valid.length > 1) return { ...valid[0], ambiguous: true, candidates: valid }
  return { ...candidates[0], ambiguous: candidates.length > 1, candidates, outOfRange: true }
}

async function jsonFetch(url, options = {}) {
  const res = await fetch(url, options)
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (!res.ok) throw new Error(`ERP HTTP ${res.status}: ${text.slice(0, 300)}`)
  return json
}

export async function loginErp(username, password, base = '') {
  if (typeof base !== 'string' || base.trim() === '') throw new Error('未配置 ERP 地址（ERP_BASE）')
  const json = await jsonFetch(base.replace(/\/+$/, '') + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, rememberMe: true }),
  })
  const token = json?.token || json?.data?.token || ''
  if (!token) throw new Error('ERP 登录失败：没有 token')
  return { token, base }
}

export async function fetchBinds(session) {
  const json = await jsonFetch(session.base + '/api/erp/channel-store-binds', { headers: { authorization: 'Bearer ' + session.token } })
  return Array.isArray(json?.data) ? json.data : []
}

export async function fetchOrders(session, { from, to, channelId = DEFAULT_CHANNEL, pageSize = 2000, maxPages = 100 }) {
  const all = []
  let total = 0
  for (let page = 1; page <= maxPages; page += 1) {
    // ERP 的 startDate/endDate 实际按导入时间收敛，不等同于 biz_date；
    // 这里按全量分页拉取，再用 biz_date/order_time 本地过滤，避免漏单。
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
    const json = await jsonFetch(session.base + '/api/erp/orders?' + params.toString(), { headers: { authorization: 'Bearer ' + session.token } })
    const data = Array.isArray(json?.data) ? json.data : []
    total = Number(json?.total) || total
    if (data.length === 0) break
    all.push(...data)
    if (all.length >= total) break
  }
  const filtered = all.filter(order => {
    if (channelId && order.channel_id !== channelId) return false
    const day = String(order.biz_date || order.order_time || '').slice(0, 10)
    return (!from || day >= from) && (!to || day <= to)
  })
  return { orders: filtered, total: filtered.length, scanned: all.length }
}

export function buildErpIndex(orders) {
  const index = new Map()
  for (const order of orders || []) {
    const orderNo = clean(order.raw_order_id || order.order_no).replace(/^MT-/, '')
    const productId = clean(order.product_id || '')
    const sku = clean(order.sku || order.product_sku || productId.replace(/^MTP-/, ''))
    const key = `${orderNo}|${sku}`
    if (!index.has(key)) index.set(key, { orderNo, sku, quantity: 0, actual: 0, original: 0, rows: [] })
    const item = index.get(key)
    item.quantity += Number(order.quantity) || 0
    item.actual += Number(order.actual_revenue ?? order.price) || 0
    item.original += Number(order.price) * (Number(order.quantity) || 1) || 0
    item.rows.push(order)
  }
  return index
}

export function compare(lines, orders, binds) {
  const storeMap = buildStoreMap(binds)
  const allowedStoreIds = new Set()
  for (const line of lines) {
    const resolved = resolveStore(storeMap, line)
    if (resolved && resolved.storeId) {
      allowedStoreIds.add(resolved.storeId)
      if (resolved.ambiguous) for (const candidate of resolved.candidates || []) if (candidate.storeId) allowedStoreIds.add(candidate.storeId)
    }
  }
  const exportIndex = new Map()
  for (const line of lines) {
    const key = `${line.orderNo}|${line.sku}`
    if (!exportIndex.has(key)) exportIndex.set(key, { ...line, quantity: 0, actual: 0, original: 0, count: 0 })
    const item = exportIndex.get(key)
    item.quantity += line.quantity
    item.actual += line.actual
    item.original += line.original
    item.count += 1
  }
  const erpIndex = buildErpIndex(orders)
  const missing = []
  const quantityMismatch = []
  const revenueMismatch = []
  const storeMismatch = []
  const storeAmbiguous = []
  let matched = 0
  for (const [key, exp] of exportIndex) {
    const erp = erpIndex.get(key)
    if (!erp) {
      missing.push({ key, ...exp })
      continue
    }
    matched += 1
    if (Number(erp.quantity) !== Number(exp.quantity)) quantityMismatch.push({ key, exportQty: exp.quantity, erpQty: erp.quantity })
    if (Math.abs(Number(erp.actual) - Number(exp.actual)) > 0.01) revenueMismatch.push({ key, exportActual: exp.actual, erpActual: erp.actual, diff: Number((erp.actual - exp.actual).toFixed(2)) })
    const store = resolveStore(storeMap, exp)
    if (store && store.ambiguous) {
      storeAmbiguous.push({ key, exportStore: exp.storeName, storePoi: exp.storePoi, candidates: store.candidates.map(item => ({ storeId: item.storeId, storeName: item.storeName })) })
    } else if (store && erp.rows.length && erp.rows[0].store_id && store.storeId !== erp.rows[0].store_id) {
      storeMismatch.push({ key, exportStore: exp.storeName, resolvedStore: store.storeId, erpStore: erp.rows[0].store_id })
    }
  }
  const extras = [...erpIndex.entries()]
    .filter(([key, item]) => !exportIndex.has(key) && (allowedStoreIds.size === 0 || item.rows.some(row => allowedStoreIds.has(row.store_id))))
    .map(([key]) => key)
  const sum = list => list.reduce((acc, item) => {
    acc.quantity += Number(item.quantity) || 0
    acc.actual += Number(item.actual) || 0
    return acc
  }, { quantity: 0, actual: 0 })
  return {
    summary: {
      exportLines: lines.length,
      exportKeys: exportIndex.size,
      exportQuantity: sum([...exportIndex.values()]).quantity,
      exportActual: Number(sum([...exportIndex.values()]).actual.toFixed(2)),
      erpOrders: orders.length,
      erpKeys: erpIndex.size,
      matched,
      missing: missing.length,
      quantityMismatch: quantityMismatch.length,
      revenueMismatch: revenueMismatch.length,
      storeMismatch: storeMismatch.length,
      storeAmbiguous: storeAmbiguous.length,
      extraErpKeys: extras.length,
    },
    missing: missing.slice(0, 200),
    quantityMismatch: quantityMismatch.slice(0, 200),
    revenueMismatch: revenueMismatch.slice(0, 200),
    storeMismatch: storeMismatch.slice(0, 200),
    storeAmbiguous: storeAmbiguous.slice(0, 200),
    extraErpKeys: extras.slice(0, 200),
  }
}

export async function checkFile({ filePath, username, password, base = '', channelId = DEFAULT_CHANNEL }) {
  const buffer = await fs.readFile(filePath)
  const parsed = parseMeituanSalesCsv(buffer)
  if (parsed.lines.length === 0) throw new Error('没有可检查的订单行')
  const dates = parsed.lines.map(line => {
    if (/^\d{4}-\d{2}-\d{2}/.test(line.orderTime)) return line.orderTime.slice(0, 10)
    const match = /^(\d{4})(\d{2})(\d{2})/.exec(line.date || '')
    return match ? `${match[1]}-${match[2]}-${match[3]}` : ''
  }).filter(Boolean).sort()
  const from = dates[0]
  const to = dates[dates.length - 1]
  const session = await loginErp(username, password, base)
  const binds = await fetchBinds(session)
  const { orders, total } = await fetchOrders(session, { from, to, channelId })
  const result = compare(parsed.lines, orders, binds)
  return {
    file: path.basename(filePath),
    range: { from, to },
    erpTotal: total,
    erpFetched: orders.length,
    ...result,
  }
}
