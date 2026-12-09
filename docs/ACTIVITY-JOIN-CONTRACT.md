# 平台加入活动接口契约

> 状态：**verified（mw-11 / mw-21）**  
> 模式：创建新折扣活动并带 1 个 SKU  
> 不是“追加到已有活动”

## 已验证端点

```text
POST /sg/business/activity/uploadActivityOnline
```

用途：

```text
创建折扣活动
活动 actType=17
活动内带 skuVoList
```

## 请求体

```json
{
  "acctId": 246475746,
  "wmPoiId": "28964828",
  "actType": 17,
  "singlePoiId": 28964828,
  "actInfoStr": "{\"actName\":\"P3-...\",\"startTime\":1794182400000,\"stopTime\":1794355200000,\"weeks\":\"1,2,3,4,5,6,7\",\"time\":\"00:00-23:59\",\"applyCustomer\":0,\"autoDelayDays\":0}",
  "itemListStr": "[{\"orderLimit\":-1,\"dayLimit\":-1,\"chargeType\":1,\"actRatio\":9.88,\"skuVoList\":[{\"poiId\":28964828,\"skuId\":46427683672}]}]"
}
```

## 关键约束

```text
actName <= 25 字符
startTime / stopTime 用毫秒
startTime 必须是 UTC 零点
actType = 17
chargeType = 1（按折扣率）
actRatio = 折扣数，例如 9.88
```

实测失败过：

```text
开始时间必须是零点
活动名称超长
```

## 返回

```json
{
  "code": 0,
  "message": "成功",
  "data": 500000007065331
}
```

`data` 是**父活动 ID**，不是 itemActId。

读回后得到：

```text
父活动：500000007065331
item 活动：200075382822854
SKU：46427683672
活动价：14.82
状态：进行中
```

## 回滚

```text
POST /sg/business/item/activity/batch/offline
{
  "actType": 17,
  "itemActList": [{
    "id": 200075382822854,
    "poiId": 28964828,
    "skuId": 46427683672
  }]
}
```

返回：

```json
{"code":0,"data":{"successCount":1,"failCount":0}}
```

读回：

```text
rowCount 38
hit 0
```

## 已实现闭环

```text
单 SKU 预览
→ 生成 activity-join 审批
→ confirm=true
→ kill switch
→ 测试门店
→ 契约 verified
→ uploadActivityOnline
→ 轮询读回
→ 成功 approved
→ batch/offline 回滚
→ 读回消失
→ action-ledger 审计
```

## 门店绑定

```text
mw-11 acctId 246475746
mw-21 acctId 272513364
mw-18 acctId 265559422（仅历史，已移出白名单）
```

代码：

```json
{
  "acctIds": {
    "mw-11": 246475746,
    "mw-21": 272513364,
    "mw-18": 265559422
  },
  "allowedStoreIds": ["mw-11", "mw-21"]
}
```

只允许测试门店写入，避免拿错账号 ID 写错门店。

## 边界

```text
当前是“创建新活动”，不是“追加到已有活动”
同一 SKU 已有进行中活动时预览会阻断
真实写入只允许测试门店
审批 10 分钟过期
读回失败会标记 verification_failed
```

## 证据

```text
mw-11 create: 500000007586610 -> item 200075386995267 (14.25)
mw-11 create: 500000007065331 -> item 200075382822854 (14.82)
mw-21 create: 500000006788263 -> item 200075392689333 (0.34)
rollback mw-11: successCount=1 failCount=0
rollback mw-21: successCount=1 failCount=0
readback after rollback: 0
```
