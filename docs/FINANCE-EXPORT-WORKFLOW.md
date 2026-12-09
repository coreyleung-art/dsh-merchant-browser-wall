# 财务/结算导出工作流

> 只读能力。导出美团门店的结算账单、每日入账、账户余额与流水、今日/待结算数据。  
> 已用佛山禅城店 `mw-20` 实测。  
> 配套 Skill：[finance-export-ops](../../skills/finance-export-ops/SKILL.md)

## 一、调用方式

工具：

```text
merchant_wall_finance_export
merchant_wall_finance_create_export_task
```

参数：

```text
store：门店名/品牌/账号/平台门店 ID，例如“佛山”
from：YYYY-MM-DD，默认当年 1 月 1 日
to：YYYY-MM-DD，默认今天
```

示例：

```json
{ "store": "佛山", "from": "2026-01-01", "to": "2026-11-09" }
```

## 二、数据源

| 数据 | 接口 |
|---|---|
| 结算/待结算账单 | `/finance/pc/api/mall/v1/poiSettleBill/settleBillList` |
| 结算设置 | `/finance/pc/api/mall/v1/account/accountSettleSettingInfo` |
| 账户资产 | `/finance/pc/api/mall/v1/account/poiAccountBaseInfo` |
| 账户余额/近期流水 | `/finance/pc/api/mall/v1/account/simpleInfo` |
| 账户流水 | `/finance/pc/api/mall/v1/accountFlow/poiMainAccountFlows` |
| 今日结算 | `/finance/pc/api/mall/v1/poiSettleBill/todayBillCharge` |
| 最近未完成账单 | `/finance/pc/api/mall/v1/poiSettleBill/recentUnfinishBillCharge` |
| 报表类型 | `/finance/pc/api/mall/v2/billDownload/getBillType` |
| 平台导出记录 | `/finance/pc/api/mall/v2/billDownload/getBillDownloadList` |
| 创建平台导出任务 | `/finance/pc/api/mall/v2/billDownload/createBillExportTask` |
| 财务统计-账单概览 | `/finance/pc/api/mall/v1/statistics/poiMonthsBillOverview` |
| 财务统计-日收入 | `/finance/pc/api/mall/v1/statistics/poiDailyIncomeList` |
| 财务统计-日佣金 | `/finance/pc/api/mall/v1/statistics/poiDailyCommissionList` |
| 财务统计-月收入 | `/finance/pc/api/mall/v1/statistics/poiMonthsIncomeOverview` |
| 发票列表 | `/finance/pc/api/mall/v1/invoice` |
| 结算账户 | `/finance/pc/api/mall/v1/billDownload/getSettleSettingList` |
| 绑定门店 | `/finance/pc/api/mall/v1/billDownload/getPoiList` |
| 平台导出记录 | `/finance/pc/api/mall/v1/billDownload/getBillDownloadList` |

## 三、输出目录

```text
<dataDir>/finance-exports/<storeId>-<from>_<to>/
```

文件：

```text
summary.json          汇总 + 余额 + 接口错误
raw-finance.json      全部原始接口数据
settlement-bills.csv  待结算 + 已结算账单（分/元双列）
settlement-daily.csv  结算账单的每日入账（分/元双列）
account-flows.csv     账户流水（含流入/流出/净额）
recent-unfinished.csv 最近未完成账单
platform-export-records.csv 平台异步导出记录
finance-stats-daily-income.csv
finance-stats-daily-commission.csv
finance-stats-monthly-income.csv
finance-stats-bill-overview.csv
invoices.csv          发票数据（当前为空）
README.md             本次导出说明
```

## 四、口径

```text
金额：原始接口为“分”，CSV 同时给 Cent 与 Yuan
结算状态：settleState 0=待结算，1=已结算
账户流水：flowAmountCent 正数=流入，负数=流出
账户流水区间：原接口限制单次最多 30 天，工作流自动分段
```

## 五、已验证结果（佛山）

```text
待结算账单：1
已结算账单：98
每日入账行：100
账户流水：265
最近未完成账单：10

待结算金额：3,241.17
已结算金额：177,126.74
账户流入：235,886.34
账户流出：-235,886.34
账户净额：0.00
钱包余额：0.00
主营账户余额：0.00
广告账户余额：279.36
```

## 六、边界

```text
1. 平台异步任务已支持创建，但生成需要时间，当前不自动等待完成。
2. 平台导出文件需在下载专区生成后下载；已有 11 份已下载入包。
3. 发票列表接口当前返回 404/空数据；税务数据由平台“涉税信息”导出文件覆盖。
4. 财务统计日收入接口返回空行，账单概览/日佣金/月收入有数据。
5. 只读，不修改账户、提现、结算或账单。
```

## 七、后续增强

