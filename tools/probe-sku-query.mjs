const list = await (await fetch('http://127.0.0.1:62699/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const r = await send('Runtime.evaluate', { expression: `(async () => {
  const attempts = [];
  for (const body of [
    { poiIds: ['28964828'], saleType: 1, skuIds: [46427328727] },
    { poiIds: ['28964828'], saleType: 1, skuCodes: ['242934872'] },
    { poiIds: ['28964828'], saleType: 1, upcs: ['242934872'] },
    { poiIds: ['28964828'], saleType: 1, skuCodes: ['242934583'] }
  ]) {
    const res = await fetch('/sg/business/sku/querySkuInfo?yodaReady=h5&csecplatform=4&csecversion=4.3.0', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch {}
    attempts.push({ body, status: res.status, json });
  }
  return attempts;
})()`, returnByValue: true, awaitPromise: true })
console.log(JSON.stringify(r.result?.result?.value, null, 2).slice(0, 12000))
ws.close()
