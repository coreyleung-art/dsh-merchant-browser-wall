const base = 'http://127.0.0.1:52293'
async function api(method, path, body) {
  const response = await fetch(base + '/merchant-wall/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json; charset=utf-8' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: response.status, json, text }
}
const storeId = 'mw-11'
const skuId = 46427328743
const spuId = 25027151503
const tagName = '粉色系【柔情】'
const tagId = 1775711913
async function hasLocalLink() {
  const response = await api('GET', `/product/db/skus?storeId=${storeId}&limit=1000&tagId=${tagId}`)
  const rows = response.json?.rows || []
  return { count: rows.length, found: rows.some(row => Number(row.skuId) === skuId) }
}
const before = await hasLocalLink()
const dryAdd = await api('POST', '/product/tags/dry-run', { storeId, tagName, mode: 'add', items: [{ storeId, skuId, spuId }] })
if (dryAdd.status !== 200) { console.log('DRY_ADD_FAILED', dryAdd.status, dryAdd.text); process.exit(1) }
const add = await api('POST', '/product/tags/' + encodeURIComponent(dryAdd.json.approval.id) + '/approve', { confirm: true })
console.log('ADD', add.status, JSON.stringify(add.json?.approval ? { status: add.json.approval.status, verified: add.json.totals?.verified } : add.text))
const afterAdd = await hasLocalLink()
const dryRemove = await api('POST', '/product/tags/dry-run', { storeId, tagName, mode: 'remove', items: [{ storeId, skuId, spuId }] })
if (dryRemove.status !== 200) { console.log('DRY_REMOVE_FAILED', dryRemove.status, dryRemove.text); process.exit(2) }
const remove = await api('POST', '/product/tags/' + encodeURIComponent(dryRemove.json.approval.id) + '/approve', { confirm: true })
console.log('REMOVE', remove.status, JSON.stringify(remove.json?.approval ? { status: remove.json.approval.status, verified: remove.json.totals?.verified } : remove.text))
const afterRemove = await hasLocalLink()
console.log('LOCAL_LINK', JSON.stringify({ before, afterAdd, afterRemove }))
