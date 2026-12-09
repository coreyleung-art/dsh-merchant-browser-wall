import fs from 'node:fs'
const buffer = fs.readFileSync('merchant-browser-wall/dev-artifacts/tagtree.json')
const text = buffer[0] === 0xff && buffer[1] === 0xfe ? buffer.toString('utf16le') : buffer.toString('utf8')
const raw = JSON.parse(text.replace(/^\uFEFF/, ''))
const roots = raw.json?.data?.tagList || []
let total = 0
let leaves = 0
for (const root of roots) {
  total += 1
  for (const child of root.subTags || []) {
    total += 1
    if (child.isLeaf === 1) leaves += 1
  }
  if (!root.subTags || root.subTags.length === 0) leaves += 1
}
console.log({ roots: roots.length, total, leaves, names: roots.map(item => item.name) })
console.log('subCounts', roots.map(item => ({ name: item.name, productCount: item.productCount, children: (item.subTags || []).length })))
