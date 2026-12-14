# 当班-外卖管理聚合中心 — 实现契约（Host ⇄ Client）

本文件是本次插件的唯一接口契约。Host 半 (`index.js` + `wall-core.js`) 与 Client 半 (`client.js`) 都必须严格按此实现。

## 产品目标

在 Harness Web UI 内提供一个「当班-外卖管理聚合中心」面板：
- 每个店铺 = 一个**独立的 Chromium 浏览器进程** + 独立持久化 profile 目录（`--user-data-dir`），彼此 cookie/localStorage 完全隔离；
- 每个店铺有稳定的**逻辑 PID**（`MW-01`, `MW-02` …，持久化），运行中同时显示真实 OS PID 与 DevTools 端口；
- 画布实时显示浏览器画面（CDP `Page.startScreencast` JPEG 帧），鼠标/滚轮/键盘/中文输入转发到对应浏览器；
- 登录态保存在 profile 目录，Harness 或浏览器重启后自动恢复；
- 大屏内多店网格并列：1/2/3/4 列布局切换。

## 文件与安装

插件包目录：`<workspace>/merchant-browser-wall/`

```
package.json          # dsh-merchant-browser-wall
cordis.patch.yml      # insert row id: merchant-browser-wall
index.js              # Host 半（apply）
wall-core.js          # Host 内核：进程/ CDP / 持久化 / HTTP / WS
client.js             # Client 半（浏览器内 React 页面）
locale/en.json zh.json
icon.svg
README.md
```

安装用 `plugin_manager install_bundle`（目录），不要手写 profile。

## Host HTTP API（同源，路径前缀 `/merchant-wall/api/`）

所有请求/响应 JSON（除帧图片）。错误：HTTP 4xx/5xx + `{ "error": "message" }`。

