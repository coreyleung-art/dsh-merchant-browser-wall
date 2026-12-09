# Base 83 条动作原语决策表

> 决策是候选，不等于已实现；映射、代码核对和平台实测分开记录。

## adopt-contract-only/分类 (3)

- `batchSaveTags` 建/改分类(支持一次建一级+多个二级) · 美团 · 高 · source=reczz28R6x6xT8US → tag.save
- `tag/delete` 删分类(type=2只删分类,type=1连商品删) · 美团 · 高 · source=reczz28R6x6xU7kv → tag.delete
- `batchUpdateTagSequence` 重排分类顺序(注意前缀是food/w不是retail/w) · 美团 · 高 · source=reczz28R6x6xTwgz → tag.sort

## adopt-contract-only/营销活动 (2)

- `edit_discount` 改活动折扣 · 美团 · 高 · source=reczz28PUXyTaJAr → discount.edit
- `discount_create` 创建折扣活动 · 美团 · 高 · source=reczz28PfjQcrrQI → discount.create

## adopt-implemented/分类 (2)

- `batchUpdateMultiTag` 批量修改商品店内分类(增/删/换) · 美团 · 高 · source=reczz28R6x6xSmdB → product.tag.write
- `tagList` 读店铺完整分类树(含二级和商品数) · 美团 · 只读 · source=reczz28R6x6xQgGa → product.tags

## adopt-implemented/商品 (9)

- `change_price` 改价 · 美团 · 高 · source=reczz28PUXyTYrJP → product.price.write
- `off_shelf` 商品下架 · 美团 · 高 · source=reczz28PUXyTcEMa → product.shelf.write
- `on_shelf` 商品上架 · 美团 · 高 · source=reczz28PUXyTaNAM → product.shelf.write
- `product_batch_downshelf` 批量下架 [执行侧:老登] · 美团 · 高 · source=reczz28PUXyTYUZm → product.shelf.write
- `product_batch_stock` 批量修改库存 [执行侧:老登] · 美团 · 高 · source=reczz28PUXyTYLRQ → product.stock.write
- `product_batch_upshelf` 批量上架 [执行侧:老登] · 美团 · 高 · source=reczz28PUXyTafXw → product.shelf.write
- `product_list_query` 商品列表查询 · 美团 · 只读 · source=reczz28PUXyTbExz → product.list
- `searchListPageNew` 读商品列表(含标签/销量/价格) · 美团 · 只读 · source=reczz28R6x6xSCos → product.list
- `uniDetail` 读单个商品完整详情(含类目属性:色系/枝数朵数/适用人群) · 美团 · 只读 · source=reczz28R6x6xRZjr → product.detail

## adopt-implemented/营销活动 (2)

- `activity_query` 营销活动查询 [执行侧:老登] · 美团 · 只读 · source=reczz28PUXyTYuf6 → discount.list
- `query_discounts` 查询折扣活动列表 · 美团 · 只读 · source=reczz28PUXyTZKgn → discount.list

## adopt-implemented/门店运行时 (1)

- `chrome_session` 单店串行 Chrome 会话（用完即关·缓存保留） · 美团 · 低 · source=reczz28PUXyTbNGK → store.start

## contract-candidate/IM客服 (3)

- `im_send` 客服消息发送 · 美团 · 低 · source=reczz28PUXyTa0Er
- `im_session_handle` IM会话处理 · 美团 · 低 · source=reczz28PUXyTb7d7
- `im_window_fix` IM工作台窗口修复 · 美团 · 低 · source=reczz28PUXyTaDTx

## contract-candidate/其他 (1)

- `main_page_ensure` 商家版主页面巡检修复 · 美团 · 低 · source=reczz28PUXyTYOBL

## contract-candidate/分类 (1)

- `report_export_hotSaleClassify` 报表导出·商品分类销售 · 美团 · 低 · source=reczz28PUXyTZ7h2

## contract-candidate/商品 (3)

