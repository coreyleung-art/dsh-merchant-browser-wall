import fs from 'node:fs'
import path from 'node:path'

const tableId = process.argv[2]
const fields = process.argv.slice(3)
const root = 'merchant-browser-wall/dev-artifacts/feishu-base/records'
const files = fs.readdirSync(root).filter((name) => name.startsWith(tableId + '-') && name.endsWith('.ndjson')).sort()
const rows = []
for (const file of files) {
  const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/^\uFEFF/, '')
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    try { rows.push(JSON.parse(line)) } catch {}
  }
}
for (const row of rows) {
  const picked = {}
  for (const field of fields) picked[field] = row[field]
  console.log(JSON.stringify(picked))
}
console.error('rows=' + rows.length)
