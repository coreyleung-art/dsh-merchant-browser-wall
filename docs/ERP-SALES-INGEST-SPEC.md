# 销售订单 → ERP 标准化接入说明（Sales）

> 版本：v2.0-draft  
> 日期：2026-11-10  
> 总契约：[ERP-STANDARD-INTEGRATION-SPEC.md](ERP-STANDARD-INTEGRATION-SPEC.md)  
> 样例：[canonical-sales-orders.sample.json](../../exports/erp-standard/canonical-sales-orders.sample.json)  
> 状态：设计稿；ERP 侧按本文实现 sales dataset。

## 0. 结论先行

```text
只接受“订单 + 订单行”，不接受一个订单一行、无 SKU 的订单级数据。
orderNo + lineKey 是幂等主键。
历史缺 SKU 只能走 backfill，不能重复导入。
先 preview，再 import，写后必须 readback。
```

## 1. 真实数据

```text
来源：美团商品销售订单导出 + 平台订单接口
门店：6 家美团店
订单行：28,129
订单：26,669
销售数量：156,474
实付销售额：2,242,202.76
实际订单时间：2025-08-01 ～ 2026-11-08
原始 CSV：6 个，GBK，45 列
规范化表：UTF-8-SIG，28,129 行
```

历史问题：

```text
批次 HIST-20260910-161300
source_grain=order
950 行订单级导入
SKU 为空 950 行
imported=950 / errors=0
```

这不是 ERP bug，是导入粒度和验收错误；本规范从结构上禁止再次发生。

## 2. 统一 envelope

```json
{
  "schemaVersion": "erp.data.v2",
  "dataset": "sales",
  "source": "dsh_fast_push",
  "channel": "meituan",
  "storeId": "store-fs",
  "platformStoreId": "33511480",
  "bizDate": "2026-11-08",
  "mode": "create",
  "dryRun": true,
  "requestId": "req-sales-20261110-0001",
  "records": []
}
```

`records` 每项是一张订单。

## 3. 订单

```json
{
  "orderNo": "3302378850768180686",
  "rawOrderId": "3302378850768180686",
  "orderTime": "2026-11-07T23:33:39+08:00",
  "status": "completed",
  "rawStatus": "订单完成",
  "deliveryStatus": "已送达",
  "grossAmount": "131.00",
  "netAmount": "112.00",
  "platformSubsidy": "5.00",
  "merchantSubsidy": "14.00",
  "deliveryFee": "0.00",
  "packingFee": "0.00",
  "refund": {
    "hasPartialRefund": false,
    "refundQty": "0",
    "refundAmount": "0.00"
  },
  "promotionDetail": "满88.0元减3.0元",
  "cancelReason": null,
  "completedAt": "2026-11-08T11:35:05+08:00",
  "lines": []
}
```

订单状态：

```text
completed    完成
cancelled    取消
processing   已处理/进行中
unknown      无法判断
```

取消单保留订单/行，但不计入有效销售。

## 4. 订单行

```json
{
  "lineNo": 1,
  "lineKey": "3302378850768180686#001",
  "sku": "GZ4Z822",
  "skuStatus": "present",
  "productName": "【Fairy仙女的花】粉玫瑰蝴蝶兰抱抱桶",
  "category": "礼品鲜花",
  "upc": "",
  "quantity": "1",
  "unitPrice": "108.00",
  "originalAmount": "108.00",
  "amount": "92.32",
  "platformSubsidy": "4.12",
  "merchantSubsidy": "11.56",
  "refundQty": "0",
  "refundAmount": "0.00",
  "raw": {}
}
```

`skuStatus`：

```text
present      平台有有效 SKU
missing      平台明确为空
placeholder  平台值为 "--" / "无" / 空占位
```

`missing` / `placeholder`：

```text
允许进入待映射队列
不允许当作可计算 SKU 成本/BOM/毛利的行
```

必填：

```text
orderNo / orderTime / status / lines
lineNo / lineKey / productName / quantity / amount
```

按模式决定 SKU：

```text
create / upsert_lines：sku 必填，或 skuStatus=missing/placeholder 且进入待映射
backfill_lines：sku 必填，只更新已有行，不创建订单
```

## 5. 主键与幂等

```text
订单：channel + storeId + orderNo
订单行：channel + storeId + orderNo + lineKey
lineKey = orderNo + '#' + pad(lineNo,3)
```

