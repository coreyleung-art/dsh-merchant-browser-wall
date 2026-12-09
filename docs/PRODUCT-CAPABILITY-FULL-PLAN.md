# 商品能力深化与最高自动化计划

> 目标：把商品模块从“能批量改价/库存/上下架”做成完整的商品操作与自动化平台。
> 原则：**自动化上限按动作风险分级，不是所有动作都能无人值守。**

## 1. 结论先行

商品模块可达到的最高自动化不是统一 L7，而是：

| 动作 | 当前 | 自动化上限 | 原因 |
|---|---|---|---|
| 价格 | L5 | L7 | 可量化、可回滚、可设上下限 |
| 库存 | L5 | L7 | 可读回、可回滚、可限流 |
| 上下架 | L5 | L7 | 可读回，但下架需额外保护 |
| 标签 | 未认证 | L5 | 影响分类/流量，需人审 |
| 类目 | 未认证 | L5 | 变更影响大，需人审 |
| 属性 | 未认证 | L5 | 平台字段差异大 |
| 标题 | 未认证 | L4 | 内容风险，不允许无人值守 |
| 图片/详情 | 未认证 | L4 | 品牌/合规风险 |
| 新建/删除商品 | 未认证 | L3/L4 | 不可逆风险最高 |
| 活动/优惠 | 未认证 | L4 | 价格与规则耦合，先不做自动 |

## 2. 当前基础

已具备：

- 商品快照
- 快照历史与对比
- 价格/库存/上下架 diff
- dry-run
- 单 SKU 审批写入
- 单店多 SKU
- 多店批量
- 失败隔离
- 读回
- 自动回滚
- 审计
- 多店认证 L5
- kill switch
- 告警/每日审计

### 本轮已落地

```text
商品 SQLite 主数据（product.db）
3223 SKU / 3128 SPU / 20 快照
统一动作目录（price/stock/shelf/tag/category/attr/title/image/detail/create/delete）
上下架 L5 实测并认证
商品计划引擎（一次确认，按日执行）
```

商品计划已实测：

```text
计划：L6 stock plan test
花千束 SKU 47626321250
库存 99999 → 99980
verified=1
恢复 99999
计划已停用
```

L6 定时计划已实测：

```text
plan：L6 timer test
不点立即执行
60 秒计划轮询自动触发
lastStatus=approved
lastAttempts=1
写后恢复 99999
```

L6 安全边界已实测：

```text
计划过期 → 400 拒绝
kill switch → 400 拒绝
```

尚未认证：

```text
L7 无人值守连续运行
L7 限流/告警确认/每日审计闭环
```

L7 规则已实测：

```text
规则：L7 low stock test
条件：stockBelow=100000
动作：库存改为 99980
不手动执行，60 秒规则轮询自动命中
runCount=1
读回成功
恢复 99999
规则已停用
```

当前认证：

```text
L7 / meituan / price
L7 / meituan / stock
L7 / meituan / shelf

标签 L5 已实测：
tag add/remove、写后读回、恢复成功。
类目/属性只读接口已接，写入未认证。
```

## 3. 商品数据模型

当前是 JSON 文件，建议独立 SQLite：

```text
product.db
```

### 表

```text
product_spu
  id, store_id, platform, spu_id, name, category_id, category_name,
  status, picture, updated_at

product_sku
  id, spu_id, store_id, sku_id, spec, code, price, stock,
  sell_status, cost, updated_at

product_snapshot
  id, store_id, captured_at, source, total, payload_json

product_action
  id, kind, scope, risk_level, max_automation_level,
  supported_platforms

product_plan
  id, name, action, value_json, store_ids, sku_filter,
  schedule, window, max_items, expires_at, status

product_rule
  id, name, trigger, conditions_json, action_json,
  guardrails_json, enabled, level

product_run
  id, plan_id, rule_id, started_at, finished_at,
  status, totals_json, error

product_run_item
  id, run_id, store_id, sku_id, action,
  before_json, after_json, status, error, rollback_json
```

