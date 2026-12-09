/**
 * 双通道验证契约。
 *
 * 同一事实必须由两条独立通道读取：
 * primary   DOM/API 通道
 * secondary 视觉/独立 API 通道
 *
 * 不做“单通道成功 = 已验证”。
 */
export const VERDICTS = [
  'consistent',
  'disagree',
  'primary_only',
  'secondary_only',
  'no_data',
  'both_failed',
]

function hasValue(channel) {
  if (!channel || channel.ok !== true) return false
  const value = channel.value
  if (value === null || value === undefined) return false
  if (typeof value === 'string' && value.trim() === '') return false
  if (Array.isArray(value) && value.length === 0) return false
  return true
}

function normalized(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.trim()
  return value
}

export function dualVerify(input = {}) {
  const primary = input.primary || null
  const secondary = input.secondary || null
  const compare = typeof input.compare === 'function'
    ? input.compare
    : (left, right) => JSON.stringify(normalized(left)) === JSON.stringify(normalized(right))
  const primaryHasValue = hasValue(primary)
  const secondaryHasValue = hasValue(secondary)
  let verdict = 'no_data'
  if (!primaryHasValue && !secondaryHasValue) {
    verdict = (!primary?.ok && !secondary?.ok) ? 'both_failed' : 'no_data'
  } else if (primaryHasValue && !secondaryHasValue) {
    verdict = 'primary_only'
  } else if (!primaryHasValue && secondaryHasValue) {
    verdict = 'secondary_only'
  } else {
    verdict = compare(primary.value, secondary.value) ? 'consistent' : 'disagree'
  }
  return {
    verdict,
    verified: verdict === 'consistent',
    primary: primary ? { ok: primary.ok === true, value: primary.value ?? null, evidence: primary.evidence ?? null } : null,
    secondary: secondary ? { ok: secondary.ok === true, value: secondary.value ?? null, evidence: secondary.evidence ?? null } : null,
    at: Date.now(),
  }
}
