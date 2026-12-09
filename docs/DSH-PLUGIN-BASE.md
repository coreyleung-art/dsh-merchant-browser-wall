# DSH 插件能力登记 Base

> 新建：2026-11-08  
> 地址：https://my.feishu.cn/base/QZIibYiH4aAOTxsgwkTcfDVtn1g  
> Base Token：`QZIibYiH4aAOTxsgwkTcfDVtn1g`

## 用途

专门登记 DSH 插件自身，不替代原有经营 Base。

```text
原经营 Base：门店经营、诊断、巡检、商品事实
本 Base：DSH 插件、能力、原语、验证、变更、规则、对账
```

## 表结构

| 表 | 行数 | 用途 |
|---|---:|---|
| 插件登记 | 1 | DSH 插件主档 |
| 能力登记 | 64 | 内核动作 + ERP 导入 + 商品/财务/门店/治理/推广/Skill |
| 动作原语 | 83 | Base 原语镜像与决策 |
| 验证记录 | 22 | 真实路径/读写验证证据 |
| 变更记录 | 6 | 插件结构变更 |
| 规则与门 | 6 | 分类结构门、D10、逆操作 |
| 数据对账 | 4 | Base vs 插件差异 |

## 写入策略

```text
插件能力/验证变化 → 更新本 Base
原经营 Base → 不自动写
平台真实写 → 仍走插件审批/测试门店
```

## 字段原则

- 能力登记：`能力ID / 类型 / 风险 / 实现状态 / 可执行 / 验证状态`
- 动作原语：`原语ID / 决策 / 映射动作 / Base记录ID`
- 验证记录：`能力ID / 路径 / 结果 / 证据`
- 数据对账：`指标 / Base值 / 插件值 / 差异 / 状态`

## 当前登记状态

```text
插件：1
能力：64
原语：83（mapped 19 / unmapped 64）
验证：22
变更：6
规则与门：6
对账：4
```

## 最近 3 天沉淀（2026-11-09）

新增能力记录：

```text
product.account_copy
product.account_copy.audit
finance.export
finance.export_all
finance.export_task
finance.aggregate_ui
activity.join
skill.account_copy_audit
skill.finance_export_ops
skill.activity_join_ops
product.batch
product.plan
product.rule
product.migration
store.batch
store.diagnose
governance.gate
governance.health
governance.telemetry
skill.product_batch_ops
skill.store_batch_ops
skill.platform_governance_ops
promotion.budget
erp.read
erp.binding
activity.gap
skill.promotion_budget_ops
skill.erp_bridge_ops
```
新增验证记录：

```text
product.account_copy
finance.export_all
finance.export_task
finance.aggregate_ui
activity.join
```

变更单：

```text
CHG-20261109-SKILLS-01
```

Skill 文件：

```text
skills/account-copy-audit/SKILL.md
skills/finance-export-ops/SKILL.md
skills/activity-join-ops/SKILL.md
skills/product-batch-ops/SKILL.md
skills/store-batch-ops/SKILL.md
skills/platform-governance-ops/SKILL.md
skills/promotion-budget-ops/SKILL.md
skills/erp-bridge-ops/SKILL.md
```

Base 回读：

```text
能力登记：64
验证记录：22
变更记录：6
Skill 记录：8
```
