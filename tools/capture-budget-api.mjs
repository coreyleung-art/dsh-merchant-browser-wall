const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const main = list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/') && !/imworkbench/.test(item.url))
if (!main) throw new Error('no main page')
async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let id = 0
  const pending = new Map()
  ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
  const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
  return { ws, send }
}
const mainConn = await connect(main.webSocketDebuggerUrl)
const hashResult = await mainConn.send('Runtime.evaluate', { expression: `(() => { const h = location.hash || ''; return h.startsWith('#https://') ? h.slice(1) : '' })()`, returnByValue: true })
const remote = String(hashResult.result?.result?.value || '')
if (!remote) throw new Error('no remote url')
const created = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(remote)}`, { method: 'PUT' })).json()
const page = await connect(created.webSocketDebuggerUrl)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await sleep(9000)
const clickPlan = await page.send('Runtime.evaluate', { expression: `(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a,div'))) {
    if (String(el.textContent || '').trim() !== '一站式推广') continue;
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
})()`, returnByValue: true })
await sleep(8000)
const openBudget = await page.send('Runtime.evaluate', { expression: `(() => {
  const el = document.querySelector('.daily-budget-right-new') || document.querySelector('.daily-budget-arrow');
  if (!el) return { clicked: false };
  let node = el;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true }; }
    if (typeof node.click === 'function') { node.click(); return { clicked: true }; }
    node = node.parentElement;
  }
  return { clicked: false };
})()`, returnByValue: true })
await sleep(2000)
const install = await page.send('Runtime.evaluate', { expression: `(() => {
  window.__promoCaptured = [];
  const originalFetch = window.fetch;
  window.fetch = function(input, init) {
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      const method = (init && init.method) || (input && input.method) || 'GET';
      if (url && /budget|activity|promotion/i.test(url) && String(method).toUpperCase() !== 'GET') {
        window.__promoCaptured.push({ via: 'fetch', url, method, body: String(init && init.body || '').slice(0, 3000) });
        return Promise.reject(new Error('CAPTURE_BLOCKED'));
      }
    } catch (error) {}
    return originalFetch.apply(this, arguments);
  };
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    this.__captureMeta = { method, url };
    return originalOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function(body) {
    try {
      const meta = this.__captureMeta || {};
      if (/budget|activity|promotion/i.test(String(meta.url || '')) && String(meta.method || '').toUpperCase() !== 'GET') {
        window.__promoCaptured.push({ via: 'xhr', url: meta.url, method: meta.method, body: String(body || '').slice(0, 3000) });
        this.abort();
        return;
      }
    } catch (error) {}
    return originalSend.apply(this, arguments);
  };
  return { installed: true };
})()`, returnByValue: true })
const setInput = await page.send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0);
  if (!input) return { filled: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '201');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { filled: true, value: input.value };
})()`, returnByValue: true })
await sleep(500)
const clickUpdate = await page.send('Runtime.evaluate', { expression: `(() => {
  const candidates = Array.from(document.querySelectorAll('div,span,button')).filter(el => String(el.textContent || '').trim() === '立即更新' && el.getBoundingClientRect().width > 0);
  const results = [];
  for (const el of candidates) {
    let clicked = false;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); clicked = true; break; }
      node = node.parentElement;
    }
    if (!clicked && typeof el.click === 'function') { el.click(); clicked = true; }
    results.push(clicked);
  }
  return { clicked: results.some(Boolean), count: candidates.length, results };
})()`, returnByValue: true })
await sleep(3000)
const captured = await page.send('Runtime.evaluate', { expression: `(() => ({ captured: window.__promoCaptured || [], text: document.body.innerText.slice(-800) }))()`, returnByValue: true })
console.log(JSON.stringify({ clickPlan: clickPlan.result?.result?.value, openBudget: openBudget.result?.result?.value, setInput: setInput.result?.result?.value, clickUpdate: clickUpdate.result?.result?.value, result: captured.result?.result?.value }, null, 2).slice(0, 12000))
mainConn.ws.close(); page.ws.close()
