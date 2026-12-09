# 多店弹窗/IM 会话的识别、激活与身份绑定

> 2026-11-04 · 对「多开时 IM/客户回复弹窗分不清属于哪家店」的需求梳理。
> 本文是分析与设计，不包含实现。

## 一、把描述拆成四件事

1. **有些功能会自己弹窗**：IM 客户回复、聊天窗口、部分平台操作会打开新的浏览器窗口/标签，而不是停在主页面。
2. **弹窗要提前识别并主动激活**：不能等用户发现它；最好在登录/进店后就知道「这家店有 IM 入口」，需要时主动打开并挂到这家店的画面里。
3. **弹窗要约束到对应商家的浏览器画面**：不能作为独立 OS 窗口漂浮，否则多开时窗口堆叠、切错店。
4. **弹窗要绑定身份**：同一套后台、同样标题的弹窗，必须能回答「它是 mw-11 还是 mw-17 的」。

## 二、核心问题：三个「身份」不能混

| 身份 | 例子 | 稳定性 | 用途 |
|---|---|---|---|
| **我们的逻辑店铺 ID** | `mw-11` / `mw-17` | 稳定，随插件生命周期 | **界面分组、输入路由、审计的主键** |
| **平台门店 ID** | 美团 `<POI_ID>`、淘宝闪购 `<SHOP_ID>` | 稳定，平台侧 | 跨平台对账、平台数据关联 |
| **运行时 target/进程** | CDP `targetId`、PID、profile 目录 | 每次启动会变 | 运行时定位，不能当业务主键 |

**结论：弹窗绑定到「逻辑店铺 ID（mw-xx）」为主键；平台门店 ID 作为辅助对账；CDP targetId 只做运行时句柄。**
不要用窗口标题/URL 绑定——多店同 URL、同标题是常态。

## 三、推荐模型：每店一个 Target Registry

```
Store (mw-11, platformStoreId, profileDir, browserPid)
  └─ targets[]
       ├─ { targetId, kind: main,  url, title, active }
       ├─ { targetId, kind: im,    url, title, opener, active }
       └─ { targetId, kind: popup, url, title, opener, active }
```

- 每个店铺的浏览器进程/profile 只属于该店；
- 通过 **浏览器级 CDP**（不是页面级）监听：
  - `Target.setDiscoverTargets`
  - `Target.targetCreated` / `Target.targetDestroyed`
  - `Target.attachedToTarget` / `Target.detachedFromTarget`
  - 页面级 `Page.windowOpen`（辅助判断弹窗来源）
- 任何新 target 先按「它属于哪个 browser/profile」归到 store，再按 `opener` 和 URL 归为 `im` / `popup` / `main`；
- `targetId` 会变，所以 Target Registry 是**运行时缓存**，不写入 stores.json 的持久业务字段。

## 四、弹窗怎么「约束进画面」

三种候选：

| 方案 | 做法 | 评价 |
|---|---|---|
| **A. target 级附加画面（推荐）** | 把弹窗 target 作为该店 canvas 的第二个 surface/标签；帧流、输入都路由到该 target | 真正把弹窗收回店铺画面；需要支持多 target 帧流 |
| B. 主页面内嵌 iframe | 把弹窗 URL 塞回主页面 | 平台通常禁止/破坏登录态，不可靠 |
| C. OS 窗口捕获 | 用窗口句柄截屏 | 与 DSH 插件形态冲突，且多开时窗口标题一样 |

**推荐 A**：UI 上每家店显示「主页面 / IM 会话」两个 tab（或浮层），用户永远只在店铺卡片内操作。

## 五、主动识别与激活

1. **已知入口探测**：每个平台适配器登记「IM/客服入口」的 URL 或页面按钮（如美团 `imworkbench` / 客服浮层）；
2. **登录后探测**：店铺进入 running/登录完成后，在后台检测入口是否存在；
3. **主动打开**：需要时点击入口或直接打开 IM URL，等待 target 出现；
4. **绑定**：target 出现后立即归到该 store，打到 `im` kind；
5. **界面提示**：店铺卡片显示「IM 会话 1」，点击切到该 target，不打开系统窗口。

## 六、必须处理的边界

- **原生对话框**（`alert/confirm/prompt`）走 `Page.javascriptDialogOpening`，不是新 target；
- **文件选择器**（上传图片/合同）走 `Page.setInterceptFileChooserDialog`，不能当 IM 弹窗；
- **弹窗被拦截**：如果 target 未出现在预期 store 下，界面明确显示「未绑定弹窗」，不要静默归到最近店铺；
- **弹窗关闭/重开**：targetId 变化，需要重新绑定并保留「IM 会话」语义；
- **同一 URL 多店**：只能用浏览器进程/profile 归属判断，不能靠 URL；
- **输入与剪贴板**：输入必须路由到当前激活 target；剪贴板读取也必须带 storeId，避免串店。

## 七、验收标准

1. 两家店同时打开 IM 弹窗（URL/标题相同），面板显示两个独立入口，分别标注 `mw-11` / `mw-17`；
2. 在 mw-11 的 IM 输入框里输入，mw-17 的 IM 不受影响；
3. 弹窗出现后 N 秒内自动绑定到对应店铺；未绑定时有明确提示；
4. 弹窗关闭/重开，target registry 更新，界面不丢店铺归属；
5. 采集/截图/输入三条链路都只作用于绑定的 target。

