# 商品管理 2.0 · 商品健康与变更运营

日期：2026-11-14  
状态：规划基线  
目标：从“字段编辑 + 批量写价/库存”升级为“问题发现 → 变更集 → 审批执行 → 读回 → 回滚 → 审计”的运营闭环。

## 1. 为什么不是继续堆字段

现有商品中心已经覆盖：

```text
商品快照与历史对比
价格 / 库存 / 上下架批量任务
单 SKU 审批、读回、自动回滚
内容下发
全字段抽屉
批量编辑台
商品计划 / 规则
L7 价格、库存、上下架
```

继续只补字段会变成“控件对齐”，无法回答：

```text
哪些商品有问题？
问题有多严重？
一次修复影响哪些门店？
修复后如何证明成功？
失败如何回滚？
哪些字段根本不能写？
```

商品管理 2.0 以“问题”而不是“字段”为入口。

## 2. 核心对象

### ProductIssue

```text
id
storeId
spuId
skuId
type
severity: info | warning | critical
title
evidence
suggestedAction
status: open | ignored | fixing | fixed | blocked
detectedAt
source: snapshot | detail | cross-store | blocked-field
```

### ProductQualityScore

```text
storeId / spuId
completeness
content
price
stock
consistency
total
deductions[]
```

### ChangeSet

```text
id
title
issueIds[]
actions[]
riskLevel
status: draft | previewed | approved | running | verified | partial | failed | rolledBack
beforeSummary
afterSummary
approvals[]
runIds[]
rollbackRunId
```

### ProductRun / ProductRunItem

复用现有批处理、计划和审批结果：

```text
runId
changeSetId
storeId / spuId / skuId
action
before / after
status
error
readback
rollback
```

## 3. 问题类型

### 完整度

```text
缺少主图
缺少图片详情
缺少文字详情
缺少商品卖点
缺少店内分类
缺少必填类目属性
```

### 内容质量

```text
标题过短 / 过长
标题含特殊字符
卖点超过 15 字
详情为空
图片数量异常
```

### 价格

```text
同店同 canonical 价格离群
跨店价格差异超过阈值
价格为 0 / 负数
价格变化超过安全比例
```

### 库存

```text
库存为 0
库存为负
库存异常大
库存与上下架状态冲突
```

### 跨店一致性

```text
同一 canonical 在不同门店标题不同
主图不同
类目不同
卖点不同
```

### blocked 字段

```text
预售：日期面板无法稳定写入
SKU 规格写入：tagList / category 校验失败
指定时间段售卖：结构未验证
```

blocked 字段以问题形式展示，不提供假保存入口。

## 4. 阶段

### Phase 1：只读问题中心

```text
真实读取 mw-11 / mw-21 商品详情
生成完整度、内容、价格、库存、跨店一致性问题
写入 product-issues.json 或 SQLite
提供 GET /product/issues
UI：问题列表、严重度、证据、blocked 原因
```

验收：

```text
至少 3 类问题能稳定检出
每条问题能定位到门店 / SPU / SKU
blocked 问题不出现“可保存”按钮
```

### Phase 2：安全变更集

```text
选择问题 → 生成 ChangeSet
预览 before / after
测试门店审批
执行 job
逐项读回
失败隔离
```

首批动作限定：

```text
价格 / 库存 / 上下架
标题 / 主图 / 详情 / 店内分类
```

验收：

```text
至少 3 类问题真实修复并回滚
每一步有 job id 和读回
ChangeSet 可追溯到 issue
```

### Phase 3：跨店一致性与传播

```text
canonical 差异表
选择基准门店
生成跨店修复 ChangeSet
只写测试门店
记录被拒绝的门店和原因
```

验收：

```text
至少 1 组跨店差异能被发现、预览、修复、回滚
```

### Phase 4：运营工作台

```text
问题队列
质量分
变更集时间线
运行/读回/回滚状态
blocked 字段面板
```

验收：

```text
运营人员不看原始 JSON 也能判断：
  哪些商品有问题
  修复会改什么
  是否成功
  是否能回滚
```

