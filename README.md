# 当班-外卖管理聚合中心（Dangban · Delivery Management Hub）

一个 DeepSeek Harness 插件：把「一家店 = 一个独立浏览器进程 + 一份独立登录态」做进同一个面板，
让美团 / 淘宝闪购（原饿了么）/ 京东秒送 / 抖音外卖等商家后台的多家门店**同时在线**，并在 Harness 或浏览器重启后
**自动恢复各自的登录态**；同时集中管理**渠道账号**（含对外品牌名、账号与登录方式）与**发货物理门店**
（地址、联系人），支持按平台或按发货门店聚合查看。

> 实际效果取决于商家后台自身的登录策略；插件提供的是浏览器级隔离与持久化，不破解、不代理登录。

## 能力文档

- [能力 Wiki](docs/CAPABILITY-WIKI.md)
- [DSH 插件能力登记 Base](docs/DSH-PLUGIN-BASE.md)
- [能力归档与 Skill 化缺口审计](docs/CAPABILITY-SKILL-GAP-AUDIT.md)
- [商品复制与审查 Skill](../skills/account-copy-audit/SKILL.md)
- [财务结算导出 Skill](../skills/finance-export-ops/SKILL.md)
- [活动加入 Skill](../skills/activity-join-ops/SKILL.md)
- [商品批量运营 Skill](../skills/product-batch-ops/SKILL.md)
- [门店批处理 Skill](../skills/store-batch-ops/SKILL.md)
- [平台治理 Skill](../skills/platform-governance-ops/SKILL.md)
- [推广预算 Skill](../skills/promotion-budget-ops/SKILL.md)
- [ERP 桥 Skill](../skills/erp-bridge-ops/SKILL.md)
- [平台经营能力内核](docs/PLATFORM-CAPABILITY-KERNEL.md)
- [能力内核路线图（结合飞书 Base）](docs/PLATFORM-KERNEL-ROADMAP.md)
- [动作原语](docs/ACTION-PRIMITIVES.md)
- [Base 原语对账](docs/BASE-PRIMITIVE-GAP.md)
- [Base 原语分组](docs/BASE-PRIMITIVE-TRIAGE.md)
- [Base 原语决策表](docs/BASE-PRIMITIVE-DECISIONS.md)
- [Base 数据可信度校验](docs/BASE-TRUST-AUDIT.md)
- [Base 原语代码核对](docs/BASE-CODE-VERIFICATION.md)
- [Base 原语路径实测](docs/BASE-PRIMITIVE-LIVE-PROBE.md)
- [技术规范表](docs/TECHNICAL-SPEC.md)
- [ERP 销售导入契约](docs/ERP-SALES-INGEST.md)
- [用户行为遥测与热力图](docs/UX-TELEMETRY.md)
- [画面挂载点审计](docs/FOCUS-FRAME-AUDIT.md)
- [渠道账号画面审计](docs/CHANNEL-FRAME-AUDIT.md)
- [佛山热销活动审计](docs/DISCOUNT-AUDIT-FOSHAN.md)
- [活动缺口扫描](docs/ACTIVITY-GAP-SCAN.md)
- [活动加入预览](docs/ACTIVITY-GAP-JOIN-PREVIEW.md)
- [平台加入活动接口契约](docs/ACTIVITY-JOIN-CONTRACT.md)
- [P3 两测试门店验收](docs/P3-TEST-TWO-STORES.md)
- [P3 活动加入审查与沉淀](docs/P3-ACTIVITY-JOIN.md)
- [mw-18 灰度记录](docs/P3-GRAY-MW18.md)
- [P3 最终交接](docs/P3-HANDOVER.md)
- [账户商品复制工作流](docs/ACCOUNT-COPY-WORKFLOW.md)
- [账户复制视觉审查](docs/ACCOUNT-COPY-VISUAL-REVIEW.md)
- [账户复制全量审查](docs/ACCOUNT-COPY-FULL-AUDIT.md)
- [账户复制逐字段审查](docs/ACCOUNT-COPY-FIELD-AUDIT.md)
- [财务/结算导出工作流](docs/FINANCE-EXPORT-WORKFLOW.md)
- [复制商品店内分类审查](docs/ACCOUNT-COPY-TAG-AUDIT.md)
- [客村店销量 30/60/90 天](docs/MW18-SALES-30-60-90.md)
- [ERP 销售缺口扫描](../.mwall-dev/ERP-SALES-GAP-2026-11-09.md)
- [原语吸收历史](docs/PRIMITIVE-ABSORPTION.md)

