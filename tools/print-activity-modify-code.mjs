const port = process.argv[2] || '57379'
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity'))
if (!page) throw new Error('no marketing page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const result = await send('Runtime.evaluate', { expression: `(() => performance.getEntriesByType('resource').map(e => e.name).find(name => name.includes('common.24061fcf.js')))()`, returnByValue: true, timeout: 30000 })
const url = result.result?.result?.value
console.log('url=' + url)
if (url) {
  const text = await (await fetch(url)).text()
  const i = text.indexOf('modifyActivity-v2')
  console.log(text.slice(Math.max(0, i - 3000), i + 3000))
}
ws.close()
