# DSH 原生能力包：重新拆解与架构分析

> 结论先行：**不做独立 Web / 不套 Electron / 不自己写 Agent。**
> 产品形态就是 DeepSeek Harness 本身：**DSH 的对话、工具、技能、定时、审批、存储就是产品界面与运行时**；
> 我们的插件只提供「外卖多店管理」这一个领域的**能力包（Capability Pack）**。
> 下面按「能力」而不是「页面」重新拆。

---

## 一、主目标重新定义

### 1.1 要做的不是软件，是「让 DSH 会管外卖店」

用户最终只面对 DSH：

```
老板/运营  →  DSH 对话（自然语言）
                ↓ 工具调用
        当班能力包（本插件 Host 服务）
                ↓
        独立 Chromium ↔ 各平台后台
```

不是：

```
老板 → 我们做的独立 Web/Electron 控制台 → 再调 DSH
```

### 1.2 因此「成功」的判据只有三条

1. **Agent 能直接调用**：DSH 的模型能通过工具完成查店、采集、对比、报告、动作，而不是靠人点面板或 curl。
2. **人只需要说话/拍板**：日常操作以对话 + 审批完成；面板只负责「必须看见的实时画面」和少量强视觉操作。
3. **插件只写领域逻辑**：浏览器、采集、数据、动作、策略；不重复 DSH 已有的对话、Agent、任务、通知、设置、权限。

---

## 二、DSH 原生机制清单（已用 inspection 核实）

| 机制 | 用途 | 当前插件是否使用 |
|---|---|---|
| `ctx.tools.register()` | 把领域能力暴露给 Agent（工具 schema + execute） | ❌ 未使用 |
| `ctx.systemPrompt.section()` / `.context()` | 告诉模型领域语义、何时调用哪个工具、安全边界 | ❌ 未使用 |
| `ctx.skills.register()` / `registerProvider()` | 运营 SOP/技能（日报、巡检、开店、配方编写） | ❌ 未使用 |
| `ctx.commands.register()` | 人类快捷命令（/门店、/采集、/今天） | ❌ 未使用 |
| `ctx.schedule.create()` | 定时提醒/日报（按 Session 交付，能唤醒 Agent） | ❌ 未使用 |
| `ctx.timer.interval()` | 后台定时采集（不唤醒 Agent，随插件生命周期释放） | ⚠️ 自己写 `setInterval` |
| `ctx.approval.request()` + `ctx.tools.guard()` | 写动作审批、只读默认、按策略拒绝 | ❌ 未使用 |
| `ctx.storageDomain.open()` | 结构化持久化（stores/snapshots/actions） | ⚠️ 自写 stores.json |
| `ctx.sessionProjections` | 从会话日志派生 UI 状态 | ❌ 未使用（暂不需要） |
| `ctx.webServer` / `registerUpgrade` | 浏览器画面二进制流（canvas 必需） | ✅ 使用（合理例外） |
| `ctx.slots.inject/register` | 面板 UI（实时画面、登录管理器） | ✅ 使用 |
| `ctx.locale` / `Config` | 文案与可调配置 | ⚠️ locale 有；Config 为空 |

**关键判断**：当前插件更像「一个嵌在 DSH 侧栏里的 Web 应用 + HTTP 后端」，
**而不是 DSH 原生能力包**——因为 DSH 的 Agent 现在无法直接调用它（`Tool.listTools` 里没有本插件工具，Config 也是 absent）。

---

## 三、能力分解（按领域，不按页面）

### L0 运行底座（DSH 提供，不重写）

对话、模型、Agent Loop、任务/子代理、审批、定时、设置、凭据、文件、UI 主题、会话日志。

### L1 资源层：多店浏览器与身份

- 渠道账号 ↔ 独立 Chromium 进程/profile ↔ 登录态
- 物理门店 ↔ 多线上渠道的挂载关系
- 平台门店 ID、CDP PID、profile 目录的可审计关联
- 启动/停止/重载/画面帧

**已有**；需要补的是「把这些操作包装成 Host 服务方法」，供工具/命令/UI 共用。

### L2 采集层：把后台变成结构化数据

- 配方（DOM/网络 JSON/iframe/翻页）
- 单店/批量/定时采集
- 快照、历史、字段差异、新鲜度
- 平台适配（美团/淘宝闪购/京东/抖音/快手）

**已有大部分**；需要补的是「采集结果对 Agent 可读」：工具返回结构化摘要，而不是让模型读原始 HTTP。

### L3 认知层：DSH Agent + 技能