| 方法 | 路径 | body | 响应 |
|---|---|---|---|
| GET | `/merchant-wall/api/state` | – | `{ stores: StoreState[], physicalStores: PhysicalStore[], platformIdPages, latestCollections, browser: {ok, path, version?}, dataDir, hostOrigin, wsPath }` |
| GET | `/merchant-wall/api/health` | – | `{ ok, browser, dataDir, uptimeMs, stores, hostOrigin, wsPath, metrics }` |
| GET/PUT | `/merchant-wall/api/export-templates` | `{templates}` | `{templates,count}`（后端持久化导出模板，最多 10） |
| GET/DELETE | `/merchant-wall/api/products/export-tasks` | – | `GET {tasks,count,total,offset,hasMore,nextOffset}`（`?limit=20&offset=0&format=csv\|json&level=group\|sku&keyword=&from=&to=`）；`DELETE {ok:true}` |
| GET | `/merchant-wall/api/analytics/stores` | – | `{ rows:[{storeId,name,platform,state,revenue,orders,reviewScore,unread,productTotal,stockout,offShelf,score,grade,traffic}], updatedAt }` |
| GET/PUT | `/merchant-wall/api/traffic/schedule` | `{enabled?,time?}` | `{schedule:{enabled,time,lastRunDate,lastRunAt,lastStatus,lastError}}` |
| POST | `/merchant-wall/api/traffic/schedule/run` | – | `{results,analytics}`（手动触发一次调度，并写入 lastRun） |
| POST | `/merchant-wall/api/traffic/sync` | – | `{ results, analytics }`（逐店抓流量页，可能 60–90 秒） |
| POST | `/merchant-wall/api/stores/:id/traffic/sync` | – | `{ traffic }`（单店流量同步） |
| GET | `/merchant-wall/api/stores/:id/traffic` | – | `{ traffic }`（最近一次流量快照） |
| GET | `/merchant-wall/api/stores/:id/traffic/history` | – | `{ storeId, history }`（`?limit=30`，流量同步历史，最多 60 条） |
| GET | `/merchant-wall/api/products/workbench` | – | `{ workbench:{total,offset,limit,hasMore,rows} }`（全量商品分页；`?storeId=&keyword=&category=&status=on\|off&stockStatus=out\|low&minPrice=&maxPrice=&offset=&limit=`） |
| POST | `/merchant-wall/api/products/batch` | `{action:'price'\|'stock'\|'shelf'\|'tag',value,mode?,items:[{storeId,spuId,skuId}]}` | `{action,value,mode?,results,okCount,count,verification}`（真实写；price/stock/shelf 增量回读，tag 回读标签列表；verification 统一 checked/okCount/failed/snapshots） |
| GET | `/merchant-wall/api/stores/:id/product-tags/list` | – | `{tags:[{id,name,parentId}]}`（平台标签/分类轴） |
| GET | `/merchant-wall/api/stores/:id/products/:spuId/attributes` | – | `{options:{storeId,spuId,categoryId,attributes}}`（categoryAttr 当前值+可选值） |
| POST | `/merchant-wall/api/products/attributes` | `{items,attributes:[{name,valueNames}]}` | `{action:'attributes',results,okCount,count,verification}`（逐商品 uniSaveOrUpdate，真实写；verification 对比属性值） |
| GET | `/merchant-wall/api/stores/:id/products/:spuId/inspect` | – | `{inspection:{tags,attributes,rawKeys}}`（商品详情标签/类目属性走查） |
| POST | `/merchant-wall/api/stores/:id/products/:spuId/verify-tag` | – | `{verification}`（对现有标签做幂等验证并回读） |
| POST | `/merchant-wall/api/stores/:id/products/:spuId/verify-attributes` | – | `{verification}`（categoryAttr 全量 payload uniSaveOrUpdate 幂等验证） |
| GET | `/merchant-wall/api/products/write-logs` | – | `{logs,count}`（最近 100 条批量写日志） |
| POST | `/merchant-wall/api/products/write-logs/:id/rollback` | – | `{log,results,okCount,count}`（price/stock/shelf 回滚） |
| GET/POST | `/merchant-wall/api/products/approvals` | `{action,value,mode?,items}` | `GET {approvals,count}`（可按 status 过滤）；`POST {approval}`（仅建请求） |
| POST | `/merchant-wall/api/products/approvals/:id/approve` | – | `{approval,result}`（批准并执行真实写） |
| POST | `/merchant-wall/api/products/approvals/:id/reject` | – | `{approval}` |
| GET | `/merchant-wall/api/products/aggregate` | – | `{ aggregate: { scope, updatedAt, summary, groups } }`（`?scope=all\|platform\|physical\|unbound&platform=&physicalStoreId=`） |
| GET | `/merchant-wall/api/products/export` | – | CSV/JSON 附件（归并后商品主数据；`?format=csv\|json&scope=...&level=sku&fields=...&keyword=&category=`） |
| POST | `/merchant-wall/api/products/sync` | – | `{ results, aggregate }`（逐店拉全量商品并落盘，可能耗时数十秒） |
| GET | `/merchant-wall/api/products/similar` | – | `{ group, candidates:[{key,name,score,productCount,storeCount,minPrice,maxPrice}] }`（`?key=&limit=`，bigram 语义相似度） |
| GET | `/merchant-wall/api/products/suggestions` | – | `{ threshold, count, suggestions:[{fromKey,toKey,fromName,toName,score,fromProducts,toProducts,fromStores,toStores}] }`（`?threshold=0.7&limit=30`） |
| GET/POST | `/merchant-wall/api/products/aliases` | `{fromKey,toKey}` | `GET {aliases,count}`；`POST {aggregate}`（本地持久化归并） |
| DELETE | `/merchant-wall/api/products/aliases/:key` | – | `{ aggregate }`（撤销归并） |
| GET | `/merchant-wall/api/aggregate/history` | – | `{ aggregate: { scope, days:[{date,revenue,orders,collectedStores,totalStores,byPlatform}], today, yesterday } }`（`?days=&scope=all\|platform\|physical\|unbound&platform=&physicalStoreId=`） |
| GET | `/merchant-wall/api/browser` | – | `{ ok, path, candidates }` |
| POST | `/merchant-wall/api/stores` | `{name, platform, url, color?, autoStart?}` | `{ store }` |
| PATCH | `/merchant-wall/api/stores/:id` | `{name?, platform?, url?, color?, autoStart?}` | `{ store }` |
| DELETE | `/merchant-wall/api/stores/:id` | – | `{ ok: true }`（同时关闭浏览器并删除 profile 目录） |
| POST | `/merchant-wall/api/stores/:id/start` | – | `{ store }` |
| POST | `/merchant-wall/api/stores/:id/stop` | – | `{ store }` |
| POST | `/merchant-wall/api/stores/:id/reload` | – | `{ store }` |
| POST | `/merchant-wall/api/stores/:id/back` | – | `{ store }` |
| POST | `/merchant-wall/api/stores/:id/target` | `{target:'main'\|'im'}` | `{ store }`（切主页面/IM target；IM 需 `im.status=ready`，画面与输入路由到当前 target） |
| POST | `/merchant-wall/api/stores/:id/split` | `{enabled:boolean}` | `{ store }`（左右分屏：主画面走二进制帧，IM 画面走 WS JSON `op:'im-frame'`） |
| GET/POST | `/merchant-wall/api/stores/:id/im-summary` | – | `{ summary }`（GET 读缓存，POST 立即刷新；只读，不发送消息） |
| GET | `/merchant-wall/api/stores/:id/im-history` | – | `{ history, events }`（会话概览采样，最多 100 条；未读/新消息变化事件，最多 50 条） |
| GET/POST | `/merchant-wall/api/stores/:id/im-message-history` | – | `{ history: { storeId, updatedAt, count, total, direction, offset, hasMore, nextOffset, messages } }`（落盘历史；`?direction=&keyword=&dialogId=&limit=&offset=`；POST 先刷新） |
| POST | `/merchant-wall/api/stores/:id/im-event-filter` | `{direction:'all'\|'customer'\|'merchant'}` | `{ store }`（按店铺持久化 IM 提醒方向） |
| GET | `/merchant-wall/api/stores/:id/im-events` | – | `{ events }`（最近 IM 变化事件；`?direction=customer\|merchant&limit=` 过滤） |
| GET | `/merchant-wall/api/stores/:id/im-images` | – | `{ images, count, dialogId }`（素材元数据；`?direction=&dialogId=&limit=`） |
| GET | `/merchant-wall/api/stores/:id/im-images/export` | – | `application/json` 附件（素材清单；`?direction=&dialogId=`） |
| GET | `/merchant-wall/api/stores/:id/im-media/:file` | – | `image/*`（IM 图片素材；`?download=1` 加 attachment 头；文件名仅允许 `24hex.jpg/png/webp/gif`） |
| GET/POST | `/merchant-wall/api/stores/:id/im-messages` | – | `{ messages }`（当前已打开会话的最近 80 条；GET 读缓存，POST 刷新；未打开会话时为 0 条） |
| POST | `/merchant-wall/api/stores/:id/navigate` | `{url}` | `{ store }` |
| POST | `/merchant-wall/api/stores/:id/clear` | – | `{ store }`（清空登录态：停 → 删 profile → 重启） |
| POST | `/merchant-wall/api/stores/:id/autostart` | – | `{ store }`（幂等：autoStart 为真且未运行时启动） |
| POST | `/merchant-wall/api/stores/:id/persist-login` | – | `{ converted, total }`（把会话 cookie 续期为 30 天持久 cookie） |
| PUT/PATCH | `/merchant-wall/api/stores/:id/account` | `{loginName?, accountType?, phone?, shopNo?, remark?, brandName?, platformStoreId?, physicalStoreId?}` | `{ store }`（账号资料 + 对外品牌名 + 平台门店 ID + 挂载发货门店，一次保存；`physicalStoreId:null` 表示解耦） |
| GET | `/merchant-wall/api/physical-stores` | – | `{ stores: PhysicalStore[] }` |
| POST | `/merchant-wall/api/physical-stores` | `{name, address?, contact?, phone?, remark?}` | `{ store }` |
| PATCH | `/merchant-wall/api/physical-stores/:id` | 同上字段 | `{ store }` |
| DELETE | `/merchant-wall/api/physical-stores/:id` | – | `{ ok: true, unboundChannels }`（只解耦，渠道保留） |
| POST | `/merchant-wall/api/stores/:id/secret` | `{password}` | `{ store, secretConfigured: true }`（密码永不回传） |
| DELETE | `/merchant-wall/api/stores/:id/secret` | – | `{ store, secretConfigured: false }` |
| POST | `/merchant-wall/api/stores/:id/fill` | `{field:'login'\|'password'}` | `{ field, length }`（通过 CDP 填入该店浏览器当前聚焦输入框） |
| GET | `/merchant-wall/api/stores/:id/frame` | – | `image/jpeg` 最新一帧；无帧 204；店铺不存在 404 |
| GET | `/merchant-wall/api/platform-id-pages` | – | `{ pages: { [platform]: {url, updatedAt} } }` |
| POST | `/merchant-wall/api/stores/:id/remember-id-page` | `{url?}`（省略=当前页面） | `{ platform, page }`（按平台记住门店ID采集页） |
| POST | `/merchant-wall/api/stores/:id/capture-platform-id` | – | `{ platform, pageUrl, finalUrl, candidates: [{value, source, context}] }`（导航到采集页并递归扫描同源 iframe 文本/输入值/URL 参数；不自动写入） |
| POST | `/merchant-wall/api/stores/:id/clipboard-read` | – | `{ text, source }`（该店浏览器当前选中文本，含同源 iframe 输入框/页面选区） |
| GET | `/merchant-wall/api/recipes` | – | `{ recipes: { [platform]: {pages:[{id,name,url,wait,fields:[{key,label,patterns}]}]} } }`（内置 + 覆盖） |
| PUT | `/merchant-wall/api/recipes/:platform` | `{pages:[...]}` | `{ platform, recipe }`（保存该平台配方覆盖；非法格式 400） |
| POST | `/merchant-wall/api/stores/:id/collect` | `{pageIds?, applyPlatformId?}` | `{storeId, platform, at, pages:[{id,name,url,finalUrl,fields:[{key,label,value,raw,source}],error?}], appliedPlatformStoreId}`（只读采集，结果落 latest 快照） |
| GET | `/merchant-wall/api/stores/:id/collection/latest` | – | `{ collection }`；无记录 404 |
| PATCH | `/merchant-wall/api/stores/:id/schedule` | `{enabled?, intervalMinutes?}` | `{ store }`（`schedule = {enabled, intervalMinutes, lastRunAt, lastStatus, lastError}`） |
| GET | `/merchant-wall/api/stores/:id/collection/history` | `?limit=20` | `{ history: snapshot[] }`（按时间倒序，最多保留 50 份） |
| GET | `/merchant-wall/api/stores/:id/collection/diff` | – | `{ available, from, to, changes:[{pageId,pageName,key,label,from,to}] }` |
| POST | `/merchant-wall/api/stores/:id/network-sniff` | `{url?, pageId?, waitMs?}` | `{ url, at, responses:[{url,status,keys,preview}] }`（只读 JSON XHR 嗅探，用于编写配方） |

