// Read-only audit of the Harness credential store.
// DSH requires every persisted credential record key to be "<scope>/<id>"
// where both segments match /^[a-z][a-z0-9-]*$/ (no underscores, one slash).
// Invalid ACTIVE records make @deepseek-ai/dsh-credentials-local fail at
// startup, which aborts the whole Harness boot.
//
// Usage: node tools/audit-credentials.mjs [--file <path>]
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const fileArg = process.argv.indexOf('--file')
const file = fileArg >= 0 ? process.argv[fileArg + 1] : path.join(os.homedir(), '.dsh', '.credentials.yaml')
const KEY_RE = /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/

if (!existsSync(file)) {
  console.error('credential file not found: ' + file)
  process.exit(2)
}

const lines = readFileSync(file, 'utf8').split(/\r?\n/)
let inRecords = false
const active = []
const commented = []
for (const line of lines) {
  if (/^records:\s*$/.test(line)) {
    inRecords = true
    continue
  }
  if (inRecords && /^[A-Za-z]/.test(line)) inRecords = false
  if (!inRecords) continue
  const commentedMatch = line.match(/^\s*#\s+([^:\s]+):\s*$/)
  if (commentedMatch) {
    commented.push(commentedMatch[1])
    continue
  }
  const activeMatch = line.match(/^ {2}([^:\s]+):\s*$/)
  if (activeMatch) active.push(activeMatch[1])
}

const invalidActive = active.filter((key) => !KEY_RE.test(key))
const invalidCommented = commented.filter((key) => !KEY_RE.test(key))

console.log('credential store: ' + file)
console.log('active records: ' + active.length)
for (const key of active) console.log('  ' + (KEY_RE.test(key) ? 'OK  ' : 'BAD ') + key)
if (commented.length > 0) {
  console.log('commented-out records: ' + commented.length)
  for (const key of commented) console.log('  ' + (KEY_RE.test(key) ? 'OK  ' : 'BAD ') + '# ' + key)
}

if (invalidActive.length > 0) {
  console.error('\nFAIL: ' + invalidActive.length + ' active record key(s) violate <scope>/<id>:')
  for (const key of invalidActive) console.error('  - ' + key)
  console.error('The Harness will fail to start while these active records remain.')
  console.error('Fix: remove them (and re-enter the secret later) or migrate them to a legal key.')
  process.exit(1)
}

if (invalidCommented.length > 0) {
  console.log('\nNOTE: ' + invalidCommented.length + ' invalid key(s) are commented out and ignored by the parser,')
  console.log('so boot is safe. Do not uncomment them; re-enter those secrets under legal keys instead.')
}
console.log('\nOK: no active credential record violates the key grammar.')
