# 折扣与 SKU 耦合数据模型

## 1. 核心判断

折扣不是 SKU 的一个字段。

折扣是：

```text
活动版本
×
SKU
×
时间
×
耦合状态
```

同一个 SKU 可能同时被：

```text
平台活动
商家活动
优惠券
满减
限时价
```

影响，所以不能只存一个 `discountPrice`。

## 2. 实体

```text
discount_activity          活动主体
discount_activity_version  活动版本
discount_activity_sku      活动与 SKU 的耦合关系
discount_sku_event         耦合/解耦/观测事件
discount_price_observation 价格观测
discount_rule              动态耦合规则
```

SKU 主键统一：

```text
store_id + sku_id
```

活动主键：

```text
store_id + platform + platform_activity_id
```

## 3. 表结构

### 3.1 discount_activity

```sql
CREATE TABLE discount_activity (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_activity_id TEXT NOT NULL,
  activity_type TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unknown',
  start_at INTEGER NOT NULL DEFAULT 0,
  end_at INTEGER NOT NULL DEFAULT 0,
  current_version INTEGER NOT NULL DEFAULT 1,
  exclusive INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'platform',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_id, platform, platform_activity_id)
);
```

### 3.2 discount_activity_version

```sql
CREATE TABLE discount_activity_version (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  rules_json TEXT NOT NULL DEFAULT '{}',
  scope_json TEXT NOT NULL DEFAULT '{}',
  raw_json TEXT NOT NULL DEFAULT '{}',
  effective_from INTEGER NOT NULL,
  effective_to INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  UNIQUE(activity_id, version)
);
```

活动规则变更必须新增版本，不覆盖旧版本。

### 3.3 discount_activity_sku

```sql
CREATE TABLE discount_activity_sku (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  activity_version INTEGER NOT NULL,
  store_id TEXT NOT NULL,
  sku_id INTEGER NOT NULL,
  spu_id INTEGER NOT NULL DEFAULT 0,

  coupling_mode TEXT NOT NULL DEFAULT 'manual',
  desired_state TEXT NOT NULL DEFAULT 'detached',
  observed_state TEXT NOT NULL DEFAULT 'unknown',
  lifecycle_state TEXT NOT NULL DEFAULT 'draft',

  priority INTEGER NOT NULL DEFAULT 0,
  stackable INTEGER NOT NULL DEFAULT 0,

  before_price REAL NOT NULL DEFAULT 0,
  applied_price REAL NOT NULL DEFAULT 0,
  expected_price REAL NOT NULL DEFAULT 0,
  floor_price REAL NOT NULL DEFAULT 0,

  operation_id TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  observed_at INTEGER NOT NULL DEFAULT 0,
  effective_from INTEGER NOT NULL DEFAULT 0,
  effective_to INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,

  UNIQUE(activity_id, store_id, sku_id)
);
```

### 3.4 discount_sku_event

```sql
CREATE TABLE discount_sku_event (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_state TEXT NOT NULL DEFAULT '',
  to_state TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  actor TEXT NOT NULL DEFAULT '',
  operation_id TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
```

### 3.5 discount_price_observation

```sql
CREATE TABLE discount_price_observation (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  sku_id INTEGER NOT NULL,
  activity_id TEXT NOT NULL DEFAULT '',
  current_price REAL NOT NULL DEFAULT 0,
  activity_price REAL NOT NULL DEFAULT 0,
  expected_price REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'platform',
  raw_json TEXT NOT NULL DEFAULT '{}',
  observed_at INTEGER NOT NULL
);
```

### 3.6 discount_rule

```sql
CREATE TABLE discount_rule (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  name TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL DEFAULT '{}',
  activity_template_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

## 4. 双状态模型

活动与 SKU 的关系必须同时有：

```text
desired_state   期望状态
observed_state  平台观测状态
```

不能只存一个状态。

允许不一致：

```text
desired=attached / observed=unknown
desired=attached / observed=detached
desired=detached / observed=attached
```

不一致由 reconciliation 修复。

## 5. 生命周期状态机

```text
draft
  → pending_apply
  → applied
  → active
  → paused
  → pending_remove
  → removed
  → expired
