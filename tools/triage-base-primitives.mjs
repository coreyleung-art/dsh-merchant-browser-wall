import fs from 'node:fs'
import { meituanManifest } from '../adapters/meituan.js'

const base = JSON.parse(fs.readFileSync('merchant-browser-wall/adapters/meituan-base-primitives.json', 'utf8'))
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
  'discount.edit': ['edit_discount'],
  'discount.offline': [],
  'category.tree': ['category_list'],
  'store.start': ['chrome_session'],
}
const mapped = new Set()
const reverse = new Map()
for (const action of meituanManifest.actions) {
  for (const alias of aliases[action.id] || []) {
    mapped.add(alias)
    reverse.set(alias, action.id)
  }
}

function domainOf(item) {
  const text = `${item.id} ${item.name}`.toLowerCase()
  if (/category|tag|classify|分类/.test(text)) return '分类'
  if (/product|spu|sku|商品|上架|下架|改价|库存/.test(text)) return '商品'
  if (/order|订单|接单|拒单|售后/.test(text)) return '订单售后'
  if (/review|评价/.test(text)) return '评价'
  if (/im_|chat|客服|消息/.test(text)) return 'IM客服'
  if (/bill|finance|income|report|export|账单|财务|报表/.test(text)) return '财务报表'
  if (/discount|promo|activity|活动|折扣|营销/.test(text)) return '营销活动'
  if (/store|poi|chrome|window|navigate|门店|窗口/.test(text)) return '门店运行时'
  if (/violation|notice|alert|违规|公告|告警/.test(text)) return '平台治理'
  return '其他'
}

function dispositionOf(item) {
  if (item.risk === '只读') return 'read-backlog'
  if (item.risk === '高') return 'write-high-backlog'
  if (item.risk === '低') return 'write-low-backlog'
  return 'needs-normalization'
}

function decisionOf(item, isMapped) {
  if (isMapped) {
    const action = meituanManifest.actions.find((candidate) => candidate.id === reverse.get(item.id))
    return action?.implementation === 'contract-only' ? 'adopt-contract-only' : 'adopt-implemented'
  }
  if (item.risk === '只读') return 'defer-read'
  if (item.risk === '高') return 'gated-candidate'
  if (item.risk === '低') return 'contract-candidate'
  return 'needs-info'
}

const rows = base.primitives.map((item) => {
  const isMapped = mapped.has(item.id)
  return {
    ...item,
    mappedAction: reverse.get(item.id) || '',
    domain: domainOf(item),
    disposition: isMapped ? 'mapped' : dispositionOf(item),
    decision: decisionOf(item, isMapped),
  }
})
const groups = {}
for (const row of rows) {
  const key = row.decision + '/' + row.domain
  if (!groups[key]) groups[key] = []
  groups[key].push(row)
}
const lines = ['# Base 83 条动作原语决策表', '', '> 决策是候选，不等于已实现；映射、代码核对和平台实测分开记录。', '']
for (const key of Object.keys(groups).sort()) {
  lines.push(`## ${key} (${groups[key].length})`, '')
  for (const row of groups[key]) {
    lines.push(`- \`${row.id}\` ${row.name} · ${row.platform || '平台空'} · ${row.risk || '风险空'} · source=${row.sourceRecordId}${row.mappedAction ? ' → ' + row.mappedAction : ''}`)
  }
  lines.push('')
}
fs.writeFileSync('merchant-browser-wall/docs/BASE-PRIMITIVE-DECISIONS.md', lines.join('\n'), 'utf8')
fs.writeFileSync('merchant-browser-wall/adapters/meituan-base-primitives.json', JSON.stringify({ source: 'feishu-base:QyJdbMK7PaL4O2sJIhpcgndQnEh/tblavylPPLnrTrQv', count: rows.length, primitives: rows }, null, 2), 'utf8')
console.log(JSON.stringify(Object.fromEntries(Object.entries(groups).map(([key, value]) => [key, value.length])), null, 2))
