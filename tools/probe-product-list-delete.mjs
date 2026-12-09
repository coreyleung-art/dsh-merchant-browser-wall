const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const pageInfo = list.find(item => item.type === 'page' && item.url.includes('shangoue.meituan.com'))
if (!pageInfo) throw new Error('no page')
const ws = new WebSocket(pageInfo.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await send('Page.navigate', { url: 'https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list' })
await sleep(9000)
const info = await send('Runtime.evaluate', { expression: `(() => ({
  url: location.href,
  title: document.title,
  text: document.body.innerText.slice(0, 3000),
  buttons: Array.from(document.querySelectorAll('button,[role="button"],a,span,div')).filter(el => { const r = el.getBoundingClientRect(); const t = String(el.textContent || '').trim(); return r.width > 0 && r.height > 0 && t.length > 0 && t.length < 12 && /删除|回收|更多|编辑|下架|上架|商品/.test(t); }).slice(0, 60).map(el => ({ tag: el.tagName, text: String(el.textContent || '').trim(), cls: String(el.className || '') }))
}))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(info.result?.result?.value, null, 2).slice(0, 12000))
ws.close()