> 实现注记：webServer 的 `prefix` 路由按 `path` 或 `path + '/'` 边界匹配，因此 Host 注册的是
> `/merchant-wall/api`（不带结尾斜杠）。请求若带 `sec-fetch-site` 且不是 `same-origin`/`none` 会被 403；
> WebSocket 若带 `Origin`，其 host 必须与请求 `Host` 一致（同源页面正常）。

### latestCollections（今日经营汇总）

`/state` 与 WS `inventory` 都带 `latestCollections: { [storeId]: { storeId, platform, at, pages: [{ id, name, error, fields: [{ key, label, value }] }] } }`。
它来自 `<dataDir>/collections/<storeId>.json` 的精简视图（只含非空字段），供「值班台」今日页直接汇总，
不会把原始 JSON/长文本塞给前端。每次 `collect` 完成后 Host 会广播一次 inventory。

### StoreState

```jsonc
{
  "id": "mw-01",              // 稳定 id
  "seq": 1,                   // 逻辑 PID 序号（二进制帧头使用）
  "logicalPid": "MW-01",
  "name": "美团-示例店",
  "platform": "meituan",      // meituan | eleme（展示名：淘宝闪购） | jd | douyin | custom
  "url": "https://waimai.meituan.com/",
  "color": "#ffb400",
  "autoStart": true,
  "profileDir": "C:\\Users\\...\\merchant-browser-wall\\profiles\\mw-01",
  "state": "stopped",         // stopped | booting | running | error
  "error": null,              // state=error 时的可读原因
  "pid": null,                // 真实 OS PID（运行中）
  "debugPort": null,          // DevTools 端口（本地调试用）
  "title": "",                // 页面标题
  "currentUrl": "",           // 页面当前 URL
  "frame": { "width": 1440, "height": 900, "at": 0 }, // 最近一帧尺寸/时间戳(ms)
  "lastUsedAt": 0,
  "account": {                        // 渠道店铺登录管理器（非敏感字段）
    "loginName": "",
    "accountType": "password",        // password | sms | qr | other
    "phone": "",
    "shopNo": "",
    "remark": "",
    "updatedAt": 0
  },
  "secretConfigured": false,          // 密码是否已保存（密码本体永不回传前端）
  "brandName": "",                    // 渠道账号的对外品牌名称（用户自定义，可空）
  "physicalStoreId": null,            // 挂载的发货物理门店 id；null = 未绑定（可解耦）
  "platformStoreId": "",              // 平台侧门店/POI ID（用户在平台后台看到的门店编号）
  "cdpPid": null,                     // 最近一次通过 CDP 取到的浏览器进程 PID（登录态持有者）
  "cdpPidAt": 0,                      // 该 PID 的登记时间（ms）
  "cdpPidSource": "",                 // "cdp" = SystemInfo.getProcessInfo 取得；"spawn" = 回退到启动进程
  "im": {                             // P0：登录后自动 ensure 的 IM 工作台 target（只读；不渲染画面）
    "status": "inactive",             // inactive | ensuring | ready | error | not_supported
    "targetId": "",                   // CDP target id（运行时句柄，重启会变）
    "url": "",
    "title": "",
    "activatedAt": 0,
    "lastError": "",
    "attempts": 0,
    "summary": {                    // 只读 IM 概览；每 60s 刷新（P2）
      "at": 0,
      "totalSessions": 0,
      "unreadSessions": 0,
      "activeSessions": 0,
      "active": null,               // 最近接待会话：nickname/lastMessage/...
      "sessions": []
    },
    "events": []                    // 最近 5 条未读/新消息变化事件
  },
  "imEventFilter": "all",            // all | customer | merchant（按店铺持久化）
  "recentMessages": []              // 当前打开会话的最近 10 条（只读；未打开会话为空）
  "activeTarget": "main",            // main | im：当前画面/输入路由到哪个 target
  "layout": "single"                 // single | split：左右分屏时 IM 帧走 WS JSON
}
```