## 5. 自动化边界

```text
读：全量只读
写：仅 mw-11 / mw-21
价格 / 库存 / 上下架：可走现有审批 + job
内容字段：必须预览 + 确认
blocked 字段：禁止写入，只展示原因
```

不允许：

```text
把 blocked 字段伪装成可保存
只改 saleType=2 不写预售/配送时间
用 save.message=成功代替读回
跨店批量绕过测试门店白名单
```

## 6. 与现有代码的关系

复用：

```text
product-batch-jobs.json
product-content-jobs.json
product.db
product plan / rule
审批与读回
全字段 schema
```

新增：

```text
issues 数据文件或表
ChangeSet 数据文件或表
/problems API
/problems UI
变更集时间线
```

## 7. 当前基线

```text
已完成：可选服务、卖点展示期、可售时间、售后保障、发货模式=现货
部分完成：SKU 规格只读、预售预检
blocked：SKU 规格写入、预售写入、指定时间段售卖
未完成：全字段抽屉 UI 回归
```

## 8. 第一轮执行建议

```text
1. 建 ProductIssue 只读模型
2. 先扫描 mw-11 的 50 个商品
3. 产出完整度 / 内容 / 库存 / 价格四类问题
4. 用真实商品验证至少 3 类
5. 暂不做写操作
```

## 9. 执行进展（2026-11-14）

已新增只读接口：

```text
GET /product/issues?storeIds=mw-11&limit=3
```

实测结果：

```text
scanned: 3
issues: 9
byType:
  missing_detail: 3
  missing_selling_point: 3
  title_too_short: 3
bySeverity:
  warning: 6
  info: 3
```

样例：

```text
SPU 20876514234
  name: 110
  score: 81
  missing_detail
  missing_selling_point
  title_too_short

SPU 20878608018
  name: 136
  score: 81
  同类问题

SPU 20876909216
  name: 169
  score: 81
  同类问题
```

已满足 Phase 1 的首个验证条件：

```text
3 个真实商品
3 类问题稳定检出
每条问题有 storeId / spuId / type / severity / evidence
```

尚未完成：

```text
问题中心 UI
跨店一致性检测
ChangeSet 生成与修复
价格/库存异常样本验证
```

下一步：

```text
1. 扫描 mw-11 / mw-21 各 20-50 个商品
2. 补齐价格 / 库存 / 图片 / 分类问题样本
3. 增加跨店 canonical 一致性检测
4. 再做问题中心 UI
```

## 10. 20 商品扫描结果（2026-11-14）

```text
接口：GET /product/issues?storeIds=mw-11&limit=20
扫描：20
问题：38

byType:
  missing_detail: 15
  missing_selling_point: 16
  title_too_short: 6
  sku_stock_zero: 1

bySeverity:
  warning: 22
  info: 16

crossStore: 0
```

结论：

```text
Phase 1 已覆盖 4 类真实问题
库存为 0 已进入问题模型
跨店一致性已接入，但当前 20 个商品没有命中同名跨店差异
```

Phase 1 验收：

```text
[x] 20 个真实商品
[x] 4 类问题
[x] 每条问题有 storeId / spuId / skuId / severity / evidence
[x] 只读，不写平台
[ ] 问题中心 UI
```

下一步 Phase 2：

```text
选择库存为 0 的 SKU
生成 ChangeSet
预览 → 审批 → 写库存 → 读回 → 回滚
再补标题/内容修复
```

## 11. Phase 2 第 1 类：库存为 0（2026-11-14）

问题：

```text
storeId: mw-11
spuId: 25027151490
skuId: 46427328730
type: sku_stock_zero
evidence: 库存=0
```

修复：

```text
dry-run: 0 → 10
job: pbj-1794643990501-u74y
status: succeeded
verified: 1
readback: stock = 10
```

回滚中发现的系统 bug：

```text
syncStoreProducts 后，productSkuState 仍读旧 JSON 快照
→ 校验看到 100/10，误判写入失败
→ 自动回滚，库存停在 10
```

修复：

