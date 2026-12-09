# Wave 0/1 验收报告

日期：2026-11-15

## Wave 0 · 问题中心批量闭环

### 批量选择

```text
全选可自动修复
按 issue.id 勾选
批量生成修复草稿
```

UIA：

```text
S3 已选 1 项
S4 已生成批量修复草稿：cs-1794746715538-pxn9（1 项）
```

### 人工备注

```text
GET  /product/issue-notes
POST /product/issue-notes/:issueId
```

实测：

```text
test-issue-1 → manual / test note
读回成功
```

### 推广告警

```text
POST /promotion/alerts/:id/preview
POST /promotion/alerts/:id/approve
```

预览实测：

```text
alert-1794745073878-bk0a
当前日预算 250 → 目标 350（+100）
requiresSupervisorApproval = true
```

UI：

```text
告警箱
预览调整
主管审批人
批准并执行
```

未执行真实 job：告警门店 mw-17 不是测试门店。

## Wave 1 · 内容候选与快照

### 内容候选

```text
POST /product/content/suggest
```

UI 实测：

```text
问题行 → 修复方案 · 改标题
→ 生成内容候选
→ 目标标题已填入（长度 8）
→ 等待人工确认
```

### 快照回滚

```text
ChangeSet cs-1794745997741-dq8o
执行：verified
快照：原标题
回滚：rolled_back
标题恢复：True
```

### 前置校验

```text
平台类目 categoryId 必须存在
文字详情 ≤ 200 字
标题 8–45 字
库存 0–99999
价格 > 0
```

### 幂等

```text
first  = cs-1794746038011-gavp
second = cs-1794746038011-gavp
same   = True
```

## UIA

```text
12 / 12 PASS
库存 0 → 10 → 0
最终库存 0
```

报告：

```text
.mwall-dev/ui-recheck/20261115-204419/report.json
```

截图：

```text
.mwall-dev/alert-preview-top2.png
.mwall-dev/content-candidate.png
```

## 当前限制

```text
1. 主管审批 job 未在测试门店执行（避免写生产预算）
2. 问题中心新增的 Esc 关闭已验证；告警箱/修复弹层 Esc 已加代码
3. Wave2 分类/标签契约未开始
```

## 下一波次

```text
Wave2：
  分类/标签 contract-only 动作探测
  先 preview / readback / gate，再测试门店单步
  目标：contract-only 12 → ≤5
```
