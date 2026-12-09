const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && !item.url.includes('/imworkbench/'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const requests = []
ws.onmessage = event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Network.requestWillBeSent') {
    const req = m.params.request || {}
    if (/categor|group|class/i.test(String(req.url || ''))) requests.push({ method: req.method, url: req.url, postData: String(req.postData || '').slice(0, 1000) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await send('Network.enable')
await send('Page.navigate', { url: 'https://shangoue.meituan.com/reuse/sc/product/page/list/product/list' })
await new Promise(resolve => setTimeout(resolve, 9000))
const r = await send('Runtime.evaluate', { expression: `(() => ({
  url: location.href,
  text: document.body.innerText.slice(0, 3000),
  buttons: Array.from(document.querySelectorAll('button,span,a,div')).filter(el => { const t = String(el.textContent || '').trim(); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && t.length < 24 && /分类|分组|类目|商品管理/.test(t); }).slice(0, 40).map(el => ({ tag: el.tagName, text: String(el.textContent || '').trim(), cls: String(el.className || '').slice(0, 60) }))
}))()`, returnByValue: true })
console.log(JSON.stringify({ page: r.result?.result?.value, requests: requests.slice(-30) }, null, 2).slice(0, 16000))
ws.close()