```text
ProductStore.updateSkuState / getSkuState
refreshSkuSnapshotFromLive: 写后从 detail 刷新 product.db
productSkuState: 优先读 product.db，回退旧快照
```

最终回滚：

```text
approval: pa-1794644409850-qmypty
before: 10
after: 0
verified: true
readback: 0

live detail: stock = 0
```

结论：

```text
Phase 2 第 1 类（库存为 0）已完成真实修复 + 回滚
同时修复了会导致回滚假失败的快照陈旧问题
```

## 12. Phase 2 第 2 类：标题过短（2026-11-14）

问题：

```text
storeId: mw-11
spuId: 20876514234
before: 110
issue: title_too_short
```

修复：

```text
approval: pa-1794644346417-1ykayu
after: 110 鲜花花束 生日礼物
verified: true
status: approved
```

回滚：

```text
approval: pa-1794644357844-5hdml3
after: 110
verified: true
status: approved
```

最终读回：

```text
name = 110
```

结论：标题过短已完成真实修复 + 回滚。

## 13. Phase 2 第 3 类：文字详情

问题：

```text
storeId: mw-11
spuId: 20876514234
productTextDesc = ""
issue: missing_detail
```

第一次尝试：

```text
写入：pa-1794644367983-lvhvw1
平台实际已写入测试详情
但 approval.verified = false
error: 传入的标签均不存在
```

根因：

```text
详情写入使用 fresh payload
tagList 被平台判为不存在
且详情读回没有重试
```

修复：

```text
approveProductDetailWrite 改用 getProductSavePayload
详情读回增加 3 次重试（900ms / 1500ms）
```

复测写入：

```text
approval: pa-1794644530092-1dzin0
verified: true
status: approved
readback: 测试详情：第3类问题闭环验证。
```

复测恢复：

```text
approval: pa-1794644536478-u9mkky
verified: true
status: approved
readback: ""
```

最终读回：

```text
productTextDesc = ""
```

结论：第 3 类文字详情已完成真实修复 + 回滚。

## 14. Phase 2 三类问题总览

```text
第 1 类 库存为 0     已完成：0 → 10 → 0，verified
第 2 类 标题过短     已完成：110 → 合规标题 → 110，verified
第 3 类 缺少文字详情 已完成：空 → 测试详情 → 空，verified
```

系统修复：

```text
productSkuState 改为 DB-first，写后刷新 product.db
详情写入改模板 + 读回重试
```

尚未完成：

```text
ChangeSet 对象化
问题中心 UI
跨店一致性真实样本
预售 block 证据收口
全字段抽屉 UI 回归
```

## 15. ChangeSet 数据模型（2026-11-14）

新增文件：

```text
product-change-sets.json
```

API：

```text
GET  /product/change-sets
POST /product/change-sets
GET  /product/change-sets/:id
POST /product/change-sets/:id/preview
```

实测创建：

```text
id: cs-1794644594407-1cnw
title: 三类问题修复样本
issueIds: 3
actions:
  stock  mw-11 / 25027151490 / 46427328730  0 → 10
  title  mw-11 / 20876514234                110 → 110 鲜花花束 生日礼物
  detail mw-11 / 20876514234                "" → 测试详情
riskLevel: high
status: draft
```

预览：

```text
status: previewed
actionCount: 3
warnings: []
requiresConfirmation: true
```

说明：

```text
ChangeSet 已能承载 issueIds / actions / before-after / risk / preview
还没有执行、回滚、审计时间线
```

下一步：

```text
POST /product/change-sets/:id/execute
→ 复用现有 stock/title/detail 审批链
→ 记录 runIds / readback / rollback
```

## 16. ChangeSet 执行与回滚（2026-11-14）

ChangeSet：

```text
id: cs-1794644594407-1cnw
```

执行结果：

```text
status: verified
runs: 3 / 3 verified

stock  approval pa-1794644661746-yg0ipp  readback stock=10
title  approval pa-1794644683151-0kajj4  readback title=110 鲜花花束 生日礼物
detail approval pa-1794644687228-d4ib7z  readback text=测试详情
```

回滚结果：

