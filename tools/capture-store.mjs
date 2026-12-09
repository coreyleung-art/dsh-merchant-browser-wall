import fs from 'node:fs'

const port = process.argv[2] || '56536'
const out = process.argv[3] || 'mw11-shot.png'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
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
const result = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
const data = result.result?.data
if (!data) {
  console.log(JSON.stringify(result, null, 2))
  process.exit(1)
}
fs.writeFileSync(out, Buffer.from(data, 'base64'))
console.log(JSON.stringify({ ok: true, out, bytes: fs.statSync(out).size, url: page.url }, null, 2))
ws.close()
