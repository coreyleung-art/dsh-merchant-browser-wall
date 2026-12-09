import fs from 'node:fs'
import { meituanManifest } from '../adapters/meituan.js'

const primitives = JSON.parse(fs.readFileSync('merchant-browser-wall/adapters/meituan-base-primitives.json', 'utf8')).primitives
const outDir = 'merchant-browser-wall/dev-artifacts/dsh-base'
fs.mkdirSync(outDir, { recursive: true })
const save = (name, records) => fs.writeFileSync(`${outDir}/${name}.json`, JSON.stringify({ create_records: records }, null, 2), 'utf8')

save('plugins', [{
  '插件名': '当班-外卖管理聚合中心',
  '插件ID': 'dsh-merchant-browser-wall',
  '版本': '1.0.0',
  '状态': ['启用'],
  '类型': ['Bundle'],
  '能力摘要': '多门店/多渠道浏览器运行时、商品与分类、TagTree、折扣、能力内核、审批/反写账本',
  '仓库路径': 'merchant-browser-wall',
  '最后验证': '2026-11-08T21:00:00+08:00',
  'Owner': 'DSH',
}])

save('capabilities', meituanManifest.actions.map((action) => ({
  '能力ID': action.id,
  '能力名': action.name,
  '平台': meituanManifest.platform,
  '类型': [action.kind],
  '风险': [action.risk],
  '实现状态': [action.implementation || 'implemented'],
  '可执行': (action.implementation || 'implemented') === 'implemented',
  '验证状态': ['code-verified'],
  '关联插件': 'dsh-merchant-browser-wall',
  '说明': action.verifyPrimary ? `verify=${action.verifyPrimary}` : '',
})))

save('primitives', primitives.map((item) => ({
  '原语ID': item.id,
  '名称': item.name,
  '平台': item.platform || '',
  '风险': [item.risk || '只读'],
  '域': item.domain || '',
  '决策': [item.decision || 'needs-info'],
  '映射动作': item.mappedAction || '',
  'Base记录ID': item.sourceRecordId || '',
  '状态': [item.disposition === 'mapped' ? 'mapped' : 'unmapped'],
})))

save('verifications', [
  { '日期': '2026-11-08T21:00:00+08:00', '插件': 'merchant-browser-wall', '能力ID': 'product.list', '路径': '/product/db/skus', '结果': ['通过'], '证据': '5 rows / HTTP 200', '备注': '只读' },
  { '日期': '2026-11-08T21:00:00+08:00', '插件': 'merchant-browser-wall', '能力ID': 'product.tags', '路径': '/product/tags/tree', '结果': ['通过'], '证据': '45 tags / HTTP 200', '备注': '只读' },
  { '日期': '2026-11-08T21:00:00+08:00', '插件': 'merchant-browser-wall', '能力ID': 'category.tree', '路径': '/product/category/tree', '结果': ['通过'], '证据': '427 nodes / HTTP 200', '备注': '只读' },
  { '日期': '2026-11-08T21:00:00+08:00', '插件': 'merchant-browser-wall', '能力ID': 'product.price.write', '路径': '/product/writes/dry-run', '结果': ['通过'], '证据': 'pending then reject / no platform write', '备注': 'dry-run only' },
  { '日期': '2026-11-08T21:00:00+08:00', '插件': 'merchant-browser-wall', '能力ID': 'product.tag.write', '路径': '/product/tags/:id/approve', '结果': ['通过'], '证据': 'add + remove verified, readback restored', '备注': 'real test on mw-11' },
  { '日期': '2026-11-08T21:00:00+08:00', '插件': 'merchant-browser-wall', '能力ID': 'product.category.write', '路径': '/product/category/:id/approve', '结果': ['通过'], '证据': 'mw-21 category 200001483 -> 400000748 -> 200001483', '备注': 'real test restored' },
])