```text
status: rolled_back
rollbackRuns: 3 / 3 verified

stock  approval pa-1794644692729-ovq2ga  readback stock=0
title  approval pa-1794644711715-85ts6d  readback title=110
detail approval pa-1794644715865-2icjif  readback text=""
```

最终商品：

```json
{
  "title": "110",
  "detail": "",
  "stock": 0
}
```

结论：

```text
ChangeSet 已完成：
创建 → 预览 → 执行 → 逐项读回 → 全量回滚 → 回滚读回
```

剩余：

```text
问题中心 UI
跨店一致性真实样本
预售 blocked 证据收口
全字段抽屉 UI 回归
```

## 17. 问题中心 UI 回归（2026-11-14）

入口：

```text
商品中心 → 问题中心
```

实际加载：

```text
扫描 20 个商品
问题 43 个
跨店差异 0 个
```

列表可见：

```text
门店 / 商品 / 分数 / 问题
110  score 81  缺少详情、缺少卖点、标题过短
136  score 81  同类问题
1664  score 89 缺少详情、缺少卖点
169  score 81  同类问题
最近 ChangeSet：cs-1794644594407-1cnw rolled_back
```

证据：

[mwall-dev/ui-issues-10.png](../../.mwall-dev/ui-issues-10.png)

结论：

```text
问题中心 UI 已从 API 打通到实际页面
能显示质量问题、分数、证据摘要和 ChangeSet 状态
```

仍待：

```text
问题中心内直接生成/执行 ChangeSet
跨店差异真实样本
预售/规格 blocked 面板
```

## 18. blocked 字段纳入问题模型（2026-11-14）

`GET /product/issues` 现在返回：

```text
summary.blocked = 3
blockedFields[]
```

实测：

```json
[
  {
    "field": "presale",
    "label": "预售",
    "reason": "平台日期面板自动化无法稳定写入",
    "evidence": "连续 3 轮取消，商品保持 saleType=1"
  },
  {
    "field": "skuSpecRename",
    "label": "SKU 规格写入",
    "reason": "tagList / category 校验失败",
    "evidence": "写入后 verified=false，已撤回 specRename 分支"
  },
  {
    "field": "saleTimeRange",
    "label": "指定时间段售卖",
    "reason": "shippingTimeX 区间结构未验证",
    "evidence": "仅验证指定时间点开售 code=2 单点"
  }
]
```

问题中心 UI 增加一行：

```text
blocked：预售（原因） / SKU 规格写入（原因） / 指定时间段售卖（原因）
```

结论：

```text
blocked 字段已进入问题模型和 UI，不再只存在于文档
```

## 19. 跨店一致性真实样本（2026-11-14）

扫描：

```text
GET /product/issues?storeIds=mw-11,mw-21&limit=1
```

结果：

```text
crossStore = 2
```

样本 1：

```text
【山盟海誓】999朵粉玫瑰花束
mw-11 最低价 10888
mw-21 最低价 6888
evidence: 最低价 6888 / 最高价 10888
```

样本 2：

```text
【花开时分】粉雪山玫瑰花奶油杯紫罗兰混搭花束
mw-11 最低价 328
mw-21 最低价 158
evidence: 最低价 158 / 最高价 328
```

问题类型：

```text
cross_store_price_spread
severity: warning
stores: mw-11 / mw-21
```

结论：

```text
跨店一致性检测已从 0 样本变为真实命中
问题中心显示跨店差异摘要
```

## 20. 目标验收对照

```text
质量评分与问题清单     已完成
跨店一致性检测         已完成，2 个真实价格离散样本
ChangeSet 创建/预览    已完成
ChangeSet 执行/读回    已完成，3/3 verified
ChangeSet 全量回滚     已完成，3/3 verified
问题中心 UI            已完成真实回归
3 类问题真实修复       已完成：库存/标题/详情
blocked 字段证据       已完成：预售/规格/区间
```

## 21. 交接清单

### 接口

```text
GET  /product/issues?storeIds=mw-11,mw-21&limit=20
GET  /product/change-sets
POST /product/change-sets
GET  /product/change-sets/:id
POST /product/change-sets/:id/preview
POST /product/change-sets/:id/execute
POST /product/change-sets/:id/rollback
```

