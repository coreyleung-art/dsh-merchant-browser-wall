# 商品处理能力审计

日期：2026-11-07
范围：商品读、写、批量、智能表、主数据、标签、分类、审批、审计、回滚

## 1. 结论

```text
商品底座已经形成，但还不能算生产级商品中台。
```

核心能力可用：

```text
读取商品快照
单店全量商品目录
跨店统一商品主数据
批量改价 / 库存 / 上下架
单 SKU 标签 / 属性 / 类目 / 标题 / 详情 / 主图
审批 / 读回 / 回滚 / 写日志
```

但仍有明显缺口：

```text
分类不能批量写平台
商品级标签关联不可见
标签批量走同步写入，未走 job
批量写入无异步 job
主数据只按名称合并
写日志中文乱码
```

## 2. 数据现状

```text
SPU：3128
SKU：3223
快照：120
门店：6
统一商品：1200
跨店统一商品：985
映射：3128
```

门店 SKU 分布：

```text
mw-11 497
mw-17 558
mw-18 563
mw-19 561
mw-20 538
mw-21 506
```

## 3. 能力矩阵

| 能力 | API | 工具 | UI | 审计 | 回滚 | 状态 |
|---|---|---|---|---|---|---|
| 商品快照 | 有 | 有 | 有 | 有 | — | 可用 |
| 单店商品目录 | 有 | 有 | 有 | 读 | — | 可用 |
| 统一商品主数据 | 有 | 无独立工具 | 有 | 本地 | — | 可用 |
| 跨店智能表价格 | 有 | 有 | 有 | 有 | 有 | 预览可用 |
| 跨店智能表库存 | 有 | 有 | 有 | 有 | 有 | 预览可用 |
| 跨店智能表上下架 | 有 | 有 | 有 | 有 | 有 | 预览可用 |
| 主数据分类/标签 | 有 | 无 | 有 | 本地 | — | 仅本地 |
| 平台标签批量 | 有 | 有 | 有 | 有 | 无 | 同步写 |
| 平台类目 | 有 | 有 | 部分 | 有 | 部分 | 单 SPU |
| 商品标题/详情/主图 | 有 | 有 | 部分 | 有 | 无 | 可用 |
| 新建商品 | 预检 | 预检 | 无 | — | — | 未完成 |
| 删除商品 | 预检 | 预检 | 无 | — | — | 未完成 |
| 折扣活动创建 | 预检 | 有 | 部分 | 本地 | — | 未完成 |

## 4. 本次发现的关键问题

### P0：`args is not defined`（已修复）

根因：

```text
product-db.js listSkus()
重建查询时漏了 const args = []
```

影响：

```text
/product/db/skus 500
商品管理无法加载
商品中心数据不完整
```

已修复并验证：

```text
GET /product/db/skus?storeId=mw-19&limit=2
status=200
```

### P0：过期审批（已修复）

`GET /products/approvals` 现在会：

```text
status=pending 且 expiresAt < now
→ 自动标记 expired
```

本轮验证：

```text
approvals=48
pending=0
```

### P1：批量写入异步 job（已实现）

新增：

```text
POST /product/writes/batch/:id/jobs
GET  /product/batch/jobs
GET  /product/batch/jobs/:id
```

状态：

```text
queued
running
succeeded
partial
failed
```

面板已改为：

```text
dry-run → 创建 job → 轮询 → 行状态
```

验证：

```text
门店停止时 job=failed
error=门店未运行
totals={"verified":0,"failed":1}
```

修复了一个状态 bug：

```text
旧：全部失败仍标 succeeded
新：全部失败 = failed；部分成功 = partial
```

### P1：标签批量绕过审批（已改）

`商品管理` 的批量标签已改为：

```text
POST /product/tags/dry-run
→ approval
→ product batch job
→ 逐 SKU 读回
```

异步 job 现在支持多种 approval：

```text
batch-sku
tag-write
attribute-write
category-write
category-migrate
title-write
detail-write
image-write
```

### P1：异步 job 覆盖标签与内容写入（已实现）

job 现在按 approval.kind 分派：

```text
batch-sku / tag-write / attribute-write / category-write
category-migrate / title-write / detail-write / image-write
```

门店停止时验证：

```text
job=failed
error=门店未运行
```

### P1：主数据只按名称合并（已补人工合并/拆分）

已增加：

```text
POST /product/master/merge
POST /product/master/split
product_mapping_lock
```

人工合并/拆分后，重新 build 主数据不会被名称规则覆盖。

已验证（临时数据库副本）：

```text
merge 成功
split 成功
locked mapping 生效
```

### P2：分类无法批量写平台

现状：

```text
分类侧栏只是筛选
主数据分类只写本地
平台类目只能单 SPU dry-run / approve
```

### P2：商品级标签不可见

平台标签接口只返回标签目录，不返回 SPU 关联。  
表格里的标签列只能显示 `—`。

### P2：写日志中文乱码（已澄清）

不是数据乱码。API 返回正常：

```text
value: 店长推荐【热卖】
```

之前的乱码来自 PowerShell 控制台读取 UTF-8 的显示问题，不是日志文件内容。

### P2：遗留测试数据

商品计划/规则均为 disabled，但仍保留：

```text
L6 shelf timer
L6 price timer
L7 shelf rule
L7 price rule
L7 rate limit test
```

生产前应清理或归档。

### P3：待处理审批残留

存在 pending 的批量审批：

```text
pa-1793984935518-zwzjow
action=shelf
store=mw-19
```

预览产生的审批过期后应自动标记 expired。

## 5. 安全与边界

已有：

```text
preview → approval → confirm
写后读回
失败证据
单次最多 50 SKU
门店未运行失败
kill switch
```

不足：

```text
标签同步写
批量写无 job
无 RBAC
无操作人身份
写日志不可读
```

## 6. 下一步优先级

### P0

```text
修复写日志编码
清理过期 approval
```

### P1

```text
批量写入异步 job
标签写入走审批
主数据人工合并/拆分
```

### P2

```text
平台分类批量归类
SPU 标签关联读取
商品编辑弹窗
新建/删除商品生命周期
```

## 7. 验证记录

```text
/product/db/status 200
/product/master 200
/product/db/skus 200（修复后）
/products/approvals 200
/products/write-logs 200
/product/plans 200
/product/rules 200
```

未执行平台写入。

## 8. 2026-11-07 补充

```text
SPU 标签关联接口：GET /product/tags/associations
平台分类批量预览：POST /product/category/batch/preview
平台分类批量执行：POST /product/category/batch/apply
RBAC 本地角色闸门：GET /rbac
遗留测试计划/规则：已清空并备份到 dev-artifacts
```

RBAC 实测：

```text
auditor → 商品批量 job 403
```

注意：

```text
RBAC 只是本地角色闸门，不是登录认证
分类批量需要真实 categoryId
```
