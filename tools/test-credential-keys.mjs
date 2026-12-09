/**
 * 凭据键安全回归测试（离线，不需要启动浏览器）。
 * 运行：node tools/test-credential-keys.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WallCore, CREDENTIAL_KEY_RE, sanitizeCredentialId, assertCredentialKey } from '../wall-core.js'

const cases = [
  ['demo-01', 'demo-01'],
  ['DEMO_01', 'demo-01'],
  ['../x', 'x'],
  ['', 'unknown'],
  ['---', 'unknown'],
  ['123', 's-123'],
]
for (const [input, expected] of cases) {
  const actual = sanitizeCredentialId(input)
  assert.equal(actual, expected, `sanitize(${JSON.stringify(input)})`)
  assert.match(actual, /^[a-z][a-z0-9-]*$/, `id grammar: ${actual}`)
}
assert.match('merchant-browser-wall/demo-01', CREDENTIAL_KEY_RE)
assert.throws(() => assertCredentialKey('merchant-browser-wall/store/demo-01/password'), /凭据键非法/)
assert.throws(() => assertCredentialKey('api-router/acc_9i9lavh5'), /凭据键非法/)

const records = new Map()
const credentials = {
  async readRecord(key) {
    return records.get(key) || null
  },
  async modifyRecord(key, updater) {
    const value = await updater()
    records.set(key, value)
    return value
  },
  async deleteRecord(key) {
    records.delete(key)
  },
  async describeRecord(key) {
    return records.has(key) ? { key, kind: records.get(key)?.kind } : null
  },
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-cred-test-'))
const core = new WallCore({ dataDir, credentials })
await core.ready
// 测试不写真实 ~/.dsh/.credentials.yaml 备份
core.backupCredentialStore = async () => {}

try {
  const key = core.credentialKey('demo-01')
  assert.equal(key, 'merchant-browser-wall/demo-01')

  await core.writeSecret('demo-01', 'test-password-not-real')
  assert.ok(records.has(key), 'writeSecret must use legal key')
  assert.equal([...records.keys()].length, 1)
  assert.equal(await core.readSecret('demo-01'), 'test-password-not-real')

  // 反例：key 函数被篡改为非法键时，writeSecret 必须在落盘前拒绝。
  const beforeInvalid = records.size
  const originalCredentialKey = core.credentialKey
  core.credentialKey = () => 'merchant-browser-wall/store/demo-01/password'
  await assert.rejects(() => core.writeSecret('demo-01', 'should-not-persist'), /凭据键非法/)
  assert.equal(records.size, beforeInvalid, 'illegal key must not call modifyRecord')
  core.credentialKey = originalCredentialKey

  await core.deleteSecret('demo-01')
  assert.equal(records.has(key), false, 'deleteSecret must remove legal key')

  const store = await core.createStore({
    name: '凭据测试店',
    platform: 'custom',
    url: 'https://example.com/',
    autoStart: false,
  })
  const updated = await core.setAccount(store.id, { loginName: 'test-account', remark: 'credential regression' })
  assert.equal(updated.account.loginName, 'test-account')
  assert.equal(updated.account.remark, 'credential regression')
  console.log('PASS credential keys: sanitize, key, write/read/delete, account')
} finally {
  await core.dispose().catch(() => {})
  fs.rmSync(dataDir, { recursive: true, force: true })
}
