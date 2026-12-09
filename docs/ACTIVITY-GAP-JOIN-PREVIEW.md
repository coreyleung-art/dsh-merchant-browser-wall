# 活动加入预览 P2

> 只预览，不写平台。

## 接口

```text
POST /merchant-wall/api/product/activity-gap/join-preview
```

入参：

```json
{
  "storeId": "mw-20",
  "activityId": "200030504103199",
  "skuIds": [51994124326, 51994124323]
}
```

输出：

```text
dryRun: true
platformWrite: false
activity: 目标活动
items: 每个 SKU 的原价 / 预估活动价 / 折扣 / 库存
blockers: 冲突与阻断
warnings: 平台限制提示
```

## 校验

```text
活动必须存在且进行中
SKU 必须存在
SKU 必须在售
SKU 价格必须有效
不能已在目标活动中
不能已有其他进行中活动
```

## 验收

```text
门店：mw-20
目标活动：200030504103199
折扣：2.98 折
```

结果：

```text
粉梦喜悦 298 → 88.80
紫霞浪漫 288 → 85.80
阻断项：0
```

## 边界

```text
只按活动折扣率估算
不代表平台允许该 SKU 加入该活动
没有调用平台加入/修改活动接口
没有写任何平台数据
```

## UI

活动缺口页支持：

```text
勾选缺口 SKU
选择目标进行中活动
加入预览
查看预估价格 / 阻断项
```

## 下一步

```text
P3：真实加入活动
必须补：
  - 平台加入接口契约
  - 单 SKU 写前预览
  - 人工确认
  - 读回
  - 失败回滚/补偿
  - 审计
```
