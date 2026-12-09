import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { dualVerify } from '../verification.js'
import { ActionLedger } from '../action-ledger.js'
import { CapabilityKernel } from '../capability-kernel.js'
import { meituanManifest } from '../adapters/meituan.js'

const same = dualVerify({ primary: { ok: true, value: 494 }, secondary: { ok: true, value: 494 } })
assert.equal(same.verdict, 'consistent')
const diff = dualVerify({ primary: { ok: true, value: 494 }, secondary: { ok: true, value: 493 } })
assert.equal(diff.verdict, 'disagree')
assert.equal(dualVerify({ primary: { ok: false }, secondary: { ok: false } }).verdict, 'both_failed')
assert.equal(dualVerify({ primary: { ok: true, value: 0 }, secondary: { ok: false } }).verdict, 'primary_only')
assert.equal(dualVerify({ primary: { ok: true, value: null }, secondary: { ok: true, value: null } }).verdict, 'no_data')

const kernel = new CapabilityKernel()
kernel.registerManifest(meituanManifest)
const matrix = kernel.matrix()
assert.equal(matrix.total, 33)
assert.equal(matrix.platforms[0].counts.contractOnly, 12)
assert.equal(matrix.platforms[0].gates.length, 6)
assert.ok(matrix.platforms[0].actions.some(action => action.id === 'product.tag.write' && action.gateIds.includes('G-WRITE-TEST-STORE')))
assert.equal(kernel.assertExecutable('meituan', 'product.tag.write').id, 'product.tag.write')
assert.throws(() => kernel.assertExecutable('meituan', 'discount.create'), /不是可执行实现/)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-ledger-'))
const ledger = new ActionLedger(path.join(dir, 'ledger.db'))
const run = ledger.record({ platform: 'meituan', actionId: 'test', before: { value: 1 }, after: { value: 2 }, verdict: 'verified', evidence: { ok: true } })
assert.equal(ledger.list(10).length, 1)
assert.equal(run.status, 'completed')
ledger.close()
fs.rmSync(dir, { recursive: true, force: true })
console.log(JSON.stringify({ dual: [same.verdict, diff.verdict], actions: matrix.total, gates: matrix.platforms[0].gates.length, ledger: true }))
