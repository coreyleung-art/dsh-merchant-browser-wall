import fs from 'node:fs'
import path from 'node:path'

const root = 'merchant-browser-wall/dev-artifacts/feishu-base/records'
function rows(tableId) {
  const out = []
  for (const file of fs.readdirSync(root).filter((name) => name.startsWith(tableId + '-') && name.endsWith('.ndjson')).sort()) {
    const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) if (line.trim()) out.push(JSON.parse(line))
  }
  return out
}
function maxString(list) {
  return list.filter(Boolean).map(String).sort().at(-1) || null
}
function dates(list) {
  return list.map((value) => String(value || '')).filter(Boolean).sort()
}
const productDaily = rows('tblI9Ro4yefcam8G')
const orderDaily = rows('tbl5zCCtZu2zHGsX')
const inspection = rows('tblxXyUHv1yaHuWq')
const products = rows('tbl8OFpH1oINjG8z')
const structure = rows('tbl6kB6qTfxAZCzR')
const assignment = rows('tbl5EMpLHB7sl47v')
const changes = rows('tbl76mZmbo3D1OYX')
const reports = {
  productDailyMaxDate: maxString(productDaily.map((row) => row['日期'])),
  orderDailyMaxDate: maxString(orderDaily.map((row) => row['日期'])),
  inspectionMaxDate: maxString(inspection.map((row) => row['日期'])),
  productCountRows: products.length,
  productStoreIds: [...new Set(products.map((row) => row['门店ID']))],
  structureRows: structure.length,
  structureStores: [...new Set(structure.map((row) => row['门店']))],
  structureStoreCount: new Set(structure.map((row) => row['门店'])).size,
  assignmentRows: assignment.length,
  latestChanges: changes.slice(-5).map((row) => ({ id: row['变更单号'], status: row['状态'], content: row['变更内容'] })),
}
console.log(JSON.stringify(reports, null, 2))