## 它解决什么问题

| 传统做法 | 本插件 |
| --- | --- |
| 同一个 Chrome 里登录 A 店，再登 B 店 → 后者把前者顶掉 | 每店一个独立 Chromium 进程 + 独立 `--user-data-dir`，cookie / localStorage 互不影响 |
| 用不同浏览器或隐身窗口 → 记不住登录、窗口乱飞 | 每个 profile 落盘持久化，重启后仍是登录态；画面统一收进 Harness 大屏 |
| 无法确认「哪个进程对应哪家店」 | 每店一个稳定**逻辑 PID**（`MW-01`…）并显示真实 OS PID、DevTools 端口、页面标题 |

## 功能

- **独立进程 + 独立登录态**：每家店铺拥有独立 Chromium 进程与 profile 目录；「清空登录态」只影响该店。
- **大屏网格**：1 / 2 / 3 / 4 列布局，任意多家店并列；自动启动开关，打开面板即恢复上次的店铺墙。
- **实时画面**：通过 CDP `Page.startScreencast` 把 1440×900 画面以 JPEG 帧推到前端 `<canvas>`，页面变化才出帧，静态页不耗流；重开大屏会补发最近一帧。
- **完整输入**：鼠标（左/中/右键、拖拽、滚轮）、键盘、中文输入法（IME 选词后 `Input.insertText` 注入）、粘贴。
- **渠道店铺登录管理器**：为每家店登记平台、登录账号、登录方式、手机号/门店编号、**平台门店 ID**、备注，以及**用户自定义的对外品牌名称**；密码单独保存且**永不回传前端**；「填充账号 / 填充密码」一键把登记内容通过 CDP 输入到画面里当前聚焦的输入框。
- **登录态 ↔ PID 关联**：每个渠道的登录态保存在独立 profile 目录；启动时通过浏览器级 CDP `SystemInfo.getProcessInfo` 取浏览器进程 PID 并登记（停止后保留最近一次、重启刷新），形成「渠道账号 → profile 目录 → 登录态持有进程」的可追溯关联。
- **平台门店 ID 机器人采集**：打开任意账号的门店信息页可「记住当前页面」（按平台保存），之后同平台账号登录后一键「采集门店ID」，自动导航并扫描同源 iframe 文本得到候选，点选即可登记。
- **采集配方（P0）**：内置美团「门店资料」「经营概览」两条只读配方，一键采集门店ID/名称/地址/营业时间/公告/营业状态与营业额/订单数等指标；结果按页展示、可复制、可应用平台门店ID，并保留一份 latest 快照。配方可通过 `PUT /recipes/:platform` 覆盖。
- **网络 JSON 采集 + 定时快照（P1）**：配方字段可走 `layer:"network"`（`urlPattern` + `path`）直接取 XHR/fetch JSON；`network-sniff` 可只读发现页面接口，便于为未知平台写配方；支持按店铺定时采集（间隔 5–1440 分钟）、历史快照（最近 50 份）与最近两份的字段级差异。
- **剪贴板桥接**：嵌入浏览器里选中的内容可一键复制到系统剪贴板（再用配置页粘贴）；从配置页复制的内容也可粘贴到画面里。
- **发货物理门店管理**：维护门店名、地址、联系人、电话、备注；一个物理门店可挂载多个渠道账号，也可以完全解耦；删除物理门店只解绑、不删渠道。
- **聚合视图**：登录管理器支持「按平台」或「按发货门店」聚合显示，也可不分组；改品牌名/挂载关系后两种视图实时同步。
- **店铺管理**：新增/编辑/删除、平台预设自动填入口、启动/停止、重载、后退、打开当前 URL。
- **可观测**：真实 PID、DevTools 端口、页面标题与当前 URL、运行状态、错误原因。
- **值班台交互（吸收 mtm-design）**：左侧「全部渠道 / 物理门店 → 渠道 / 未绑定 / 平台」范围轨 + 搜索 + 状态筛选；顶部上下文条（范围、数据截至、采集全部、刷新）；主模式分为 **今日 / 店铺 / 画面**。今日页用最近采集快照汇总营业额、有效订单、待处理与平台分布；店铺页保留渠道/物理门店管理；画面页保留网格/单屏/全屏。所有筛选作用于三页，范围持久化。
- **跨店聚合看板**：今日页底部按「物理门店 / 平台」分组，汇总渠道数、已采集/总数、营业额、有效订单，按营业额降序并带占比条；物理门店组与平台组均可点击应用范围筛选（未绑定单独分组），数据来自 latestCollections，不额外请求。
- **物理门店下钻**：聚合看板物理门店行末「详情」打开门店明细弹窗，展示地址/联系人、渠道/运行/采集/营业额/订单汇总与各渠道明细（按营业额降序）；行本身仍应用范围筛选，未绑定组也可下钻。
- **商品工作台（全量 + 批量真实写）**：商品身份页打开「商品工作台」，从 API 分页拉全量商品（不受平台 50 行页面限制）；支持门店/关键词/类目/上下架/库存/价格筛选、50 条分页、多选/全选本页；批量改价、改库存、上架、下架、标签/分类轴添加/替换/移除均二次确认后直接写美团后台（`updatePrice` / `batchUpdateSkuStockWithSpu` / `batchSetSellStatusWithSpecificErrorInfo` / `batchUpdateMultiTag`），返回按门店的成功/失败结果并刷新。已用店铺做幂等写验证（改回原价/原库存返回成功）；标签写基于平台 tagList 解析名称→ID，并支持单店标签选择器（多店手输）；标签幂等验证已通过（对现有标签 add，回读不变）。「写入记录」保留最近 100 条批量写日志，支持 price/stock/shelf 回滚（恢复 beforeItems 原值），tag 暂不支持回滚。price/stock/shelf 写后按受影响 SPU 增量刷新本地快照（uniDetail，并发 4）并回读校验；tag 回读标签列表；属性写回读 categoryAttr；所有写操作统一返回 expected/actual/ok verification。工作台/属性弹窗展示回读通过数、失败项与快照刷新失败，并支持失败项重试。状态语义修正为 sellStatus 0=在售、1=下架。审批是可选能力：默认关闭，关闭时直接写；打开单一全局审批开关后，批量写提交审批队列，批准后才执行并生成日志。新增「属性」批量编辑：按首行商品加载 categoryAttr schema/可选值，支持多选与自由文本，只提交修改过的属性，经 `/products/attributes` 逐商品全量 uniSaveOrUpdate 写平台；审批开启时属性写禁用。商品类目属性已完成全量 payload 幂等验证。
- **商品身份（跨店商品聚合）**：主模式新增「商品身份」页，同步各店商品后按规范化商品名聚合；KPI 显示跨店同款组、单店组、跨店商品数与覆盖门店，支持搜索、全部/跨店/单店筛选、展开各店价格/库存明细。展开跨店组可加载语义相似候选（bigram 相似度），按候选「归并」写入本地 `product-aliases.json`，聚合页按别名合并，并支持撤销归并；新增「归并建议」弹窗，按相似度阈值列出候选，单行/全部归并均二次确认后串行本地写入。商品页所有请求跟随当前范围（all/平台/物理/未绑定），支持导出当前范围归并后的商品组主数据、SKU 级明细；「导出设置」支持字段预设/逐列自定义、关键词/类目/单店筛选（CSV/JSON），并记住上次配置、保存命名模板（Host 后端同步，localStorage 回退）；「模板管理」支持应用/删除、模板 JSON 导入/导出；「导出历史」记录每次导出的层级/格式/行数/字节/范围/筛选，支持格式/层级/关键词/日期范围筛选、分页与滚动自动加载、刷新/清空，并可把筛选保存为本地视图；「管理视图」支持视图应用/上移下移/重命名/删除。新增商品健康分析（价格不一致/缺货/上下架不一致/覆盖不足、类目筛选）与缺货/下架跨店对比视图（各店价格/库存/状态）。不写平台、不发请求轮询（批量写仅限用户在工作台确认后）。
- **门店分析**：主模式新增「门店分析」页，Host 计算门店分数 A/B/C/D（评价分、曝光、下单率、缺货率、违规惩罚），并从美团流量分析页同步曝光人数/入店率/下单率/主要渠道；页面显示 KPI、按分数排序门店卡片、等级筛选；「同步流量」逐店抓取（可能 60–90 秒）。每店「明细」展示分数构成/扣分项、流量历史表格与 SVG 趋势图（曝光/入店率/下单率切换）。「自动流量快照」支持启用每日定时、指定 HH:mm；Host 每分钟检查一次，当天到点且未跑过时逐店同步并写入历史。数据源 `/analytics/stores`、`/traffic/sync`、`/traffic/history`、`/traffic/schedule`。
- **趋势对比**：今日页新增今日 vs 昨日营业额/订单/已采集变化（含百分比）和近 7 天趋势列表/柱；数据来自 `/aggregate/history`，按本地日期取每店当天最新快照；跟随当前范围（all/物理门店/未绑定/平台）过滤，仅范围变化/刷新请求。
- **原语 → 配方种子目录**：`tools/import-primitives.mjs` 离线把 mtm 仓库的 70 条动作原语规范化为只读目录（36 条 read，排除 34 条写动作），带入口/API/模块线索/verify 缺口/source commit；只生成候选，不自动上线。详见 [docs/PRIMITIVE-ABSORPTION.md](docs/PRIMITIVE-ABSORPTION.md) 与 [recipes/README.md](recipes/README.md)。
- **配方前置点击步骤**：配方页支持 `steps:[{type:'click',selector|text|contains,waitMs}]`，可在提取前打开消息抽屉/切 tab；已用于 `notice-center`（平台消息完整抽屉）。
- **分页 + DOM 列表**：配方支持 `pagination:{maxPages,next,list}`，点击下一页并合并列表项（`dedupeKey` 去重）；30 页上限、disabled/无新增项自动停止。详见 [docs/RECIPE-PAGINATION.md](docs/RECIPE-PAGINATION.md)。
- **多店弹窗/IM 绑定分析**：弹窗应绑定到逻辑店铺 `mw-xx`，用 profile/PID 判断归属、targetId 当运行时句柄；不要把 IM 弹窗当独立 OS 窗口。详见 [docs/MULTI-STORE-POPUP-BINDING.md](docs/MULTI-STORE-POPUP-BINDING.md)。
- **IM 常驻 P0 + 最小切换 P1**：登录后自动用主页面 `window.open` 打开美团 IM 工作台，登记为该店的 `im` target；`/state` 与 WS 下发 `im:{status,targetId,url,title,activatedAt,lastError,attempts,summary}` 和 `activeTarget`；客户端显示 IM 徽标 + 可点击 `IM / 主页` 按钮（`POST /stores/:id/target`），画面与输入路由到当前 target。**分屏**：`POST /stores/:id/split`、`layout:'split'`、WS `im-frame`；Client 单屏左右两栏，右栏 IM 可点击/滚轮/键盘输入（坐标含 letterbox 换算，input event 带 `target:'im'`）。
- **IM 只读概览 P2**：IM target 就绪后每 60s 抓一次会话概览（总会话/未读/接待中 + 最近 8 条），只读、不发送、不改已读；`GET/POST /stores/:id/im-summary`，客户端在 IM 徽标上显示未读/接待中。
- **IM 概览历史/变化事件**：每次采集追加一条快照（最多 100 条），未读数上升/最近会话最后消息变化时记录事件（最多 50 条）；`GET /stores/:id/im-history`，`im.events` 随状态下发最近 5 条。
- **IM 当前会话消息（部分）**：`GET/POST /stores/:id/im-messages` 只读抓取当前已打开会话的最近 80 条消息；未打开会话时返回 0 条（不会自动点开会话，避免改变已读状态）。Client「IM 消息」弹窗可查看最近 80 条、客户/商家左右分列、时间/未读标记，支持打开时刷新。
- **IM 新消息/未读提醒**：Host 每 30s 对比最近 8 个会话，生成 `message`/`unread` 变化事件；已打开会话另用 CDP `Runtime.addBinding` + DOM MutationObserver 实时上报新消息（带方向）。Client 首次建立 baseline 不补弹，后续按**每个店铺独立**的「提醒：全部/客户/商家」过滤并合并成一条 toast（「IM 新消息 · 昵称：内容」/「IM 未读 +N」），按 storeId 去重。过滤控件常驻单屏/全屏工具栏并与 IM 消息弹窗同步；配置通过 `POST /stores/:id/im-event-filter` 持久化。点击提醒会选中最新消息店铺、进入单屏，并在 IM ready 时切到 IM 画面。
- **IM 消息历史落盘**：实时/抓取到的消息追加到 `<dataDir>/im-message-history/<storeId>.json`（最多 1000 条，0600），按方向+时间+文本去重；`GET/POST /stores/:id/im-message-history` 查询/刷新。仅本地保存，不发送、不改已读。
- **IM 图片素材**：消息里的实际图片下载到 `<dataDir>/im-media/<storeId>/<sha24>.<ext>`（0600，单图 15MB 上限），归档记录 `mediaId/file/path/url/contentType/bytes`；`GET /stores/:id/im-media/:file` 同源读取。Client「IM 消息」显示 160×120 缩略图，点击打开大图预览；失败图退回 `[图片]` 文本。
- **IM 资料库**：Client「IM 资料」弹窗含「历史 / 图片」两 tab；历史支持关键词、方向、会话筛选、分页加载（offset/hasMore）和刷新（`GET /stores/:id/im-message-history`），图片 tab 支持按会话/方向筛选、单图下载（`?download=1`）、素材清单导出（`/im-images/export`）并复用大图预览。只读，不自动点开会话、不发送、不改已读。
- **全屏分屏**：单屏及全屏/immersive 都支持左右两栏；右栏 IM 可点击/滚轮/键盘（`target:'im'`），Esc/退出全屏逻辑不变。
- **财务结算聚合**：主模式新增「财务结算」Tab，选择日期后一键拉取所有美团门店；逐店导出结算/待结算账单、每日入账、账户流水、平台异步导出记录、财务统计、发票/税务文件。批量任务持久化到 `finance-jobs.json`，完成后自动落 `finance-exports/all-stores-<from>_<to>/summary.json` 与 `stores.csv`；支持 Agent 工具 `merchant_wall_finance_export_all` / `merchant_wall_finance_export_jobs`。详见 [docs/FINANCE-EXPORT-WORKFLOW.md](docs/FINANCE-EXPORT-WORKFLOW.md)。
- **可选 ERP 桥（只读）**：主工具栏「ERP 桥接」用于配置**使用者自己的** ERP MCP 地址与凭据，测试连接并读取工具列表；不内置任何商户域名、门店、POI 或业务数据。地址、凭据、仓库路径均由配置/本机凭据提供，Key 不回传前端。默认 `read_only`。
- **销售对账检查器（只读 CLI）**：`tools/check-erp-sales.mjs` 读取美团商家后台导出的订单商品 CSV，按「订单编号 + 商品SKU」与 ERP 销售单对比，检查漏单、数量/实付金额差异、门店映射与 POI 歧义。ERP 地址通过 `ERP_BASE`/`--base` 提供，不写死。只读，不写 ERP/平台。

