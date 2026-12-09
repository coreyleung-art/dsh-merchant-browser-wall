const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/') && !/imworkbench/.test(item.url))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await sleep(3000)
const click = await send('Runtime.evaluate', { expression: `(() => {
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    let doc = null; try { doc = frame.contentDocument } catch {}
    if (!doc) continue;
    for (const el of Array.from(doc.querySelectorAll('button,span,a,div'))) {
      if (String(el.textContent || '').trim() !== '新建单个商品') continue;
      const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
      let node = el;
      while (node) {
        const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
        if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react', frame: frame.src }; }
        if (typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click', frame: frame.src }; }
        node = node.parentElement;
      }
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(8000)
const info = await send('Runtime.evaluate', { expression: `(() => {
  const frames = Array.from(document.querySelectorAll('iframe')).map(frame => {
    let doc = null; try { doc = frame.contentDocument } catch {}
    return { src: frame.src, url: frame.contentWindow?.location?.href || '', text: doc ? String(doc.body?.innerText || '').slice(0, 1600) : '', inputs: doc ? Array.from(doc.querySelectorAll('input,textarea,select')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ type: el.type, placeholder: el.placeholder, value: el.value })) : [] };
  });
  return { url: location.href, frames };
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 16000))
ws.close()
