# 平台能力内核路线图（基于飞书 Base 现状）

> 更新：2026-11-08  
> 输入：`QyJdbMK7PaL4O2sJIhpcgndQnEh` 全量只读扫描  
> 规模：52 张表、26,719 行、4 个工作流  
> 约束：Base 是外部记忆与治理账本，不在未授权时写入。

---

## 1. 这次读到了什么

| 资产 | 数量 | 作用 |
|---|---:|---|
| MCP 动作原语库 | 83 | 平台动作原始目录 |
| 能力清单 | 49 | 业务能力目录 |
| 工作流 SOP | 17 | 编排配方 |
| 诊断节点 | 164 | 18 症状诊断树 |
| 症状索引 | 18 | 症状定义 |
| 经营场景 | 8 | 节日/大促/天气等 |
| 日常节奏 | 11 | 每日/每周/每月节点 |
| 巡检任务 | 17 | 巡检定义 |
| 巡检执行记录 | 17 | 执行状态 |
| 巡检结果 | 90 | 四态结果 |
| 巡检结果-双兜底 | 814 | 双通道裁决 |
| 结构变更登记 | 361 | 变更账本 |
| 漂移监控 | 7 | 标准/操作偏离 |
| 规则手册 | 26 | R/D/G 三类规则 |
| 工程门 | 7 | 结构门 |
| 错题本 | 58 | 失败模式 |
| 盲区登记 | 15 | 未覆盖缺口 |
| 全量商品主表 | 3,105 | 商品事实 |
| 商品日销汇总 | 16,803 | 日销事实 |
| 订单日汇总 | 809 | 订单事实 |
| 订单明细 | 2,501 | 订单明细 |
| 商品分类结构 | 144 | 6 店分类结构 |
| 未分类建议 | 379 | 分类缺口 |

空表：

```text
商品分类归属：0 行
```

这不是“无问题”，而是分类归属链路没有落库。

---

## 2. Base 暴露出的关键事实

### 2.1 动作原语远多于插件已注册

```text
Base 动作原语：83
当前内核 manifest：33（其中 12 条 contract-only）
差异：Base 侧未映射 64
```

Base 中明确包含：

```text
category_list / category_rename / category_pin
category_set_level / category_create_child / category_delete
category_sort / category_create
batchSaveTags / tag/delete / batchUpdateTagSequence
discount_create
product_batch_upshelf / downshelf / stock
export/report/finance
IM/评价/售后/订单
```

当前插件只覆盖商品、TagTree、类目、折扣下线等一部分。

### 2.2 逆向动作是硬约束，不是补充项

Base 规则：

```text
D-逆操作：43 个动作簇
18 个可自动化逆向
5 个需要基线
7 个不可撤
7 类只读
```

当前内核 manifest：

```text
10 个写动作
4 个 reversible
5 个 irreversible
1 个 compensable
```

差距不是“多写几个 inverse”，而是：

```text
动作契约必须把 inverse / compensation / baseline / irreversible 作为一等字段
```

Base 还指出：

```text
飞书 30 张表没有逆向/撤销/回滚/恢复字段，手册是单向的
```

所以新计划必须把“反写账本”纳入内核，而不是只存在文档里。

### 2.3 双通道验证已经是 Base 的纪律

规则 D10：

```text
同一事实，DOM/API 与视觉两条独立通道各读一次
一致才算已验证
单通道只能写“仅 X 通道可信”
采集失败 ≠ 0 ≠ 正常
无数据是有效结论
```

双兜底现状：

```text
一致 692
仅 DOM 可信 73
不一致 14
两通道皆失败 18
仅视觉可信 7
无数据 10
```

当前插件的 verify 主要是“平台写后读回”，还是单通道。

### 2.4 平台漂移已有账本

7 条漂移：

```text
阈值偏离：取消率 5%→8%
判断标准偏离：token 失效猜登录态
结论偏离：Chrome 掉线说成账号异常
流程偏离：只跑 2 维/18 症状覆盖不足
IM 积压阈值未定义
```

这说明内核不能只存 manifest，还要有：

