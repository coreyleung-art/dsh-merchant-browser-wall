const base = 'http://127.0.0.1:52293/merchant-wall/api'
const storeId = 'mw-11'
const skuId = 46427328743
const cases = [
  ['product.price.write', 'price', 136],
  ['product.stock.write', 'stock', 998],
  ['product.shelf.write', 'shelf', 0],
]
const results = []
for (const [id, action, value] of cases) {
  const dry = await fetch(base + '/product/writes/dry-run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ storeId, skuId, action, value }),
  })
  const dryJson = await dry.json()
  const approvalId = dryJson?.approval?.id || ''
  let rejected = null
  if (approvalId) {
    const response = await fetch(base + '/products/approvals/' + encodeURIComponent(approvalId) + '/reject', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({}) })
    rejected = { status: response.status, json: await response.json().catch(() => null) }
  }
  results.push({ id, action, dryStatus: dry.status, blocked: dryJson?.approval?.status || dryJson?.error || '', approvalId, rejectedStatus: rejected?.status || null })
}
console.log(JSON.stringify(results, null, 2))
