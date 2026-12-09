const port = process.argv[2] || '61223'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && /onestop\/pages\/onestop/.test(item.url))
if (!page) throw new Error('no onestop page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const click = await send('Runtime.evaluate', { expression: `(() => {
  const el = document.querySelector('.daily-budget-right-new') || document.querySelector('.daily-budget-arrow');
  if (!el) return { clicked: false };
  let node = el;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react', text: String(el.textContent || '').trim() }; }
    if (typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click', text: String(el.textContent || '').trim() }; }
    node = node.parentElement;
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(2500)
const info = await send('Runtime.evaluate', { expression: `(() => ({
  modals: Array.from(document.querySelectorAll('.r2x-modal')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ text: String(el.innerText || '').slice(0, 1200), inputs: Array.from(el.querySelectorAll('input')).map(input => ({ type: input.type, value: input.value, placeholder: input.placeholder })), buttons: Array.from(el.querySelectorAll('button,div,span')).map(item => String(item.textContent || '').trim()).filter(text => /确定|保存|取消|确认|调整/.test(text) && text.length < 20).slice(0, 20) })),
  inputs: Array.from(document.querySelectorAll('input')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ type: el.type, value: el.value, placeholder: el.placeholder, cls: String(el.className || '').slice(0, 80) }))
}))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 12000))
ws.close()