```text
1. 自动轮询平台导出任务并在完成后下载
2. 补齐发票列表/发票明细接口
3. 平台日收入接口修复或改用账单概览口径
4. 多店批量导出与统一压缩包
5. 自动按月份拆分平台异步导出任务
```

## 八、佛山实测产物

```text
门店：mw-20 美团-佛山禅城店
平台门店 ID：33511480
区间：2026-01-01 至 2026-11-09
```

工作区交付：

```text
exports/foshan-finance-2026-01-01_2026-11-09/
  foshan-finance-2026-01-01_2026-11-09.xlsx
  settlement-bills.csv
  settlement-daily.csv
  account-flows.csv
  recent-unfinished.csv
  platform-export-records.csv
  finance-stats-*.csv
  invoices.csv
  summary.json
  raw-finance.json
  README.md
  platform-exports/        已下载的平台 Excel
    manifest.json
exports/foshan-finance-2026-01-01_2026-11-09.zip
```

Excel 工作表：

```text
汇总 / 结算账单 / 每日入账 / 账户流水 / 最近未完成
平台导出记录 / 财务统计-日收入 / 财务统计-日佣金
财务统计-月收入 / 财务统计-账单概览 / 发票数据 / 报表类型
```

本次结果：

```text
待结算账单：1
已结算账单：98
每日入账：100
账户流水：265
最近未完成：10
平台导出记录：14
财务统计日收入：0（接口返回空行）
财务统计日佣金：148
财务统计月收入：6

待结算金额：3,241.17
已结算金额：177,126.74
账户流入：235,886.34
账户流出：-235,886.34
账户净额：0.00
钱包余额：0.00
主营账户余额：0.00
广告账户余额：279.36
```

平台异步任务：

```text
70901702  2026-10 结算账单  生成中
70901724  2026-09 结算账单  已创建
70902024  2026-08 结算账单  已创建
```

已下载的平台文件：

```text
11 份
1 份结算账单
10 份涉税信息
```

## 九、前端聚合界面

插件顶部新增 Tab：

```text
财务结算
```

交互：

```text
选择开始/结束日期
点击“拉取全部门店”
逐店显示：状态、待结算、已结算、账户流水、平台导出记录、错误
任务完成后按钮恢复可用
重新进入 Tab 会加载最近一次批量任务
```

页面使用的接口：

```text
POST /merchant-wall/api/finance/export-all
GET  /merchant-wall/api/finance/export-all/:id
GET  /merchant-wall/api/finance/export-all
```

范围：

```text
所有美团门店（当前 6 家）
饿了么门店 mw-22 不进入本任务
```

本次全量结果：

| 门店 | 状态 | 待结算 | 已结算 | 账户流水 | 平台记录 |
|---|---|---|---:|---:|---:|---:|
| 天河守白 mw-11 | 成功 | 0.00 | 0.00 | 216 | 4 |
| 初蘅天河 mw-17 | 成功 | 3,374.22 | 163,927.68 | 387 | 7 |
| 广州客村 mw-18 | 成功 | 952.57 | 101,674.63 | 604 | 8 |
| 广州江南西 mw-19 | 成功 | 2,896.53 | 212,172.66 | 358 | 1 |
| 佛山禅城 mw-20 | 成功 | 3,241.17 | 177,126.74 | 265 | 14 |
| 天河花千束 mw-21 | 成功 | 0.00 | 0.00 | 213 | 4 |

合计：

```text
门店：6
成功：6
待结算：10,464.49
已结算：654,901.71
账户流水：2,043 条
账户流入：1,503,347.01
账户流出：-1,503,347.01
平台导出记录：38
```

工作区总表：

```text
exports/all-stores-finance-2026-01-01_2026-11-09/
  all-stores-finance-2026-01-01_2026-11-09.xlsx
  stores.csv
  summary.json
exports/all-stores-finance-2026-01-01_2026-11-09.zip
```

## 十、沉淀

代码：

```text
wall-core.js
  financeExport
  financeExportAll
  runFinanceExportAll
  financeExportAllStatus
  financeExportAllList
  financeCreateExportTask

index.js
  merchant_wall_finance_export
  merchant_wall_finance_export_all
  merchant_wall_finance_export_jobs
  merchant_wall_finance_create_export_task

client.js
  FinanceView
  顶部「财务结算」Tab
```

持久化：

```text
<dataDir>/finance-jobs.json
  最近 50 个批量任务
  重启后自动加载
  running/queued 会标记 interrupted

<dataDir>/finance-exports/all-stores-<from>_<to>/
  summary.json
  stores.csv
```

复用入口：

```text
Agent：
  merchant_wall_finance_export_all({from,to})
  merchant_wall_finance_export_jobs({id?})

前端：
  财务结算 Tab → 选择日期 → 拉取全部门店

HTTP：
  POST /merchant-wall/api/finance/export-all
  GET  /merchant-wall/api/finance/export-all/:id
  GET  /merchant-wall/api/finance/export-all
```


