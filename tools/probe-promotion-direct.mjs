const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/') && !/imworkbench/.test(item.url))
if (!page) throw new Error('no main page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const result = await send('Runtime.evaluate', { expression: `(() => { const hash = location.hash || ''; return hash.startsWith('#https://') ? hash.slice(1) : ''; })()`, returnByValue: true, timeout: 30000 })
const url = result.result?.result?.value
console.log('remote=' + url)
if (!url) throw new Error('no promotion url')
const created = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
const ws2 = new WebSocket(created.webSocketDebuggerUrl)
const pending2 = new Map(); let id2 = 0
ws2.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending2.has(m.id)) { pending2.get(m.id)(m); pending2.delete(m.id) } }
await new Promise(resolve => { ws2.onopen = resolve })
const send2 = (method, params = {}) => new Promise(resolve => { const next = ++id2; pending2.set(next, resolve); ws2.send(JSON.stringify({ id: next, method, params })) })
await new Promise(resolve => setTimeout(resolve, 10000))
const info = await send2('Runtime.evaluate', { expression: `(() => ({ url: location.href, title: document.title, text: document.body.innerText.slice(0, 2200), inputs: Array.from(document.querySelectorAll('input')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ type: el.type, placeholder: el.placeholder, value: el.value })), buttons: Array.from(document.querySelectorAll('button,span,a')).filter(el => el.getBoundingClientRect().width > 0).map(el => String(el.textContent || '').trim()).filter(t => /余额|消耗|推广|充值|账户|花费|预算/.test(t) && t.length < 40).slice(0, 60) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(info.result?.result?.value || info, null, 2).slice(0, 14000))
ws2.close(); ws.close()
