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
await send('Page.navigate', { url: 'https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list' })
await sleep(6000)
const click = await send('Runtime.evaluate', { expression: `(() => {
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    let doc = null; try { doc = frame.contentDocument } catch {}
    if (!doc) continue;
    for (const el of Array.from(doc.querySelectorAll('span,div,button,a'))) {
      if (String(el.textContent || '').trim() !== '已下架') continue;
      const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
      let node = el;
      while (node) {
        const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
        if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
        node = node.parentElement;
      }
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(5000)
const info = await send('Runtime.evaluate', { expression: `(() => {
  const frame = Array.from(document.querySelectorAll('iframe')).find(frame => { try { return frame.contentWindow?.location?.href.includes('/product/page/list') } catch { return false } });
  let doc = null; try { doc = frame?.contentDocument } catch {}
  const rows = doc ? Array.from(doc.querySelectorAll('tr')).map(row => String(row.innerText || '').replace(/\\s+/g, ' ').trim()).filter(text => text.includes('编辑') || text.includes('删除')).slice(0, 12) : [];
  return { url: frame?.contentWindow?.location?.href || '', text: doc ? String(doc.body?.innerText || '').slice(-2500) : '', rows };
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 14000))
ws.close()
