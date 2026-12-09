# Base 数据可信度校验

> 52 张表、26,719 行静态校验。不是“Base 说什么就信什么”。

## 汇总

```text
表: 52
行: 26719
空表: 商品分类归属
原语: 83
原语缺平台: 9
原语缺风险: 9
原语重复 ID: 0
关联断链: 0 处字段
占位/测试行: 2
```

## 关联断链

未发现。

## 重复键

### actionPrimitives

未发现。

### capabilities

未发现。

### changes

未发现。

### products

未发现。

### tagStructure

未发现。

## 占位/测试行

- 结构变更登记 reczz28Pb7yhkwbr: add_node 结构工程门工具化(测试) CHG-008 验证结构工程门写飞书 删除该记录 测试 已登记 实测 feishu-structure
- 采集器注册表 reczz28QdSEiOzL6:  {}  t test {} COLLECTOR-SPEC-v1 达标 p T1 x

## 计数声明冲突线索

- 能力清单 reczz28PVoC5FDb7: 72条
- 能力清单 reczz28PVoC5II3U: 72条
- 能力清单 reczz28R6wtTjbcP: 3106
- 能力清单 reczz28R6wtTjbcP: 144行
- 工作流SOP reczz28R6wl62vbv: 3105
- 结构变更登记 reczz28PfjT3dCGK: 72条
- 结构变更登记 reczz28PrCxy7666: 6店
- 结构变更登记 reczz28QRTcOFlYp: 6店
- 结构变更登记 reczz28Qknr7azN6: 3106
- 结构变更登记 reczz28Qknr7azN6: 6店
- 结构变更登记 reczz28QkuYc5jvB: 3106
- 结构变更登记 reczz28QkuYc5jvB: 6店
- 结构变更登记 reczz28QmBK5BgS4: 3106
- 结构变更登记 reczz28QqdGeT89U: 3106
- 结构变更登记 reczz28QsycXFxFl: 3106
- 结构变更登记 reczz28QuJccVvBb: 3106
- 结构变更登记 reczz28R44b1LxSY: 6店
- 结构变更登记 reczz28R5QyNoi1U: 6店
- 结构变更登记 reczz28R5Rhtk6zz: 6店
- 结构变更登记 reczz28R65WVGumQ: 6店
- 结构变更登记 reczz28R6Kms8Vgj: 24分类
- 结构变更登记 reczz28R6Kms8Vgj: 6店
- 结构变更登记 reczz28R6SbEBGeN: 6店
- 结构变更登记 reczz28R6YRMqOpD: 24分类
- 结构变更登记 reczz28R6YRMqOpD: 6店
- 结构变更登记 reczz28R6izWhx7W: 3105
- 结构变更登记 reczz28R6izWhx7W: 144行
- 结构变更登记 reczz28R6izWhx7W: 24分类
- 结构变更登记 reczz28R6izWhx7W: 6店
- 结构变更登记 reczz28R9HRisyED: 24分类
- 结构变更登记 reczz28R9HRisyED: 6店
- 结构变更登记 reczz28R9jV058pg: 6店
- 规则手册 reczz28Qd8Oadmv5: 30张表
- 全量商品主表 reczz28Qn8irkMqt: 3105
- 全量商品主表 reczz28Qn91fGsNO: 3105
- 全量商品主表 reczz28Qn91fGs5J: 3105
- 全量商品主表 reczz28Qn96BCp7a: 3106
- 全量商品主表 reczz28Qn98J2u8A: 3106
- 全量商品主表 reczz28Qn9Ad5kXw: 3106
- 全量商品主表 reczz28Qn9CpfV6A: 3106
- 商品大类 reczz28QuHxMCMlc: 3106
- 商品大类清单 reczz28QtMDiHvrv: 3106
- 订单明细-2026Q4 reczz28QuIzhfRdO: 3106
- 订单明细-2026Q4 reczz28QuJ23nuSA: 3106
- 订单明细-2026Q4 reczz28QuJ9qXJf1: 3106
- 订单明细-2026Q4 reczz28QuJBuoQZa: 3105
- 订单明细-2026Q4 reczz28QuJDlbOFd: 3106
- 订单明细-2026Q4 reczz28QuJJbCoPq: 3106
- 巡检结果-双兜底 reczz28VPfuHtzkT: 3106

