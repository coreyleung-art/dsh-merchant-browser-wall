const port = process.argv[2] || '57379'
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity/pc/merchant/discount/create'))
if (!page) throw new Error('no create page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const select = await send('Runtime.evaluate', { expression: `(() => {
  const el = Array.from(document.querySelectorAll('a.roo-selector-option-item')).find(el => String(el.textContent || '').includes('仙女专属'));
  if (!el) return { selected: false };
  let node = el;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { selected: true, via: 'react' }; }
    if (typeof node.click === 'function') { node.click(); return { selected: true, via: 'click' }; }
    node = node.parentElement;
  }
  return { selected: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(1000)
const confirm = await send('Runtime.evaluate', { expression: `(() => {
  const candidates = Array.from(document.querySelectorAll('button,span,a')).filter(el => String(el.textContent || '').trim() === '确定' && el.getBoundingClientRect().width > 0);
  const el = candidates[candidates.length - 1];
  if (!el) return { clicked: false, count: candidates.length };
  let node = el;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
    if (node.tagName === 'BUTTON' && typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click' }; }
    node = node.parentElement;
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(3000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ text: document.body.innerText.slice(-1200), inputs: Array.from(document.querySelectorAll('input')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ placeholder: el.placeholder, value: el.value, type: el.type })), buttons: Array.from(document.querySelectorAll('button,span')).filter(el => el.getBoundingClientRect().width > 0).map(el => String(el.textContent || '').trim()).filter(t => /确定|取消|折扣|商品|协议|同意/.test(t) && t.length < 30).slice(0, 40) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ select: select.result?.result?.value, confirm: confirm.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 12000))
ws.close()
