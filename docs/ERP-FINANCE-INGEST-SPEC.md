# 财务 / 结算 → ERP 标准化接入说明（Finance）

> 版本：v2.0-draft  
> 日期：2026-11-10  
> 总契约：[ERP-STANDARD-INTEGRATION-SPEC.md](ERP-STANDARD-INTEGRATION-SPEC.md)  
> 状态：设计稿；ERP 侧按本文实现 finance dataset。

## 0. 一句话

财务不能塞进订单表，也不能只给一个“总金额”。必须拆成：

```text
结算账单 settlement_bill
每日入账 settlement_daily
账户流水 account_flow
账户余额 account_balance
平台导出任务 platform_export_task
财务统计 finance_stat（可选）
```

## 1. 现有数据

数据范围：2026-01-01 ～ 2026-11-09，6 家美团店。

```text
待结算：10,464.49
已结算：654,901.71
账户流水：2,043 条
账户流入：1,503,347.01
账户流出：-1,503,347.01
平台导出记录：38 条
```

单店样本（佛山禅城）：

```text
待结算账单：1
已结算账单：98
每日入账行：100
账户流水：265
最近未完成：10
平台导出记录：14
```

来源：

```text
GET /finance/pc/api/mall/v1/poiSettleBill/settleBillList
GET /finance/pc/api/mall/v1/accountFlow/poiMainAccountFlows
GET /finance/pc/api/mall/v1/poiSettleBill/todayBillCharge
GET /finance/pc/api/mall/v1/poiSettleBill/recentUnfinishBillCharge
GET /finance/pc/api/mall/v2/billDownload/getBillDownloadList
GET /finance/pc/api/mall/v1/statistics/poiMonthsBillOverview
GET /finance/pc/api/mall/v1/statistics/poiDailyCommissionList
GET /finance/pc/api/mall/v1/statistics/poiMonthsIncomeOverview
```

发票：

```text
/v1/invoice 当前 404/空
不能把“发票接口无数据”当成“没有税务数据”
税务由平台“涉税信息”导出文件覆盖
```

## 1.1 已知边界

```text
statsDailyIncome 接口返回空行 → 不伪造 0
invoices 当前无记录 → 不推断无税
账户流水单次最多 30 天 → DSH 已分段
金额原始为分 → canonical 同时给 cents/yuan
平台异步导出任务生成需要时间 → 不自动等待/不把空 URL 当失败
```

## 2. canonical envelope

```json
{
  "schemaVersion": "erp.data.v2",
  "dataset": "finance",
  "source": "meituan_export",
  "channel": "meituan",
  "storeId": "store-fs",
  "platformStoreId": "33511480",
  "bizDate": "2026-11-09",
  "mode": "upsert",
  "dryRun": true,
  "requestId": "req-fin-20261110-0001",
  "records": []
}
```

每条记录必须有：

```text
financeType
key
storeId
currency=CNY
source
raw
```

`financeType`：

```text
settlement_bill
settlement_daily
account_flow
account_balance
platform_export_task
finance_stat
```

## 3. 结算账单 settlement_bill

```json
{
  "financeType": "settlement_bill",
  "key": "meituan:store-fs:2026-11-07:2026-11-07",
  "billStartDate": "2026-11-07",
  "billEndDate": "2026-11-07",
  "settleState": "pending",
  "rawSettleState": "0",
  "settleDate": "2026-11-10",
  "totalAmountCents": "324117",
  "totalAmountYuan": "3241.17",
  "withdrawStatus": "0",
  "withdrawStatusDesc": "",
  "accountSuccessTime": "",
  "tag": "",
  "currency": "CNY",
  "raw": {}
}
```

规则：

```text
settleState=0 → pending
settleState=1 → settled
账单不可删除
同 key 可更新状态/金额
```

## 4. 每日入账 settlement_daily

```json
{
  "financeType": "settlement_daily",
  "key": "meituan:store-fs:2026-11-08",
  "billStartDate": "2026-11-07",
  "billEndDate": "2026-11-07",
  "dailyBillDate": "2026-11-08",
  "settleState": "pending",
  "dailyAmountCents": "143726",
  "dailyAmountYuan": "1437.26",
  "settleDate": "2026-11-11",
  "today": "false",
  "withdrawStatus": "0",
  "withdrawStatusDesc": "",
  "currency": "CNY",
  "raw": {}
}
```

注意：

```text
账单日期和入账日期可能不同
主键用 dailyBillDate，不用账单起止日
```

## 5. 账户流水 account_flow

```json
{
  "financeType": "account_flow",
  "key": "meituan:store-fs:3196585634",
  "flowId": "3196585634",
  "flowType": "2",
  "flowTypeName": "余额提现",
  "settleBillId": "0",
  "amountCents": "-257837",
  "amountYuan": "-2578.37",
  "balanceCents": "0",
  "balanceYuan": "0.00",
  "direction": "out",
  "accountType": "10",
  "flowTime": "2026-07-28T13:39:58+08:00",
  "flowStatusName": "交易成功",
  "comment": "钱包",
  "currency": "CNY",
  "raw": {}
}
```

