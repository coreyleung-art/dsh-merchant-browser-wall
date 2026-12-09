# P3 最终交接

> 2026-11-09  
> 状态：活动缺口 → 加入活动 → 读回 → 回滚 已闭环；测试门店验收；mw-18 灰度已撤销

## 一、最终状态

```text
P0 活动缺口扫描：已上线
P1 历史分类：已上线
P2 加入预览：已上线
P3 真实创建/读回/回滚：测试门店通过
mw-18 灰度：已撤销
非白名单门店：阻断
所有门店：stopped
```

## 二、契约

```text
status：verified
mode：create-activity
endpoint：/sg/business/activity/uploadActivityOnline
rollback：/sg/business/item/activity/batch/offline
```

当前写入白名单：

```text
mw-11
mw-21
```

已收回：

```text
mw-18 从 allowedStoreIds / grayStoreIds 移除
```

## 三、真实证据

| 场景 | 门店 | 父活动 | item | 读回 | 回滚 |
|---|---|---|---|---|---|
| 测试 | mw-11 | 500000007065331 | 200075382822854 | 14.82 | success |
| 测试 | mw-21 | 500000006788263 | 200075392689333 | 0.34 | success |
| 灰度 | mw-18 | 500000006644609 | 200075390205652 | 1.25 | success |
| 灰度 | mw-18 | 500000006698745 | 200075378679856 | 1.63 | success |

灰度撤销后：

```text
两个 SKU 进行中活动数 0
店铺活动总数恢复 501
```

## 四、安全门

```text
单 SKU 预览
approval 10 分钟过期
confirm=true
kill switch
测试/灰度门店白名单
契约 verified
预览 blockers 再校验
创建后读回
失败清理
batch/offline 回滚
action-ledger 审计
```

## 五、审查修复

```text
1. 非测试门店预览增加 STORE_NOT_ALLOWED
2. apply 再校验 approval.blockers
3. 读回失败尝试清理 parent
4. acctId 按门店隔离
5. 灰度结束收回契约白名单
```

## 六、已知边界

```text
1. 当前是创建新活动，不是追加已有活动
2. 追加接口仍未捕获
3. 读回存在平台异步延迟
4. 失败清理使用 parent id，可能返回“商品活动不存在”
5. 非测试门店未绑定 acctId
6. 活动开始时间必须 UTC 零点
```

## 七、文档索引

- [活动缺口扫描](ACTIVITY-GAP-SCAN.md)
- [平台加入活动接口契约](ACTIVITY-JOIN-CONTRACT.md)
- [P3 两测试门店验收](P3-TEST-TWO-STORES.md)
- [P3 活动加入审查与沉淀](P3-ACTIVITY-JOIN.md)
- [mw-18 灰度记录（已撤销）](P3-GRAY-MW18.md)

## 八、下一步

```text
暂不扩量
先处理已知边界：
  1. 捕获追加已有活动接口
  2. 观察 P3 创建活动的订单/退款
  3. 非测试门店灰度前补 acctId 和审批流程
```
