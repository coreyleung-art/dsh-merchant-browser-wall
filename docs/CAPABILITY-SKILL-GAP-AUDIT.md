# 能力归档与 Skill 化缺口审计

> 2026-11-09  
> 范围：`dsh-merchant-browser-wall` 的 Agent 工具、插件能力 Base、Skills  
> 口径：工具是执行入口；Base 是能力粒度；Skill 是可复用 SOP。

## 一、盘点结果

```text
Agent 工具：104
Base 能力：64（含本次新增）
本次新增 Skills：8
Base 能力中 Skill 记录：8
```

说明：

```text
104 个工具 × 不等于 104 个能力
dry-run / approve / job / restore 往往是同一能力的多个入口
Base 适合登记能力，不应把每个工具包装成一条能力
```

## 二、已经闭环的 8 组

| 能力组 | Base | Skill | 工具 |
|---|---|---|---|
| 商品复制与审查 | product.account_copy / .audit | account-copy-audit | 6 个 account_copy_* |
| 财务/结算 | finance.export / export_all / export_task / aggregate_ui | finance-export-ops | 4 个 finance_* |
| 活动加入/缺口 | activity.join / activity.gap | activity-join-ops | discount_join_* + activity_gap_* |
| 商品批量运营 | product.batch / plan / rule / migration | product-batch-ops | snapshot / batch / plan / rule / migration |
| 门店批处理 | store.batch / diagnose | store-batch-ops | batch_* / health_report |
| 平台治理 | governance.gate / health / telemetry | platform-governance-ops | gates / health / telemetry / selfcheck |
| 推广预算 | promotion.budget | promotion-budget-ops | promotion_budget / snapshot / adjust / job |
| ERP 桥 | erp.read / erp.binding | erp-bridge-ops | erp_read / tenants / bindings / sales_ingest |

这 8 组已经完成：

```text
能力登记
Skill 文件
SOP 文档
（其中商品复制/财务/活动已有实际业务验证）
```

## 三、Base 已归档、但还没有专门 Skill

这些是基础动作，适合作为底层能力，不建议每个都单独做 Skill：

```text
store.start / stop / reload / fill_login
product.list / detail / tags / tag.links
category.tree / platform.fields
product.price / stock / shelf / tag / category / title / detail / image / delete
category.create / createChild / rename / delete / pin / setLevel / sort
tag.save / delete / sort
discount.list / edit / create / offline
erp.sales_ingest.preview / apply / revoke
```

建议：

```text
保留在 Base
把“多个动作如何组合”写成 Skill，而不是为每个 CRUD 写 SOP
```

## 四、未归档、也没有 Skill 的能力组

### P0：商品批量运营（已补）

```text
merchant_wall_product_snapshot
merchant_wall_product_preview
merchant_wall_product_batch_dryrun
merchant_wall_product_batch_approve
merchant_wall_product_batch_job
merchant_wall_product_batch_restore
merchant_wall_product_plan_create
merchant_wall_product_plan_run
merchant_wall_product_rule_create
merchant_wall_product_rule_run
merchant_wall_product_migration_preview
merchant_wall_product_migration_draft
merchant_wall_product_migration_validate
merchant_wall_product_migration_batch
merchant_wall_product_delete_preview
merchant_wall_product_delete_apply
merchant_wall_product_alerts_scan
```

已补：

```text
Base：product.batch / product.plan / product.rule / product.migration
Skill：product-batch-ops
```

### P0：门店批处理与恢复（已补）

```text
merchant_wall_stores
merchant_wall_find_store
merchant_wall_focus_store
merchant_wall_store_session
merchant_wall_store_start
merchant_wall_batch_create
merchant_wall_batch_status
merchant_wall_batch_cancel
merchant_wall_batch_retry_failed
merchant_wall_batch_export
merchant_wall_batch_autoheal
merchant_wall_batch_diagnose
merchant_wall_batch_recover
merchant_wall_batch_prune
```

已补：

```text
Base：store.batch / store.diagnose
Skill：store-batch-ops
```

### P0：治理、健康与遥测（已补）

```text
merchant_wall_capability_status
merchant_wall_capability_gate
merchant_wall_capability_matrix
merchant_wall_control_gate
merchant_wall_kill_switch
merchant_wall_health_report
merchant_wall_daily_ops
merchant_wall_config
merchant_wall_error_codes
merchant_wall_base_coverage
merchant_wall_maintenance_cleanup
merchant_wall_selfcheck
merchant_wall_ui_regression
merchant_wall_telemetry_summary
merchant_wall_telemetry_heatmap
merchant_wall_model_telemetry
```

已补：

```text
Base：governance.gate / governance.health / governance.telemetry
Skill：platform-governance-ops
```

### P1：推广预算（已补）

```text
merchant_wall_promotion_budget
merchant_wall_promotion_snapshot
merchant_wall_promotion_budget_adjust
merchant_wall_promotion_budget_job
```

已补：

```text
Base：promotion.budget
Skill：promotion-budget-ops
```

