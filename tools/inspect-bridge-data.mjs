const list = await (await fetch('http://127.0.0.1:9334/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('bridge-ui'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const evalJs = async expression => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  return r.result?.result?.value ?? r.result?.exceptionDetails ?? r
}
console.log(JSON.stringify(await evalJs(`(async () => {
  try {
    const r = await fetch('/merchant-wall/api/platform/summary');
    const text = await r.text();
    return { status: r.status, text: text.slice(0, 300) };
  } catch (error) { return { error: String(error) }; }
})()`), null, 2))
console.log(JSON.stringify(await evalJs(`({
  state: document.getElementById('dataState')?.textContent,
  field: document.getElementById('dataFieldBody')?.innerText.slice(0, 300),
  summary: document.getElementById('dataSummary')?.innerText,
  entity: document.getElementById('dataEntityList')?.innerText.slice(0, 200)
})`), null, 2))
ws.close()
