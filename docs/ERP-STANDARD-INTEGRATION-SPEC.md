# 美团商品 / 销售 / 财务 → ERP 标准化接入总契约

> 版本：v2.0-draft  
> 日期：2026-11-10  
> 面向：ERP 开发 / 接口负责人  
> 状态：**对接设计稿**。文中 ERP endpoint 是要求，不代表当前已实现；DSH 侧标准化转换器为待接入部分。  
> 目标：用一套 envelope、一套幂等规则、一套读回/回滚语义，统一商品主数据、销售订单、财务结算三条数据域。

## 0. 结论先行

ERP 需要准备 **三类数据集**、**一套统一入口**：

```text
dataset=product   商品主数据：SPU / SKU / 价格 / 库存 / 标签
dataset=sales     销售订单：订单 + 订单行 + SKU + 金额
dataset=finance   财务结算：结算账单 / 每日入账 / 账户流水 / 余额 / 平台导出任务
```

统一入口：

```text
GET  /api/erp/ingest/schema?dataset=product|sales|finance
GET  /api/erp/ingest/stores?channel=meituan
POST /api/erp/ingest/preview
POST /api/erp/ingest/import
POST /api/erp/ingest/backfill
GET  /api/erp/ingest/batches/{batchId}/readback
GET  /api/erp/ingest/batches/{batchId}/revoke-preview
POST /api/erp/ingest/batches/{batchId}/revoke
```

兼容旧销售接口：

```text
/api/erp/sales-ingest/*  → dataset=sales
```

三份域规范：

- [商品 Product](ERP-PRODUCT-INGEST-SPEC.md)
- [销售 Sales](ERP-SALES-INGEST-SPEC.md)
- [财务 Finance](ERP-FINANCE-INGEST-SPEC.md)

## 1. 为什么不能只做订单接口

当前实际数据：

```text
商品：6 家美团店，3,631 SPU / 3,745 SKU
销售：2025-08 起，28,129 订单行 / 26,669 订单
财务：6 家店，待结算 10,464.49 / 已结算 654,901.71
      账户流水 2,043 条 / 平台导出记录 38 条
```

如果 ERP 只接订单：

```text
订单有 SKU，商品主数据没同步 → SKU 无法归属商品
财务有结算金额，订单/商品没同步 → 无法对账
商品有价格/库存，订单是旧值 → 无法解释差异
财务账单和账户流水混在一起 → 无法做资金对账
```

所以必须三域一起定义，但可以分批上线：

```text
P1 商品主数据 + 销售订单
P2 财务结算 + 账户流水
P3 历史回填 + 跨域对账
```

## 2. 统一 envelope

```json
{
  "schemaVersion": "erp.data.v2",
  "dataset": "product",
  "source": "dsh_fast_push",
  "channel": "meituan",
  "storeId": "store-fs",
  "platformStoreId": "33511480",
  "bizDate": "2026-11-08",
  "mode": "upsert",
  "dryRun": true,
  "requestId": "req-20261110-0001",
  "records": []
}
```

字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| schemaVersion | 是 | `erp.data.v2` |
| dataset | 是 | `product` / `sales` / `finance` |
| source | 是 | `dsh_fast_push` / `meituan_export` |
| channel | 是 | 当前 `meituan` |
| storeId | 是 | ERP 门店 ID，禁止用店名猜 |
| platformStoreId | 商品/销售建议 | 平台门店 ID |
| bizDate | 销售/财务必填 | 业务日，`YYYY-MM-DD` |
| mode | 是 | 见各域 |
| dryRun | 是 | 默认 true |
| requestId | 是 | 调用方请求 ID |
| records | 是 | 域记录数组 |

## 3. 统一身份与幂等

| 数据集 | 业务主键 | 行主键 |
|---|---|---|
| product | `channel + storeId + spuId` | `channel + storeId + spuId + skuId` |
| sales | `channel + storeId + orderNo` | `... + lineKey` |
| finance settlement_bill | `channel + storeId + billStart + billEnd` | 账单头 |
| finance settlement_daily | `channel + storeId + dailyBillDate` | 日入账行 |
| finance account_flow | `channel + storeId + flowId` | 流水行 |
| finance account_balance | `channel + storeId + snapshotAt` | 余额快照 |
| finance platform_export_task | `channel + storeId + taskNo` | 任务行 |

统一规则：

```text
相同主键 + 相同内容 → UNCHANGED
相同主键 + 不同内容 → CONFLICT，除非显式 upsert
不允许重复插入订单/商品/账单
不允许因补字段而重复导入
```

请求幂等：

```text
Idempotency-Key 必填
至少保留 30 天
同 key + 同 body → 第一次结果
同 key + 不同 body → 409
```

## 4. 统一状态

```text
WOULD_INSERT
WOULD_UPDATE
UNCHANGED
CONFLICT
REJECTED
```

批次状态：

```text
accepted
partial
failed
revoked
```

## 5. 商品数据集（summary）

详见：[ERP-PRODUCT-INGEST-SPEC.md](ERP-PRODUCT-INGEST-SPEC.md)

核心记录：

```text
SPU：spuId / spuCode / name / category / picture / status / updatedAt
SKU：skuId / skuCode / upc / spec / price / stock / sellStatus / sourceFoodCode
标签：tagId / name / path / type
```

