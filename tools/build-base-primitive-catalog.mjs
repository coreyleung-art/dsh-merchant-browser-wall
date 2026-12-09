import fs from 'node:fs'
import path from 'node:path'

const root = 'merchant-browser-wall/dev-artifacts/feishu-base/records'
const files = fs.readdirSync(root).filter((name) => name.startsWith('tblavylPPLnrTrQv-') && name.endsWith('.ndjson')).sort()
const rows = []
for (const file of files) {
  const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '')
  for (const line of text.split(/\r?\n/)) if (line.trim()) rows.push(JSON.parse(line))
}
const normalize = {
  batchUpdateMultiTag: { platform: '美团', risk: '高', reason: '分类批量增删改，结构写' },
  tagList: { platform: '美团', risk: '只读', reason: '读取分类树' },
  batchSaveTags: { platform: '美团', risk: '高', reason: '建/改分类，结构写' },
  'tag/delete': { platform: '美团', risk: '高', reason: '删除分类，结构写' },
  batchUpdateTagSequence: { platform: '美团', risk: '高', reason: '重排分类，结构写' },
  searchListPageNew: { platform: '美团', risk: '只读', reason: '读取商品列表' },
  uniDetail: { platform: '美团', risk: '只读', reason: '读取商品详情' },
  listPageModel: { platform: '美团', risk: '只读', reason: '读取平台配置' },
  'H5guard.sign': { platform: '美团', risk: '只读', reason: 'API 签名基础设施' },
}
const catalog = rows.map((row) => {
  const rawText = String(row['文本'] || '').trim()
  const rawName = String(row['名称'] || '').trim()
  const textLooksLikeId = /^[a-z][a-z0-9_./-]*$/i.test(rawText)
  const id = textLooksLikeId ? rawText : rawName
  const platform = String((row['平台'] || [])[0] || '').trim()
  const risk = String((row['风险级'] || [])[0] || '').trim()
  const patch = normalize[id] || {}
  return {
    sourceTable: 'tblavylPPLnrTrQv',
    sourceRecordId: row.record_id,
    id,
    name: textLooksLikeId ? rawName : rawText,
    rawName,
    rawText,
    sourcePlatform: platform,
    sourceRisk: risk,
    platform: platform || patch.platform || '',
    risk: risk || patch.risk || '',
    normalizationReason: patch.reason || '',
    parameters: String(row['参数'] || '').trim(),
    point: Number(row['点价'] || 0),
    createdAt: String(row['创建时间'] || '').trim(),
    status: 'base-only',
  }
})
fs.writeFileSync('merchant-browser-wall/adapters/meituan-base-primitives.json', JSON.stringify({ source: 'feishu-base:QyJdbMK7PaL4O2sJIhpcgndQnEh/tblavylPPLnrTrQv', count: catalog.length, primitives: catalog }, null, 2), 'utf8')
console.log(JSON.stringify({ count: catalog.length, withId: catalog.filter((item) => item.id).length, blankId: catalog.filter((item) => !item.id).length }))