## 安装

1. 确认本机有 Chromium 内核浏览器（Windows 自带 Edge 即可；Chrome 更好）。
2. 在 Harness 中安装本目录（`plugin_manager` → install bundle，目标是本包目录）。
3. 左侧栏出现「当班-外卖管理聚合中心」图标，点开即可。

## 使用

1. 点「新增店铺」：选平台（自动填入口 URL）→ 填店铺名 → 保存。
2. 点卡片上的「启动」：插件为该店拉起独立 Chromium；首次会显示商家后台登录页。
   - 账号密码登录：直接在大屏画面里点输入框、输入。
   - 扫码登录（如平台支持）：画面里就是二维码，手机扫即可。
3. 登录后继续添加下一家店；每家的登录态都写进各自的 profile 目录。
4. 关闭 Harness 或重启电脑后再次打开面板：已「自动启动」的店会重新拉起并保持登录；
   未自动启动的店手动点启动即可。
5. 「清空登录态」= 停掉该店浏览器 + 删除它的 profile 目录 + 重启，仅影响这一家店。

### 渠道店铺登录管理器

面板顶部切到「登录管理器」Tab，里面有两个子 Tab：**渠道账号** 与 **物理门店**。
关系模型：一个物理门店可挂载多个渠道账号；一个渠道账号最多挂一个物理门店；两边都可解耦。

