const port = process.argv[2] || '59954'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const pageInfo = list.find(item => item.type === 'page' && /waimaieapp\.meituan\.com\/ad\//.test(item.url))
if (!pageInfo) throw new Error('no promotion page')
const ws = new WebSocket(pageInfo.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const captured = []
ws.onmessage = async event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Fetch.requestPaused') {
    const request = m.params.request || {}
    const method = String(request.method || '')
    const url = String(request.url || '')
    if (method !== 'GET' && /budget|activity|promotion|discount/i.test(url)) {
      let postData = String(request.postData || '')
      if (!postData) {
        try { const result = await send('Fetch.getRequestPostData', { requestId: m.params.requestId }); postData = String(result.result?.postData || '') } catch {}
      }
      captured.push({ method, url, postData: postData.slice(0, 4000) })
      await send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'Aborted' }).catch(() => {})
    } else {
      await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {})
    }
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
await sleep(500)
const open = await send('Runtime.evaluate', { expression: `(() => {
  const el = document.querySelector('.daily-budget-right-new') || document.querySelector('.daily-budget-arrow');
  if (!el) return { clicked: false };
  let node = el;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true }; }
    node = node.parentElement;
  }
  if (typeof el.click === 'function') { el.click(); return { clicked: true }; }
  return { clicked: false };
})()`, returnByValue: true })
await sleep(1500)
const fill = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0);
  if (!input) return { filled: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '201');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { filled: true, value: input.value };
})()`, returnByValue: true })
await sleep(500)
const click = await send('Runtime.evaluate', { expression: `(() => {
  const buttons = Array.from(document.querySelectorAll('div,span,button')).filter(el => String(el.textContent || '').trim() === '立即更新' && el.getBoundingClientRect().width > 0);
  const out = [];
  for (const el of buttons) {
    let clicked = false;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); clicked = true; break; }
      node = node.parentElement;
    }
    if (!clicked && typeof el.click === 'function') { el.click(); clicked = true; }
    out.push(clicked);
  }
  return { count: buttons.length, out };
})()`, returnByValue: true })
await sleep(4000)
console.log(JSON.stringify({ open: open.result?.result?.value, fill: fill.result?.result?.value, click: click.result?.result?.value, captured }, null, 2).slice(0, 12000))
await send('Fetch.disable').catch(() => {})
ws.close()
