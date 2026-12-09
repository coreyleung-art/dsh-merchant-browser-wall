import fs from 'node:fs'
import { meituanManifest } from '../adapters/meituan.js'

const base = JSON.parse(fs.readFileSync('merchant-browser-wall/adapters/meituan-base-primitives.json', 'utf8'))
const current = meituanManifest.actions
const aliases = {
  'product.price.write': ['change_price'],
  'product.stock.write': ['product_batch_stock'],
  'product.shelf.write': ['on_shelf', 'off_shelf', 'product_batch_upshelf', 'product_batch_downshelf'],
  'product.tag.write': ['batchUpdateMultiTag'],
  'category.create': ['category_create'],
  'category.createChild': ['category_create_child'],
  'category.rename': ['category_rename'],
  'category.delete': ['category_delete'],
  'category.pin': ['category_pin'],
  'category.setLevel': ['category_set_level'],
  'category.sort': ['category_sort'],
  'tag.save': ['batchSaveTags'],
  'tag.delete': ['tag/delete'],
  'tag.sort': ['batchUpdateTagSequence'],
  'discount.create': ['discount_create'],
  'product.tags': ['tagList'],
  'product.list': ['product_list_query', 'searchListPageNew'],
  'product.detail': ['uniDetail'],
  'discount.list': ['query_discounts', 'activity_query'],
  'discount.offline': [],
  'discount.edit': ['edit_discount'],
  'category.tree': ['category_list'],
  'store.start': ['chrome_session'],
}
const mappedBase = new Set()
for (const action of current) {
  for (const alias of aliases[action.id] || []) mappedBase.add(alias)
}
const baseIds = new Set(base.primitives.map((item) => item.id))
const mappedBaseActual = new Set([...mappedBase].filter((id) => baseIds.has(id)))
const baseOnly = base.primitives.filter((item) => !mappedBaseActual.has(item.id))
const currentOnly = current.filter((action) => !(aliases[action.id] || []).some((alias) => baseIds.has(alias)))
const lines = [
  '# Base 动作原语对账',
  '',
  `> Base: 83 条；当前内核: ${current.length} 条；已显式映射: ${mappedBaseActual.size} 条；Base 侧未映射: ${baseOnly.length} 条；内核侧无 Base 对应: ${currentOnly.length} 条。`,
  '',
  `> 说明：映射按 Base 实际存在的原语 ID 去重统计；同一内核动作可对应多个 Base 原语。`,
  '',
  '## Base 风险分布',
  '',
  '| 风险 | 数量 |',
  '|---|---:|',
  ...[...new Set(base.primitives.map((item) => item.risk || '(空)'))].map((risk) => `| ${risk || '(空)'} | ${base.primitives.filter((item) => (item.risk || '(空)') === risk).length} |`),
  '',
  '## 已映射',
  '',
  '| 内核动作 | Base 原语 |',
  '|---|---|',
  ...current.filter((action) => (aliases[action.id] || []).length > 0).map((action) => `| \`${action.id}\` | ${aliases[action.id].map((id) => '`' + id + '`').join(' / ')} |`),
  '',
  '## 内核有、Base 无直接对应',
  '',
  ...currentOnly.map((action) => `- \`${action.id}\` ${action.name}`),
  '',
  '## Base 有、内核未映射',
  '',
  ...baseOnly.map((item) => `- \`${item.id || '(无 id)'}\` ${item.name} · ${item.platform || '平台空'} · ${item.risk || '风险空'}`),
  '',
]
fs.writeFileSync('merchant-browser-wall/docs/BASE-PRIMITIVE-GAP.md', lines.join('\n'), 'utf8')
console.log(JSON.stringify({ base: base.primitives.length, current: current.length, mappedBase: mappedBaseActual.size, baseOnly: baseOnly.length, currentOnly: currentOnly.length }))