- 日报/周报生成
- 异常发现（掉单、差评、违规、库存、价格异常）
- 经营建议（基于快照/规则/知识）
- 开店/换绑/配方编写等 SOP

**未做**；这是最该补的一层，且完全不需要新 UI：写成 skills + prompt section + tools 即可。

### L4 执行层：动作与治理

- 接单、改价、上下架、库存、活动、回复
- 默认 dry-run；写动作必须审批；审计留痕
- 平台差异由「动作适配器」实现，内核统一

**未做**；先做只读，再逐类开放。

### L5 编排层：定时、告警、批处理

- 定时采集（`ctx.timer`）
- 每日简报/提醒（`ctx.schedule`，能唤醒 Agent）
- 异常推送（Chat 卡片/提醒；不自己造通知中心）
- 批量任务（多店循环、失败重试、并发限制）

**部分**：自写定时器；未接 DSH 定时/提醒。

### L6 呈现层：对话优先，面板为辅

- 主界面：DSH Chat（工具卡片、日报、审批）
- 辅界面：插件面板（实时画面墙、单屏、登录/编辑）
- 不做：独立 Web 控制台、独立聊天壳、独立 Agent

**面板已有**；Chat 能力为零。

---

## 四、当前插件的「错位」清单

| 现状 | 问题 | 应改成 |
|---|---|---|
| HTTP API 是主入口 | Agent 不会 HTTP；只有人/脚本会用 | Host 服务方法为主，HTTP 仅用于浏览器画面/兼容 |
| 没有 tools | DSH 不知道自己能管店 | 注册 5–7 个高层工具 |
| 没有 prompt section | 模型不懂店/配方/快照语义 | 一段稳定领域提示 + 动态上下文 |
| 没有 skills | 每次都要人教它做日报 | 领域 SOP 技能化 |
| 没有 commands | 人只能点 UI | `/门店`、`/采集`、`/今天` 等 |
| 自写 setInterval | 插件卸载/重载可能泄漏，且不能唤醒 Agent | 后台 `ctx.timer`；提醒 `ctx.schedule` |
| 自写 JSON 存储 | 无 schema/迁移/并发保障 | `storageDomain`（分阶段迁移） |
| 没有 Config schema | 浏览器路径/视口/保留天数不可配 | 插件 Config |
| 面板/对话框逻辑与 HTTP 逻辑重复 | 同一个操作两份实现 | 服务方法一份，UI/工具/命令共用 |
| 没有审批/guard | 未来写动作无法安全开放 | `tools/pre-execute` ask + `approval` |

---

## 五、目标架构（DSH 原生能力包）

```
┌──────────────────────────── DSH ────────────────────────────┐
│ Chat / Agent Loop / Skills / Schedule / Approval / Storage  │
│        │ tools                 │ prompt            │ UI     │
│        ▼                      ▼                   ▼        │
│  ┌──────────────────── 当班能力包（Host 插件）────────────┐  │
│  │  MerchantOps Service（唯一业务入口）                   │  │
│  │   · stores / physical stores / accounts                 │  │
│  │   · browser fleet（Chromium + CDP + profile）           │  │
│  │   · collector（recipes / snapshots / diff）             │  │
│  │   · actions（preview / execute / audit）                │  │
│  │   · scheduler / policy                                  │  │
│  └───────────────┬──────────────────────┬─────────────────┘  │
│                  │ tools                │ UI slots            │
│                  ▼                      ▼                     │
│          Agent（DSH 模型）        面板（画面墙/登录/编辑）     │
│                  │                      │                     │
│                  └────── 同一份 Service 方法 ────────┘        │
└──────────────────────────────────────────────────────────────┘
```

### 5.1 Host 服务

`MerchantOps`（名字可改）作为唯一业务入口，方法大致：

```
listInventory()                        // 渠道+物理门店+状态
startStore(id) / stopStore(id)
collect({storeIds?, platform?, pageIds?, applyPlatformId?})
getSnapshot(storeId, {page?, history?, diff?})
listRecipes(platform) / saveRecipe(platform, pages)
getFrame(storeId)                      // 仅面板/工具展示
account ops（登记/编辑/密码设置/填充）
actions（后续：preview/execute）
```

UI、工具、命令都调用它；HTTP 路由退化为面板传输层。

### 5.2 Agent 工具（少而高）

不把 60 个动作都做成工具；先 5–7 个：