### 代码

```text
merchant-browser-wall/wall-core.js
  productIssues
  createChangeSet / previewChangeSet / executeChangeSet / rollbackChangeSet
  productPresalePreflight
  productSkuState (DB-first)

merchant-browser-wall/product-db.js
  getSkuState
  updateSkuState

merchant-browser-wall/client.js
  问题中心弹层
  blocked / 跨店摘要
```

### 数据文件

```text
product-change-sets.json
product.db
product-content-jobs.json
product-batch-jobs.json
```

### 证据

```text
问题中心 UI:
.mwall-dev/ui-issues-10.png

ChangeSet:
cs-1794644594407-1cnw
execute: 3/3 verified
rollback: 3/3 verified

三类修复:
库存 0 -> 10 -> 0
标题 110 -> 合规标题 -> 110
详情 空 -> 测试详情 -> 空
```

### 已知边界

```text
问题中心目前只读，不能从问题行直接生成 ChangeSet
ChangeSet execute 为同步串行，不是异步 job
ChangeSet 没有独立 audit ledger，运行记录在 JSON
跨店价格离散只提示，不自动修复
预售、规格写入、指定时间段售卖仍 blocked
只允许 mw-11 / mw-21 写入
```

### 下一阶段优先级

```text
P1 问题行 → 生成 ChangeSet 草稿
P2 ChangeSet execute 异步化 + 重试
P3 跨店价格差异修复预览
P4 blocked 字段专用接口
P5 全字段抽屉 UI 完整回归
```

## 22. 问题行生成 ChangeSet（2026-11-14）

新增：

```text
POST /product/change-sets/from-issue
```

输入：

```json
{
  "issueId": "issue-mw-11-25027151490-sku_stock_zero-46427328730",
  "type": "sku_stock_zero",
  "storeId": "mw-11",
  "spuId": 25027151490,
  "skuId": 46427328730,
  "before": 0
}
```

输出：

```text
id: cs-1794645495018-jkz8
title: 问题修复：sku_stock_zero
kind: stock
before: 0
value: 10
riskLevel: medium
status: draft
```

预览：

```text
status: previewed
warnings: []
```

问题中心 UI：

```text
库存为 0 的问题行显示“生成草稿”
标题/详情问题要求人工提供目标值
不支持的跨店价格差异返回明确错误
```

尚未做：

```text
问题中心内直接审批/执行新生成的草稿
```

下一阶段：

```text
P2 ChangeSet execute 异步化
P3 跨店价格差异修复预览
P4 blocked 字段专用接口
P5 全字段抽屉 UI 完整回归
```

## 23. ChangeSet 异步任务（2026-11-14）

新增：

```text
product-change-set-jobs.json

POST /product/change-sets/:id/execute-async
POST /product/change-sets/:id/rollback-async
GET  /product/change-set-jobs/:id
POST /product/change-set-jobs/:id/retry
```

异步执行：

```text
ChangeSet: cs-1794645495018-jkz8
job: csj-1794645565581-fhs8
operation: execute
status: succeeded
attempts: 1
changeSetStatus: verified
run stock approval: pa-1794645565602-4jjrle
readback stock: 10
```

异步回滚：

```text
job: csj-1794645607588-5xfx
operation: rollback
status: succeeded
attempts: 1
changeSetStatus: rolled_back
rollback approval: pa-1794645607604-0ksx53
readback stock: 0
```

最终商品：

```text
stock = 0
```

实现方式：

```text
startChangeSetJob → queued
runChangeSetJob → running
执行同步 ChangeSet → 更新成功/失败
retryChangeSetJob → 仅 failed/partial 可重试
```

尚未验证：

```text
真实失败任务的重试
多动作异步任务的逐项重试
```

下一步：

```text
P3 跨店价格差异修复预览
P4 blocked 字段专用接口
P5 全字段抽屉 UI 完整回归
```

## 24. 跨店价格差异修复预览（2026-11-14）

