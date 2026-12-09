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
const result = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0);
  if (!input) return { found: false };
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 };
  let node = input;
  const chain = [];
  let modal = null;
  for (let i = 0; i < 15 && node; i += 1) {
    chain.push({ tag: node.tagName, cls: String(node.className || '').slice(0, 120), text: String(node.textContent || '').trim().slice(0, 120) });
    if (/modal|budgetset|budget-modal/i.test(String(node.className || '')) && visible(node)) modal = node;
    node = node.parentElement;
  }
  const target = modal || input.closest('.r2x-modal__container') || input.parentElement.parentElement.parentElement;
  const buttons = Array.from(target.querySelectorAll('button,div,span')).filter(el => visible(el) && /^(保存设置|保存|确定|确认|取消)$/.test(String(el.textContent || '').trim())).map(el => ({ tag: el.tagName, text: String(el.textContent || '').trim(), cls: String(el.className || '').slice(0, 120) }));
  return { found: true, value: input.value, chain, targetCls: String(target.className || ''), targetText: String(target.innerText || '').slice(0, 800), buttons };
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2).slice(0, 9000))
ws.close()