| 工具 | 作用 |
|---|---|
| `merchant_inventory` | 查渠道/物理门店/运行状态/登录态/新鲜度 |
| `merchant_collect` | 按店/平台/配方采集（只读），支持批量 |
| `merchant_snapshot` | 取 latest/history/diff，给日报/分析用 |
| `merchant_recipe` | 列出/修改采集配方（配置类，可审批） |
| `merchant_account` | 登记/编辑账号、平台ID、填充/复制（写类，审批） |
| `merchant_action` | 写动作（后续）：preview/execute，必须审批 + 审计 |

工具返回值用业务语义（门店名、金额、订单数、变化），不要把原始 JSON 全塞给模型。

### 5.3 Prompt 与技能

- 稳定 section：领域定义、平台、只读优先、金额单位、快照新鲜度、写动作审批规则。
- 动态 context：当前店铺数、上次采集时间、异常数量（小文本，不塞大表）。
- Skills：
  - `dangban-daily-brief`（今天怎么样/日报）
  - `dangban-onboard-store`（新店登记/登录/配方）
  - `dangban-collector-author`（嗅探→写配方→验证）
  - `dangban-anomaly-triage`（掉单/差评/违规/库存）

### 5.4 定时与提醒

- **后台采集**：`ctx.timer.interval` 调 `collect()`，不唤醒 Agent；随插件卸载释放。
- **日报/巡检提醒**：`ctx.schedule.create` 绑定 Session，到点投递 prompt 唤醒 Agent 执行（例如每天 08:00「生成昨日各店日报」）。
- **异常**：采集发现变化时，给当前活跃 Agent `followup`（或落到提醒/卡片），不自己造通知中心。

### 5.5 审批与审计

- 写工具默认 `ctx.tools.guard` 拒绝，或在 `tools/pre-execute` 返回 `ask`；
- 通过 `ctx.approval.request()` 记录审批（allowed-once/rejected）；
- 每次动作写 audit（store/action/params/result/time），可用 `storageDomain`；
- 读工具不加审批，但限制频率与范围。

### 5.6 面板边界

保留面板是**因为实时浏览器画面无法用 Chat 表达**，不是为了替代 Chat：

- 画布墙/单屏/全屏、登录、账号编辑、配方采集结果；
- 所有业务操作同时有工具/命令入口，面板按钮调用同一 Service；
- 不新增独立 Web、Electron 壳、独立聊天页。

---

## 六、能力路线图（对齐你认同的三条能力线）

### P0：让 DSH 真正「会管店」（优先，无新 UI）

1. 把 wall-core 的业务方法抽成 Host Service；
2. 注册 3 个工具：`merchant_inventory`、`merchant_collect`、`merchant_snapshot`；
3. 注册 prompt section（领域语义 + 只读优先）；
4. 注册 1 个技能：`dangban-daily-brief`；
5. 把自写定时器换成 `ctx.timer`；
6. 加 Config schema（浏览器路径、视口、保留天数、默认视口）。

验收：在 DSH 里说「看下现在几家店、今天数据怎么样」，Agent 能自己调工具并回答；不需要打开面板。

### P1：三条能力线落地为工具参数/技能

- 商品全量翻页（T1/T2 翻页、条数/总额校验）→ `merchant_collect(pageIds, paginate:true)`
- 淘宝闪购订单/经营配方 → 平台适配器
- 自动采集（定时/登录后）→ `ctx.timer` + 配置
- `/门店`、`/采集`、`/今天` 命令
- 日报技能 + `ctx.schedule` 每日提醒

### P2：写动作与治理

- `merchant_action` preview/execute（接单、改价、库存、上下架）
- 审批 + dry-run + 审计 + 限流
- 多平台动作适配器
- 技能库/知识库（SOP、阈值、话术）

---

## 七、明确不做什么（防止再走偏）

- ❌ 独立 Web 控制台 / Electron 套壳 / 独立客户端
- ❌ 自己写聊天、Agent、LLM 路由（DSH 已有）
- ❌ 把 repo 的 12 tab/老登页面直接搬成产品形态（只借信息架构/交互原则）
- ❌ 让 HTTP API 成为 Agent 主入口（应走 tools）
- ❌ 自造任务/通知/审批/调度中心（用 DSH 原生）
- ❌ 为了「好看」先做 UI，而 Agent 还不会用

---

## 八、下一步建议

先做 **P0 的 1–4**：Service + 三个工具 + prompt + 一个技能。
做完后在当前 DSH 会话里直接验证「不打开面板也能查店/采集/看差异」；
然后再接定时/审批，最后才是商品翻页、淘宝闪购、写动作。

这样产品形态始终是：**DSH 是产品，插件是能力；人说话，Agent 干活，面板只看画面。**