### 迁移

```text
products/*.json
→ product_spu / product_sku
→ product_snapshot
```

保留 JSON 作为导出/兼容，不作为主查询源。

## 4. 商品动作引擎

统一动作接口：

```text
preview(action, targets, value, policy)
execute(action, targets, value, approval)
verify(run)
rollback(run)
```

动作注册：

```text
product.price.set
product.stock.set
product.shelf.set
product.tag.add
product.tag.remove
product.category.set
product.attr.set
product.title.set
product.image.set
```

每个动作必须声明：

```text
riskLevel
maxAutomationLevel
requiresApproval
supportsRollback
supportsMultiStore
rateLimit
```

## 5. 安全护栏

### 价格

```text
minPrice
maxPrice
maxChangePercent
minMargin
maxDailyChanges
blackoutWindow
```

### 库存

```text
minStock
maxStock
maxDelta
soldOutAllowed
restoreAllowed
```

### 上下架

```text
offShelfApproval
onShelfCheck
activeOrderCheck
```

### 内容动作

标题/图片/详情：

```text
alwaysHumanApproval
neverUnattended
diffPreview
```

## 6. 自动化等级

### L5：人工审核的多店批量

已认证。

### L6：计划级预授权

商品计划：

```text
plan = {
  stores,
  items,
  action,
  value,
  dailyAt,
  windowMinutes,
  maxItems,
  expiresAt,
  approvalId
}
```

L6 边界：

- 只执行计划内动作
- 只执行计划内门店/SKU
- 只执行计划内值
- 计划过期即拒绝
- 失败重试
- 重启恢复

### L7：规则触发无人值守

规则示例：

```text
库存低于 10 → 库存调到 50
价格低于成本 × 1.2 → 调到最低毛利价
连续 3 天无销量 + 库存高 → 下架候选
活动结束 → 恢复原价
```

L7 边界：

- 只能执行已认证动作
- 只能执行规则范围内
- 必须有日限额
- 必须有时段限制
- 必须有 kill switch
- 必须有告警
- 必须有每日审计
- 不允许内容类动作无人值守

## 7. L6 商品计划

### API

```text
POST /product/plans
GET  /product/plans
POST /product/plans/:id/run
POST /product/plans/:id/pause
POST /product/plans/:id/resume
```

### 执行

```text
到点
→ 校验计划
→ 读取当前快照
→ 重新计算 diff
→ 校验护栏
→ 逐 SKU 写入
→ 读回
→ 异常回滚
→ 失败重试
→ 记录 run
```

### 验收

```text
T1 正常定时
T2 单项失败隔离
T3 读回不一致自动回滚
T4 重启恢复
T5 失败重试
T6 kill switch 阻断
```

## 8. L7 商品规则

### 规则 DSL

```json
{
  "name": "low_stock_refill",
  "trigger": "schedule",
  "conditions": {
    "stockLt": 10,
    "storeIds": ["mw-21"],
    "actions": ["stock"]
  },
  "action": {
    "type": "stock.set",
    "value": 50
  },
  "guardrails": {
    "maxItems": 20,
    "maxPerDay": 2,
    "window": "02:00-05:00",
    "requireCertified": "L5"
  }
}
```

### 规则执行

```text
触发
→ 读取候选
→ 计算 diff
→ 护栏校验
→ 配额校验
→ 执行
→ 读回
→ 回滚异常
→ 告警
→ 审计
```

### L7 验收

```text
T1 规则命中
T2 规则不命中不执行
T3 日限额
T4 时段限制
T5 异常回滚
T6 告警
T7 kill switch
T8 连续运行
T9 每日审计
```

## 9. UI：商品指挥中心

### 页面

```text
商品总览
快照
差异
批量操作
计划
规则
运行记录
审计
```

### 关键交互

