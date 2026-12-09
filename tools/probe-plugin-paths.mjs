const base = 'http://127.0.0.1:52293/merchant-wall/api'
const probes = [
  ['store.start', 'GET', '/stores'],
  ['product.list', 'GET', '/product/db/skus?storeId=mw-11&limit=5'],
  ['product.tags', 'GET', '/product/tags/tree?storeId=mw-11'],
  ['category.tree', 'GET', '/product/category/tree'],
  ['product.detail', 'GET', '/product/tags/associations?storeId=mw-11&spuIds=25027151503'],
  ['discount.list', 'GET', '/product/discounts?stores=mw-11'],
  ['product.category.preflight', 'GET', '/product/category/preflight?storeId=mw-11&spuId=25027151503&categoryId=200001483'],
  ['product.data-status', 'GET', '/product/data-status?storeId=mw-11'],
  ['product.save-templates', 'GET', '/product/save-templates'],
]
const results = []
for (const [id, method, path] of probes) {
  try {
    const response = await fetch(base + path, { method })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    const count = Array.isArray(json?.rows) ? json.rows.length : Array.isArray(json?.tags) ? json.tags.length : Array.isArray(json?.links) ? json.links.length : Array.isArray(json?.templates) ? json.templates.length : Array.isArray(json?.nodes) ? json.nodes.length : Array.isArray(json?.associations) ? json.associations.length : null
    results.push({ id, method, path, status: response.status, ok: response.ok, count, error: json?.error || '' })
  } catch (error) {
    results.push({ id, method, path, status: 0, ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
console.log(JSON.stringify(results, null, 2))
