const list = await (await fetch('http://127.0.0.1:9334/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('bridge-ui'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const events = []
ws.onmessage = event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') events.push({ kind: 'exception', text: m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text })
  if (m.method === 'Log.entryAdded') events.push({ kind: 'log', level: m.params.entry?.level, text: m.params.entry?.text })
  if (m.method === 'Runtime.consoleAPICalled') events.push({ kind: 'console', level: m.params.type, text: (m.params.args || []).map(arg => arg.value ?? arg.description).join(' ') })
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await send('Runtime.enable')
await send('Log.enable')
await send('Page.enable')
await send('Page.reload', { ignoreCache: true })
await new Promise(resolve => setTimeout(resolve, 7000))
const state = await send('Runtime.evaluate', { expression: `({ state: document.getElementById('dataState')?.textContent, field: document.getElementById('dataFieldBody')?.innerText.slice(0, 100), keys: typeof escapeHtml, load: typeof loadDataView })`, returnByValue: true })
console.log(JSON.stringify({ state: state.result?.result?.value, events: events.slice(-20) }, null, 2).slice(0, 12000))
ws.close()