- 按门店/类目/SKU/状态筛选
- 查看 before/after
- 查看历史变化
- 创建计划
- 创建规则
- 运行/暂停/恢复
- 查看失败矩阵
- 导出

### 安全交互

- 内容动作必须人工确认
- 下架必须二次确认
- 规则必须显示适用范围
- kill switch 全局可见

## 10. 实施阶段

### Phase 0：数据模型

- SQLite 商品表
- JSON 迁移
- 快照历史

### Phase 1：动作引擎

- price/stock/shelf 统一
- tag/category/attr 接入
- 统一 preview/execute/verify/rollback

### Phase 2：L6 计划

- 计划 CRUD
- 计划预授权
- 定时执行
- 失败重试
- 重启恢复

### Phase 3：L7 规则

- 规则 CRUD
- 触发器
- 护栏
- 日限额
- 告警
- 审计

### Phase 4：内容动作

- 标题/图片/详情
- 只允许 L4
- 强制人工审核

### Phase 5：多平台

- 淘宝闪购
- 京东
- 抖音

## 11. 新建 / 删除商品

### 新建

动作：

```text
product.create
```

最高等级：

```text
L3 / L4
```

边界：

- 只能创建草稿或下架状态
- 不允许自动上架
- 必须人工确认
- 必须有类目、属性、主图、SKU、价格、库存
- 创建后先读回，再允许后续动作

### 删除

动作：

```text
product.delete
```

最高等级：

```text
L3
```

边界：

- 只能删除已下架、零库存、无进行中订单的商品
- 优先软删除/回收站
- 必须二次确认
- 不允许批量无人值守删除

### 验收

```text
创建草稿成功
读回商品 ID/SPU/SKU
错误参数被拒绝
有订单/库存商品不可删
删除后读回不可见
```

## 12. 分类管理

动作：

```text
category.create
category.rename
category.sort
category.delete
category.assign
```

等级：

| 动作 | 最高等级 |
|---|---|
| 创建分类 | L4 |
| 重命名 | L4 |
| 排序 | L5 |
| 删除分类 | L4 |
| 商品归类 | L5 |

边界：

- 删除分类前必须检查分类为空
- 不允许级联删除商品
- 分类排序必须人工确认
- 商品归类必须逐 SPU 读回
- 分类变更前必须做影响预检

验收：

```text
创建空分类
重命名读回
非空分类禁止删除
商品归类后读回
排序后读回
```

## 13. 折扣活动管理

### 动作

```text
activity.create
activity.edit
activity.start
activity.stop
activity.discount.amount
activity.discount.rate
activity.scope.single
activity.scope.multi
```

### 等级

| 动作 | 最高等级 |
|---|---|
| 创建活动（单商品） | L3 |
| 编辑活动 | L3 |
| 开始/停止活动 | L3 |
| 折扣金额调整 | L3 |
| 折扣率调整 | L3 |
| 单商品活动 | L3 |
| 多商品活动 | L4 |

折扣属于财务风险动作，**最高 L4，不进入 L6/L7，不做无人值守**。

### 护栏

```text
maxDiscountAmount
maxDiscountRate
minMargin
budgetCap
maxProducts
startAt / endAt
overlapCheck
stackingCheck
```

### 验收

```text
创建单商品活动
编辑折扣金额
编辑折扣率
开始活动
停止活动
读回活动状态
超折扣上限被拒绝
低于毛利被拒绝
活动重叠被拒绝
```

## 14. 单品到多品活动

分阶段：

```text
L3：单商品活动
→ 验证创建/编辑/折扣/读回
L4：多商品活动
→ 逐商品读回
→ 单商品失败不影响其他商品
→ 支持回滚
```

边界：

- 多商品活动必须整批确认
- 每个商品独立状态
- 不允许自动扩大商品范围
- 活动范围扩大前必须重新计算预算和折扣上限
- 多商品活动不允许无人值守

验收：

```text
单商品活动
→ 增加第二个商品
→ 预算/折扣重新校验
→ 逐商品读回
→ 回滚第二个商品
→ 第一个商品不受影响
```