### IM target（P0）

登录后自动通过主页面 `window.open` 打开 IM 工作台（美团 `imworkbench`），从
`http://127.0.0.1:<debugPort>/json/list` 找到对应 page target 并登记到该店的 `im` 字段；
同一店最多一个 IM target，已有则复用，登录页不打开，失败按 5s/15s/60s 退避（最多 3 次）。
P0 只做自动打开/绑定/状态，**不渲染 IM 画面、不做输入路由、不自动回复**。

### 登录态与 PID 的关联

每个渠道的登录态保存在它自己的 profile 目录（`profileDir`）里；启动时 Host 通过**浏览器级 CDP**
`SystemInfo.getProcessInfo` 读取浏览器进程 PID，记入 `cdpPid`（`cdpPidSource = "cdp"`）并持久化。
停止浏览器后 `cdpPid` 保留为「最近一次持有登录态的进程」，重启时刷新为新 PID，而 profile 目录不变——
因此「渠道账号 → profile 目录 → 登录态持有进程 PID」构成可审计、可恢复的关联。

### 平台门店 ID 采集页（platformIdPages）

`platformIdPages[platform] = { url, updatedAt }`：同一平台的所有账号共用一个「门店信息」页地址。
用户在该平台的嵌入浏览器里打开门店信息页后，UI 调 `remember-id-page` 记录当前 URL；之后任意同平台账号
（登录后）调 `capture-platform-id`，Host 会导航到该地址并用递归同源 iframe 文本扫描找出
`门店ID / 店铺ID / POI ID` 候选，返回给用户选择，再由 `PUT /stores/:id/account` 写入
`platformStoreId`（不做自动写入，避免误填）。