```

异常：

```text
failed
conflict
unknown
```

### 状态含义

```text
draft           本地计划
pending_apply   等待平台执行
applied         平台已接受
active          活动时间内生效
paused          活动暂停
pending_remove  等待解耦
removed         已解耦
expired         活动结束
failed          执行失败
conflict        多活动冲突
unknown         平台状态未知
```

## 6. 动态耦合

触发源：

```text
SKU 新增
SKU 改价
SKU 上下架
活动创建
活动修改
活动开始/结束
平台观测变化
```

算法：

```text
1. 读取 SKU 当前状态
2. 找候选活动
3. 按 priority / exclusive / stackable 排序
4. 计算 desired_state
5. 对比 observed_state
6. 生成 attach / detach 操作
7. 执行并读回
8. 写 event
9. 重算 effective price
10. 标记 conflict
```

## 7. 解耦

解耦不是“删一行”。

规则：

```text
1. desired_state=detached
2. 如果 observed=attached，生成 detach
3. 只有当前价仍等于 applied_price 才自动恢复 before_price
4. 当前价被外部改过 → conflict，不覆盖
5. 解耦后检查是否还有其他活动覆盖
6. 有则应用下一个活动
7. 全部结束才恢复基础价
```

## 8. 多活动冲突

排序键：

```text
exclusive 优先
priority 高优先
start_at 早优先
version 新优先
```

冲突处理：

```text
exclusive 活动命中 → 其他活动标记 conflict
不可叠加活动 → 只保留一个 applied
可叠加活动 → 计算叠加价，但不低于 floor_price
```

## 9. 折扣跟 SKU 的捕获

平台活动抓取后：

```text
活动主体 → discount_activity
活动规则 → discount_activity_version
活动命中 SKU → discount_activity_sku
当前价/活动价 → discount_price_observation
```

捕获必须记录：

```text
observed_at
source
raw_json
activity_version
```

## 10. API 设计

```text
GET  /discount/sku/:storeId/:skuId/links
POST /discount/links/preview
POST /discount/links/apply
POST /discount/links/uncouple
POST /discount/reconcile
GET  /discount/jobs/:id
GET  /discount/activities/:id/skus
```

### preview

```json
{
  "storeId": "mw-21",
  "activityId": "act-1",
  "skuIds": [54806115613],
  "mode": "attach"
}
```

### apply

```json
{
  "storeId": "mw-21",
  "activityId": "act-1",
  "skuIds": [54806115613],
  "mode": "attach",
  "confirm": true
}
```

## 11. SKU 表格 UI

SKU 行增加：

```text
当前价
活动价
预计到手价
活动名
期望状态
实际状态
生命周期状态
冲突标记
操作
```

多选 SKU 后支持：

```text
加入活动
移出活动
预览价格
批量执行
逐行结果
```

## 12. 与现有插件的关系

现有：

```text
discount-history.json
discount-effects.json
产品活动计划
```

只能做快照和计划，不能做动态耦合。

新模型需要替换为：

```text
activity + version + link + event + observation
```

## 13. 推进顺序

### Phase 1

```text
建表
活动/SKU 关系只读捕获
SKU 行显示活动与价格
```

### Phase 2

```text
手动关联 / 解耦
preview + job + 逐 SKU 结果
```

### Phase 3

```text
多活动优先级 / 冲突
价格恢复
reconciliation
```

### Phase 4

```text
规则驱动动态耦合
自动加入/移出活动
```

## 14. 已落地（2026-11-07）

```text
discount.db
discount_activity
discount_activity_version
discount_activity_sku
discount_sku_event
discount_price_observation
discount_rule
```

### 捕获

守白 mw-11 实测：

```text
activities=39
links=39
activeLinks=39
events=39
```

### 查询

```text
GET /discount/summary
GET /discount/sku-links?storeId=mw-11&skuIds=...
GET /discount/activities/:id/skus
```

### 期望状态

```text
POST /discount/links/plan
POST /discount/links/desired
```

实测：

```text
SKU 46425275860
activity mw-11:200002742662949
desired=attached / observed=attached / active
detach plan executable=true
desired=detached 落库
desired=attached 恢复
observed 未变
```

### 商品中心

SKU 行新增「折扣」列：

```text
活动名
预计到手价
```

### 明确未完成

```text
平台实际 attach / detach
解耦价格恢复
多活动冲突
reconciliation
活动名补全
```

## 15. 结论

```text
折扣必须建模为“活动版本 × SKU × 状态”
不能塞进 SKU 的一个价格字段
desired/observed 双状态是动态耦合的核心
解耦必须处理价格恢复与多活动冲突
```
