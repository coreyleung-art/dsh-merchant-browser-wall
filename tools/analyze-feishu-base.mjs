import fs from 'node:fs'
import path from 'node:path'

const root = 'merchant-browser-wall/dev-artifacts/feishu-base'
const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8').replace(/^\uFEFF/, ''))
const tables = []

function readJson(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  return JSON.parse(text)
}

function readPages(prefix) {
  const dir = path.join(root, 'records')
  const files = fs.readdirSync(dir).filter((name) => name.startsWith(prefix + '-') && name.endsWith('.ndjson')).sort()
  const rows = []
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue
      try { rows.push(JSON.parse(line)) } catch {}
    }
  }
  return rows
}

for (const entry of index) {
  const fieldsJson = readJson(path.join(root, 'fields', entry.id + '.json'))
  const fields = fieldsJson?.data?.fields || []
  const rows = readPages(entry.id)
  tables.push({
    id: entry.id,
    name: entry.name,
    rows: rows.length,
    fields: fields.map((field) => ({
      name: field.name,
      type: field.type,
      multiple: field.multiple === true,
      options: Array.isArray(field.options) ? field.options.map((option) => option.name) : undefined,
    })),
    sample: rows.slice(0, 2),
    firstRow: rows[0] || null,
  })
}

fs.writeFileSync(path.join(root, 'audit.json'), JSON.stringify({ tables }, null, 2), 'utf8')
const lines = ['# Feishu Base 逐表索引', '']
for (const table of tables) {
  lines.push(`## ${table.name}`)
  lines.push(`- table_id: ${table.id}`)
  lines.push(`- rows: ${table.rows}`)
  lines.push(`- fields: ${table.fields.map((field) => `${field.name}(${field.type}${field.options ? ':' + field.options.join('|') : ''})`).join('、')}`)
  lines.push('- firstRow: ' + JSON.stringify(table.firstRow).slice(0, 1200))
  lines.push('')
}
fs.writeFileSync(path.join(root, 'schema.md'), lines.join('\n'), 'utf8')
console.log(JSON.stringify({ tables: tables.length, rows: tables.reduce((sum, table) => sum + table.rows, 0) }))