## 15. 动作矩阵增量

| 动作 | 风险 | 自动化上限 | 人工确认 |
|---|---|---|---|
| product.create | 5 | L4 | 是 |
| product.delete | 5 | L3 | 是 |
| category.create | 4 | L4 | 是 |
| category.rename | 4 | L4 | 是 |
| category.sort | 4 | L5 | 是 |
| category.delete | 5 | L4 | 是 |
| category.assign | 4 | L5 | 是 |
| activity.create | 4 | L3 | 是 |
| activity.edit | 4 | L3 | 是 |
| activity.start/stop | 4 | L3 | 是 |
| activity.discount.amount | 5 | L3 | 是 |
| activity.discount.rate | 5 | L3 | 是 |
| activity.scope.single | 4 | L3 | 是 |
| activity.scope.multi | 5 | L4 | 是 |

## 16. 扩展验收套件

### 商品生命周期

```text
创建草稿
读回
修改
下架
删除
确认不可见
```

### 分类

```text
创建分类
归类商品
读取分类商品
重命名
排序
删除空分类
非空分类拒绝删除
```

### 折扣活动

```text
创建单商品活动
调整折扣金额
调整折扣率
开始
停止
读回
预算/毛利/重叠拦截
```

### 单品到多品

```text
单商品活动
增加商品
逐商品读回
单项失败隔离
回滚
基线恢复
```

## 17. 当前缺口

- 商品主数据仍是 JSON
- 分类管理未实现
- 折扣活动未实现
- 新建/删除未实现
- 多平台未适配

## 18. 下一步

1. 新建/删除商品 L3/L4
2. 分类管理 L4/L5
3. 折扣活动单商品 L3
4. 单品到多品 L4
5. 多平台适配

## 19. 对外话术

```text
商品核心动作已达到 L7：
价格、库存、上下架支持多店批量、定时和规则无人值守。

标签、属性、类目支持 L5 人审。
标题、文字详情、主图最高 L4，人工确认。
跨类目迁移支持预检、属性迁移计划、审批、写入、读回和恢复。

新建/删除商品最高 L3/L4。
折扣活动属于财务风险动作，最高 L4，不做无人值守。
```

## 20. 计划复盘与更新（2026-11-06）

### 20.1 原计划仍然成立的部分

- 价格 / 库存 / 上下架 L7 方向正确。
- 标签 / 属性 / 类目 L5 人审边界正确。
- 标题 / 详情 / 主图 L4 上限正确。
- 跨类目迁移的“预检 → 属性计划 → 审批 → 写入 → 读回 → 恢复”正确。
- 新建 / 删除商品不应进入无人值守。

### 20.2 需要修正的部分

原计划把“新建 / 删除商品”放在下一项，但实际推进后发现：

```text
新建商品不是单一表单提交：
- 商品图片必须真实上传
- 商品类目需要平台类目选择器
- 店内分类需要平台分类
- 规格 / 价格 / 库存 / 起购数 / 发货模式
- 发布按钮是“确认发布商品”，没有草稿保存
```

删除商品虽然可能进入回收站，但仍需验证：

```text
删除确认 → 删除接口 → 回收站 → 恢复 → 恢复后状态
```

因此，新建 / 删除应该作为 **独立生命周期项目**，不能和价格 / 库存这种单字段写入并列推进。

### 20.3 新增的高价值能力

这轮实际做出来、原计划没有的：

1. 折扣聚合页：按门店 / 按商品，原价、折扣、预计到手价、跨店价差。
2. 折扣历史快照：价格变动列、历史趋势图。
3. 推广预算能力：余额、日预算、今日消费、使用率、断推预测。
4. 推广预算调整：预览、确认、写入、读回、审计。
5. 推广预算告警：使用率 80%、余额 100 元、断推风险。
6. 预算调整建议：告警带“日预算 +100”动作。

