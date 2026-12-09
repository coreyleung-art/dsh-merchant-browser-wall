# 动作原语 → 采集配方：可复用性分析

> 现行动作契约见 [ACTION-PRIMITIVES.md](ACTION-PRIMITIVES.md)；技术规范见 [TECHNICAL-SPEC.md](TECHNICAL-SPEC.md)；能力总览见 [CAPABILITY-WIKI.md](CAPABILITY-WIKI.md)。
> 本文保留“原语 → 配方”的吸收分析历史，不再作为当前能力清单。

> 来源：`meituan-multi` 仓库 `contract/primitives.json`（70 条原语，2026-10-28 生成）
> 结论：**可以作为「配方种子/能力目录」吸收，但不能把原语直接当配方执行。**
> 原语告诉我们「哪个平台、哪个页面、大概取什么、怎么验证」；配方还缺「入口 URL、等待条件、字段级提取路径、失败反例」，
> 这些要用我们现有的 `network-sniff`/配方引擎在真实登录态下补全并验收。

---

## 一、原语目录现状（实读）

| 项 | 数量 |
|---|---|
| 总原语 | **70** |
| 只读（risk = read） | **36** |
| 低风险写动作（risk = low） | **23** |
| 高风险写动作（risk = high） | **11** |
| 平台 | meituan 63 / any 7（**没有京东/淘宝闪购/抖音的原语**） |

按脚本形态（见 `lib/capability-matrix.js` 的判定）：
- `module`：调 `lib/*.js` 模块（约 35 条）——是**业务逻辑/数据引擎**，不是页面配方；
- `chrome`：nav/steps/verify（约 16 条）——最接近「页面操作配方」；
- `platform-api`：直接给 API path/body（4 条左右）——最容易转网络配方；
- `local-script`：shell 命令（4 条）——不属于采集；
- `ui-note`：只有 entry/ui/data 描述（如 `activity_query`）——适合做「入口种子」，字段要再嗅探。

---

## 二、哪些能直接吸收，哪些不能

### A. 可直接转成「网络配方种子」——优先

| 原语 | 已有信息 | 可转成 |
|---|---|---|
| `product_list_query` | API `reuse/sc/product/retail/r/searchListPageNew` + method/body/params | 商品列表配方（我们已独立验证过同一条接口，说明原语目录是准的） |
| `activity_query` | 入口 URL `marketingEntry/inviteList` + data 描述 | 活动列表配方（需 sniff 字段路径） |
| `platform_notice_extract` | 消息中心入口（notice-box → drawer）+ categories | 平台消息/违规提醒配方（DOM/抽屉） |
| `bill_reconcile` / `bill_deduction_detail` | `lib/bill-reconcile.js` 模块 + 账期规则 | 财务/账单配方（需把模块里的 API/字段抽出来） |
| `review_query` / `review_scrape` | 模块 + DOM 法 + 参数 | 评价配方（API 或 DOM 两条路） |
| `query_orders` / `order_frequency` | steps/snapshot 或 DB 查询 | 订单待处理/进单频率配方 |
| `violation_list` | 巡检脚本/动作 | 违规/合规配方 |
| `product_traffic_detail` | 模块 + 页面路径 + 分页规则 | 商品曝光/转化配方（DOM 分页，价值高） |

### B. 只能作为「知识/算法」吸收，不能直接当配方

`price_analysis`、`store_health_card`、`fulfillment_duration`、`circle_discount`、`customer_need_classify`、`reply_template_recommend`、`promo_rehearsal`、`income_reconcile`、`resource_check` 等：它们是分析/计算/规则，不是「打开页面取字段」。可以提炼成日报/诊断技能，但不能做成采集配方。

### C. 写动作，单独放「动作目录」，不要混进采集

`accept`、`reject`、`change_price`、`on/off_shelf`、`close/open_store`、`edit_discount`、`product_batch_*`、`reply_review`、`reply_refund`、`im_send`、`import_products` 等（共 34 条）：
- 有 risk 分级和 verify cases，适合未来做 `merchant_action` 的**动作契约**；
- 必须审批/审计/dry-run；不能作为只读配方，也不该由采集流程触发。

### D. 暂不能直接用的

- 原语里的 DOM 选择器/菜单名可能已过时（repo 自述 R030 要求「无验证的成功=未成功」）；
- 很多 `verify_cases` 只有反向/空，缺少正例；
- 只有美团；淘宝闪购/京东/抖音仍需我们自己的适配；
- 原语里有平台账号、示例活动 ID、门店名等业务数据，**不要原样带到插件数据里**。

---

## 三、建议的吸收方式：两层目录 + 一条生成流水线

### 3.1 原语目录（只读知识）

新增一份插件内 `primitive-catalog`（JSON/YAML，不直接执行）：

```
id, platform, name, risk, kind,
entry: { url?, menuPath?, drawer? },
api: { path?, method?, bodyTemplate? },
params,
fieldHints,          // 原语 data/verify 里能读出的字段名
verify: { selector?, expect?, cases? },
source: { repo, commit, generatedAt }
```