规则：

```text
flowAmountCent 正数 = 流入
flowAmountCent 负数 = 流出
direction 必须与符号一致
balance 是发生后的余额，不是累计
```

## 6. 账户余额 account_balance

```json
{
  "financeType": "account_balance",
  "key": "meituan:store-fs:2026-11-09T23:59:59+08:00",
  "snapshotAt": "2026-11-09T23:59:59+08:00",
  "walletBalanceCents": "0",
  "mainBalanceCents": "0",
  "adBalanceCents": "35216",
  "depositBalanceCents": "0",
  "simpleMainBalanceCents": "0",
  "totalBalanceCents": "35216",
  "currency": "CNY",
  "raw": {}
}
```

规则：

```text
余额是快照，不是流水累计
不得用余额倒推流水
```

## 7. 平台导出任务 platform_export_task

```json
{
  "financeType": "platform_export_task",
  "key": "meituan:store-fs:70902024",
  "taskNo": "70902024",
  "poiName": "初蘅（生日鲜花•禅城店）",
  "taskInfo": "20260801~20260831的结算账单",
  "taskTime": "2026-11-09T23:00:52+08:00",
  "taskStatus": "40",
  "taskUrl": "",
  "taskTemplate": "70",
  "bizTypeList": [71,72,73,74,75,138],
  "subTaskCompletedNum": "0",
  "subTaskTotal": "0",
  "raw": {}
}
```

规则：

```text
taskStatus 原样保留，不在 ERP 里猜“完成”
taskUrl 可能为空；不能把空 URL 当失败
```

## 8. 财务统计 finance_stat（可选）

```json
{
  "financeType": "finance_stat",
  "key": "meituan:store-fs:daily_commission:2026-06-14",
  "statType": "daily_commission",
  "statDate": "2026-06-14",
  "amountCents": "0",
  "metrics": {
    "agreementAmountCents": "0",
    "techAmountCents": "0"
  },
  "currency": "CNY",
  "raw": {}
}
```

统计类型：

```text
daily_income
daily_commission
monthly_income
bill_overview
```

要求：

```text
统计是派生数据，不覆盖账单/流水
统计缺失不等于 0
```

## 9. 主键

```text
settlement_bill:
  channel:storeId:billStartDate:billEndDate

settlement_daily:
  channel:storeId:dailyBillDate

account_flow:
  channel:storeId:flowId

account_balance:
  channel:storeId:snapshotAt

platform_export_task:
  channel:storeId:taskNo

finance_stat:
  channel:storeId:statType:statDate
```

## 10. 金额规范

```text
canonical 同时给 cents 和 yuan：
  amountCents: 整数字符串
  amountYuan: 2 位小数字符串

必须满足：
  amountCents / 100 = amountYuan
  差 1 分 → 1901 拒绝
```

禁止：

```text
float
四舍五入后再反算
把分当元
把元当分
正负号与 direction 不一致
```

## 11. API

统一入口：

```text
GET  /api/erp/ingest/schema?dataset=finance
POST /api/erp/ingest/preview
POST /api/erp/ingest/import
GET  /api/erp/ingest/batches/{batchId}/readback
```

兼容入口（可选）：

```text
POST /api/erp/finance-ingest/preview
POST /api/erp/finance-ingest/import
```

preview 响应：

```json
{
  "dataset": "finance",
  "accepted": 5,
  "byType": {
    "settlement_bill": 1,
    "settlement_daily": 1,
    "account_flow": 2,
    "account_balance": 1,
    "platform_export_task": 0,
    "finance_stat": 0
  },
  "rejected": [],
  "warnings": []
}
```

import 响应：

```json
{
  "batchId": "IMP-finance-20261110-0001",
  "inserted": 4,
  "updated": 1,
  "unchanged": 0,
  "rejected": 0,
  "byType": {}
}
```

## 12. 校验

```text
storeId 已绑定
financeType 合法
key 非空
金额 cents/yuan 一致
日期格式合法
billStart <= billEnd
flow direction 与金额符号一致
settleState 合法
platform taskStatus 原样保留
```

错误：

```text
1001 缺字段
1105 门店未绑定
1901 金额单位不一致
1902 账单/流水主键冲突
1903 日期非法
```

## 13. 对账关系

```text
订单/销售：业务口径
结算账单：平台结算口径
账户流水：资金口径
余额：时点快照
```

禁止：

```text
用订单金额直接替代结算金额
用账户流入直接替代销售额
用余额倒推流水
把 pending 账单计入已结算
```

## 14. 验收

```text
账单 pending
账单 settled
账单更新状态
日入账
账户流入
账户流出
余额快照
平台导出任务
重复账单 key
分/元差 1 分
门店未绑定
读回金额/状态
批次撤销
```

## 15. 附件

- [canonical-finance.sample.json](../../exports/erp-standard/canonical-finance.sample.json)
- [finance-field-map.csv](../../exports/erp-standard/finance-field-map.csv)
- [OpenAPI 草案](../../exports/erp-standard/openapi-data-ingest-v2.yaml)
