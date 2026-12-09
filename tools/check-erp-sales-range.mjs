#!/usr/bin/env node
/**
 * 只读：按日期范围检查 ERP 销售数据完整度，并用本地美团商品数据导出做逐单对账。
 *
 * 用法：
 *   $env:ERP_USER='admin'; $env:ERP_PASSWORD='...'
 *   node tools/check-erp-sales-range.mjs [--dir "<download-dir>"] [--from 2025-01-01] [--to 2026-11-05] [--json]
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { loginErp, fetchBinds, fetchOrders, parseMeituanSalesCsv, compare } from '../lib/erp-sales-checker.js'

function arg(name, fallback = '') {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
const dir = arg('dir', process.env.MERCHANT_WALL_IMPORT_DIR || '')
if (!dir) throw new Error('请用 --dir 或 MERCHANT_WALL_IMPORT_DIR 指定平台导出目录')
const from = arg('from', '2025-01-01')
const to = arg('to', new Date().toISOString().slice(0, 10))
const username = process.env.ERP_USER || ''
const password = process.env.ERP_PASSWORD || ''
const base = arg('base', process.env.ERP_BASE || '')
if (!username || !password) {
  console.error('缺少 ERP_USER / ERP_PASSWORD 环境变量')
  process.exit(2)
}
if (!base) {
  console.error('缺少 ERP_BASE 环境变量或 --base')
  process.exit(2)
}
function dayOf(order) {
  return String(order.biz_date || order.order_time || '').slice(0, 10)
}
function exportDay(line) {
  if (/^\d{4}-\d{2}-\d{2}/.test(line.orderTime)) return line.orderTime.slice(0, 10)
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(line.date || '')
  return match ? `${match[1]}-${match[2]}-${match[3]}` : ''
}
try {
  const session = await loginErp(username, password, base)
  const binds = await fetchBinds(session)
  const fetched = await fetchOrders(session, { from, to, pageSize: 2000 })
  const orders = fetched.orders
  const erpDays = new Map()
  for (const order of orders) {
    const day = dayOf(order)
    if (!day) continue
    erpDays.set(day, (erpDays.get(day) || 0) + 1)
  }
  const files = (await fs.readdir(dir)).filter(name => /^商品数据_.*\.csv$/i.test(name)).sort()
  const fileReports = []
  const exportDays = new Set()
  let totalLines = 0
  let totalMatched = 0
  let totalMissing = 0
  let totalQty = 0
  let totalRev = 0
  let totalStoreAmbiguous = 0
  for (const name of files) {
    const filePath = path.join(dir, name)
    const parsed = parseMeituanSalesCsv(await fs.readFile(filePath))
    const dates = new Set(parsed.lines.map(exportDay).filter(Boolean))
    for (const day of dates) exportDays.add(day)
    const relevantOrders = orders.filter(order => dates.has(dayOf(order)))
    const report = compare(parsed.lines, relevantOrders, binds)
    fileReports.push({ file: name, dates: [...dates].sort(), ...report.summary })
    totalLines += parsed.lines.length
    totalMatched += report.summary.matched
    totalMissing += report.summary.missing
    totalQty += report.summary.quantityMismatch
    totalRev += report.summary.revenueMismatch
    totalStoreAmbiguous += report.summary.storeAmbiguous
  }
  const rangeDays = []
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) rangeDays.push(d.toISOString().slice(0, 10))
  const missingDays = rangeDays.filter(day => !erpDays.has(day))
  const firstDay = [...erpDays.keys()].sort()[0] || null
  const lastDay = [...erpDays.keys()].sort().slice(-1)[0] || null
  const result = {
    range: { from, to, days: rangeDays.length },
    erp: {
      orders: orders.length,
      daysWithData: erpDays.size,
      coveragePct: Number(((erpDays.size / rangeDays.length) * 100).toFixed(1)),
      firstDay,
      lastDay,
      missingDays: missingDays.length,
      missingFirst: missingDays.slice(0, 20),
      missingMonths: Object.entries(missingDays.reduce((acc, day) => { const month = day.slice(0, 7); acc[month] = (acc[month] || 0) + 1; return acc }, {})).map(([month, count]) => ({ month, count })),
    },
    exports: {
      files: files.length,
      daysCovered: exportDays.size,
      lines: totalLines,
      matched: totalMatched,
      missing: totalMissing,
      quantityMismatch: totalQty,
      revenueMismatch: totalRev,
      storeAmbiguous: totalStoreAmbiguous,
      filesReport: fileReports,
    },
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log('范围:', result.range.from, '→', result.range.to, '(' + result.range.days + ' 天)')
    console.log('ERP 销售单:', result.erp.orders, '| 有数据天数:', result.erp.daysWithData, '(' + result.erp.coveragePct + '%)', '| 首末:', result.erp.firstDay, '→', result.erp.lastDay)
    console.log('缺失天数:', result.erp.missingDays, '| 缺失月份:', result.erp.missingMonths)
    console.log('本地导出:', result.exports.files, '文件 /', result.exports.daysCovered, '天 /', result.exports.lines, '行')
    console.log('逐单对账: 匹配', result.exports.matched, '| 缺失', result.exports.missing, '| 数量差', result.exports.quantityMismatch, '| 金额差', result.exports.revenueMismatch, '| 门店歧义', result.exports.storeAmbiguous)
    for (const file of result.exports.filesReport) {
      console.log('  -', file.file, file.dates.join(','), 'matched=' + file.matched, 'missing=' + file.missing, 'qty=' + file.quantityMismatch, 'rev=' + file.revenueMismatch, 'storeAmbig=' + file.storeAmbiguous)
    }
  }
} catch (error) {
  console.error('范围检查失败:', error instanceof Error ? error.message : String(error))
  process.exit(1)
}