> 文档示意图里的店铺名/品牌名/门店名都是示例；实际名称在面板内「编辑渠道信息 / 编辑门店」里修改即可。
> 渠道的 **店铺名称、平台、入口 URL、对外品牌名、发货门店、账号与登录方式** 全部可配置。

![渠道账号与发货门店模型](docs/model-channels-physical.png)

**渠道账号**（按平台聚合 / 按发货门店聚合 / 不分组）：

1. 为每家店点「编辑资料」：登录账号、登录方式（账号密码 / 手机验证码 / 扫码 / 其它）、
   手机号、门店编号、备注、**对外品牌名称**、**发货门店**（可留空 = 解耦）；保存后写在本机 `stores.json`（不含密码）。
2. 点「设置密码」录入密码；密码保存在 **Harness 凭据服务**（没有该服务时回退到本机
   `secrets.json`，权限 600），前端只显示「已保存 / 未保存」，任何 API 都不回传明文。
3. 登录时先在大屏画面点一下账号输入框，再点行内「填充账号」，账号会通过 CDP 直接键入
   该输入框；点密码框后「填充密码」同理。密码不经过 Harness 页面。
4. 「清空密码」只删除该店的密码记录。

**平台门店 ID**：在某个账号的嵌入浏览器里打开该平台的「门店信息」页 → 编辑渠道信息 →「记住当前页面」；
之后同平台的其它账号登录后点「采集门店ID」，插件会跳到该页并扫描出候选门店 ID，点候选即可填入并保存。

