# mw-18 灰度记录（已结束）

> 2026-11-09  
> 门店：mw-18 美团-广州客村店（旧越秀）  
> **最终状态：已撤销**

## 最终结论

```text
两个灰度活动均已下线
两个 SKU 进行中活动数：0
店铺活动总数：501（恢复灰度前）
mw-18 已从 allowedStoreIds / grayStoreIds 移除
浏览器：stopped
```

## 撤销记录

| SKU | 商品 | item 活动 | 下线结果 |
|---|---|---|---|
| 48838448923 | 梯形手提袋 | 200075390205652 | successCount=1 |
| 48838448921 | 珍珠皇冠 | 200075378679856 | successCount=1 |

读回：

```text
48838448923 进行中活动数：0
48838448921 进行中活动数：0
```

## 灰度期间数据（历史）

```text
acctId：265559422
SKU 1：2.98 → 1.25，4.2 折
SKU 2：3.88 → 1.63，4.2 折
parent：500000006644609 / 500000006698745
```

## 当时为什么选这两个

```text
低客单
配件类
非主花束
每个活动只带 1 个 SKU
影响面小
```

## 回滚命令（已完成，留档）

```text
merchant_wall_discount_join_rollback
{
  "storeId": "mw-18",
  "activityId": "200075390205652",
  "skuId": 48838448923,
  "confirm": true
}
```

```text
merchant_wall_discount_join_rollback
{
  "storeId": "mw-18",
  "activityId": "200075378679856",
  "skuId": 48838448921,
  "confirm": true
}
```

## 当前边界

```text
allowedStoreIds：mw-11 / mw-21
grayStoreIds：[]
mw-18：非白名单，写入阻断
```

## 教训

```text
1. 灰度必须单 SKU、低客单、配件优先
2. 每加一个 SKU 都读回
3. 灰度结束要同步收回契约白名单
4. 文档必须标记“已撤销”，避免误以为仍在线
```
