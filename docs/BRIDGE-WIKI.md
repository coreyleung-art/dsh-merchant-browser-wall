# 桥接 Wiki：平台端 ↔ ERP 端 ↔ 聚合层术语对照

> 目的：让平台侧、ERP 侧、DSH 插件/聚合层使用同一套语义、同一套主键、同一套金额口径。
> 本 Wiki 只定义通用术语，不包含任何商户域名、门店、POI、账号或业务数据。

## 1. 分层

```text
平台端（美团/淘宝闪购/京东/抖音…）
        ↓ 浏览器 / API / 报表
DSH 插件（采集、同步、对账、写回、Agent）
        ↓ MCP / REST
ERP 端（商品、订单、库存、采购、财务）
        ↓
聚合层（门店 / 渠道 / 商品 / 销售 / 成本 / 利润）
```

- 平台端：负责平台订单、平台商品、平台价格、平台库存、平台活动、平台结算。
- ERP 端：负责企业主数据、销售单、库存、采购、费用、财务、成本。
- 插件：负责连接、映射、归一、对账、受控写入、呈现。
- 聚合层：只做跨系统语义合并，不创造新的事实数据。

## 2. 主键与身份

| 业务概念 | 平台端 | ERP 端 | 聚合层主键 | 说明 |
|---|---|---|---|---|
| 渠道 | 平台类型（meituan/eleme/jd/douyin） | channel_id | `channel` | 平台渠道 |
| 平台店铺 | 平台门店 ID / POI ID | channel_store_bind.platform_store_id | `platform_store_id` | 平台侧稳定 ID |
| ERP 门店 | 无 | store.id | `erp_store_id` | ERP 经营主体 |
| 物理门店 | 无 | physical store.id | `physical_store_id` | 发货/履约门店 |
| 登录账号 | 商家账号 | 无 | `account_id` | 插件本地登记 |
| 平台商品 | SPU / SKU / UPC | product / SKU | `platform_sku` | 平台商品编码 |
| ERP 商品 | 无 | product / SKU | `erp_sku` | ERP 商品编码 |
| 订单 | 平台订单号 | sales order / raw_order_id | `order_no` | 以平台原始订单号为幂等键 |
| 订单行 | 平台商品行 | sales order line | `order_no + sku` | 对账最小粒度 |
| 采购单 | 无 | purchase order | `purchase_no` | 成本来源 |
| 供应商 | 无 | supplier | `supplier_id` | 成本来源 |
| 仓库 | 平台仓/门店仓 | warehouse | `warehouse_id` | 库存归属 |
| 批次 | 无 | batch / lot | `batch_no` | 库存/成本追溯 |

### 2.1 门店映射

```text
channel + platform_store_id
        ↔ erp_store_id
        ↔ physical_store_id
```

要求：

- 一个平台店铺在同一时间只能绑定一个 ERP 门店；
- 同一物理门店可以承载多个平台店铺；
- 平台店铺搬迁/换主体时，用 `effective_from/effective_to` 表达，不覆盖历史；
- 未绑定门店的订单不得自动写入 ERP。

### 2.2 商品映射

```text
platform_sku / platform_upc
        ↔ erp_sku
```

要求：

- 优先用平台 SKU；平台无 SKU 时才用 UPC；
- 映射缺失时，导入预检必须拒绝，不得按商品名称猜；
- 同名不同 SKU 不合并；
- 归并只影响本地聚合视图，不改平台或 ERP 主数据。

## 3. 销售与订单术语

