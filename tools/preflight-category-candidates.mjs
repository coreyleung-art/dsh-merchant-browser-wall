const base = 'http://127.0.0.1:52293'
const targets = [400000748, 400000745, 400000747, 200001483]
for (const categoryId of targets) {
  const response = await fetch(`${base}/merchant-wall/api/product/category/preflight?storeId=mw-21&spuId=25531057240&categoryId=${categoryId}`)
  const json = await response.json()
  console.log(JSON.stringify({ categoryId, status: response.status, current: json.currentCategoryId, target: json.targetCategoryId, missing: json.missingRequired, templateReady: json.templateReady, feasible: json.feasible, warning: json.warning }))
}