```text
drift 状态
标准 vs 实际操作
修正动作
验证结论
```

### 2.5 分类操作有明确结构门

Base 的“商品分类操作结构门”：

```text
① 删分类前必须确认商品数为 0
② opType=3 移出需至少保留 1 个分类
③ batchSaveTags 的 subTags 是追加，不是替换
④ 一级分类上限 25（含未分类）
⑤ 0 商品分类不等于无用，运营位可能仍有效
```

这正是内核的 `negative controls` / `preconditions`，不是 UI 提示。

### 2.6 变更/质量债仍有存量

```text
结构变更：361
已验证 325
已登记 34
已执行 2

错题本：58
未沉淀 20 / 部分沉淀 8 / 已沉淀 30

盲区：15
待补 10 / 已补 5
```

说明当前不是“从零建”，而是“把已有治理资产接入内核”。

---

## 3. 目标架构（与用户计划合并）

```text
宿主适配层
  DSH 插件 / MCP / CLI / HTTP / 定时 Worker

能力编排层
  工作流 SOP / 诊断树 / 日常节奏 / 巡检 / 批量 / 调度

平台适配层
  meituan / taobao-flash / jd / douyin

能力内核层
  TargetRef / ActionContract / CapabilityManifest
  inverse / compensation / verify / gates / drift / evidence

执行运行时
  Chromium / CDP / HTTP / SQLite / Event
```

### 内核新增四件事

```text
1. 反写账本
   每个写动作记录 before / after / inverse / baseline / irreversible

2. 双通道验证
   verify 支持 primary / secondary / verdict / evidence

3. 治理门
   preconditions / negative controls / changeId / rules / gates

4. 漂移与能力状态
   adapterVersion / verifiedAt / drift / degraded / kill switch
```

---

## 4. Base 表到内核层的映射

| Base 表 | 内核层 | 用途 |
|---|---|---|
| MCP 动作原语库 | Adapter manifest | 动作目录、风险、参数 |
| 能力清单 | Capability catalog | 业务能力与状态 |
| 工作流 SOP | Orchestration | 编排配方 |
| 诊断节点 / 症状索引 | Orchestration | 诊断树 |
| 经营场景 / 日常节奏 | Orchestration | 场景与节奏 |
| 巡检任务 | Scheduling | 巡检定义 |
| 巡检执行记录 | Runtime | 执行状态 |
| 巡检结果 / 双兜底 | Verification | 四态/五态证据 |
| 结构变更登记 | Governance | 变更账本 |
| 漂移监控 | Governance | 漂移 |
| 规则手册 / 工程门 | Governance | 门与规则 |
| 错题本 / 盲区登记 | Quality backlog | 失败模式与缺口 |
| 商品编辑字段登记 | Adapter locator | 字段定位 |
| 商品编辑页视觉档案 | Adapter locator | 视觉兜底 |
| 商品编辑页操作流程 | Adapter recipe | 页面流程 |
| 采集器注册表 / 策略表 | Data plane | 采集器 |
| 全量商品主表 / 日销 / 订单 | Data plane | 事实数据 |
| 商品分类结构 / 未分类建议 | Data plane | 分类缺口 |

---

## 5. 新计划：五个阶段

> 本轮已落地：Base 原语只读镜像（83 条，含字段错位归一化与领域分组）、83 vs 33 对账、ActionContract v2、6 个分类结构门、12 条 contract-only 分类/折扣契约、反写账本、双通道验证接口、contract-only 执行拒绝。  
> 本轮新增可信度门：Base 只作外部记忆，不直接当事实库；已发现商品少 23、分类一级少 6、商品/订单数据停在 2026-10-21。详见 [BASE-TRUST-AUDIT.md](BASE-TRUST-AUDIT.md)。  
> 尚未完成：64 条 Base 原语未映射、分类 CRUD 执行、反写自动化、双通道接入实际写入。

### Phase 0：把 Base 变成内核输入（只读）

目标：

```text
Base → 本地只读镜像 → 差异报告
```

产出：

