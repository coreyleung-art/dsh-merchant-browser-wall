const response = await fetch('http://127.0.0.1:52293/merchant-wall/api/product/category/tree')
const payload = await response.json()
const nodes = payload.nodes || []
const ids = new Set(nodes.map(node => Number(node.id)))
const orphans = nodes.filter(node => Number(node.parentId) !== 0 && !ids.has(Number(node.parentId)))
const roots = nodes.filter(node => Number(node.parentId) === 0)
console.log(JSON.stringify({ total: nodes.length, roots: roots.length, orphanCount: orphans.length, orphans }, null, 2))
