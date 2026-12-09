const port = process.argv[2] || '56536'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('shangoue'))
if (!page) {
  console.log(JSON.stringify({ error: 'no page', targets: list.map(item => ({ type: item.type, url: item.url })) }, null, 2))
  process.exit(0)
}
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
const expression = `(() => ({
  url: location.href,
  title: document.title,
  bodyText: String(document.body?.innerText || '').slice(0, 1200),
  bodyLength: String(document.body?.innerText || '').length,
  rootLength: document.getElementById('root')?.innerHTML?.length || 0,
  iframes: Array.from(document.querySelectorAll('iframe')).map(frame => ({ src: frame.src, w: frame.clientWidth, h: frame.clientHeight }))
}))()`
const result = await send('Runtime.evaluate', { expression, returnByValue: true })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
