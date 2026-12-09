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
const click = await send('Runtime.evaluate', { expression: `(() => {
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    let doc = null; try { doc = frame.contentDocument } catch {}
    if (!doc) continue;
    for (const el of Array.from(doc.querySelectorAll('div.src-components-Navigation-item_nav'))) {
      if (String(el.textContent || '').trim() !== '新建单个商品') continue;
      const key = Object.keys(el).find(k => k.startsWith('__reactProps'));
      if (key && el[key] && typeof el[key].onClick === 'function') { el[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: el, target: el }); return { clicked: true, via: 'react' }; }
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(8000)
const info = await send('Runtime.evaluate', { expression: `(() => {
  const frames = Array.from(document.querySelectorAll('iframe')).map(frame => {
    let doc = null; try { doc = frame.contentDocument } catch {}
    return { url: frame.contentWindow?.location?.href || '', text: doc ? String(doc.body?.innerText || '').slice(0, 2000) : '', inputs: doc ? Array.from(doc.querySelectorAll('input,textarea,select')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ type: el.type, placeholder: el.placeholder, value: el.value })) : [], buttons: doc ? Array.from(doc.querySelectorAll('button,span,div')).filter(el => el.getBoundingClientRect().width > 0).map(el => String(el.textContent || '').trim()).filter(t => /保存|取消|类目|价格|库存|图片|商品名称/.test(t) && t.length < 30).slice(0, 50) : [] };
  });
  return { url: location.href, frames };
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 18000))
ws.close()