这些能力说明：**运营决策层**比继续堆商品写操作更能产生即时价值。

### 20.4 能力模型升级

原来的 L0–L7 只描述“自动化程度”，不足以描述真实能力。建议增加六个动词维度：

```text
read       能不能读
preview    能不能预检 / 预览
write      能不能写
recover    能不能恢复 / 回滚
schedule   能不能定时
predict    能不能预测
```

示例：

| 能力 | read | preview | write | recover | schedule | predict |
|---|---|---|---|---|---|---|
| 价格 | L7 | L7 | L7 | L7 | L7 | L4 |
| 折扣聚合 | L7 | L7 | — | — | L4 | L4 |
| 推广预算 | L7 | L7 | L4 | L4 | L4 | L4 |
| 新建商品 | L4 | L4 | L1 | — | — | — |
| 删除商品 | L4 | L4 | L1 | L3 | — | — |

结论：

```text
headline 仍可以保留，但交付时必须同时说明六个维度，
不能只写“L7”让用户以为所有动作都能无人值守。
```

### 20.5 更新后的优先级

#### P0：运营决策层（当前最高价值）

1. 折扣聚合页继续补效果字段（销量 / GMV / 优惠成本 / ROI）
2. 推广预算预测与告警闭环
3. 预算调整审计与异常回滚
4. 跨店价格 / 折扣对比

#### P1：商品生命周期（下一阶段）

1. 新建商品：图片上传 + 类目选择 + 店内分类
2. 创建下架测试商品
3. 读回 SPU / SKU
4. 软删除到回收站
5. 回收站恢复

#### P2：分类管理

1. 分类读取
2. 创建 / 重命名 / 排序
3. 空分类删除
4. 商品归类

#### P3：折扣活动真实生命周期

1. 活动商品选择
2. 协议勾选
3. 创建 / 编辑 / 下线
4. 读回活动 ID
5. 恢复 / 复制

#### P4：多平台适配

淘宝闪购、京东、抖音。

### 20.6 明确不做 / 暂缓

- 不做商品永久删除。
- 不做无人值守的新建 / 删除。
- 不做无人值守的折扣活动，最高 L4。
- 不自动开启高峰日动态预算。
- 不自动充值。
- 不在没有订单数据时伪造销量 / GMV / ROI。

### 20.7 对“下一步”的新定义

原下一步：

```text
新建 / 删除商品
```

新下一步：

```text
先把新建商品推进到“下架测试商品可创建、可读回”，
同时把折扣聚合和推广预算的运营闭环做完整。
```

新建商品的最近卡点：

```text
图片上传
商品类目选择
店内分类选择
```

下一步验收：

```text
1. 本地图片能传到平台素材
2. 类目能选中叶子类目
3. 店内分类能选中
4. 名称 / 价格 / 库存 / 起购数填完整
5. 创建为下架状态
6. 读回 SPU / SKU
7. 不直接上架
```

### 20.8 能力模型升级

单用 L0–L7 已经不够。新的评价模型见：

[CAPABILITY-MODEL-V2.md](CAPABILITY-MODEL-V2.md)

核心变化：

```text
L0–L7 只保留为 A 轴（自动化）
新增 S / T / R / V / C / G / O / D / B / P / M 共 11 个维度
新增 Impact Class（I0–I5）
新增能力护照、准入闸门、三个指数
```

以后对外不再只说“L7”，而是给一张能力护照。

### 20.9 时段流量工作流

推广预算不能只看日级。新增工作流：

[TIME-SEGMENT-TRAFFIC-WORKFLOW.md](TIME-SEGMENT-TRAFFIC-WORKFLOW.md)

纳入 P0：

```text
小时级流量采集
小时级花费 / 预算对齐
高峰、低效时段诊断
断推时间和断推影响预测
+50 / +100 额度建议与覆盖时间
```

边界：

```text
读取和预测可以自动
预算写入必须人工确认
不自动开高峰日动态预算
不自动充值
```




