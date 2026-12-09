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
  const candidates = Array.from(document.querySelectorAll('div,span,button')).filter(el => String(el.textContent || '').trim() === '立即更新' && el.getBoundingClientRect().width > 0);
  const out = [];
  for (const el of candidates) {
    let node = el;
    let clicked = false;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); clicked = true; break; }
      if (typeof node.click === 'function') { node.click(); clicked = true; break; }
      node = node.parentElement;
    }
    out.push({ text: String(el.textContent || '').trim(), cls: String(el.className || '').slice(0, 100), clicked });
  }
  return { count: candidates.length, out };
})()`, returnByValue: true, timeout: 30000 })
await sleep(7000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ text: document.body.innerText.slice(0, 900), dialogs: Array.from(document.querySelectorAll('.roo-modal, .r2x-modal')).filter(el => el.getBoundingClientRect().width > 0).map(el => String(el.innerText || '').slice(0, 600)).slice(0, 6), budget: String(document.querySelector('.daily-budget-right-new')?.textContent || '') }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 6000))
ws.close()