---

## 跨系统校对：Base vs 插件真实库

| 指标 | Base | 插件真实库 | 差异 |
|---|---:|---:|---:|
| 商品 SPU | 3,105 | 3,128 | Base 少 23 |
| 分类一级节点 | 144 | 150 | Base 少 6 |
| 分类全部节点 | 未完整表达 | 276 | — |
| 商品日销最新日期 | 20261021 | — | 已滞后 |
| 订单日汇总最新日期 | 20261021 | — | 已滞后 |

插件门店分布：

```text
mw-11 485
mw-17 542
mw-18 544
mw-19 543
mw-20 520
mw-21 494
合计 3128
```

Base 分类结构：

```text
144 行 = 6 店 × 24 分类
```

插件 TagTree 实际：

```text
一级节点 150
全部节点 276
```

结论：

```text
Base 的“6 店 × 24 分类”是旧快照
商品主表和分类结构都不是当前全量
```

## 数据新鲜度

```text
商品日销：2026-10-21
订单日汇总：2026-10-21
巡检结果：2026-11-08
```

商品/订单数据已滞后约 18 天；巡检数据较新。

## 计数声明冲突

已确认的冲突：

```text
能力清单说动作原语 72 条
实际 MCP 动作原语库 83 条

能力清单/结构变更说全量商品 3106
实际 Base 行数 3105
插件真实库 3128

规则手册说飞书 30 张表
实际 52 张表

结构变更说 6 店 × 24 分类
插件实际一级节点 150
```

## 语义/质量风险

```text
1. 9 条原语缺平台、缺风险
2. 2 条占位/测试行
3. 商品分类归属空表
4. edit_discount 曾被误读成活动下线
5. CHG-405 记录了批量更新变量名错误，
   9 个商品名被写成“紫黛”，靠 findByName 找回
```

## 原语元数据

```text
83 条原语中 9 条缺平台/风险
已按语义补 normalizationReason
不覆盖 sourcePlatform / sourceRisk
```

这 9 条全部是分类/商品读取 API，已补为美团，风险按读/写分级。

## 代码静态核对

19 条已显式映射原语：

```text
code-verified 14
contract-only 5
not-found 0
```

详见 [BASE-CODE-VERIFICATION.md](BASE-CODE-VERIFICATION.md)。

注意：`code-verified` 只代表代码有符号，不代表平台已实测。

## 逐条决策状态

```text
adopt-implemented：14
adopt-contract-only：5
defer-read：36
contract-candidate：24
gated-candidate：4
```

决策表：

- [BASE-PRIMITIVE-DECISIONS.md](BASE-PRIMITIVE-DECISIONS.md)

## 分类结构逐店对账

Base 144 行 = 6 店 × 24 分类，但插件真实一级分类 150。

| 门店 | Base | 插件 | 差异 | 插件多出的分类 |
|---|---:|---:|---:|---|
| mw-11 守白 | 24 | 24 | 0 | — |
| mw-17 初蘅天河 | 24 | 26 | +2 | 10月新品、万圣狂欢♥快乐 |
| mw-18 客村/越秀 | 24 | 25 | +1 | 万圣狂欢♥快乐 |
| mw-21 花千束 | 24 | 24 | 0 | — |
| mw-19 江南西 | 24 | 26 | +2 | 10月新品、万圣狂欢♥快乐 |
| mw-20 佛山禅城 | 24 | 25 | +1 | 万圣狂欢♥快乐 |

结论：

```text
Base 的分类结构是旧快照
至少缺少 4 店的“万圣狂欢♥快乐”
至少缺少 2 店的“10月新品”
```

接口：

```text
GET /capabilities/category-reconciliation
```

## 信任结论

```text
Base 适合做外部记忆、规则、变更、错题、巡检证据
不能直接当当前商品/分类事实库
不能直接当可执行动作清单
不能把“状态=已落地”当成插件已实现
```

使用规则：

```text
Base 行 → 先校验 → 再映射 → 再实现
计数、日期、分类结构、商品主表必须与插件/平台对账
```