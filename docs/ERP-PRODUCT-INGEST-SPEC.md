# 商品主数据 → ERP 标准化接入说明（Product）

> 版本：v2.0-draft  
> 日期：2026-11-10  
> 总契约：[ERP-STANDARD-INTEGRATION-SPEC.md](ERP-STANDARD-INTEGRATION-SPEC.md)  
> 状态：设计稿；ERP 侧按本文实现 product dataset。

## 1. 范围

```text
商品主数据：SPU / SKU / 价格 / 库存 / 上下架
商品分类：平台类目 + 门店标签树
商品图片 / 编码 / 规格
商品快照与增量
```

不包含：

```text
商品创建/删除写平台
平台审核
ERP BOM / 成本 / 采购
```

## 2. 现有数据

```text
来源：美团商品页采集 + product.db
门店：6 家美团店
SPU：3,631
SKU：3,745
```

字段来源：

```text
product_spu:
  store_id / spu_id / name / category / picture / updated_at / spu_code / raw_json
product_sku:
  store_id / sku_id / spu_id / spec / code / price / stock / sell_status
  updated_at / source_food_code / raw_json
store_tag:
  store_id / tag_id / parent_id / name / level / node_path / product_count
product_tag_link:
  store_id / spu_id / sku_id / tag_id
```

## 3. canonical 记录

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
  "syncMode": "delta",
  "snapshotAt": "2026-11-08T23:00:00+08:00",
  "records": [
    {
      "spuId": "28700501931",
      "spuCode": "mtcode_2119775578312437848",
      "name": "风光如故-3朵向日葵蓝绣球香槟玫瑰鲜花花束",
      "category": "礼品鲜花",
      "picture": "https://...",
      "status": "active",
      "rawStatus": "0",
      "updatedAt": "2026-11-08T22:00:00+08:00",
      "tags": [
        {"tagId": "1775630375", "name": "送爱人【心动】", "path": "送爱人【心动】", "type": "场景"}
      ],
      "skus": [
        {
          "skuId": "54875800988",
          "skuCode": "3005433073215",
          "upc": "3005433073215",
          "spec": "",
          "price": "420.00",
          "stock": "9998",
          "sellStatus": "on_sale",
          "rawSellStatus": "0",
          "sourceFoodCode": "MH4Z133",
          "updatedAt": "2026-11-08T22:00:00+08:00",
          "raw": {}
        }
      ],
      "raw": {}
    }
  ]
}
```

## 4. 字段规则

| canonical | 类型 | 必填 | 规则 |
|---|---|---|---|
| spuId | string | 是 | 平台 SPU ID，不转数字 |
| spuCode | string | 否 | 平台商家编码 |
| name | string | 是 | trim，保留原文 |
| category | string | 否 | 平台类目 |
| picture | string | 否 | 主图 URL |
| status | enum | 是 | `active` / `inactive` / `unknown` |
| updatedAt | ISO | 否 | 平台更新时间 |
| tags[] | array | 否 | 门店标签树 |
| skus[] | array | 是 | 至少 1 个 |
| skuId | string | 是 | 平台 SKU ID |
| skuCode | string | 条件 | 无 code 时用 upc 或 sourceFoodCode |
| price | decimal string | 是 | >=0，2 位小数 |
| stock | integer string | 是 | >=0 |
| sellStatus | enum | 是 | `on_sale` / `off_shelf` / `sold_out` / `unknown` |
| sourceFoodCode | string | 否 | 平台货号 |

状态映射：

```text
sell_status=0 / sellStatus=0 → on_sale
sell_status=1 / ...          → off_shelf
库存 0 且平台允许          → sold_out（保留 raw）
无法判断                    → unknown
```

## 5. 主键与模式

```text
productKey = channel:storeId:spuId
skuKey     = channel:storeId:spuId:skuId
```

模式：

```text
upsert    新增/更新；不物理删除
disable   显式停用；保留历史
snapshot  全量快照；未出现记录标记 missing，不自动删除
```

`syncMode`：

```text
delta     只传变更记录
snapshot  传全量；配合 syncMode=snapshot
```

硬约束：

```text
不允许只传 spuId 不传 skus
不允许 price/stock 用浮点数
不允许把门店名称当 storeId
snapshot 不自动删除 ERP 商品；只标记 missing
```

## 6. 商品/分类/标签关系

```text
SPU -> category（平台类目）
SPU -> tags[]（门店标签树，多对多）
SKU -> SPU（多对一）
```

标签字段：

```json
{
  "tagId": "1775630375",
  "name": "送爱人【心动】",
  "path": "送爱人【心动】",
  "type": "场景"
}
```

要求：

```text
标签 ID 用字符串
保留 path，不只 name
平台标签和门店标签不要混为一个字段
```

## 7. API

统一入口：

```text
GET  /api/erp/ingest/schema?dataset=product
GET  /api/erp/ingest/stores?channel=meituan
POST /api/erp/ingest/preview
POST /api/erp/ingest/import
GET  /api/erp/ingest/batches/{batchId}/readback
```

兼容入口（可选）：

```text
POST /api/erp/product-ingest/preview
POST /api/erp/product-ingest/import
```

preview 响应：

```json
{
  "dataset": "product",
  "accepted": 1,
  "wouldInsert": 1,
  "wouldUpdate": 0,
  "unchanged": 0,
  "rejected": [],
  "records": [
    {"spuId": "28700501931", "status": "WOULD_INSERT", "skus": 1}
  ]
}
```

import 响应：

```json
{
  "batchId": "IMP-product-20261110-0001",
  "insertedSpus": 1,
  "updatedSpus": 0,
  "insertedSkus": 1,
  "updatedSkus": 0,
  "missingMarked": 0,
  "rejected": []
}
```

readback：

```json
{
  "batchId": "IMP-product-20261110-0001",
  "records": [
    {
      "spuId": "28700501931",
      "found": true,
      "skus": [
        {"skuId": "54875800988", "price": "420.00", "stock": "9998", "sellStatus": "on_sale"}
      ]
    }
  ],
  "missing": []
}
```

## 8. 校验

```text
spuId 非空
name 非空
skus 1..200
skuId 非空
price >= 0
stock >= 0
sellStatus 合法
storeId 必须已绑定
spuId 在 store 内唯一
skuId 在 spu 内唯一
```

错误：

```text
1001 缺字段
1105 门店未绑定
1402 SKU 冲突
1701 productKey 冲突
1903 价格/库存非法
```

## 9. 验收

```text
单 SPU 单 SKU
单 SPU 多 SKU
价格变更
库存变更
下架（disable）
snapshot missing 标记不删除
标签多对多
门店未绑定
重复 spuId
重复 skuId
读回价格/库存/状态
批次撤销
```

## 10. 附件

- [canonical-products.sample.json](../../exports/erp-standard/canonical-products.sample.json)
- [product-field-map.csv](../../exports/erp-standard/product-field-map.csv)
- [OpenAPI 草案](../../exports/erp-standard/openapi-data-ingest-v2.yaml)
