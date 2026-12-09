const base = 'http://127.0.0.1:52293'
const stores = ['mw-11', 'mw-17', 'mw-18', 'mw-19', 'mw-20', 'mw-21']
async function get(path) {
  const response = await fetch(base + '/merchant-wall/api' + path)
  return response.json()
}
const report = []
for (const storeId of stores) {
  const tree = await get('/product/tags/tree?storeId=' + encodeURIComponent(storeId))
  const mismatches = []
  for (const tag of tree.tags || []) {
    const rows = await get('/product/db/skus?storeId=' + encodeURIComponent(storeId) + '&limit=5000&tagId=' + encodeURIComponent(tag.id))
    const spus = new Set((rows.rows || []).map(row => Number(row.spuId)).filter(Boolean)).size
    if (spus !== Number(tag.linkedCount || 0)) mismatches.push({ tagId: tag.id, name: tag.name, linkedCount: tag.linkedCount, querySpus: spus })
  }
  report.push({ storeId, tags: (tree.tags || []).length, mismatches: mismatches.slice(0, 10), mismatchCount: mismatches.length })
}
console.log(JSON.stringify(report, null, 2))
