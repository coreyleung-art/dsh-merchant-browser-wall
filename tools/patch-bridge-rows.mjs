import fs from 'node:fs'
const file = 'merchant-browser-wall/lib/bridge-ui.html'
const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
const index = lines.findIndex(line => line.includes('const rows = (values.values'))
if (index < 0) throw new Error('rows line not found')
lines[index] = '    const rows = (values.values || []).map(item => `<tr><td><code>${escapeHtml(item.path)}</code></td><td class="muted">${escapeHtml(dataValue(item.value))}</td></tr>`).join(\'\');'
if (lines[index + 1] && lines[index + 1].includes('dataEntityDetail')) {
  lines[index + 1] = '    if ($(\'dataEntityDetail\')) $(\'dataEntityDetail\').innerHTML = \'<div class="muted">\' + escapeHtml(entity.entityType) + \' · \' + escapeHtml(entity.source) + \'</div><pre style="max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:12px;background:var(--surface-2);padding:10px;border-radius:8px">\' + escapeHtml(JSON.stringify(entity.raw || {}, null, 2)) + \'</pre><h3 style="font-size:13px;margin:10px 0 4px">字段值 \' + (values.values || []).length + \'</h3><div class="table-wrap"><table class="discount-table"><thead><tr><th>路径</th><th>值</th></tr></thead><tbody>\' + (rows || \'<tr><td colspan="2"><div class="empty-state">没有字段值</div></td></tr>\') + \'</tbody></table></div>\';'
}
fs.writeFileSync(file, lines.join('\n'))
console.log('patched', index + 1, index + 2)