- `product_download` 商品销售订单数据导出 · 美团 · 低 · source=reczz28PUXyTZnjs
- `report_export_hotSaleSingle` 报表导出·商品销售 · 美团 · 低 · source=reczz28PUXyTZqqQ
- `report_export_product` 报表导出·商品数据 · 美团 · 低 · source=reczz28PUXyTaXKG

## contract-candidate/平台治理 (1)

- `alerts_handle` 告警处理 · 美团 · 低 · source=reczz28PUXyTbtfu

## contract-candidate/订单售后 (4)

- `accept` 接单 · 美团 · 低 · source=reczz28PUXyTbn9H
- `reply_refund` 售后回复（退款/投诉） · 美团 · 低 · source=reczz28PUXyTarSe
- `report_export_afterSalesOrderDetails` 报表导出·售后订单数据 · 美团 · 低 · source=reczz28PUXyTYpPb
- `report_export_order` 报表导出·问题订单数据 · 美团 · 低 · source=reczz28PUXyTbBrh

## contract-candidate/评价 (2)

- `reply_review` 评价回复 · 美团 · 低 · source=reczz28PUXyTboo4
- `report_export_evaluate` 报表导出·评价数据 · 美团 · 低 · source=reczz28PUXyTc5Of

## contract-candidate/财务报表 (8)

- `export_report` 报表/财务导出 · 美团 · 低 · source=reczz28PUXyTYoaE
- `finance_export` 门店财务明细导出（商家实收口径） · 美团 · 低 · source=reczz28PUXyTYQgx
- `report_export_deliveryFee` 报表导出·配送费用数据 · 美团 · 低 · source=reczz28PUXyTZuxA
- `report_export_poiDataDetail` 报表导出·门店成交明细 · 美团 · 低 · source=reczz28PUXyTZyX4
- `report_export_poiFinanceDetail` 报表导出·门店财务明细 · 美团 · 低 · source=reczz28PUXyTc5CL
- `report_export_poiTrafficDetail` 报表导出·门店流量明细(旧) · 美团 · 低 · source=reczz28PUXyTaYoB
- `report_export_trafficChannelDetail` 报表导出·流量渠道明细(新) · 美团 · 低 · source=reczz28PUXyTaNE9
- `report_export_trafficDetail` 报表导出·流量明细(新) · 美团 · 低 · source=reczz28PUXyTZVlp

## contract-candidate/门店运行时 (1)

- `window_bounds` 窗口精确定位与置前 · 美团 · 低 · source=reczz28PUXyTcL1O

## defer-read/IM客服 (7)

- `chat_records_query` 聊天记录库查询 · 跨平台 · 只读 · source=reczz28PUXyTb5mL
- `message_registry_scan` 消息数据登记扫描 · 跨平台 · 只读 · source=reczz28PUXyTawb8
- `im_backlog` IM积压会话 · 美团 · 只读 · source=reczz28PUXyTZLxI
- `im_overdue` IM超时监控 · 美团 · 只读 · source=reczz28PUXyTbBMg
- `im_timeout` IM回复时效统计 · 美团 · 只读 · source=reczz28PUXyTYycA
- `platform_notice_extract` 平台消息中心提取 · 美团 · 只读 · source=reczz28PUXyTblhc
- `return_photos_extract` 客服返图提取+反馈登记 · 美团 · 只读 · source=reczz28PUXyTZnd2

## defer-read/其他 (10)