| 聚合层术语 | 平台端 | ERP 端 | 口径 |
|---|---|---|---|
| 订单号 | 订单编号 / wmOrderViewId | raw_order_id / order_no | 平台原始订单号 |
| 下单时间 | 下单时间 | order_time | 业务发生时间 |
| 业务日期 | 日期 / 账单日期 | biz_date | 聚合按业务日期 |
| 订单状态 | 订单完成/取消/进行中 | order.status | 平台状态需映射到 ERP 状态 |
| 商品行 | 商品明细 | sales order line | SKU + 数量 |
| 商品数量 | 商品销售数量 | quantity | 数量 |
| 商品原价 | 商品原价销售额 | price | 折扣前 |
| 商品实付 | 商品实付销售额 | actual_revenue | 顾客实付 |
| 订单总金额 | 订单总金额 | total_amount | 折扣前总额 |
| 订单实付 | 订单折扣后金额 | actual_revenue | 顾客实际支付 |
| 商家预计收入 | 商家预计收入 | merchant_income | 平台结算口径 |
| 平台补贴 | 平台承担活动金额 | platform_subsidy | 平台承担 |
| 商家补贴 | 商家承担活动金额 | merchant_subsidy | 商家承担 |
| 佣金 | 佣金 | commission | 平台抽佣 |
| 配送服务费 | 配送服务费 | delivery_fee | 履约费用 |
| 打包费 | 打包费 | packing_fee | 包装收入 |
| 退款数量 | 部分退款商品数量 | refund_qty | 退款数量 |
| 退款金额 | 部分退款商品金额 | refund_amt | 退款金额 |
| 取消原因 | 订单取消原因 | cancel_reason | 归因 |
| 导入批次 | 报表任务/文件名 | batch_id | 可回滚批次 |
| 导入时间 | 报表生成时间 | created_at | 非业务日期 |

### 3.1 金额口径

必须区分：

```text
GMV / 订单总金额
实付交易额 / 顾客实付
商家预计收入 / 结算收入
平台补贴
商家补贴
退款
佣金
配送费
毛利
```

对账时：

- 平台 `实付` 对 ERP `actual_revenue`；
- 平台 `商家预计收入` 对 ERP `merchant_income`（若 ERP 有该字段）；
- 平台 `平台补贴` 对 ERP `platform_subsidy`；
- 平台 `商家补贴` 对 ERP `merchant_subsidy`；
- 退款金额/数量独立对，不混入销售额；
- 佣金和配送费单独列，不混入补贴。

## 4. 商品、库存与成本

| 聚合层术语 | 平台端 | ERP 端 | 说明 |
|---|---|---|---|
| 商品 | 商品/SPU | product | 主数据 |
| SKU | 商品SKU码 | product SKU | 最小销售单位 |
| UPC | UPC码 | barcode | 条码 |
| 售价 | 商品价格 | price | 平台售价 |
| 划线价 | 原价 | original_price | 参考价 |
| 库存 | 商品库存 | inventory.qty | 可售库存 |
| 上下架 | 售卖状态 | sell_status | 0/1 语义需按系统确认 |
| 分类 | 商品分类 | category | 类目 |
| 属性 | 类目属性 | attributes | 规格 |
| 标签 | 商品标签 | tags | 运营标签 |
| 仓库 | 门店/平台仓 | warehouse | 库存归属 |
| 库存台账 | 无 | inventory_ledger | 每次变动 |
| BOM | 无 | bom | 成品→原料 |
| 扣减 | 无 | deduction | 销售扣料 |
| 批次 | 无 | batch / lot | 成本追溯 |
| 采购价 | 无 | purchase price | 成本 |
| 采购单 | 无 | purchase order | 成本来源 |
| 供应商 | 无 | supplier | 成本来源 |
| 费用 | 平台服务费/佣金 | expense | 成本 |
| 销售成本 | 无 | sales_cost | 单均/商品成本 |
| 毛利 | 无 | gross_profit | 收入−成本 |

## 5. 时间与状态

| 概念 | 平台端 | ERP 端 | 聚合层 |
|---|---|---|---|
| 下单时间 | order_time | order_time | 业务发生时间 |
| 业务日期 | 日期/账单日期 | biz_date | 日聚合键 |
| 结算日期 | 账单日期 | settlement_date | 财务聚合键 |
| 导入时间 | 报表生成时间 | created_at | 审计，不用于业务日期 |
| 订单状态 | 订单完成/取消/进行中 | order.status | 统一状态机 |
| 退款状态 | 退款中/已退款 | refund_status | 统一状态机 |
| 库存状态 | 有货/缺货 | stock_status | 统一状态机 |
| 审批状态 | 无 | approval.status | 写操作审计 |