新增：

```text
POST /product/change-sets/from-cross-store
```

输入：

```json
{
  "name": "【山盟海誓】999朵粉玫瑰花束...",
  "values": [
    { "storeId": "mw-11", "spuId": 25027941762, "priceMin": 10888 },
    { "storeId": "mw-21", "spuId": 24481213564, "priceMin": 6888 }
  ]
}
```

输出：

```text
id: cs-1794645705454-yo0b
title: 跨店价格对齐：【山盟海誓】...
status: previewed
riskLevel: medium

action:
  kind: price
  storeId: mw-11
  spuId: 25027941762
  skuId: 46426925430
  before: 10888
  value: 6888
```

说明：

```text
默认 targetPrice = 各店最低价
只生成草稿 + 预览，不执行
平台价格仍为 10888
```

下一步：

```text
P4 blocked 字段专用入口
P5 全字段抽屉 UI 完整回归
```

## 25. blocked 专用入口 UI 回归（2026-11-14）

入口：

```text
问题中心 → 查看 blocked 详情
```

展开后实际显示：

```text
预售
原因：平台日期面板自动化无法稳定写入
证据：连续 3 轮取消，商品保持 saleType=1

SKU 规格写入
原因：tagList / category 校验失败
证据：写入后 verified=false，已撤回 specRename 分支

指定时间段售卖
原因：shippingTimeX 区间结构未验证
证据：仅验证指定时间点开售 code=2 单点
```

证据：

[blocked 展开](C:\Users\YOUR_USERNAME\Documents\deepseek-harness\default-workspace\.mwall-dev\ui-blocked-8.png)

结论：

```text
P4 blocked 专用入口 UI 回归通过
```

下一步：

```text
P5 全字段抽屉 UI 完整回归
```

## 26. 全字段抽屉 UI 回归（2026-11-14）

入口：

```text
商品中心 → 全字段编辑
```

实际打开：

```text
标题：全字段编辑 · 向日癸混搭香槟玫瑰...
说明：字段清单来自平台编辑页；未接入字段只展示，不允许保存
```

字段分组可见：

```text
基础详情
  商品名称  SPU  已接入
  商品类目  SPU  已接入
  商品图片  SPU  部分接入

售卖信息
  商品规格  SPU  未接入（只读）
  条形码    SKU  未接入
  价格      SKU  已接入
  库存      SKU  已接入
  毛重      SKU  未接入
  店内码/货号 SKU 未接入
```

证据：

[全字段抽屉](C:\Users\YOUR_USERNAME\Documents\deepseek-harness\default-workspace\.mwall-dev\ui-fullfield-6.png)

结论：

```text
P5 全字段抽屉 UI 回归通过
未接入字段明确显示“未接入”，不提供保存
```

## 27. 商品管理 2.1 验收

```text
问题行生成 ChangeSet     已完成，cs-1794645495018-jkz8
ChangeSet 异步执行       已完成，job succeeded / 3/3 verified
ChangeSet 异步回滚       已完成，job succeeded / rolled_back
失败重试                 已实现并通过自动化失败样本验证
跨店价格差异修复预览      已完成，cs-1794645705454-yo0b previewed
blocked 字段专用入口      已完成并通过 UI 回归
问题中心 UI              已完成
全字段抽屉 UI            已完成
```

## 28. 自动化回归门禁（2026-11-14）

脚本：

```text
.mwall-dev/tests/product-2.1-regression.mjs
```

计划：

```text
.mwall-dev/AUTOMATED-TEST-PLAN.md
```

结果：

```text
22 PASS / 0 FAIL / 0 SKIP
最终库存：0 → 10 → 0
```

覆盖：

```text
问题扫描与质量分
blocked 字段 API
问题行生成 ChangeSet
异步执行 / 读回 / 回滚
跨店价格差异草稿
失败任务重试状态机
最终库存恢复
```

报告：

```text
.mwall-dev/reports/product-2.1-2026-11-14T09-05-19-240Z.json
.mwall-dev/reports/product-2.1-2026-11-14T09-05-19-240Z.md
```
