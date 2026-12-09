const base = process.env.DSH_WEB_URL || 'http://127.0.0.1:52293'
const stores = ['mw-11', 'mw-17', 'mw-18', 'mw-19', 'mw-20', 'mw-21']
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function api(method, path, body) {
  const response = await fetch(base + '/merchant-wall/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(420000),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (!response.ok) throw new Error(method + ' ' + path + ' ' + response.status + ' ' + text.slice(0, 300))
  return json
}

async function waitRunning(storeId) {
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const payload = await api('GET', '/stores')
    const store = (payload.stores || []).find(item => item.id === storeId)
    if (store && store.state === 'running') return
    await sleep(1000)
  }
  throw new Error(storeId + ' 启动超时')
}

const results = []
for (const storeId of stores) {
  const startedAt = Date.now()
  try {
    await api('POST', '/stores/' + encodeURIComponent(storeId) + '/start', {})
    await waitRunning(storeId)
    const snapshot = await api('POST', '/product/batches/snapshot', { storeIds: [storeId] })
    const links = await api('POST', '/product/tags/links/sync', { storeId })
    results.push({ storeId, ok: true, snapshots: snapshot.totals, links: links.links, ms: Date.now() - startedAt })
  } catch (error) {
    results.push({ storeId, ok: false, error: error instanceof Error ? error.message : String(error), ms: Date.now() - startedAt })
  } finally {
    try { await api('POST', '/stores/' + encodeURIComponent(storeId) + '/stop', {}) } catch {}
  }
  console.log(JSON.stringify(results[results.length - 1]))
}
console.log('SUMMARY ' + JSON.stringify(results))
