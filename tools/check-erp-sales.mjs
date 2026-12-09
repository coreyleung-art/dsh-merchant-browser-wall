#!/usr/bin/env node
/**
 * 只读：美团商品销售导出 CSV vs ERP 销售单对齐检查。
 *
 * 用法：
 *   $env:ERP_USER='admin'; $env:ERP_PASSWORD='...'
 *   node tools/check-erp-sales.mjs --file "C:\path\to\商品数据_....csv" [--json]
 *
 * 只读，不写 ERP/平台；不打印密码/token。
 */
import { checkFile } from '../lib/erp-sales-checker.js'

function arg(name, fallback = '') {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const file = arg('file')
if (!file) {
  console.error('用法: node tools/check-erp-sales.mjs --file <美团商品数据.csv>')
  process.exit(2)
}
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
try {
  const report = await checkFile({ filePath: file, username, password, base })
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log('文件:', report.file)
    console.log('日期:', report.range.from, '→', report.range.to)
    console.log('ERP 订单:', report.erpFetched, '/', report.erpTotal)
    console.log('导出:', report.summary.exportKeys, '键 /', report.summary.exportLines, '行；实付', report.summary.exportActual)
    console.log('匹配:', report.summary.matched, '| 缺失:', report.summary.missing, '| 数量差:', report.summary.quantityMismatch, '| 金额差:', report.summary.revenueMismatch, '| 门店差:', report.summary.storeMismatch, '| 门店歧义:', report.summary.storeAmbiguous, '| ERP 多出:', report.summary.extraErpKeys)
    for (const item of report.missing.slice(0, 5)) console.log('  缺失:', item.key, item.name, 'qty=' + item.quantity, 'actual=' + item.actual)
    for (const item of report.quantityMismatch.slice(0, 5)) console.log('  数量差:', item.key, 'export=' + item.exportQty, 'erp=' + item.erpQty)
    for (const item of report.revenueMismatch.slice(0, 5)) console.log('  金额差:', item.key, 'export=' + item.exportActual, 'erp=' + item.erpActual)
    for (const item of report.storeAmbiguous.slice(0, 3)) console.log('  门店歧义:', item.key, item.exportStore, 'POI=' + item.storePoi, '候选=' + item.candidates.map(candidate => candidate.storeId).join(','))
  }
} catch (error) {
  console.error('检查失败:', error instanceof Error ? error.message : String(error))
  process.exit(1)
}
