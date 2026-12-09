# P3 活动加入：审查与沉淀

> 2026-11-09  
> 状态：**测试门店验收通过，非测试门店未开放**

## 一、结论

```text
单 SKU 预览：通过
人工确认：通过
真实创建：mw-11 / mw-21 通过
写后读回：通过
失败回滚：通过
审计：通过
非测试门店：仍阻断
```

当前契约模式：

```text
create-activity
创建新折扣活动并带 1 个 SKU
不是追加到已有活动
```

## 二、真实契约

```text
POST /sg/business/activity/uploadActivityOnline
```

请求关键字段：

```text
acctId
wmPoiId
actType = 17
singlePoiId
actInfoStr
itemListStr
```

约束：

```text
actName <= 25 字符
startTime / stopTime 用毫秒
startTime 必须是 UTC 零点
chargeType = 1
actRatio = 折扣数
```

## 三、门店绑定

```text
mw-11 acctId 246475746
mw-21 acctId 272513364
```

契约：

```json
{
  "acctIds": { "mw-11": 246475746, "mw-21": 272513364 },
  "allowedStoreIds": ["mw-11", "mw-21"]
}
```

非测试门店预览会出现：

```text
STORE_NOT_ALLOWED
```

## 四、真实验收证据

### mw-11

```text
parent：500000007065331
item：200075382822854
SKU：46427683672
原价：15.00
读回：14.82
状态：进行中
回滚：successCount=1 failCount=0
回滚读回：0
```

### mw-21

```text
parent：500000006788263
item：200075392689333
SKU：45320088376
原价：0.38
读回：0.34
状态：进行中
回滚：successCount=1 failCount=0
verifiedGone：true
```

## 四、灰度记录

mw-18 客村（旧越秀）：

```text
acctId：265559422
SKU 1：48838448923 手提袋 2.98 → 1.25
SKU 2：48838448921 皇冠 3.88 → 1.63
parent：500000006644609 / 500000006698745
item：200075390205652 / 200075378679856
状态：已撤销
读回：两个 SKU 进行中活动数 0
活动总数：恢复 501
```

mw-18 已从 allowedStoreIds / grayStoreIds 移除。

详细：

- [mw-18 灰度记录](P3-GRAY-MW18.md)

## 五、审查发现并修复

### 1. 非测试门店预览没有提示

修复：

```text
preview 增加 STORE_NOT_ALLOWED
```

### 2. 旧审批绕过阻断项

风险：

```text
预览时有 ALREADY_IN_ACTIVITY
后来直接 apply 仍可能创建
```

修复：

```text
apply 再检查 approval.blockers
有阻断项直接 blocked
```

### 3. 读回失败无清理尝试

修复：

```text
创建成功但读回失败
→ 尝试 batch/offline 清理 parent
→ 记录 cleanup
→ 状态 verification_failed / verification_failed_cleaned
```

### 4. 账号 ID 不能跨店复用

修复：

```text
contract.acctIds[storeId]
allowedStoreIds
```

### 5. 测试残留

```text
mw-11 / mw-21 测试 SKU 残留：0
所有门店 stopped
```

## 六、代码入口

工具：

```text
merchant_wall_discount_join_preview
merchant_wall_discount_join_apply
merchant_wall_discount_join_readback
merchant_wall_discount_join_rollback
```

接口：

```text
GET  /discount/join/contract
POST /discount/join/preview
POST /discount/join/apply
POST /discount/join/readback
POST /discount/join/rollback
```

## 七、审计

`action-ledger.db`：

```text
discount.join.preview
discount.join.write
discount.join.rollback
```

已记录：

```text
approved
verification_failed
verification_failed_cleaned
rolled_back
blocked
```

## 八、已知边界

```text
1. 当前是创建新活动，不是追加到已有活动
2. 追加接口仍未捕获
3. 读回存在平台异步延迟
4. 失败清理使用 parent id，平台可能返回“商品活动不存在”
5. 非测试门店没有 acctId 绑定
6. 活动开始时间必须 UTC 零点
```

## 九、非测试门店前置门

```text
1. 补充门店 acctId
2. 先预览，不允许直接 apply
3. 单店单 SKU
4. 人工确认
5. kill switch 可随时启用
6. 写后读回
7. 失败立即 batch/offline
8. 审计留痕
```

## 十、文档索引

- [平台加入活动接口契约](ACTIVITY-JOIN-CONTRACT.md)
- [P3 两测试门店验收](P3-TEST-TWO-STORES.md)
- [活动缺口扫描](ACTIVITY-GAP-SCAN.md)
- [活动加入预览](ACTIVITY-GAP-JOIN-PREVIEW.md)
