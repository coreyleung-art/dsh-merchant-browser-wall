# 商品问题中心闭环 v1

## 现状断点

```text
扫描：14 类问题（含跨店 2 类）
单行草稿：只支持库存为 0 / 标题 / 详情，标题详情必须手填
批量草稿：只支持库存为 0
缺失主图 / 卖点 / 店内分类 / 价格异常 / 预售 / 读失败：没有后续动作
执行后：ChangeSet 变为 verified，但问题中心不会复扫，也不标“已修复”
```

结论：问题中心目前是“诊断页”，不是“处置页”。

## 目标

```text
每个问题类型都有明确去向：
auto    可直接建单（默认值，执行前确认）
input   需要目标值（标题/详情/价格/库存）
manual  人工处理（图片/卖点/分类/跨店类目）
blocked 平台契约未验证（预售）
retry   只复读（详情读取失败）

用户路径：
扫描 → 看方案 → 填目标值 → 生成草稿 → 预览/审批 → 执行 → 自动复扫 → 已修复/仍存在 → 回滚或人工
```

## 处置矩阵（v1）

| 问题类型 | 模式 | 动作 | 默认值/输入 |
| --- | --- | --- | --- |
| missing_image | manual | 补主图 | 需图片资产与人工确认 |
| missing_detail | input | detail | 模板草稿，人工确认 |
| missing_selling_point | manual | 补卖点 | 平台无独立写入契约 |
| missing_store_category | manual | 补店内分类 | 人工选类目 |
| title_too_short | input | title | 8–45 字 |
| title_too_long | input | title | 8–45 字 |
| sku_price_invalid | input | price | > 0 |
| sku_stock_invalid | input | stock | 0–99999 |
| sku_stock_zero | auto | stock | 10，可改 |
| sku_stock_abnormal | input | stock | 0–99999 |
| blocked_presale | blocked | — | 日期面板契约未验证 |
| read_error | retry | — | 只复读 |
| cross_store_category_mismatch | manual | — | 人工统一 |
| cross_store_price_spread | auto | price | 对齐最低价，跨店草稿 |

## 后端

已完成：

```text
ISSUE_REMEDIATION 常量 + issueRemediation(type)
planIssueAction(row)：统一校验/默认值/测试门店限制
createChangeSetFromIssue：按矩阵建单
createChangeSetFromIssues：批量建单，支持 stock/price/title/detail
GET /merchant-wall/api/product/issues/remediation
tests/product-issue-remediation.test.mjs：14 类全覆盖
```

待做：

```text
POST /product/issues/plan：返回选中问题的可修/需输入/人工/阻断分组
批量接口返回 skipped 列表，不因一个问题阻断整批
执行后复扫 API：按 issueId 对比 before/after
```

## 前端

```text
问题行展开“修复方案”
  - 模式徽标：可自动 / 需输入 / 人工 / 阻断 / 重试
  - input 模式显示目标值输入与建议
  - 不支持类型显示原因，不给假按钮
批量区
  - 勾选所有可修问题，不只库存为 0
  - 生成草稿前显示 “N 可修 / M 需人工”
执行后
  - 自动复扫
  - 行内显示 已修复 / 仍存在 / 未验证
  - 保留 ChangeSet 详情/执行/回滚
```

## 验收

```text
1. 14 类问题都有 mode，无 dead-end
2. 任意 manual/blocked 类型都有可读原因
3. mw-11 库存 0：
   扫描 → 输入 10 → 草稿 → 预览 → 执行 → 复扫 → 已修复 → 回滚 → 0
4. 标题/详情各跑一次草稿生成，不执行或执行后回滚
5. 非测试门店无法建单
6. UIA 12 项回归不下降
7. 最终库存与内容恢复
```

## 非目标（v1）

```text
不做图片自动生成/上传
不做卖点独立写入
不做跨店类目自动映射
不改预售日期面板
不在生产门店写入
```
