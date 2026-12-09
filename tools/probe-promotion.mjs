const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/') && !/imworkbench/.test(item.url))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const menu = await send('Runtime.evaluate', { expression: `(() => Array.from(document.querySelectorAll('span,a,button')).filter(el => /推广|广告|营销/.test(String(el.textContent || '')) && el.getBoundingClientRect().width > 0).map(el => ({ text: String(el.textContent || '').trim().slice(0, 30), tag: el.tagName, cls: String(el.className || '').slice(0, 80) })).slice(0, 30))()`, returnByValue: true, timeout: 30000 })
const click = await send('Runtime.evaluate', { expression: `(() => {
  for (const el of Array.from(document.querySelectorAll('span,a,button'))) {
    if (String(el.textContent || '').trim() !== '门店推广') continue;
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
      if (typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click' }; }
      node = node.parentElement;
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(6000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ url: location.href, title: document.title, iframes: Array.from(document.querySelectorAll('iframe')).map(f => f.src), text: document.body.innerText.slice(0, 1600), buttons: Array.from(document.querySelectorAll('button,span,a')).filter(el => el.getBoundingClientRect().width > 0).map(el => String(el.textContent || '').trim()).filter(t => /余额|消耗|推广|充值|账户/.test(t) && t.length < 40).slice(0, 50) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ menu: menu.result?.result?.value, click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 14000))
ws.close()