## 6. 平台能力 ↔ ERP 能力

| 领域 | 平台端能力 | ERP 端能力 | 插件桥接 |
|---|---|---|---|
| 门店 | 平台门店/账号 | stores / channel-store-binds | 映射表 |
| 商品 | 商品列表/价格/库存 | products / inventory | 读写适配 |
| 订单 | 订单历史/订单明细 | orders / import / batches | 同步+导入 |
| 销售 | 平台结算/账单 | revenue / revenue-imports | 对账 |
| 采购 | 无 | purchases / suppliers | 只读接入 |
| 库存 | 平台库存 | inventory / ledger / BOM | diff，不自动覆盖 |
| 成本 | 无 | sales-cost / expenses | 聚合 |
| 财务 | 平台账单 | finance / profit-analysis | 聚合 |
| 审批 | 无 | approvals | 跨系统审计 |
| 身份 | 商家账号 | users / roles / agents | 映射+权限 |
| 能力目录 | 无 | capabilities / MCP | 缓存+schema |

## 7. 聚合态定义

### 门店聚合

```text
channel + platform_store_id
  → erp_store_id
  → physical_store_id
  → 门店经营数据
```

### 销售聚合

```text
order_no
  → 平台订单/明细
  → ERP 销售单/明细
  → 差异分类
```

### 商品聚合

```text
platform_sku ↔ erp_sku
  → 跨店商品组
  → 价格/库存/销量/成本
```

### 成本聚合

```text
purchase_price / BOM / expense / delivery_fee
  → sku_cost
  → order_cost
  → gross_profit
```

### 利润

```text
gross_profit =
  实付交易额
  + 平台补贴
  + 商家补贴（按口径）
  − 商品成本
  − 履约成本
  − 佣金
  − 其他费用
```

具体科目以 ERP 财务口径为准；聚合层只展示公式和来源，不自行创造金额。

## 8. 数据责任边界

| 数据 | 权威来源 | 插件行为 |
|---|---|---|
| 平台订单 | 平台 | 采集/缓存 |
| 平台商品/价格/库存 | 平台 | 读取/受控写入 |
| ERP 销售单 | ERP | 受控导入/对账 |
| ERP 商品/库存 | ERP | 只读/diff |
| ERP 采购/费用/成本 | ERP | 只读聚合 |
| 门店映射 | 使用方配置 | 维护/校验 |
| SKU 映射 | 使用方配置 | 维护/校验 |
| 聚合指标 | 插件计算 | 展示，不写回 |

## 9. 写入规则

1. 默认只读；
2. 写模式显式开启；
3. 写前必须 dry-run；
4. 写操作必须带幂等键；
5. 批次必须可查、可撤销；
6. 多商品订单未支持前禁止导入；
7. 门店/SKU 映射缺失时禁止写入；
8. 写后必须读回；
9. 所有写操作记录执行者、Agent、批次、时间、范围。

## 10. 当前已知缺口

- ERP `orders.import` 会把多商品订单拆单；
- ERP 导入时门店归属为空；
- ERP 590 项目录只暴露少量 MCP 工具；
- 写接口 Schema 未完整公开；
- 平台零实付订单与 ERP 退款字段口径不一致；
- 库存/采购/成本尚未接入插件聚合；
- 对账结果还没有统一页面和下载；
- 同步队列还没有 UI 进度和失败重试。

## 11. 术语使用约定

- 对外展示用中文业务术语；
- 接口/存储用英文键；
- 聚合层不得用平台术语直接冒充 ERP 术语；
- 金额必须带来源和口径；
- “缺失”必须区分：平台没有、ERP 没有、映射没有、解析失败；
- “不可计算”不得显示为 0。