**剪贴板**：在画面里选中文字后按 Ctrl+C 或点「复制选中」，内容会进系统剪贴板，可直接粘贴到配置页；
反过来从配置页复制后，点一下画面再 Ctrl+V 可按文本注入网页。

**物理门店**：新增/编辑门店名（必填）、地址、联系人、电话、备注；列表显示关联渠道数。
删除物理门店时只解除关联（相关渠道账号保留且变为「未绑定」）。

**聚合**：渠道账号视图的工具条可切换「按平台 / 按发货门店 / 不分组」，并支持搜索；
点物理门店的「关联渠道数」可直接切到渠道视图并按该门店过滤。

### 网格 / 单屏两种视图

交互设计见 [docs/INTERACTION.md](docs/INTERACTION.md)，总览图：

![两种交互模式](docs/interaction-overview.png)

- **网格模式（默认）**：总览、批量启停，每张卡片第一个高亮按钮是「⛶ 聚焦」，双击画面也可进入。
- **单屏聚焦**：顶部店铺选择器（色点 + 店名 + 状态 + 逻辑 PID，可横向滚动，`‹ ›` 或键盘 `←/→`、`1-9` 切换）
  + 占满宽度的大画布 + 同一套工具条；`Esc` 或「返回大屏」退出。模式与当前店铺会被记住。