### 采集配方（platformRecipes）与 /collect

`platformRecipes[platform] = { pages: [{ id, name, url, wait:{contains,timeoutMs}, fields:[{key,label,patterns:[regex]}] }] }`。
内置美团两条：`store-profile`（门店资料：平台门店ID/门店名称/地址/营业时间/公告/营业状态）与
`business-overview`（营业额/今日收入/有效订单数/订单量/完成订单量/取消订单量/今日预约单）。
`POST /collect` 逐页导航、等待 `wait.contains` 出现后递归扫描同源 iframe 的 innerText 并按正则取第一个匹配；
结果按页返回字段（`value/source/raw`），并写入 `<dataDir>/collections/<storeId>.json` 作为 latest 快照。
`applyPlatformId:true` 时会把采集到的 `platformStoreId` 写回店铺（需调用方明确请求，UI 用按钮触发）。

### 网络 JSON 层与定时采集

- 配方字段支持 `layer:"network"`：采集时按 `networkPatterns`（页面级）过滤 JSON XHR/fetch，字段用
  `urlPattern` 匹配响应 URL，再用 `path`（`data.poi.poiId` 形式的点路径）或 `patterns` 正则取值；
  结果 `source = "network:<url>"`。`POST /collect {captureNetwork:true}` 额外返回每页
  `network:[{url,status,keys,preview}]`。