主键：

```text
productKey = channel:storeId:spuId
skuKey     = channel:storeId:spuId:skuId
```

模式：

```text
upsert       新增/更新
disable      下架/停用；不物理删除
snapshot     全量快照；missing 标记，不自动删除
```

必须校验：

```text
skuCode 或 platform skuId
price >= 0
stock >= 0
sellStatus 枚举
```

## 6. 销售数据集（summary）

详见：[ERP-SALES-INGEST-SPEC.md](ERP-SALES-INGEST-SPEC.md)

核心记录：

```text
订单：orderNo / orderTime / status / grossAmount / netAmount / lines[]
行：lineNo / lineKey / sku / skuStatus / productName / quantity / amount
```

模式：

```text
create
upsert_lines
backfill_lines
```

硬约束：

```text
只接受订单 + 订单行
SKU 缺失不能静默成功
历史已有行不能重复 create
补 SKU 必须走 backfill
```

## 7. 财务数据集（summary）

详见：[ERP-FINANCE-INGEST-SPEC.md](ERP-FINANCE-INGEST-SPEC.md)

财务不是一张表，必须拆分：

```text
settlement_bill        结算账单头/汇总
settlement_daily       账单的每日入账
account_flow           账户资金流水
account_balance        账户余额快照
platform_export_task   平台异步导出任务
finance_stat           财务统计聚合（可选）
```

金额：

```text
原始接口单位：分
canonical：amountCents + amountYuan
禁止混用
负数表示流出/扣减
```

主键：

```text
settlement_bill: channel:storeId:billStart:billEnd
settlement_daily: channel:storeId:dailyBillDate
account_flow: channel:storeId:flowId
account_balance: channel:storeId:snapshotAt
platform_export_task: channel:storeId:taskNo
```

模式：

```text
upsert
snapshot
```

## 8. 快速写入 vs 平台导出

| 数据集 | 快速写入 | 平台导出 |
|---|---|---|
| product | 商品快照/增量 JSON | 商品页采集结果（DSH 转换） |
| sales | 订单行 JSON | 美团商品销售订单 CSV |
| finance | 结算/流水 JSON | 平台账单/税务 CSV + DSH 财务导出 |

统一原则：

```text
平台原始 CSV 由 DSH 解析、清洗、映射
ERP 只接收 canonical JSON
CSV 只作为 DSH 的输入和测试证据
```

## 9. 读回与撤销

每批必须支持：

```text
GET /api/erp/ingest/batches/{batchId}/readback
GET /api/erp/ingest/batches/{batchId}/revoke-preview
POST /api/erp/ingest/batches/{batchId}/revoke
```

读回按数据集返回：

```text
product:  spuId / skuId / price / stock / sellStatus / missing
sales:    orderNo / lineKey / sku / quantity / amount
finance:  billKey / amount / flowId / balance / status
```

撤销：

```text
只撤销本批写入
已产生后续依赖时返回 blockers
不删除原始历史
```

## 10. 统一错误码

| code | 含义 |
|---|---|
| 1001 | 必填缺失 |
| 1105 | 门店未绑定/越权 |
| 1201 | 业务主键重复 |
| 1301 | 金额不一致 |
| 1401 | SKU 缺失 |
| 1402 | SKU 不存在 |
| 1501 | 超过批量上限 |
| 1502 | 限流 |
| 1601 | schemaVersion 不支持 |
| 1701 | 行主键冲突 |
| 1801 | 写后读回不一致 |
| 1901 | 财务金额单位不一致 |
| 1902 | 账单/流水主键冲突 |

## 11. 验收顺序

```text
1. product：单 SPU 单 SKU → 多 SKU → 价格/库存变更 → 下架
2. sales：单行 → 多行 → 重复订单 → 缺 SKU → backfill
3. finance：账单单 → 日入账 → 流水流入/流出 → 余额快照
4. 跨域：订单 SKU 能在 product 找到；财务金额能与 sales 对账
```

## 12. ERP 实现清单

```text
[ ] /api/erp/ingest/schema 支持三个 dataset
[ ] /api/erp/ingest/stores 返回平台→ERP 门店映射
[ ] preview/import 支持 dataset 路由
[ ] 商品 upsert/disable/snapshot
[ ] 销售 create/upsert_lines/backfill_lines
[ ] 财务 settlement_bill/settlement_daily/account_flow/account_balance/platform_export_task
[ ] 统一 Idempotency-Key
[ ] 行级读回
[ ] 批次撤销
[ ] 金额分/元双单位校验
[ ] SKU 缺失待映射
[ ] 审计和密钥轮换
[ ] 跑通三域验收用例
```

## 13. 附件

- [商品域规范](ERP-PRODUCT-INGEST-SPEC.md)
- [销售域规范](ERP-SALES-INGEST-SPEC.md)
- [财务域规范](ERP-FINANCE-INGEST-SPEC.md)
- [商品样例](../../exports/erp-standard/canonical-products.sample.json)
- [销售样例](../../exports/erp-standard/canonical-sales-orders.sample.json)
- [财务样例](../../exports/erp-standard/canonical-finance.sample.json)
- [OpenAPI 草案](../../exports/erp-standard/openapi-data-ingest-v2.yaml)
