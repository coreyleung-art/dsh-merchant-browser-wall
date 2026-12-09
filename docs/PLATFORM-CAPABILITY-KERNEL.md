# 平台经营能力内核（Platform Capability Kernel）

> 更新：2026-11-08  
> 定位：本文件是插件的总架构约束。后续所有功能都应锚定在这里，而不是继续在页面脚本层面堆能力。

---

## 1. 一句话定义

**平台经营能力内核（PCK）**是一套与具体 UI、具体 Agent、具体宿主无关的商户后台能力规范：

```text
定位目标
→ 读取事实
→ 预览动作
→ 正向写入
→ 读回验证
→ 反向恢复 / 补偿
→ 审计与漂移监测
```

美团、淘宝闪购、京东、抖音等平台，都是这套内核的**适配包**，不是内核本身。

DeepSeek Harness 插件只是这套内核的**第一个宿主**，不是唯一形态。

---

## 2. 为什么需要这个内核

当前插件已经具备：

- 多账号独立浏览器；
- 美团商品、TagTree、类目、折扣；
- 预览/审批/写入/读回；
- 平台字段原始层；
- DSH 工具与 UI。

但这些能力如果继续散落在 `wall-core.js` 和页面逻辑中，会出现：

```text
平台改版 → 页面选择器失效
功能增加 → 平台逻辑继续耦合
换平台 → 复制一套代码
换宿主 → UI/工具全部重写
写入失败 → 只能人工判断
```

所以需要把“平台能力”从“页面操作”中抽出来。

---

## 3. 五层架构

```text
┌──────────────────────────────────────────────┐
│ 5. 宿主适配层 Host Adapter                    │
│    DSH 插件 / MCP / CLI / HTTP / 其他 Agent   │
├──────────────────────────────────────────────┤
│ 4. 能力编排层 Capability Orchestration        │
│    批量 / 审批 / 调度 / 失败隔离 / 审计        │
├──────────────────────────────────────────────┤
│ 3. 平台适配层 Platform Adapter Pack           │
│    美团 / 淘宝闪购 / 京东 / 抖音 ...           │
├──────────────────────────────────────────────┤
│ 2. 能力内核层 Capability Kernel               │
│    契约 / 定位 / 正写 / 反写 / 验证 / 漂移     │
├──────────────────────────────────────────────┤
│ 1. 执行运行时 Runtime                         │
│    浏览器 / CDP / HTTP / 存储 / 事件           │
└──────────────────────────────────────────────┘
```

### 原则

```text
内核不认识 DSH
适配包不认识页面组件
宿主不承载平台业务规则
编排层不直接拼平台 URL
```

---

## 4. 平台适配包（Platform Adapter Pack）

每个平台一个独立包，至少包含：

```text
manifest        平台标识、支持能力、版本
identity        账号/门店/实体身份解析
locator         目标定位：API、参数、DOM 兜底
reads           只读能力及字段归一化
writes          写入动作及前置条件
inverse         反向动作/补偿动作
verify          读回规则
negative        负向控制：不该发生什么
drift           前端/接口漂移探测
tests           契约测试与真实门店样本
```

### 4.1 Manifest 示例

```yaml
platform: meituan
version: 2026.11.08

capabilities:
  product.list:
    kind: read
    entry: /reuse/sc/product/retail/r/searchListPageNew
  product.price:
    kind: write
    inverse: product.price.restore
    verify: product.price.read
    risk: medium
  product.tag:
    kind: write
    inverse: product.tag.inverse
    verify: product.tags.read
    risk: medium
  product.category:
    kind: write
    inverse: product.category.restore
    verify: product.category.read
    risk: high
```

Manifest 不是文档，是运行时注册表的输入。

---

## 5. 正写 / 反写契约

“正写反写”不是两个零散接口，而是一份动作契约。

```text
ActionContract
  id
  platform
  targetType
  preconditions
  preview
  apply
  verify
  inverse
  compensation
  risk
  idempotent
  reversible
  evidence
```

### 5.1 四类动作

| 类型 | 说明 | 示例 |
|---|---|---|
| `reversible` | 可精确反向 | 改价、库存、上下架、标签加入 |
| `compensable` | 不能精确反向，但可补偿 | 类目改变后的属性重建 |
| `non_reversible` | 不可自动反向 | 标题、详情、主图、删除 |
| `observe_only` | 只读 | 商品列表、活动列表、账单 |

### 5.2 规范

```text
没有 inverse / compensation 的写动作，必须标记 irreversible
没有 verify 的写动作，不允许执行
没有 before 的写动作，不允许执行
```

