const port = process.argv[2] || '63953'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => {
  const next = ++id
  pending.set(next, resolve)
  ws.send(JSON.stringify({ id: next, method, params }))
})
const expression = `(async () => {
  const out = [];
  for (let categoryId = 200001480; categoryId <= 200001520; categoryId += 1) {
    try {
      const res = await fetch('/reuse/sc/product/retail/r/getCategoryAttrValues?categoryId=' + categoryId + '&wmPoiId=31891737&yodaReady=h5&csecplatform=4&csecversion=3.2.1', { credentials: 'include' });
      const json = await res.json();
      const attrs = json?.data?.attrAndValueList || [];
      if (json?.code === 0 && attrs.length > 0) out.push({ categoryId, count: attrs.length, names: attrs.slice(0, 5).map(a => a.attrName || a.name), required: attrs.filter(a => Number(a.required) === 1).map(a => a.attrName || a.name) });
    } catch {}
  }
  return out;
})()`
const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