- `network-sniff` 是只读发现接口：导航到目标页并记录 `waitMs` 内的 JSON 响应（URL/状态/顶层 keys/预览），
  用于为未知平台编写配方。
- 定时采集：`PATCH /stores/:id/schedule {enabled, intervalMinutes}`；Host 每 60s 检查一次，只对
  `running` 的店铺执行，结果写 latest + `collections/history/<storeId>/<at>.json`（保留最近 50 份），
  并更新 `schedule.lastRunAt/lastStatus/lastError`。`collection/diff` 对比最近两份快照返回字段级变化。

### PhysicalStore（发货物理门店）

```jsonc
{
  "id": "ps-01",
  "seq": 1,
  "name": "示例发货门店",
  "address": "示例地址",
  "contact": "示例联系人",
  "phone": "1XXXXXXXXXX",
  "remark": "示例备注",
  "channelCount": 2,                  // 挂载到该门店的渠道账号数量
  "createdAt": 0,
  "updatedAt": 0
}
```

关系：**一个物理门店可挂载多个渠道门店；一个渠道门店最多挂载一个物理门店；两边都可解耦。**
删除物理门店只解绑（`unboundChannels` 个渠道的 `physicalStoreId` 置 null），不会删除渠道账号。

## WebSocket 协议（同源 `/merchant-wall/ws`）

> **桌面外壳注意**：桌面版把 Web UI 加载在自定义协议页 `dsh-app://app/`，页面里
> `location.host === 'app'` 不可用于拼 WS 地址。客户端必须优先使用 `/state` 返回的
> `hostOrigin`（例如 `http://127.0.0.1:51053`）拼出 `ws://127.0.0.1:51053/merchant-wall/ws`；
> 没有 `hostOrigin`（例如浏览器直接打开 Web GUI）时才退回 `location`。
> 外壳页面的 WS `Origin` 是 `dsh-app://app`，Host 允许该来源；其它来源必须与 Host 头一致。

单条 WS 承载全部店铺，二进制帧不带 JSON 编码开销。连入后 Host 先发 `inventory`，并**立即补发每个运行中店铺的最近一帧**（页面静止时重开大屏不会空白）。

**Client → Host（文本 JSON）**
```json
{ "op": "attach" }
{ "op": "input", "storeId": "mw-01", "event": InputEvent }
{ "op": "ping" }
```

**Host → Client（文本 JSON）**
```json
{ "op": "inventory", "stores": [StoreState], "physicalStores": [PhysicalStore] }
{ "op": "state", "store": StoreState }
{ "op": "error", "message": "..." }
{ "op": "pong" }
```

**Host → Client（二进制帧）**：`[0x01][seq:uint16 BE][width:uint16 BE][height:uint16 BE][JPEG bytes]`。
`seq` 与 StoreState.seq 对应；尺寸为画面真实像素。

### InputEvent（坐标必须是帧像素坐标）

```jsonc
{ "type": "mouse", "action": "move|down|up", "x": 100, "y": 200,
  "button": "left|right|middle", "clickCount": 1, "modifiers": { "alt": false, "ctrl": false, "meta": false, "shift": false } }
{ "type": "wheel", "x": 100, "y": 200, "deltaX": 0, "deltaY": 120 }
{ "type": "key", "action": "down|up", "key": "Enter", "code": "Enter", "keyCode": 13,
  "text": "", "modifiers": { "alt": false, "ctrl": false, "meta": false, "shift": false } }
{ "type": "text", "text": "中文内容" }   // IME 选词/粘贴：走 CDP Input.insertText
```

