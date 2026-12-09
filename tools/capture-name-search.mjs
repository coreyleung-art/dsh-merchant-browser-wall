const port = process.argv[2]
const targetName = process.argv[3] || '暖冬烟火'
const url = 'https://shangoue.meituan.com/marketing/shangou/activity/pc/merchant/discount/create?wmPoiId=28964828&acctId=246475746&fromMode=2'
const created = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
const ws = new WebSocket(created.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const requests = []
ws.onmessage = event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Network.requestWillBeSent') {
    const req = m.params.request || {}
    if (['POST', 'PUT'].includes(req.method) && /sku|activity|product|item|query/i.test(String(req.url || ''))) requests.push({ url: req.url, postData: String(req.postData || '').slice(0, 2000) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const evalJs = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 30000 })).result?.result?.value
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const click = text => evalJs(`(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a,div'))) {
    if (el.children.length !== 0) continue;
    if (String(el.textContent || '').trim() !== ${JSON.stringify(text)}) continue;
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return true; }
      if (node.tagName === 'BUTTON' || node.tagName === 'A') { node.click(); return true; }
      node = node.parentElement;
    }
  }
  return false;
})()`)
await send('Network.enable')
await sleep(9000)
await evalJs(`(() => { const i = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '结束时间'); if (i) i.click(); return true; })()`)
await sleep(800)
await evalJs(`(() => {
  const cell = Array.from(document.querySelectorAll('.roo-datepicker-body td')).find(el => String(el.textContent || '').trim() === '7' && el.getBoundingClientRect().width > 0);
  if (!cell) return false;
  let node = cell;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return true; }
    node = node.parentElement;
  }
  return false;
})()`)
await sleep(500)
await click('添加商品')
await sleep(2500)
await click('按名称添加')
await sleep(1000)
await evalJs(`(() => {
  const label = Array.from(document.querySelectorAll('label.roo-radio')).find(el => String(el.textContent || '').trim() === '商品名称');
  if (!label) return false;
  label.click();
  return true;
})()`)
await sleep(800)
const filled = await evalJs(`(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder && (el.placeholder.includes('仅支持精准搜索') || el.placeholder.includes('商品名称')));
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, ${JSON.stringify(targetName)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`)
await sleep(500)
const before = requests.length
await click('搜索')
await sleep(5000)
const text = await evalJs(`({ body: document.body.innerText.slice(-900), inputs: Array.from(document.querySelectorAll('input')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ placeholder: el.placeholder, value: el.value })), checks: Array.from(document.querySelectorAll('input[type=checkbox]')).filter(el => el.getBoundingClientRect().width > 0).length })`)
console.log(JSON.stringify({ filled, requests: requests.slice(before), text }, null, 2).slice(0, 14000))
ws.close()
