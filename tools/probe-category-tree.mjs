const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && !item.url.includes('/imworkbench/'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const r = await send('Runtime.evaluate', { expression: `(async () => {
  const res = await fetch('/reuse/sc/product/uniapi/product/listCategoryByParentId?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, credentials: 'include',
    body: 'wmPoiId=28964828&parentId=-1'
  });
  return { status: res.status, json: await res.json() };
})()`, awaitPromise: true, returnByValue: true })
console.log(JSON.stringify(r.result?.result?.value, null, 2).slice(0, 12000))
ws.close()
