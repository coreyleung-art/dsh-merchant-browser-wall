# 商品 / 价格批处理完整计划

> 目标：在多门店聚合页里，安全地批量管理平台商品的价格、库存、上下架与基础信息。
> 不做“为了批处理而批处理”；每一步都要有快照、预览、dry-run、失败隔离和审计。

## 1. 现状

插件已经具备：

- 多店浏览器会话
- 平台商品读取能力（美团商品列表/详情相关逻辑）
- 平台商品保存调用基础（`uniSaveOrUpdate` 等）
- ERP 商品/SKU 查询
- 多店批处理协调器
- 任务历史、失败重试、CSV 导出
- 门店/SKU/租户映射
- 点击级回归基础

尚未具备：

- 商品批量任务类型
- 价格/库存快照
- 批量预览与 diff
- 写前审批
- 平台限流与失败回滚
- 商品批量操作 UI

## 2. 范围

### 本期做

1. 批量商品读取
2. 批量改价
3. 批量库存/沽清
4. 批量上下架
5. 批量预览、dry-run、执行、失败重试
6. 快照与审计

### 本期不做

- 批量改商品标题/详情图（先不做）
- 批量改类目/品牌
- 批量创建商品
- 批量活动/优惠配置
- 自动定价策略
- 跨平台强制同价

## 3. 核心设计

```text
选择门店
→ 选择动作（改价/库存/上下架）
→ 读取当前值
→ 生成目标值
→ 预览 diff
→ dry-run
→ 写前校验
→ 逐店/逐 SKU 执行
→ 结果与失败重试
→ 审计与导出
```

### 动作模型

```text
action =
  product.price.set
  product.stock.set
  product.sellStatus.set
  product.qty.soldOut
```

每个动作必须包含：

```text
platform
storeId
sku
before
after
reason
source
```

## 4. 数据模型

```text
product_snapshots
  id, store_id, platform, sku, price, stock, sell_status, captured_at, source

product_batch_tasks
  id, type, tenant_id, store_ids, sku_filter, status, created_by, created_at

product_batch_items
  id, task_id, store_id, sku, action, before_json, after_json,
  status, error_code, error_message, executed_at

product_batch_runs
  id, task_id, store_id, status, started_at, finished_at, error

product_audit
  id, task_id, store_id, sku, action, before, after, actor, at
```

## 5. 安全规则

### 价格

必须配置：

```text
minPrice
maxPrice
maxChangePercent
allowBelowCost=false
```

写前检查：

- 新价格 > 0
- 不超过最大涨跌幅
- 不低于成本价（可选）
- 不高于最高价
- SKU 映射存在
- 门店绑定存在

### 库存

- 库存不能为负
- 沽清/恢复要有明确动作
- 平台库存与 ERP 库存差异要展示，不自动覆盖

### 上下架

- 下架前提示“在售订单/活动”
- 批量下架必须二次确认
- 上架前检查商品状态

### 幂等

```text
task_id + store_id + sku + action
```

重复提交不重复写。

## 6. 平台适配

### 美团

- 商品列表/详情读取
- 价格保存
- 库存保存
- 上下架
- 限流与签名需遵守平台约束

### 淘宝闪购 / 京东 / 抖音

先做只读，写入能力按平台适配器逐步开放。

### 平台差异

| 能力 | 美团 | 淘宝闪购 | 京东 | 抖音 |
|---|---|---|---|---|
| 商品列表 | 已有 | 待接 | 待接 | 待接 |
| 改价 | 已有基础 | 待接 | 待接 | 待接 |
| 库存 | 已有基础 | 待接 | 待接 | 待接 |
| 上下架 | 已有基础 | 待接 | 待接 | 待接 |

## 7. API / 工具

```text
POST /product/batches/preview
POST /product/batches/run
GET  /product/batches
GET  /product/batches/:id
POST /product/batches/:id/cancel
POST /product/batches/:id/retry
GET  /product/batches/:id/export
GET  /product/snapshots
```

Agent 工具：

```text
merchant_wall_product_batch_preview
merchant_wall_product_batch_run
merchant_wall_product_batch_status
merchant_wall_product_batch_retry
merchant_wall_product_snapshot
```

## 8. UI

### 商品批处理页

- 选择门店
- 选择平台
- 筛选 SKU/分类/状态
- 选择动作
- 输入目标值
- 预览 diff
- dry-run
- 执行
- 结果表

### 结果表

```text
门店 / SKU / 商品名 / 旧值 / 新值 / 状态 / 错误码 / 操作
```

### 安全交互

- 写操作二次确认
- 价格异常高亮
- 批量下架单独确认
- 失败行可重试
- 导出 CSV

## 9. 实施阶段

### Phase 0：只读商品快照

- 批量读取商品
- 价格/库存/上下架快照
- 不写

验收：

```text
选 3 家店 → 读取 100 个 SKU → 快照落库
```

### Phase 1：预览与 dry-run

- 目标值输入
- diff 计算
- 安全校验
- 不写

验收：

```text
改价预览显示 before/after
超限价格被拦住
```

### Phase 2：单店单 SKU 写入

- 美团单店单 SKU
- 快照 → 写入 → 读回
- 失败可重试

验收：

```text
1 个 SKU 改价成功并读回
审计记录完整
```

### Phase 3：单店多 SKU

- 单店批量
- 限流
- 失败隔离
- 部分成功

### Phase 4：多店批量

- 复用批处理协调器
- 逐店执行
- 失败店重试
- 结果导出

### Phase 5：上下架/库存

- 批量沽清
- 批量恢复
- 批量上下架

### Phase 6：扩展平台

- 淘宝闪购
- 京东
- 抖音

## 10. 验收标准

- 任何写操作都有 before/after
- 超限价格 100% 被拦截
- 单 SKU 失败不影响其他 SKU
- 多店失败可单独重试
- 结果可导出
- 审计可查
- dry-run 与真实执行使用同一套校验
- 写后必须读回

## 11. 风险

- 平台接口变更
- 登录态失效
- 限流
- 价格写错
- 库存写错
- 平台不支持回滚
- 多平台字段语义不同
- 商品映射缺失

## 12. 估算

| 阶段 | 工作量 |
|---|---|
| Phase 0 | 1–2 天 |
| Phase 1 | 1–2 天 |
| Phase 2 | 2–3 天 |
| Phase 3 | 2–3 天 |
| Phase 4 | 2–3 天 |
| Phase 5 | 2–3 天 |
| Phase 6 | 按平台 |

## 13. 下一步

先做 Phase 0 + Phase 1：

1. 商品快照
2. diff 预览
3. 安全校验
4. 不写平台

这两阶段通过后，再开单 SKU 写入。
