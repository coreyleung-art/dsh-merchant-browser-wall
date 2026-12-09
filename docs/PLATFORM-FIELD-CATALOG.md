# 平台字段吸收与本地数据模型

## 1. 原则

```text
先 1:1 吸收平台字段
再做类型化投影
最后做功能接线
```

不再：

```text
做一个功能 → 去平台找一次字段 → 再建一次表
```

## 2. 三层结构

### 原始层

```text
platform_capture_run
platform_entity
platform_field
```

原始层保存平台响应，不走丢字段。

### 类型化投影层

```text
product_spu / product_sku
discount_activity / discount_activity_version / discount_activity_sku
```

只投影业务必须查询和约束的字段。

### 功能层

```text
跨店商品表
SKU 批处理
折扣耦合
迁移
```

功能只读投影层或原始层，不再重新猜字段。

## 3. 已建表

```sql
platform_capture_run (
  id, platform, store_id, source, endpoint,
  captured_at, item_count, raw_bytes
)

platform_entity (
  id, run_id, platform, store_id, entity_type,
  platform_id, parent_id, raw_json,
  captured_at, source, hash, updated_at
)

platform_field (
  platform, entity_type, path, value_type,
  sample, occurrences, first_seen, last_seen
)
```

唯一键：

```text
platform + store_id + entity_type + platform_id
```

同一实体重复捕获只更新原始层，不重复建实体。

## 4. 折扣活动 SKU 原始字段（实测 38 个）

从：

```text
/sg/business/item/activity/query/pageList
```

捕获：

```text
acctName
actId
actPrice
actStatus
agentCharge
applyCustomerList
autoDelayDays
controlTypeList
createTime
creator
dayLimit
discount
endTime
itemActId
itemName
marketplaceId
mtCharge
operator
orderLimit
originalPrice
period
picLargeUrl
poiCharge
poiId
poiName
settingType
skuCode
skuId
sortIndex
sortNumber
source
spec
spuId
startTime
upc
updateTime
weeks
```

实测：

```text
runs=1
entities=39
fields=38
```

覆盖 39 条 SKU-活动记录。

## 5. 类别与字段

当前原始实体类型：

```text
discount_activity_sku
product_detail（接入中）
```

后续需要：

```text
product_list_item
product_detail
discount_activity
discount_activity_detail
promotion_budget
order
traffic
review
```

## 6. 折扣投影

原始层字段 → 投影：

| 原始字段 | 本地 |
|---|---|
| actId/itemActId | discount_activity.platform_activity_id |
| itemName | product name |
| skuId | discount_activity_sku.sku_id |
| spuId | discount_activity_sku.spu_id |
| originalPrice | before_price |
| actPrice | applied_price / expected_price |
| discount | discount label |
| startTime/endTime | effective_from/to |
| actStatus | activity status |
| poiId | platform store |
| dayLimit/orderLimit | 活动限制 |
| applyCustomerList | 受众 |
| weeks/period | 可售时段 |
| mtCharge/poiCharge/agentCharge | 补贴分摊 |
| upc/skuCode/spec | SKU 信息 |
| creator/operator | 操作人 |

未投影字段必须保留在 raw_json，不能丢。

## 7. 查询 API

```text
GET /platform/summary
GET /platform/fields?entityType=&storeId=
GET /platform/entities?entityType=&storeId=&limit=
GET /platform/entities/:id
```

工具：

```text
merchant_wall_platform_fields
```

## 8. 功能接线规则

新功能开发前：

```text
1. 查 platform_field 是否已有字段
2. 没有就补捕获，不直接写死选择器
3. 原始层落库
4. 再写投影
5. 再做 UI
```

禁止：

```text
功能里临时 fetch 平台字段
UI 里直接解析平台原始 JSON
每做一次功能重新猜字段名
```

## 9. 当前缺口

```text
商品列表原始字段未捕获
商品详情只捕获 uniProductVo
活动详情未捕获
活动名称字段平台列表未返回
推广预算原始字段未纳入
订单/流量/评价未纳入
```

## 12. 已落地（2026-11-07）

商品列表捕获：

```text
source=product.searchListPageNew
entityType=product_list_item
entities=485
product_fields=19
```

折扣活动捕获：

```text
entityType=discount_activity_sku
entityType=discount_activity
entities=39 + 39
discount_fields=38
```

平台原始层汇总：

```text
runs=4
entities=563
fields=95
```

字段字典：

```text
GET /platform/dictionary?entityType=product_list_item
GET /platform/projections?entityType=product_list_item
GET /platform/projections/sql?entityType=product_list_item
```

商品列表投影：

```text
fields=19
mapped=14
unmapped=5
tables=product_spu, product_sku
```

生成 SQL 示例：

```sql
CREATE TABLE IF NOT EXISTS product_spu (
  category TEXT,
  spu_id REAL,
  name TEXT,
  picture TEXT,
  raw_json TEXT NOT NULL DEFAULT '{}'
);
```

只生成 DDL 提案，不自动执行。

## 14. 活动详情发现结果

直接打开：

```text
/marketing/shangou/activity/pc/merchant/myActivity
```

进入「折扣活动 → 活动管理」后，页面使用：

```text
POST /sg/business/item/activity/query/pageList
{
  "actType": 17,
  "page": { "pageNo": 1, "pageSize": 10 },
  "queryReq": { "source": [-1], "actStatus": 101 },
  "alonePoi": true,
  "loginPoiId": "28964828"
}
```

活动列表卡片包含：

```text
活动ID
商品名称
SKU ID
UPC
SKU 码
现价 / 原价 / 折扣
商家承担 / 美团承担 / 合作商承担
时间
每天 / 全部用户
状态
操作记录
```

因此当前活动详情来源就是该 pageList 项，不需要另造字段。

## 15. 当前投影覆盖

```text
商品列表 fields=19 / mapped=14
折扣 SKU fields=38 / mapped=7
```

未映射字段仍在：

```text
platform_entity.raw_json
```

不得丢弃。


```text
活动详情接口未单独捕获
活动名称字段仍缺失
商品列表 5 个字段未映射
SKU 多规格投影仍简化
功能层还读旧的 discountStore，不是纯投影视图
```
