const port = process.argv[2] || '63953'
const categoryId = process.argv[3] || '200001484'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const expression = `(async () => {
  const res = await fetch('/reuse/sc/product/retail/r/getCategoryAttrValues?categoryId=${categoryId}&wmPoiId=31891737&yodaReady=h5&csecplatform=4&csecversion=3.2.1', { credentials: 'include' });
  const json = await res.json();
  return { code: json?.code, data: json?.data };
})()`
const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2).slice(0, 12000))
ws.close()