## 八、实现优先级

- **P0**：Target Registry + 弹窗发现 + 归属到 `mw-xx` + 界面标注（先不要求帧流）；
- **P1**：target 帧流 + 输入路由 + 每店 IM tab；
- **P2**：主动探测/打开 IM 入口、原生对话框/文件选择器处理；
- **P3**：把 IM 会话接入客户回复/告警/动作能力。

## 九、主动激活：登录后自动 ensure IM target（不是等用户点）

IM 不是「用户想起来才打开的弹窗」，而应是**登录后自动常驻的后台 target**；用户只决定要不要看它。

### 9.1 生命周期

```
store running
  → 登录成功检测（URL/title/cookie）
  → ensureImTarget(store)
      1. Target Registry 里已有 im target 且健康 → 复用
      2. 没有 / 404 / 被关 → 用浏览器级 CDP Target.createTarget 打开 IM URL
      3. attachToTarget，登记到该 store 的 targets[]（kind=im）
      4. 后台保持存活，开始记录网络/会话数据（只读）
  → 登录失效 → IM target 标记 stale，登录恢复后重新 ensure
  → 浏览器重启 → registry 清空，重新 ensure
```

### 9.2 美团的具体入口

仓库已确认（`lib/im-send.js` / `lib/im-window.js`）：

```
https://shangoue.meituan.com/imworkbench/home?appId=4&clientType=150006#/im/page/workbench/reception
```

- target 判定：URL 含 `imworkbench` / `im/page`；
- 404/空白：关闭后重建；
- 创建后不弹 OS 窗口：headless 下用 `Target.createTarget(..., background:true)`，或创建后不 attach UI；
- 同一 store 只允许一个 IM target，重复创建先复用。

### 9.3 为什么要「后台常驻」

- IM 页面自身可能维持 WebSocket/长轮询，只有页面活着，消息/会话数据才连续；
- 用户不需要每天先点一次「打开 IM」；
- 面板只决定「是否显示这一路画面」，不决定「是否运行」；
- 数据可在后台沉淀为 `im_sessions / im_messages / im_events`，后续做未读、待回复、告警。

### 9.4 收敛与展示

- **收敛** = 把 IM target 绑定到 store，不产生独立窗口/标签；画面只在用户切到「IM」时渲染；
- 网格卡片显示 `IM · 未读 N` 徽标，不默认占半屏；
- 单屏/全屏用「主页 / IM」切换按钮；分屏是可选增强；
- 用户手动开关只影响**显示**，不影响后台 target 存活（除非用户明确「关闭 IM 常驻」）。

### 9.5 必须防的坑

- **登录前不要开**：未登录时打开 IM 会反复跳登录/风控；先检测登录成功；
- **失败退避**：ensure 失败按 5s/15s/60s 退避，不要循环创建 target；
- **资源上限**：每店最多 1 个 IM target，全局限制总 target 数；
- **只读**：自动激活只做页面/网络采集，不自动回复、不自动点「已读」；
- **数据边界**：会话内容只落本地；后续上传/分析需用户授权；
- **平台差异**：IM 入口、URL、404 判定按平台适配器配置，不写死在主流程。

### 9.6 实施拆分

- **P0（已实现）**：登录后自动 ensure IM target + `im` 状态徽标（`ready / ensuring / error / not_supported`）；不渲染画面、不做输入路由；
- **P1（已实现）**：IM target 帧流（单画面切换 + 单屏/全屏左右分屏）+ 客户端 `IM / 主页` 按钮 + 输入路由到当前 target；分屏右栏坐标换算后也支持点击/滚轮/键盘（input event 带 `target:'im'`）；
- **P2（部分实现）**：IM 会话概览采集（总会话/未读/接待中 + 最近 8 条，只读，每 60s 刷新）+ 徽标未读/接待中提示 + 概览历史/变化事件；当前**已打开会话**的最近 80 条消息只读抓取（不会自动点开会话，避免改已读）；未做全量逐条历史、实时推送、主动告警；
- **P3**：分屏/浮层、自动回复（需审批，另议）。

### 9.7 P0 实际实现（2026-11-04）

- 触发：`launch()` 进入 running 后 2.5s；页面导航后若已登录也会补一次；
- 入口：美团 `imworkbench/home?...`；
- 打开方式：主页面 `window.open(imUrl, '_blank')`（不用浏览器级 `Target.createTarget`，避免 headless 下浏览器退出）；
- 绑定：从 `http://127.0.0.1:<debugPort>/json/list` 找到 `imworkbench` page target，登记为 `session.im`；
- 状态：`{status, targetId, url, title, activatedAt, lastError, attempts}`，随 `/state` 和 WS 下发；
- 保活：已有 target 直接复用；失败按 5s/15s/60s 退避，最多 3 次；登录页不开、不重试；
- 边界：一个店最多一个 IM target；只读，不自动回复/已读；
- 验证：6 家美团店全部 `ready`，淘宝闪购店 `not_supported`，店铺均保持 running。

> P0 只解决「自动开 + 绑定 + 状态」；画面/输入/数据采集在 P1/P2。

> 一句话：**用 mw-xx 当业务主键，用 profile/PID 当归属依据，用 targetId 当运行时句柄；弹窗不是新窗口，而是这家店的一个新 target。**
> **IM 的默认形态是「登录后自动常驻的隐藏 target」，不是「用户点开的窗口」。**
