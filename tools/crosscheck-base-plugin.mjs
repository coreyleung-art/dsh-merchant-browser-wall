import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const baseRoot = 'merchant-browser-wall/dev-artifacts/feishu-base/records'
function rows(tableId) {
  const out = []
  for (const file of fs.readdirSync(baseRoot).filter((name) => name.startsWith(tableId + '-') && name.endsWith('.ndjson')).sort()) {
    const text = fs.readFileSync(path.join(baseRoot, file), 'utf8').replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) if (line.trim()) out.push(JSON.parse(line))
  }
  return out
}
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/product.db')
const productCounts = db.prepare('select store_id, count(*) as spus from product_spu group by store_id order by store_id').all()
const tagCounts = db.prepare('select store_id, count(*) as tags, sum(case when parent_id = 0 then 1 else 0 end) as roots from store_tag group by store_id order by store_id').all()
const pluginProducts = productCounts.reduce((sum, row) => sum + Number(row.spus || 0), 0)
const pluginRoots = tagCounts.reduce((sum, row) => sum + Number(row.roots || 0), 0)
const baseProducts = rows('tbl8OFpH1oINjG8z').length
const baseStructure = rows('tbl6kB6qTfxAZCzR').length
const baseDaily = rows('tblI9Ro4yefcam8G').map((row) => String(row['日期'] || '')).filter(Boolean).sort()
const baseOrders = rows('tbl5zCCtZu2zHGsX').map((row) => String(row['日期'] || '')).filter(Boolean).sort()
const result = {
  plugin: { products: pluginProducts, storeProducts: productCounts, tagRoots: pluginRoots, tagRows: tagCounts.reduce((sum, row) => sum + Number(row.tags || 0), 0) },
  base: { products: baseProducts, structureRows: baseStructure, latestDaily: baseDaily.at(-1) || null, latestOrder: baseOrders.at(-1) || null },
  differences: { products: baseProducts - pluginProducts, roots: baseStructure - pluginRoots },
}
fs.writeFileSync('merchant-browser-wall/dev-artifacts/feishu-base/crosscheck.json', JSON.stringify(result, null, 2), 'utf8')
console.log(JSON.stringify(result, null, 2))