## Client 半（`client.js`）

模块格式（与模板一致，无 JSX / 无 import）：

```js
window.__ModuleLoader__.load({
  id: 'dsh-merchant-browser-wall',
  factory(require) {
    const React = require('react')
    // ...
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('merchantWall', { en: {...}, zh: {...} }))
        const t = ctx.locale.bind('merchantWall')
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'merchant-browser-wall', order: 40,
          label: () => t('panelName'),
        }, SidebarIcon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'merchant-browser-wall',
        }, WallPanel))
      },
    }
  },
})
```

- `SidebarIcon` 接收 `{ size, active }`，返回 24px viewBox SVG，使用 `currentColor`。
- `WallPanel` 是全页面板，必须自绘标题栏与工具条，使用 `--dsw-alias-*` 主题 token。
- 样式：在组件里渲染 `<style>{css}</style>`（不要 import css，不要用 client primitives）。
- 所有可见文案走 `t('key')`，`en`/`zh` 字典都要有；locale 切换要实时生效（`useEffect` 里 `ctx.locale.subscribe`）。
- 不读其它插件 DOM，不 append 到 document.body，不创建全局样式污染。
- 所有 socket、listener、timer、对象 URL 在 unmount 时清理。

### 面板行为要求

1. 挂载后拉取 `GET /merchant-wall/api/state`；建立 WS；对 `autoStart` 且未运行的店铺调用 `POST .../autostart`（每个店铺每会话只尝试一次）。
2. 网格布局：列数按钮 1/2/3/4，存 `localStorage['merchant-browser-wall:layout']`。
3. 每个店铺卡片：
   - 头部：颜色点、名称、平台中文标签、`逻辑PID`、运行时的真实 PID/端口（有则显示）、状态点；
   - 画面区：`<canvas>`，把二进制帧按 contain 方式绘制（黑底 letterbox），保存绘制变换用于指针坐标换算；无帧时显示「点击启动/启动中」占位。
   - 工具行：启动/停止、重载、后退、在浏览器打开当前 URL（`window.open`）、清空登录态（二次确认）、编辑、删除（二次确认）。
4. 指针/键盘输入：点击画面后获得焦点，向 Host 转发鼠标与键盘；中文/粘贴走 `text` 事件。实现方式：
   - 隐藏 `<textarea>` 承接 IME：聚焦后 composition 结束发送 `{type:'text', text}`；非输入法按键按 `key` 事件转发；
   - `paste` 事件发送 `{type:'text', text}`；
   - `deltaY` 滚轮转发；
   - 禁止在输入框内按空格滚动页面（`preventDefault` 但 toolbar 的输入框除外）。
5. 顶部工具条：标题、连接状态、新增店铺、全部启动、全部停止、布局切换、刷新。
6. 新增/编辑对话框：名称、平台下拉（meituan 美团外卖商家版 / eleme 淘宝闪购商家后台 / jd 京东秒送商家 / douyin 抖音外卖商家 / custom 自定义）、URL、autoStart 复选框、保存。平台预设自动填 URL（可改）。
7. 空状态：说明「一个店铺 = 一个独立浏览器进程 + 独立登录态目录」，提供新增按钮。
8. 错误处理：WS 断开显示重连按钮；API 错误显示文本；单店 error 显示原因与「重新启动」。
9. 不要出现未捕获异常导致插槽空白：所有外部数据判空、`try/catch`；组件顶层不 await。

## 平台预设 URL（在 client.js 中定义）

```js
const PRESETS = {
  meituan: { labelKey: 'platformMeituan', url: 'https://e.waimai.meituan.com/' },
  eleme: { labelKey: 'platformEleme', url: 'https://napos.ele.me/' },
  jd: { labelKey: 'platformJd', url: 'https://store.jddj.com/' },
  douyin: { labelKey: 'platformDouyin', url: 'https://fxg.jinritemai.com/' },
  custom: { labelKey: 'platformCustom', url: '' },
}
```

（以上入口已在真实 Chromium 中验证可渲染对应商家后台登录页。）

## 验收（Lead 负责）

- `node --check` 通过；manifest 字段齐全；安装后 slot 注册可见、host API 可启动真实 Chromium 并截帧。
- 视觉细节无法在无浏览器控制时验证，如实说明。