- **全屏**：单屏聚焦里点「⛶ 全屏」，隐藏 Harness 侧栏/标题与面板自身 chrome，只留画布 + 悬浮工具条
  （鼠标移动出现、2.5 秒自动淡出；右上角常驻「退出全屏」按钮；`Esc` 也可退出）。

![全屏模式](docs/interaction-fullscreen.png)

## 数据与隔离（重要）

| 内容 | 位置 |
| --- | --- |
| 店铺清单（渠道账号/品牌名/挂载关系/账号资料）与物理门店清单 | `<Harness profile 目录>/merchant-browser-wall/stores.json`（version 2） |
| 每家店的浏览器 profile（cookie / localStorage / 缓存） | `<Harness profile 目录>/merchant-browser-wall/profiles/<店铺 id>/` |
| 商店登录密码 | Harness 凭据服务；不可用时回退 `<dataDir>/secrets.json`（权限 600） |
| 运行期进程登记（用于清理残留进程） | `<Harness profile 目录>/merchant-browser-wall/.runtime.json` |

Windows 默认 profile 目录为 `C:\Users\<你>\.dsh\profiles\desktop\`。

### 凭据键与启动安全（2026-11-03 事故后）

- 本插件写入 Harness 凭据服务的键固定为 `merchant-browser-wall/<sanitize(storeId)>`，例如
  `merchant-browser-wall/mw-11`；两段均满足 `^[a-z][a-z0-9-]*$`。
- 修复前写入的 `merchant-browser-wall/store/mw-11/password` 已被注释在 `.credentials.yaml` 中；
  **不要取消注释**，旧密码无法安全迁移，请在「设置密码」里重新录入。
- 每次真实写密码前会备份 `.credentials.yaml` 到 `.credentials.yaml.bak-<timestamp>`；非法键会被拒绝并返回 UI 错误。
- 迭代/验收必须运行：
  ```powershell
  node tools/test-credential-keys.mjs
  node tools/audit-credentials.mjs
  ```
  审计必须输出 `OK: no active credential record violates the key grammar.`。
- 安全迭代原则见 [docs/SAFETY-ITERATION.md](docs/SAFETY-ITERATION.md)。

- 每个店铺的浏览器都以 `--user-data-dir` 指向自己的目录，**默认 headless**，不弹窗口。
- 浏览器只监听 `127.0.0.1` 上的随机 DevTools 端口（`--remote-debugging-port=0`），不对外网开放。
- 登录 cookie 就存在这些 profile 目录里，和普通 Chrome 一样是本机文件；**不要把这些目录交给他人**。
- 删除某家店会连它的 profile 一起删除；想要保留登录态时请先备份对应目录。

### 关于「会话型 cookie」

不少后台登录后下发的是**没有 expires 的会话 cookie**，Chromium 重启就会丢弃。为了让「重启后仍保持登录」
真正成立，插件会在店铺运行期间（每 45 秒、以及停止/卸载前）通过 CDP 把这些会话 cookie **续期为 30 天持久
cookie**。这只会改本插件专用 profile 里的 cookie，不影响其它浏览器；如果你希望某些站点关闭页面即退出登录，
本插件不适合承载这类站点。手动触发接口：`POST /merchant-wall/api/stores/:id/persist-login`。

## 可配置项（环境变量）

| 变量 | 作用 |
| --- | --- |
| `DSH_MERCHANT_WALL_BROWSER` | 指定 Chromium 内核浏览器可执行文件路径（默认自动探测 Chrome / Edge / Brave / Chromium） |
| `DSH_MERCHANT_WALL_DIR` | 覆盖数据目录（默认见上表） |

## 架构

```
Harness Web UI (client.js)
  └─ <canvas> 画面 + 指针/键盘/IME
        │ 同源 WebSocket /merchant-wall/ws（二进制帧 + JSON 控制）
        ▼
