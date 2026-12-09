import assert from 'node:assert/strict'
import { ISSUE_REMEDIATION } from '../wall-core.js'

const issueTypes = [
  'missing_image',
  'missing_detail',
  'missing_selling_point',
  'missing_store_category',
  'title_too_short',
  'title_too_long',
  'sku_price_invalid',
  'sku_stock_invalid',
  'sku_stock_zero',
  'sku_stock_abnormal',
  'blocked_presale',
  'read_error',
  'cross_store_category_mismatch',
  'cross_store_price_spread',
]

for (const type of issueTypes) {
  const rule = ISSUE_REMEDIATION[type]
  assert.ok(rule, 'missing remediation for ' + type)
  assert.ok(['auto', 'input', 'manual', 'blocked', 'retry'].includes(rule.mode), 'bad mode for ' + type)
  if (rule.mode === 'auto' || rule.mode === 'input') {
    assert.ok(['stock', 'price', 'title', 'detail'].includes(rule.actionKind), 'bad actionKind for ' + type)
  }
  if (rule.mode === 'manual' || rule.mode === 'blocked' || rule.mode === 'retry') {
    assert.ok(typeof rule.reason === 'string' && rule.reason.length > 0, 'missing reason for ' + type)
  }
}

assert.equal(Object.keys(ISSUE_REMEDIATION).length, issueTypes.length)
console.log('product issue remediation: ' + String(issueTypes.length) + ' types covered')
