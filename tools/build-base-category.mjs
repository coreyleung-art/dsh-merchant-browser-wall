import fs from 'node:fs'
import path from 'node:path'

const root = 'merchant-browser-wall/dev-artifacts/feishu-base/records'
const files = fs.readdirSync(root).filter((name) => name.startsWith('tbl6kB6qTfxAZCzR-') && name.endsWith('.ndjson')).sort()
const rows = []
for (const file of files) {
  const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '')
  for (const line of text.split(/\r?\n/)) if (line.trim()) rows.push(JSON.parse(line))
}
const categories = rows.map((row) => ({
  sourceRecordId: row.record_id,
  storeId: String(row['门店ID'] || ''),
  storeName: String(row['门店'] || ''),
  categoryId: String(row['分类ID'] || ''),
  name: String(row['分类名'] || ''),
  level: Number(row['层级'] || 0),
  productCount: Number(row['商品数'] || 0),
  order: Number(row['顺序'] || 0),
  type: String((row['类型'] || [])[0] || ''),
}))
fs.writeFileSync('merchant-browser-wall/adapters/base-category-structure.json', JSON.stringify({ source: 'feishu-base:QyJdbMK7PaL4O2sJIhpcgndQnEh/tbl6kB6qTfxAZCzR', count: categories.length, categories }, null, 2), 'utf8')
console.log(JSON.stringify({ count: categories.length, stores: [...new Set(categories.map((row) => row.storeId))] }))