Host 半 (index.js → wall-core.js)
  ├─ 店铺持久化 stores.json
  ├─ 每店一个 Chromium 进程（独立 --user-data-dir）
  ├─ 每店一条 CDP WebSocket
  │     Page.startScreencast → JPEG 帧
  │     Input.dispatchMouseEvent / dispatchKeyEvent / insertText
  └─ 同源 HTTP /merchant-wall/api/*（状态/增删改/启动停止/截图）
```

### HTTP API 摘要

`GET /merchant-wall/api/state`、`GET /merchant-wall/api/health`、`GET /merchant-wall/api/browser`、
`POST /merchant-wall/api/stores`、`PATCH|DELETE /merchant-wall/api/stores/:id`、
`PUT /merchant-wall/api/stores/:id/account`、`POST|DELETE /merchant-wall/api/stores/:id/secret`、
`POST /merchant-wall/api/stores/:id/fill`（`{field:'login'|'password'}`）、
`POST /merchant-wall/api/stores/:id/{start,stop,reload,back,autostart,clear,navigate,persist-login}`、
`GET /merchant-wall/api/stores/:id/frame`。

财务聚合：

`POST /merchant-wall/api/finance/export-all`、`GET /merchant-wall/api/finance/export-all`、
`GET /merchant-wall/api/finance/export-all/:id`、`POST /merchant-wall/api/finance/export`、
`POST /merchant-wall/api/finance/export-task`。

### WebSocket 摘要

- Client → Host：`{op:'attach'}`、`{op:'input', storeId, event}`、`{op:'ping'}`
- Host → Client：`{op:'inventory', stores}`、`{op:'state', store}`、二进制帧 `[0x01][seq u16][w u16][h u16][JPEG]`

## 常见问题

**启动时报「未找到 Chromium 内核浏览器」**
安装 Chrome 或 Edge；或设置 `DSH_MERCHANT_WALL_BROWSER` 指向 `chrome.exe` / `msedge.exe`。

**面板右上角显示「连接中…」或「连接已断开」**
先点「重新连接」。面板会把实际连接目标与 close code 显示在提示条里：
- 目标应是 `ws://127.0.0.1:<端口>/merchant-wall/ws`（桌面版页面本身在 `dsh-app://app/`，
  `hostOrigin` 由 Host 通过 `/state` 下发）；
- 若显示 `ws://app/...`，说明客户端脚本是旧版本，重新加载页面（Ctrl+R）即可。

**画面一直空白**
页面还在加载，或该页面禁止被自动化浏览器访问。先点「重载」；再不行用「打开当前 URL」在
系统浏览器里打开同一地址对照。部分平台对无头浏览器有额外校验，遇到时请反馈具体平台。
重开大屏时会自动补发最近一帧，不需要刷新页面。

**登录态没有保留**
确认是同一个店铺卡片（同一个逻辑 PID / profile 目录）；「清空登录态」会主动删掉它。
浏览器进程被强制结束后，极少数平台可能要求重新验证，重新登录一次即可。

**中文输入**
点击画面后用本机输入法正常输入，选词完成的内容会整段注入；若某个输入框依赖原生 IME 事件，
可以在面板输入框里输入中文后回车，同样会以文本注入方式送达。

## 卸载

在 Harness 插件管理中卸载本 bundle 即可；已生成的店铺清单与 profile 目录不会被自动删除，
如不再需要请手动删除 `<Harness profile 目录>/merchant-browser-wall/`。