```text
action catalog 83 条
capability catalog 49 条
governance catalog 361 变更 / 7 漂移 / 26 规则 / 7 门
quality catalog 58 错题 / 15 盲区
```

规则：

```text
不写 Base
所有映射带 source_record_id / source_table
```

### Phase 1：ActionContract v2

新增字段：

```text
source
targetType
preconditions
negativeControls
baseline
inverse
compensation
verify.primary
verify.secondary
verdictStates
reversibleClass
changeId
gateIds
evidence
adapterVersion
```

验收：

```text
83 条原语全部能映射或明确标为 unsupported
43 个动作簇能标出 reversible / baseline / irreversible
所有写动作都有 verify
所有写动作都有 inverse/compensation/irreversible 之一
```

### Phase 2：美团适配包抽离

从 Base 和现有代码抽出：

```text
商品 CRUD
TagTree CRUD（create/rename/delete/pin/set level/sort）
商品-分类关联
平台类目
折扣创建/下线
商品编辑 32 字段
报表/财务/订单/评价/IM
```

关键门：

```text
分类删除前商品数=0
移出分类至少保留 1 个
subTags 追加语义
一级分类上限 25
运营位空分类不可删
```

### Phase 3：双通道验证与反写账本

```text
写前 before
写后 primary readback
独立 secondary 通道
五态裁决：一致 / 不一致 / 单通道 / 无数据 / 双失败
不一致 → P1 + 两通道原值
```

反写账本字段：

```text
before
after
inverseAction
baseline
restoredAt
restoredBy
restoreEvidence
irreversibleReason
```

### Phase 4：治理闭环

```text
变更登记 → 变更执行 → 漂移监控 → 错题/盲区 → 规则更新
```

对齐 Base：

```text
结构变更登记
漂移监控
规则手册
工程门
错题本
盲区登记
```

### Phase 5：第二平台 + 第二宿主

```text
第二平台：只做 read + 一个 reversible write
第二宿主：MCP 或 CLI
证明内核不是美团专用、DSH 专用
```

---

## 6. 优先级

### P0

```text
1. 83 条动作原语对账（已完成初版：33 条已登记，64 条待归类）
2. ActionContract v2
3. 分类 CRUD 结构门
4. 反写账本
5. 双通道 verify 接口
```

### P1

```text
1. 美团适配包抽离
2. 折扣创建闭环
3. 商品编辑 32 字段
4. Base 只读镜像与差异报告
```

### P2

```text
1. 第二平台
2. 第二宿主
3. 定时巡检接入
```

---

## 7. 明确不做

```text
不把 Base 当成插件数据库
不把 83 条原语原样当可执行代码
不把“文档中有”当成“已落地”
不把单通道读回当成双通道验证
不把 0 商品分类直接删除
不把 preview 成功当成 write 成功
```

---

## 8. 成功标准

```text
任一功能都能回答：
属于哪个平台能力？
TargetRef 是什么？
正写是什么？
反写是什么？
verify 是什么？
双通道证据是什么？
命中哪些门/规则？
变更单号是什么？
漂移如何发现？
```

答不全，不进入实现。

---

## 9. Base 与插件怎么合并

不做“把 Base 抄进插件”，也不做“插件直接改 Base”。合并分四层：

### 9.1 目录合并

```text
Base 表 = 外部记忆/治理目录
插件 manifest = 可执行能力目录
```

每条能力带：

```text
sourceTable
sourceRecordId
adapterId
capabilityId
```

### 9.2 执行合并

```text
Base 定义“应该做什么”
插件内核执行“实际怎么做”
```

Base 的工作流/诊断树/巡检进入编排层，不直接执行。

### 9.3 证据回写

执行结果先落插件本地：

```text
runId
changeId
actionId
targetRef
before/after
primary/secondary verify
verdict
evidence
```

只有在你明确授权后，才把结构化证据回写 Base；默认只读。

### 9.4 冲突处理

```text
Base 与插件不一致
→ 生成差异报告
→ 不自动覆盖
→ 标注 source / updatedAt / owner
→ 人工或规则决定
```

第一阶段只做只读镜像和差异报告，不做双向同步。