### P1：ERP 桥与门店绑定（已补）

```text
merchant_wall_erp_read
merchant_wall_erp_tenants
merchant_wall_bindings
merchant_wall_binding_upsert
merchant_wall_daily_ops
```

已补：

```text
Base：erp.read / erp.binding
Skill：erp-bridge-ops
```

### P1：活动缺口（已补）

```text
merchant_wall_product_activity_gap
merchant_wall_product_activity_gap_join_preview
```

已补：

```text
Base：activity.gap
Skill：并入 activity-join-ops
```

### P2：采集与素材

```text
merchant_wall_product_capture_template
merchant_wall_capture_network
merchant_wall_platform_fields
```

建议：

```text
platform.fields 已有 Base
capture_network / capture_template 归入 platform-governance 或 product-batch-ops
```

## 五、优先级建议

```text
P0 已完成：
  product-batch-ops
  store-batch-ops
  platform-governance-ops

P1 已完成：
  promotion-budget-ops
  erp-bridge-ops
  activity-gap（并入 activity-join-ops）

剩余：
  仅为低层 CRUD / 一次性诊断工具，不单独写 Skill
```

## 六、判断规则

一个能力是否需要新 Skill：

```text
需要：跨多个工具、有固定顺序、有人工确认/回读/回滚、有明确验收
不需要：单点 CRUD、纯调试、纯配置、只读辅助
```

一个能力是否需要 Base 记录：

```text
需要：可被 Agent 调用、有风险等级、有实现/验证状态、会重复出现
不需要：一次性脚本、页面内辅助、临时探测
```

## 七、结论

```text
已闭环：8 组
  商品复制、财务结算、活动加入/缺口、商品批量、门店批处理、平台治理、推广预算、ERP 桥
已归档但无 Skill：低层 CRUD，保持现状即可
计划内缺口：已清空
```

P0/P1 共 8 份 Skill 已生成并安装；低层工具不单独写 SOP。

## 八、Smoke test（2026-11-09）

已跑只读/预览路径：

```text
product-batch-ops
  mw-11 快照 1019 SKU
  preview 500 SKU / changed 456 / blocked 0
  未写平台

store-batch-ops
  login 批次 batch-1794238157999-1
  1/1 done，已登录

platform-governance-ops
  killSwitch.active=false
  控制标准可用
  capability_gate 历史存在 write.job / tests 失败

promotion-budget-ops
  mw-17 余额 252.16 / 日预算 100 / 今日消费 100
  使用率 100%，预算耗尽
  未调整预算

erp-bridge-ops
  默认租户 read_only
  mw-20 → erpStoreId store-fs，绑定 active
```

结论：

```text
只读/预览路径：通过
写路径：未执行，不升级为 verified
验证记录新增 5 条，结果均为“部分”
```

新发现（修复前）：

```text
1. 商品批量 capability_gate 的 write.job 为 fail
2. 推广预算 capability_gate 的 api/tests 为 fail
3. base_coverage 仍 stale：Base 3105 vs 插件 3631，结构 144 vs 151，日数据落后 19 天
```

这三项不是 Skill 缺口，是能力内核/数据同步缺口，下一步应优先处理。

## 九、闸门修复记录（2026-11-09）

```text
商品批量：
  product_batch_approve 已改为 startProductBatchJob
  capability_gate jobOnly=true → pass
  gate-1794238470197-7sdy

真实回放：
  mw-11 SKU 54875800988
  420 → 419 写入 success/200
  job pbj-1794238865230-nafd verified 1/1
  restore 回 420，restoreStatus=restored
  product.batch 状态升级为 verified

推广预算：
  mw-17 preview add 1 → target 101，未写平台
  capability_gate api/tests/jobOnly → pass
  gate-1794238470211-xitw
```

Base 数据：

```text
已刷新 adapters/base-snapshot.json 到 2026-11-09
同步后：3631 商品 / 151 结构 / 最新日 20261109
按门店：mw-17 542、mw-18 544、mw-19 543、mw-20 520、mw-21 494、mw-11 988
```

全量采集（2026-11-09）：

```text
商品：6 家美团店，3631 SPU / 3745 SKU
订单：batch-1794239106003-1，11-06～11-09，6/6 done
订单仓：4842 单，最新 20261109
Base：订单日 840 / 商品日 17322
对账：4 项 consistent/fresh，staleDays 0
mw-22 饿了么：当前商品/订单采集器不支持，未采集
```

已消除 stale：

```text
商品：+551，删除多余 25，净 3105 → 3631
分类：+7，144 → 151
订单日汇总：+15，809 → 824
商品日销汇总：+287，16803 → 17090
最新商品日/订单日：20261021 → 20261105
base_coverage：product-count consistent、root-count consistent、product-daily fresh、order-daily fresh
```

数据边界：

```text
订单源 platform-orders.db 最新到 2026-11-05
Base 最新日 20261105，距今 4 天，按 7 天阈值 fresh
没有覆盖已有商品字段，只新增缺失 + 删除 Base 多余
```
