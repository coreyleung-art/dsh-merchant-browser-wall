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
const created = await api('POST', '/product/tags/dry-run', { storeId, tagName, mode: 'add', items: [{ storeId, skuId, spuId }] })
if (created.status !== 200) { console.log('DRY_RUN_FAILED', created.status, created.text); process.exit(1) }
const approval = created.json.approval
console.log('DRY_RUN', JSON.stringify({ id: approval.id, tagName: approval.tagName, blocked: created.json.totals.blocked, items: approval.items }))
const added = await api('POST', '/product/tags/' + encodeURIComponent(approval.id) + '/approve', { confirm: true })
console.log('ADD', added.status, JSON.stringify(added.json?.approval ? { status: added.json.approval.status, verified: added.json.totals?.verified, failed: added.json.totals?.failed, matrix: added.json.approval.matrix } : added.text))
if (added.status !== 200 || added.json?.totals?.verified < 1) process.exit(2)
const removed = await api('POST', '/product/tags/dry-run', { storeId, tagName, mode: 'remove', items: [{ storeId, skuId, spuId }] })
if (removed.status !== 200) { console.log('REMOVE_DRY_FAILED', removed.status, removed.text); process.exit(3) }
const removal = await api('POST', '/product/tags/' + encodeURIComponent(removed.json.approval.id) + '/approve', { confirm: true })
console.log('REMOVE', removal.status, JSON.stringify(removal.json?.approval ? { status: removal.json.approval.status, verified: removal.json.totals?.verified, failed: removal.json.totals?.failed, matrix: removal.json.approval.matrix } : removal.text))