- `apply_status_check` 报名状态权威核查（enterTime判定） · 跨平台 · 只读 · source=reczz28PUXyTaFOc
- `festival_pipeline` 节日备货流水线（价格雷达+成本核算+报名核查+款式BOM） · 跨平台 · 只读 · source=reczz28PUXyTakGQ
- `l1_validate` rule-judge L1 schema 校验器（动作契约校验） · 跨平台 · 只读 · source=reczz28PUXyTbF41
- `verify_registry` 全原语状态判定器（verify+反向用例自检） · 跨平台 · 只读 · source=reczz28PUXyTZPiC
- `desk_status` 桌态状态 · 美团 · 只读 · source=reczz28PUXyTb9Na
- `fulfillment_duration` 配送履约时长查询 · 美团 · 只读 · source=reczz28PUXyTZVTV
- `mosaic_refresh` 聚合数据刷新 · 美团 · 只读 · source=reczz28PUXyTbf3p
- `reply_template_recommend` 话术模板推荐 · 美团 · 只读 · source=reczz28PUXyTYm45
- `resource_check` 资源监控（并发决策依据） · 美团 · 只读 · source=reczz28PUXyTbFLj
- `H5guard.sign` API签名(所有业务API必须签名否则403,必须在主世界执行) · 美团 · 只读 · source=reczz28R6x6xSm2B

## defer-read/分类 (2)

- `customer_need_classify` 客户诉求分类 · 美团 · 只读 · source=reczz28PUXyTcEOm
- `listPageModel` 读平台配置(分类上限/多标签上限等) · 美团 · 只读 · source=reczz28R6x6xRkwe

## defer-read/商品 (3)

- `export_products` 商品导出(下载全部) · 美团 · 只读 · source=reczz28PUXyTZYkC
- `price_analysis` 价格策略分析（锚定/大促抬价/SKU/时间维度） · 美团 · 只读 · source=reczz28PUXyTZedP
- `product_traffic_detail` 商品级曝光明细采集 · 美团 · 只读 · source=reczz28PUXyTZucp

## defer-read/平台治理 (1)

- `violation_list` 违规列表查询 · 美团 · 只读 · source=reczz28PUXyTahRx

## defer-read/营销活动 (4)

- `promo_batch_plan` 大促联动批量计划 · 跨平台 · 只读 · source=reczz28PUXyTYQcq
- `promo_rehearsal` 大促节奏预演 · 美团 · 只读 · source=reczz28PUXyTbXxs
- `activity_list_query` 报名活动列表查询 · 美团 · 只读 · source=reczz28PfKD8TCMU
- `activity_type_query` 活动类型枚举查询 · 美团 · 只读 · source=reczz28PfKD8SIP3

## defer-read/订单售后 (2)

- `order_frequency` 进单频率查询（超时告警） · 美团 · 只读 · source=reczz28PUXyTbuuC
- `query_orders` 查询待处理订单 · 美团 · 只读 · source=reczz28PUXyTYf2c

## defer-read/评价 (2)

- `review_query` 评价查询 · 美团 · 只读 · source=reczz28PUXyTZrHa
- `review_scrape` 评价抓取（DOM法·含回复状态） · 美团 · 只读 · source=reczz28PUXyTabz4

## defer-read/财务报表 (3)

- `bill_deduction_detail` 账单扣项分项（扣点构成唯一来源） · 美团 · 只读 · source=reczz28PUXyTbnWa
- `bill_reconcile` 账单对账查询（商家实收唯一来源） · 美团 · 只读 · source=reczz28PUXyTYsKH
- `income_reconcile` 双口径到手率对照 · 美团 · 只读 · source=reczz28PUXyTZapQ

## defer-read/门店运行时 (2)

- `navigate` 页面跳转 · 美团 · 只读 · source=reczz28PUXyTYcnE
- `store_health_card` 门店健康度卡 · 美团 · 只读 · source=reczz28PUXyTa2Pt

## gated-candidate/商品 (1)

- `import_products` 商品导入(Excel批量新建) · 美团 · 高 · source=reczz28PUXyTZzmU

## gated-candidate/订单售后 (1)

- `reject` 拒单 · 美团 · 高 · source=reczz28PUXyTbuna

## gated-candidate/门店运行时 (2)

- `close_store` 关店（休息中） · 美团 · 高 · source=reczz28PUXyTZ7KF
- `open_store` 开店（营业中） · 美团 · 高 · source=reczz28PUXyTbXuu
