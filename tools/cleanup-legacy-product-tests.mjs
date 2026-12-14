import fs from 'node:fs'
import path from 'node:path'

const dir = 'C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall'
const archive = 'C:/Users/YOUR_USERNAME/Documents/deepseek-harness/default-workspace/merchant-browser-wall/dev-artifacts'
fs.mkdirSync(archive, { recursive: true })
for (const name of ['product-plans.json', 'product-rules.json']) {
  const file = path.join(dir, name)
  if (!fs.existsSync(file)) continue
  fs.copyFileSync(file, path.join(archive, name + '.bak'))
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (Array.isArray(payload.plans)) payload.plans = []
  if (Array.isArray(payload.rules)) payload.rules = []
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8')
  console.log(name, 'cleared')
}