行为：

```text
重复 orderNo + create → DUPLICATE，不新增
重复 lineKey + 相同值 → UNCHANGED
重复 lineKey + 不同 SKU/金额 → CONFLICT，除非 upsert_lines
历史缺 SKU → 只能 backfill_lines
```

## 6. 模式

```text
create          仅新增
upsert_lines    已存在订单按 lineKey 更新；不存在可创建
backfill_lines  只补已有订单行；不存在不创建，默认只填空 SKU
```

`backfill_lines` 额外字段：

```json
{
  "mode": "backfill_lines",
  "matchBy": ["orderNo", "productName"],
  "fillOnlyEmptySku": true,
  "allowCreate": false,
  "overwriteNonEmpty": false
}
```

## 7. API

统一入口：

```text
GET  /api/erp/ingest/schema?dataset=sales
POST /api/erp/ingest/preview
POST /api/erp/ingest/import
POST /api/erp/ingest/backfill
GET  /api/erp/ingest/batches/{batchId}/readback
GET  /api/erp/ingest/batches/{batchId}/revoke-preview
POST /api/erp/ingest/batches/{batchId}/revoke
```

兼容入口：

```text
/api/erp/sales-ingest/*
```

兼容入口的 `orders` 是统一 envelope `records` 的别名；新实现应优先支持 `records`。

## 8. 平台 CSV 接入

CSV 要求：

```text
GBK 原始编码；上传 UTF-8-SIG
RFC 4180，多行字段必须按 CSV 解析
日期列是导出范围，不是业务日
业务日/时间用“下单时间”
SKU 为 "--" 或空 → null + skuStatus
门店用“店铺ID”，不用店名
金额/数量按文本读取
```

拆行：

```text
按订单编号分组
保持原始行顺序
lineNo 从 1 开始
lineKey = orderNo + '#' + pad(lineNo,3)
订单金额只放订单头，不按行重复累加
```

字段映射见：

- [meituan-export-field-map.csv](../../exports/erp-standard/meituan-export-field-map.csv)

核心映射：

| 平台列 | canonical | 规则 |
|---|---|---|
| 订单编号 | orderNo | 字符串，保留前导零 |
| 下单时间 | orderTime | `+08:00` |
| 店铺ID | platformStoreId | 字符串 |
| 商品名称 | line.productName | trim |
| 商品SKU码 | line.sku / skuStatus | `--`/空 → null |
| 商品销售数量 | line.quantity | decimal string |
| 商品实付销售额 | line.amount | decimal string |
| 订单状态 | order.status + rawStatus | 映射并保留原值 |
| 日期 | 忽略 | 是导出范围 |

## 9. 校验

```text
orderNo 非空，最多 128
orderTime 合法
lines 1..200
lineNo 在订单内唯一
quantity > 0
amount >= 0
sum(line.amount) 与 netAmount 差 <= 0.01；>1.00 拒绝
门店必须绑定
```

错误：

```text
1001 缺字段
1105 门店未绑定
1201 重复 orderNo
1301 金额不一致
1401/1402 SKU 缺失/不存在
1501 超批量上限
1701 lineKey 冲突
1801 读回不一致
```

## 10. 950 行回填

```text
708 完成 + 12 已处理优先
230 取消单单独处理
只补空 SKU
不创建新订单
不覆盖非空 SKU
先 dry-run
```

清单：

- [erp-sku-backfill-950.csv](../../exports/erp-sku-backfill-950.csv)

## 11. 验收

```text
1 单 1 行
1 单 2 行
1 单 200 行
500 单批量
重复 orderNo
重复 lineKey 相同值
重复 lineKey 不同 SKU
取消订单
缺 SKU
SKU="--"
门店未绑定
金额差 0.01
金额差 >1.00
backfill 只填空 SKU
backfill 不创建新订单
写后读回
批次撤销
幂等重试
```

销售域用例：

- [acceptance-tests.csv](../../exports/erp-standard/acceptance-tests.csv)

## 12. 禁止事项

```text
禁止订单级一行数据
禁止无 SKU 静默成功
禁止用店名猜 storeId
禁止把“日期”范围当 bizDate
禁止重复导入补 SKU
禁止覆盖非空 SKU 不走显式 backfill
禁止把取消单计入有效销售
```
