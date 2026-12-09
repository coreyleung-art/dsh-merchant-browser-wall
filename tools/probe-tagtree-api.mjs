const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && !item.url.includes('/imworkbench/'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const requests = []
ws.onmessage = event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Network.requestWillBeSent') {
    const req = m.params.request || {}
    if (req.method === 'POST' && /\/reuse\/sc\/product|tag|category/i.test(String(req.url || ''))) requests.push({ url: req.url, postData: String(req.postData || '').slice(0, 800) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await send('Network.enable')
await send('Page.navigate', { url: 'https://shangoue.meituan.com/reuse/sc/product/page/list/product/list' })
await new Promise(resolve => setTimeout(resolve, 9000))
const map = new Map()
for (const item of requests) if (!map.has(item.url)) map.set(item.url, item)
console.log(JSON.stringify([...map.values()], null, 2).slice(0, 16000))
ws.close()
