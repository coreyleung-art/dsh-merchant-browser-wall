# 活动缺口扫描

> 2026-11-09

## 定义

```text
在售 SKU
当前没有被进行中活动覆盖
= 活动缺口
```

分类/标签只是筛选器，默认扫描全店。

## 接口

```text
POST /merchant-wall/api/product/activity-gap/scan
```

入参：

```json
{
  "stores": ["mw-20"],
  "tagId": 1775522877,
  "priceMin": 200,
  "priceMax": 0,
  "includeZeroStock": false,
  "includeOffShelf": false,
  "startStores": false
}
```

输出：

```text
totals: products / onSale / covered / gaps / coverageRate / activityRows
stores[]: 每店状态、数量、错误
rows[]: 缺口 SKU 明细
```

字段：

```text
storeId / storeName / platformStoreId
spuId / skuId / code
name / spec / category
tagId / tagName
price / stock / sellStatus
gapType
activeActivities
```

## 判定

```text
在售：sellStatus=0
默认排除：下架、零库存、价格<=0
活动：status=进行中 且 startAt<=now<=endAt
覆盖：SKU 命中或 SPU 命中
活动拉取：分页全量，按 itemActId+skuId 去重
```

## 重试

刚启动门店时活动接口可能尚未就绪。

扫描会：

```text
status!=ok 或 rows=0
→ 每 1.5s 重试，最多 4 次
```

避免把“页面还没加载”误报成“没活动”。

## UI

顶部新增模式：

```text
活动缺口
```

支持：

```text
选门店
选标签
最低价/最高价
包含零库存
搜索商品/SKU
扫描
覆盖率卡片
缺口表
导出 CSV
```

## 历史分类 P1

默认 `includeHistory=true`：

```text
进行中活动：498 条
全部活动：507 条
```

缺口类型：

```text
never_activity  从未参加
expired         只有已结束活动
scheduled       只有未开始活动
inactive        有活动但当前不在生效窗口
```

UI 可关闭“历史活动”以加快扫描。

## 验收

佛山：

```text
门店：mw-20
标签：店长推荐【热卖】
价格：>=200
活动总数：498
历史总数：507
在售：4
有活动：2
缺口：2
覆盖率：50%
```

缺口：

```text
粉梦喜悦 298  → never_activity
紫霞浪漫 288  → never_activity
```

覆盖：

```text
粉色物语 345
一见倾心 299
```

## 边界

```text
只读，不创建/修改活动
不自动加入活动
不证明历史是否“曾经有、后来掉”
历史结论需要拉平台已结束活动
```

## 下一步

```text
P0：已实现只读扫描 + 缺口表 + CSV
P1：已实现从未/已过期/未开始分类
P2：一键加入活动预览（仍然不直接写）
```