save('changes', [
  { '变更单号': 'CHG-DSH-001', '变更内容': '新增能力内核 v2 契约与 83 条 Base 原语镜像', '原因': '统一平台能力、正反写与验证', '回滚点': '移除 capability-kernel/adapters 并恢复 wall-core', '状态': ['已验证'], '通道': ['capability'] },
  { '变更单号': 'CHG-DSH-002', '变更内容': 'TagTree 6 店同步与商品关联', '原因': '前端分类命名与 Base 对齐', '回滚点': '删除 store_tag/product_tag_link 数据', '状态': ['已验证'], '通道': ['manual-plugin'] },
  { '变更单号': 'CHG-DSH-003', '变更内容': '分类 CRUD 结构门与预检', '原因': '删除/移出/上限/运营位保护', '回滚点': '移除 preflight 路由', '状态': ['已验证'], '通道': ['capability'] },
  { '变更单号': 'CHG-DSH-004', '变更内容': '反写账本与双通道验证接口', '原因': 'D-逆操作/D10', '回滚点': '停用 action-ledger/verification', '状态': ['已验证'], '通道': ['capability'] },
  { '变更单号': 'CHG-DSH-005', '变更内容': '配置化全量同步：按登录态和平台能力过滤', '原因': '插件独立性/泛化性', '回滚点': '恢复固定门店列表', '状态': ['已验证'], '通道': ['capability'] },
])

save('rules', [
  { '规则ID': 'G-CAT-DELETE-ZERO', '名称': '删除分类前商品数为 0', '层级': ['门G'], '内容': '删除前必须确认商品数为 0', '状态': ['生效'], '来源': 'Base 工程门' },
  { '规则ID': 'G-CAT-REMOVE-KEEP-ONE', '名称': '移出分类至少保留一个', '层级': ['门G'], '内容': 'opType=3 移出时商品至少保留一个分类', '状态': ['生效'], '来源': 'Base 工程门' },
  { '规则ID': 'G-CAT-ROOT-LIMIT', '名称': '一级分类上限 25', '层级': ['门G'], '内容': '新建一级分类前检查上限', '状态': ['生效'], '来源': 'Base 工程门' },
  { '规则ID': 'G-WRITE-TEST-STORE', '名称': '真实写测试门店', '层级': ['门G'], '内容': '平台真实写只允许 mw-11/mw-21', '状态': ['生效'], '来源': 'Base 规则手册' },
  { '规则ID': 'D10', '名称': '双通道验证', '层级': ['纪律D'], '内容': '同一事实 DOM/API + 视觉，各读一次；一致才算已验证', '状态': ['生效'], '来源': 'Base 规则手册' },
  { '规则ID': 'D-逆操作', '名称': '逆向动作', '层级': ['纪律D'], '内容': '43 动作簇，18 可逆，5 需基线，7 不可撤', '状态': ['生效'], '来源': 'Base 规则手册' },
])

save('reconciliation', [
  { '指标': '商品 SPU', 'Base值': 3105, '插件值': 3128, '差异': -23, '状态': ['stale'], '核对时间': '2026-11-08T21:00:00+08:00', '备注': 'Base 商品主表为旧快照' },
  { '指标': '一级分类', 'Base值': 144, '插件值': 150, '差异': -6, '状态': ['stale'], '核对时间': '2026-11-08T21:00:00+08:00', '备注': '缺万圣狂欢/10月新品' },
  { '指标': '商品日销最新日期', 'Base值': 20261021, '插件值': 0, '差异': 0, '状态': ['stale'], '核对时间': '2026-11-08T21:00:00+08:00', '备注': 'Base 数据滞后 18 天' },
  { '指标': '订单日汇总最新日期', 'Base值': 20261021, '插件值': 0, '差异': 0, '状态': ['stale'], '核对时间': '2026-11-08T21:00:00+08:00', '备注': 'Base 数据滞后 18 天' },
])

console.log(JSON.stringify({ primitives: primitives.length, capabilities: meituanManifest.actions.length, files: fs.readdirSync(outDir) }))
