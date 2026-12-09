import fs from 'node:fs'
import { meituanManifest } from '../adapters/meituan.js'

const base = JSON.parse(fs.readFileSync('merchant-browser-wall/adapters/meituan-base-primitives.json', 'utf8'))
const source = fs.readFileSync('merchant-browser-wall/wall-core.js', 'utf8')
const mapping = {
  chrome_session: { action: 'store.start', symbol: 'startStore' },
  product_list_query: { action: 'product.list', symbol: 'syncStoreProducts' },
  searchListPageNew: { action: 'product.list', symbol: 'syncStoreProducts' },
  uniDetail: { action: 'product.detail', symbol: 'readProductDetail' },
  tagList: { action: 'product.tags', symbol: 'readStoreProductTags' },
  category_list: { action: 'category.tree', symbol: 'productTagTree' },
  query_discounts: { action: 'discount.list', symbol: 'queryStoreDiscounts' },
  activity_query: { action: 'discount.list', symbol: 'queryStoreDiscounts' },
  change_price: { action: 'product.price.write', symbol: 'batchProductWrite' },
  product_batch_stock: { action: 'product.stock.write', symbol: 'batchProductWrite' },
  on_shelf: { action: 'product.shelf.write', symbol: 'batchProductWrite' },
  off_shelf: { action: 'product.shelf.write', symbol: 'batchProductWrite' },
  product_batch_upshelf: { action: 'product.shelf.write', symbol: 'batchProductWrite' },
  product_batch_downshelf: { action: 'product.shelf.write', symbol: 'batchProductWrite' },
  batchUpdateMultiTag: { action: 'product.tag.write', symbol: 'batchProductWrite' },
  discount_create: { action: 'discount.create', symbol: '' },
  edit_discount: { action: 'discount.edit', symbol: '' },
  category_create: { action: 'category.create', symbol: '' },
  category_create_child: { action: 'category.createChild', symbol: '' },
  category_rename: { action: 'category.rename', symbol: '' },
  category_delete: { action: 'category.delete', symbol: '' },
  category_pin: { action: 'category.pin', symbol: '' },
  category_set_level: { action: 'category.setLevel', symbol: '' },
  category_sort: { action: 'category.sort', symbol: '' },
  batchSaveTags: { action: 'tag.save', symbol: '' },
  'tag/delete': { action: 'tag.delete', symbol: '' },
  batchUpdateTagSequence: { action: 'tag.sort', symbol: '' },
}
const actions = new Map(meituanManifest.actions.map((action) => [action.id, action]))
const rows = base.primitives.filter((item) => mapping[item.id]).map((item) => {
  const map = mapping[item.id]
  const action = actions.get(map.action)
  const symbolFound = map.symbol !== '' && source.includes(map.symbol)
  const status = action?.implementation === 'contract-only' ? 'contract-only' : symbolFound ? 'code-verified' : 'not-found'
  return { baseId: item.id, baseName: item.name, actionId: map.action, actionName: action?.name || '', symbol: map.symbol, status }
})
const lines = ['# Base 原语 → 代码静态核对', '', '> 只做静态符号核对；“code-verified”不代表平台实测。', '', '| Base 原语 | 内核动作 | 代码符号 | 状态 |', '|---|---|---|---|']
for (const row of rows) lines.push(`| \`${row.baseId}\` | \`${row.actionId}\` | \`${row.symbol || '—'}\` | ${row.status} |`)
lines.push('', '## 统计', '')
for (const status of [...new Set(rows.map((row) => row.status))]) lines.push(`- ${status}: ${rows.filter((row) => row.status === status).length}`)
fs.writeFileSync('merchant-browser-wall/docs/BASE-CODE-VERIFICATION.md', lines.join('\n'), 'utf8')
console.log(JSON.stringify({ total: rows.length, statuses: Object.fromEntries([...new Set(rows.map((row) => row.status))].map((status) => [status, rows.filter((row) => row.status === status).length])), missingSymbols: rows.filter((row) => row.status === 'not-found') }))
