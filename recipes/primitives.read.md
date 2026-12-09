# 只读原语 → 配方种子目录

来源：meituan-multi · commit unknown
生成时间：2026-11-05T04:50:53.340Z

共 70 条原语，只吸收 read 36 条；排除写动作 34 条。

| 就绪度 | 数量 |
|---|---|
| needs-sniff | 1 |
| not-a-recipe | 8 |
| needs-module-port | 22 |
| needs-entry | 4 |
| direct-api | 1 |

| 原语 | 名称 | 平台 | 类型 | 就绪度 | 入口/接口 | 缺口 |
|---|---|---|---|---|---|---|
| `activity_query` | 营销活动查询 [执行侧:老登] | meituan | ui-note | needs-sniff | https://shangoue.meituan.com/marketing/shangou/pc/marketingEntry/inviteList | missing-menu-path, missing-api-path, missing-positive-case |
| `apply_status_check` | 报名状态权威核查（enterTime判定） | any | unknown | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case |
| `bill_deduction_detail` | 账单扣项分项（扣点构成唯一来源） | meituan | module | needs-module-port | lib/bill-reconcile.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case, missing-reverse-case |
| `bill_reconcile` | 账单对账查询（商家实收唯一来源） | meituan | module | needs-module-port | lib/bill-reconcile.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case, missing-reverse-case |
| `chat_records_query` | 聊天记录库查询 | any | module | needs-module-port | query({store, client, product, keyword, direction, limit}) | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `circle_discount` | 商圈折扣对比 | meituan | engine | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case, missing-reverse-case |
| `customer_need_classify` | 客户诉求分类 | meituan | module | needs-module-port | lib/insight-primitives.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case |
| `desk_status` | 桌态状态 | meituan | module | needs-module-port | GET /api/desk/status | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `export_products` | 商品导出(下载全部) | meituan | page | needs-entry | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case |
| `festival_pipeline` | 节日备货流水线（价格雷达+成本核算+报名核查+款式BOM） | any | unknown | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case, missing-reverse-case |
| `fulfillment_duration` | 配送履约时长查询 | meituan | engine | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case, missing-reverse-case |
| `im_backlog` | IM积压会话 | meituan | module | needs-module-port | GET /api/im/backlog | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `im_overdue` | IM超时监控 | meituan | module | needs-module-port | GET /api/im/overdue | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `im_timeout` | IM回复时效统计 | meituan | module | needs-module-port | GET /api/im/timeout | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `income_reconcile` | 双口径到手率对照 | meituan | module | needs-module-port | lib/income-reconcile.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case, missing-reverse-case |
| `l1_validate` | rule-judge L1 schema 校验器（动作契约校验） | any | unknown | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case, missing-reverse-case |
| `message_registry_scan` | 消息数据登记扫描 | any | module | needs-module-port | scan() / refresh() / render(r) | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `mosaic_refresh` | 聚合数据刷新 | meituan | module | needs-module-port | POST /api/mosaic/refresh-all | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `navigate` | 页面跳转 | meituan | page | needs-entry | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case |
| `order_frequency` | 进单频率查询（超时告警） | meituan | engine | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case, missing-reverse-case |
| `platform_notice_extract` | 平台消息中心提取 | meituan | module | needs-module-port | extract({port}) / extractAll({ports}) | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `price_analysis` | 价格策略分析（锚定/大促抬价/SKU/时间维度） | meituan | module | needs-module-port | lib/price-analysis.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case |
| `product_list_query` | 商品列表查询 | meituan | platform-api | direct-api | reuse/sc/product/retail/r/searchListPageNew | missing-entry-url, missing-menu-path, missing-positive-case |
| `product_traffic_detail` | 商品级曝光明细采集 | meituan | module | needs-module-port | lib/product-traffic-detail.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case, missing-reverse-case |
| `promo_batch_plan` | 大促联动批量计划 | any | module | needs-module-port | promoPlan({festival, date, topN}) / suggestRestock({date, threshold}) | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `promo_rehearsal` | 大促节奏预演 | meituan | module | needs-module-port | lib/insight-primitives.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case |
| `query_discounts` | 查询折扣活动列表 | meituan | page | needs-entry | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case |
| `query_orders` | 查询待处理订单 | meituan | page | needs-entry | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case |
| `reply_template_recommend` | 话术模板推荐 | meituan | module | needs-module-port | lib/insight-primitives.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case |
| `resource_check` | 资源监控（并发决策依据） | meituan | module | needs-module-port | lib/resource-monitor.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case, missing-reverse-case |
| `return_photos_extract` | 客服返图提取+反馈登记 | meituan | module | needs-module-port | extractStorePhotos({storeName, limit, outDir}) | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-positive-case |
| `review_query` | 评价查询 | meituan | module | needs-module-port | lib/api-primitives.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case |
| `review_scrape` | 评价抓取（DOM法·含回复状态） | meituan | module | needs-module-port | lib/review-scrape.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case, missing-reverse-case |
| `store_health_card` | 门店健康度卡 | meituan | module | needs-module-port | lib/insight-primitives.js | missing-entry-url, missing-menu-path, module-logic-not-extracted, missing-api-path, missing-positive-case |
| `verify_registry` | 全原语状态判定器（verify+反向用例自检） | any | unknown | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case |
| `violation_list` | 违规列表查询 | meituan | engine | not-a-recipe | — | missing-entry-url, missing-menu-path, missing-api-path, missing-positive-case, missing-reverse-case |

> 说明：本目录只生成候选，不自动上线；字段路径/等待条件/正反例必须用真实登录态 sniff 与验收后，才写入 platformRecipes。
