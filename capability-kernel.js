/**
 * 平台经营能力内核（Capability Kernel）。
 *
 * 这层只认契约，不认 DSH、不认页面组件、不认具体 URL 拼接。
 * 平台适配包注册 ActionContract；宿主层通过内核查询和执行。
 */

const KINDS = new Set(['read', 'write', 'control'])
const RISKS = new Set(['low', 'medium', 'high'])
const REVERSIBLE_CLASSES = new Set(['reversible', 'baseline', 'compensable', 'irreversible', 'read-only'])

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export class CapabilityContractError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CapabilityContractError'
  }
}

export function defineAction(input = {}) {
  const action = {
    id: text(input.id),
    name: text(input.name) || text(input.id),
    kind: text(input.kind),
    targetType: text(input.targetType) || 'store',
    risk: text(input.risk) || 'low',
    approval: text(input.approval) || (input.kind === 'write' ? 'required' : 'none'),
    reversible: input.reversible === true,
    irreversible: input.irreversible === true,
    reversibleClass: text(input.reversibleClass),
    verify: text(input.verify),
    verifyPrimary: text(input.verifyPrimary) || text(input.verify),
    verifySecondary: text(input.verifySecondary),
    verdictStates: Array.isArray(input.verdictStates) ? input.verdictStates.map(text).filter(Boolean) : [],
    inverse: text(input.inverse),
    compensation: text(input.compensation),
    baseline: text(input.baseline),
    preconditions: Array.isArray(input.preconditions) ? input.preconditions.map(text).filter(Boolean) : [],
    negativeControls: Array.isArray(input.negativeControls) ? input.negativeControls.map(text).filter(Boolean) : [],
    gateIds: Array.isArray(input.gateIds) ? input.gateIds.map(text).filter(Boolean) : [],
    endpoint: text(input.endpoint),
    sourceTable: text(input.sourceTable),
    sourceRecordId: text(input.sourceRecordId),
    changeId: text(input.changeId),
    evidence: text(input.evidence),
    adapterVersion: text(input.adapterVersion),
    implementation: text(input.implementation) || 'implemented',
    verifiedAt: text(input.verifiedAt),
    note: text(input.note),
  }
  if (!action.id) throw new CapabilityContractError('action.id 必填')
  if (!KINDS.has(action.kind)) throw new CapabilityContractError(`${action.id}: kind 必须是 read/write/control`)
  if (!RISKS.has(action.risk)) throw new CapabilityContractError(`${action.id}: risk 必须是 low/medium/high`)
  if (action.reversibleClass && !REVERSIBLE_CLASSES.has(action.reversibleClass)) {
    throw new CapabilityContractError(`${action.id}: reversibleClass 非法`)
  }
  if (action.kind === 'write') {
    if (!action.verifyPrimary) throw new CapabilityContractError(`${action.id}: 写动作必须有 verifyPrimary`)
    if (!action.reversible && !action.irreversible && !action.compensation && !action.inverse && !action.reversibleClass) {
      throw new CapabilityContractError(`${action.id}: 写动作必须声明 reversibleClass / inverse / compensation / irreversible`)
    }
  }
  return action
}

export function defineGate(input = {}) {
  const gate = {
    id: text(input.id),
    name: text(input.name) || text(input.id),
    rule: text(input.rule),
    severity: text(input.severity) || 'blocking',
    sourceTable: text(input.sourceTable),
    sourceRecordId: text(input.sourceRecordId),
  }
  if (!gate.id) throw new CapabilityContractError('gate.id 必填')
  if (!gate.rule) throw new CapabilityContractError(`${gate.id}: gate.rule 必填`)
  return gate
}

export function defineManifest(input = {}) {
  const manifest = {
    platform: text(input.platform),
    version: text(input.version) || '0',
    updatedAt: text(input.updatedAt) || '',
    actions: Array.isArray(input.actions) ? input.actions.map(defineAction) : [],
    gates: Array.isArray(input.gates) ? input.gates.map(defineGate) : [],
    notes: text(input.notes),
  }
  if (!manifest.platform) throw new CapabilityContractError('manifest.platform 必填')
  if (manifest.actions.length === 0) throw new CapabilityContractError(`${manifest.platform}: actions 不能为空`)
  const ids = new Set()
  for (const action of manifest.actions) {
    if (ids.has(action.id)) throw new CapabilityContractError(`${manifest.platform}: 重复动作 ${action.id}`)
    ids.add(action.id)
  }
  const gateIds = new Set(manifest.gates.map((gate) => gate.id))
  for (const action of manifest.actions) {
    for (const gateId of action.gateIds) {
      if (!gateIds.has(gateId)) throw new CapabilityContractError(`${manifest.platform}: ${action.id} 引用了不存在的 gate ${gateId}`)
    }
  }
  return manifest
}

export class CapabilityKernel {
  constructor() {
    this.manifests = new Map()
    this.drift = new Map()
  }

  registerManifest(manifest) {
    const normalized = defineManifest(manifest)
    this.manifests.set(normalized.platform, normalized)
    return normalized
  }

  list(platform = '') {
    if (platform !== '') return this.manifests.get(platform)?.actions || []
    const out = []
    for (const manifest of this.manifests.values()) {
      for (const action of manifest.actions) out.push({ platform: manifest.platform, ...action })
    }
    return out
  }

  action(platform, id) {
    return this.list(platform).find((action) => action.id === id) || null
  }

  assertExecutable(platform, id) {
    const action = this.action(platform, id)
    if (!action) throw new CapabilityContractError(`未注册动作：${platform}/${id}`)
    if (action.implementation !== 'implemented') {
      throw new CapabilityContractError(`动作不是可执行实现：${platform}/${id} (${action.implementation})`)
    }
    if (action.kind === 'write' && !action.verifyPrimary) {
      throw new CapabilityContractError(`写动作缺少 verifyPrimary：${platform}/${id}`)
    }
    return action
  }

  markDrift(platform, id, reason) {
    this.drift.set(`${platform}:${id}`, { platform, id, reason: String(reason || ''), at: Date.now() })
  }

  clearDrift(platform, id) {
    this.drift.delete(`${platform}:${id}`)
  }

  matrix() {
    const platforms = []
    for (const manifest of this.manifests.values()) {
      const actions = manifest.actions.map((action) => {
        const drift = this.drift.get(`${manifest.platform}:${action.id}`) || null
        return { ...action, executable: action.implementation === 'implemented', drift }
      })
      platforms.push({
        platform: manifest.platform,
        version: manifest.version,
        updatedAt: manifest.updatedAt,
        counts: {
          total: actions.length,
          read: actions.filter((action) => action.kind === 'read').length,
          write: actions.filter((action) => action.kind === 'write').length,
          control: actions.filter((action) => action.kind === 'control').length,
          reversibleWrites: actions.filter((action) => action.kind === 'write' && (action.reversible || action.reversibleClass === 'reversible')).length,
          irreversibleWrites: actions.filter((action) => action.kind === 'write' && (action.irreversible || action.reversibleClass === 'irreversible')).length,
          contractOnly: actions.filter((action) => action.implementation === 'contract-only').length,
          implemented: actions.filter((action) => action.implementation === 'implemented').length,
        },
        gates: manifest.gates,
        actions,
      })
    }
    return { platforms, total: platforms.reduce((sum, item) => sum + item.counts.total, 0) }
  }
}
