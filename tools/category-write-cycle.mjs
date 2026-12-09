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
const storeId = 'mw-21'
const spuId = 25531057240
for (const [categoryId, categoryName] of [[400000748, '鲜花拱门'], [200001483, '礼品鲜花']]) {
  const dry = await api('POST', '/product/category/dry-run', { storeId, spuId, categoryId, categoryName, requestedBy: 'agent' })
  if (dry.status !== 200) { console.log('DRY_FAILED', categoryId, dry.status, dry.text); process.exit(1) }
  const approval = dry.json.approval
  console.log('DRY', JSON.stringify({ categoryId, approvalId: approval.id, before: approval.before, after: approval.after }))
  const approved = await api('POST', '/product/category/' + encodeURIComponent(approval.id) + '/approve', { confirm: true })
  console.log('APPROVE', categoryId, approved.status, JSON.stringify(approved.json?.approval ? { status: approved.json.approval.status, verified: approved.json.approval.verified, readback: approved.json.approval.readback, error: approved.json.approval.error } : approved.text))
  await new Promise(resolve => setTimeout(resolve, 1200))
}