### 5.3 示例：改价

```text
preview: 当前价 → 目标价
apply:   写平台
verify:  读回价格 == 目标价
inverse: 写回 before 价
```

### 5.4 示例：TagTree 分类

```text
preview: 当前 tags → 加入/移出后 tags
apply:   batchUpdateMultiTag
verify:  tags 包含/不包含目标
inverse: 反向 add/remove
```

### 5.5 示例：平台类目

```text
preview: 当前 categoryId → 目标 categoryId
apply:   uniSaveOrUpdate
verify:  读回 categoryId
inverse: 写回 before categoryId
```

类目变更涉及属性重建，因此 inverse 属于 **compensable**，不能承诺完全无损。

---

## 6. 平台定位系统

“定位”不是找页面坐标，而是把业务目标解析为可执行引用。

```text
TargetRef
  platform
  accountId
  storeId
  entityType
  platformEntityId
  businessKey
  resolvedAt
```

定位优先级：

```text
平台业务 ID
→ 账号/门店配置
→ 页面身份校验
→ DOM 选择器兜底
```

禁止：

```text
只靠页面文案定位
只靠固定 CSS 选择器定位
只靠当前页面 URL 定位
```

---

## 7. 持续迭代与漂移监测

平台前端会变，所以适配包必须可观测、可降级、可版本化。

### 7.1 能力版本

```text
adapterVersion
manifestVersion
verifiedAt
verifiedStores
contractTests
```

### 7.2 漂移信号

```text
接口 404 / 参数结构变化
响应字段缺失
页面关键选择器消失
登录态异常
读回值与写入值长期不一致
平台错误码变化
```

### 7.3 降级策略

```text
单能力降级
平台适配包降级
门店级降级
只读降级
kill switch
```

### 7.4 发布流程

```text
定义契约
→ 样本门店回放
→ dry-run
→ 正写
→ 反写
→ 读回
→ 观察期
→ 提升版本
```

---

## 8. 作为 DSH 插件：宿主适配层

DSH 插件应该只做四件事：

```text
把内核能力暴露为 DSH 工具
把内核状态映射为 DSH UI
把 DSH 触发映射为能力调用
把 DSH 生命周期映射为运行时生命周期
```

它不应该：

```text
承载平台 URL 规则
承载平台选择器
承载平台写入细节
成为唯一调用入口
```

### 8.1 可移植形态

同一套内核可以暴露为：

```text
DSH Plugin
MCP Server
CLI
HTTP Service
定时任务 Worker
其他 Agent 的 Tool Provider
```

这就是“泛化到其他独立能力开发”的准确表述：

> **一个内核，多种宿主；一套契约，多个平台。**

---

## 9. 当前代码与目标架构的映射

| 当前 | 目标 |
|---|---|
| `wall-core.js` | 拆为 kernel + adapters |
| `product-db.js` | 数据内核 |
| `platform-db.js` | 原始事实层 |
| `discount-db.js` | 营销领域适配 |
| `client.js` | DSH 宿主 UI |
| `index.js` | DSH 工具适配 |
| `lib/bridge-ui.html` | 独立宿主示例 |

当前不是立刻重写，而是**新能力必须按目标架构落位**。

---

## 10. 迁移顺序

### Phase 1：契约先立

```text
定义 ActionContract / TargetRef / CapabilityManifest
```

### Phase 2：美团适配包抽离

```text
把商品、TagTree、类目、折扣的 URL/参数/验证
从 wall-core 抽到 adapters/meituan
```

### Phase 3：内核注册表

```text
平台能力注册
版本与漂移状态
能力和门店的可用矩阵
```

### Phase 4：第二平台验证

```text
选一个非美团平台
只实现 read + 一个 reversible write
验证内核不是美团专用
```

### Phase 5：第二宿主验证

```text
用 MCP 或 CLI 调同一能力
证明 DSH UI 不是唯一入口
```

---

## 11. 新功能准入规则

以后每个功能必须先回答：

```text
1. 属于哪个平台能力？
2. TargetRef 是什么？
3. 只读还是写入？
4. 正向动作是什么？
5. 反向动作/补偿是什么？
6. 读回验证是什么？
7. 负向控制是什么？
8. 哪个宿主暴露？
9. 平台漂移如何发现？
```

答不全，不进入实现。

---

## 12. 一句话总结

```text
不是做一个美团插件，
而是做一个可移植的平台经营能力内核；
美团只是第一个适配包，
DSH 只是第一个宿主。
```
