const base = process.env.DSH_WEB_URL || 'http://127.0.0.1:57350'
const api = async (path, options = {}) => {
  const response = await fetch(base + '/merchant-wall/api' + path, { headers: { 'content-type': 'application/json' }, ...options })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: response.status, json, text }
}
const checks = []
const check = (name, pass, detail) => { checks.push({ name, pass, detail }); console.log((pass ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' :: ' + detail : '')) }

const summary = await api('/platform/summary')
check('platform_summary', summary.status === 200 && summary.json?.entities > 0 && summary.json?.fields > 0 && summary.json?.values > 0, JSON.stringify(summary.json))
for (const type of ['product_list_item', 'discount_activity_sku', 'discount_activity']) {
  const dictionary = await api('/platform/dictionary?entityType=' + encodeURIComponent(type))
  const unmapped = (dictionary.json?.fields || []).filter(field => !field.mapped).length
  check('dictionary_' + type, dictionary.status === 200 && unmapped === 0, 'unmapped=' + unmapped)
}
const products = await api('/product/db/skus?storeId=mw-11&limit=1')
check('product_view', products.status === 200 && (products.json?.rows || []).length > 0, 'rows=' + (products.json?.rows || []).length)
const productEntities = await api('/platform/entities?entityType=product_list_item&limit=1')
const firstEntityId = productEntities.json?.entities?.[0]?.id
const entityValues = firstEntityId ? await api('/platform/values/' + encodeURIComponent(firstEntityId)) : { json: { values: [] } }
check('per_element_values', (entityValues.json?.values || []).some(item => Number(item.arrayIndex) >= 0), 'arrayIndexed=' + (entityValues.json?.values || []).filter(item => Number(item.arrayIndex) >= 0).length)
const links = await api('/discount/links?limit=1')
check('discount_view', links.status === 200 && (links.json?.links || []).length > 0, 'links=' + (links.json?.links || []).length)
const firstLink = links.json?.links?.[0]
if (firstLink) {
  const preview = await api('/discount/offline/preview', { method: 'POST', body: JSON.stringify({ storeId: firstLink.storeId, activityId: firstLink.activityId, skuId: firstLink.skuId }) })
  check('discount_offline_preview', preview.status === 200 && preview.json?.executable === true && preview.json?.payload?.itemActList?.length === 1, 'executable=' + preview.json?.executable)
}
const guard = await api('/product/writes/batch/dry-run', { method: 'POST', body: JSON.stringify({ items: [{ storeId: 'mw-19', skuId: 1 }], action: 'shelf', value: 1, allowMultiStore: true }) })
check('non_test_store_guard', guard.status === 400 && /测试白名单/.test(guard.json?.error || ''), 'status=' + guard.status)
const bridge = await api('/bridge-ui')
check('bridge_data_view', bridge.status === 200 && bridge.text.includes('id="dataView"') && bridge.text.includes('loadDataView'), 'html=' + bridge.text.length)
const jobs = await api('/product/batch/jobs')
const badJobs = (jobs.json?.jobs || []).filter(job => {
  const totals = job.result?.totals
  if (!totals || !['succeeded', 'partial', 'failed'].includes(job.status)) return false
  return job.status !== (Number(totals.failed) > 0 ? (Number(totals.verified) > 0 ? 'partial' : 'failed') : 'succeeded')
})
check('batch_job_status_consistency', jobs.status === 200 && badJobs.length === 0, 'bad=' + badJobs.length)

const failed = checks.filter(item => !item.pass)
console.log('\n' + JSON.stringify({ ok: failed.length === 0, total: checks.length, failed: failed.length, checks }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