只收 `risk = read` 的原语；写动作另建 `action-catalog`，带风险/审批/verify。

### 3.2 配方生成流水线（人/Agent 辅助，不自动上线）

```
读 primitive-catalog
  → 选 entry/url/menuPath
  → 我们的 network-sniff（真实登录态）找 JSON 接口
  → 映射字段（path/patterns）
  → 用原语 verify 的 positive/reverse 做验收
  → 生成 platformRecipes 候选（verifiedAt + source）
  → 人工确认后设为 built-in
```

这样原语负责「快速定位」，我们的引擎负责「稳定提取」。

### 3.3 先做的 P0 种子（建议顺序）

1. **商品列表**：`product_list_query`（已确认同接口，可作为「目录准确性」的基准）
2. **平台消息/违规**：`platform_notice_extract` + `violation_list`（高运营价值）
3. **评价**：`review_query` / `review_scrape`
4. **活动**：`activity_query`
5. **账单**：`bill_reconcile` / `bill_deduction_detail`
6. **商品曝光**：`product_traffic_detail`（DOM 分页，稳定后做 T1/T2）

---

## 四、能不能「快速找到稳定配方」？

- **能快速找到候选入口和字段线索**：原语目录把「平台/页面/参数/验证」压缩成 70 条，比从零走查快得多；
- **不能直接得到稳定配方**：`module` 类原语没有页面提取定义，`chrome` 类缺字段路径，`ui-note` 类只有入口；
- **稳定性来自验证**：必须用真实店、真实登录态跑 sniff + 正/反例验证，并把 `verifiedAt`/source 记入配方；
- 已有的 `product_list_query` 与我们独立做的 `product-list` 配方一致，说明这份目录可信度较高，可作为第一条基准。

---

## 五、已落地：离线导入器

```bash
node tools/import-primitives.mjs \
  --source <meituan-multi 仓库目录> \
  --commit <commit sha> \
  --out recipes
```

已生成：

- `recipes/primitives.read.json`：**36 条 read 原语**，排除 **34 条写动作**；
- `recipes/primitives.read.md`：人读清单；
- 每条带 `entry/menu/api/module/params/verify/moduleHints/gaps/source(commit)`。

实测就绪度分布：

| 就绪度 | 数量 | 含义 |
|---|---|---|
| `direct-api` | 1 | 已有 API path/method，可直接转网络配方（`product_list_query`） |
| `needs-sniff` | 1 | 有入口 URL，需要真实页面 sniff 补字段（`activity_query`） |
| `needs-entry` | 4 | 只有 DOM steps/selector，缺入口（`query_orders`、`query_discounts` 等） |
| `needs-module-port` | 22 | 逻辑在 `lib/*.js`，需抽 API/字段（账单、评价、商品曝光等） |
| `not-a-recipe` | 8 | 分析/计算类，不适合当采集配方 |

对 22 条 module 原语，导入器还离线扫描了对应 `lib/*.js`，写入 `moduleHints`（endpoint / API path / selector / 分页线索，不含代码/token）；例如 `bill-reconcile.js`、`api-primitives.js` 已能提供接口线索。

### 已验证转化（持续追加）

| 原语 | 配方页 | 验证结果 |
|---|---|---|
| `product_list_query` | `product-list` | 485 商品 / 首条价格 432 分 / 库存 50 |
| `activity_query` | `activity-list` | 7 个活动；首条「【趋势新品】鲜花流量商品活动」、`canApply`；已报名 1、过期 2 |
| `bill_reconcile` | `bill-reconciliation` | 账户余额 0.00；账期 3 天；下一笔待结算 2026-11-06 / 0.00；最近已结算 2026-11-03 |
| `review_query / review_scrape` | `review-overview` | 当前店评价为 0；commentCnt/评分/好中差评/未回复未申诉/列表 total 均为 0 |
| `platform_notice_extract` | `notice-summary` / `notice-center` | 首页摘要：未读3、首条「实拍返图违规将受处理」；抽屉：共2条、6个分类、平台规则未读2 |
| `violation_list` | `violation-list` | 总数50 / 未读38 / 待处理4 / 待申诉4 / 场景8；首条「超范围经营」商品下架 |

转化明细见 `recipes/verified.json`。注意 `bill_reconcile` 原语是 module（DOM 取数），配方只复用其页面结构与业务规则，用文本正则提取，不复制点击逻辑。

> 结论：导入器能大幅缩短「找入口/找接口」的时间，但目前只有 1 条 `direct-api`；`activity_query` 已从 `needs-sniff` 转为已验证，`bill_reconcile` 从 `needs-module-port` 用页面文本方案落地。剩余多数仍需按 `needs-sniff` → `needs-module-port` 逐条补字段与验证。**这就是下一步 P0 的工作量。**

---

## 六、与 DSH 原生插件的关系

- 原语目录应作为插件的**领域知识**，不是独立产品；
- 采集工具（未来的 `merchant_collect`/`merchant_snapshot`）可以读取它来推荐配方；
- 写动作目录（未来 `merchant_action`）用风险分级 + 审批；
- 所有入口仍通过 DSH 工具/技能触发，不做独立控制台。
