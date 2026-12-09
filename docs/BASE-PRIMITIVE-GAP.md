# Base 动作原语对账

> Base: 83 条；当前内核: 33 条；已显式映射: 19 条；Base 侧未映射: 64 条；内核侧无 Base 对应: 19 条。

> 说明：映射按 Base 实际存在的原语 ID 去重统计；同一内核动作可对应多个 Base 原语。

## Base 风险分布

| 风险 | 数量 |
|---|---:|
| 只读 | 42 |
| 低 | 25 |
| 高 | 16 |

## 已映射

| 内核动作 | Base 原语 |
|---|---|
| `store.start` | `chrome_session` |
| `product.list` | `product_list_query` / `searchListPageNew` |
| `product.detail` | `uniDetail` |
| `product.tags` | `tagList` |
| `category.tree` | `category_list` |
| `discount.list` | `query_discounts` / `activity_query` |
| `product.price.write` | `change_price` |
| `product.stock.write` | `product_batch_stock` |
| `product.shelf.write` | `on_shelf` / `off_shelf` / `product_batch_upshelf` / `product_batch_downshelf` |
| `product.tag.write` | `batchUpdateMultiTag` |
| `category.create` | `category_create` |
| `category.createChild` | `category_create_child` |
| `category.rename` | `category_rename` |
| `category.delete` | `category_delete` |
| `category.pin` | `category_pin` |
| `category.setLevel` | `category_set_level` |
| `category.sort` | `category_sort` |
| `tag.save` | `batchSaveTags` |
| `tag.delete` | `tag/delete` |
| `tag.sort` | `batchUpdateTagSequence` |
| `discount.edit` | `edit_discount` |
| `discount.create` | `discount_create` |

## 内核有、Base 无直接对应

- `store.stop` 停止门店
- `store.reload` 刷新页面
- `store.fill_login` 填充账号
- `product.tag.links` 商品-分类关联
- `category.tree` 平台商品类目树
- `platform.fields` 平台字段字典
- `product.category.write` 修改平台类目
- `product.title.write` 修改标题
- `product.detail.write` 修改文字详情
- `product.image.write` 修改主图
- `product.delete` 删除商品
- `category.create` 新增一级分类
- `category.createChild` 新增二级分类
- `category.rename` 分类改名
- `category.delete` 删除分类
- `category.pin` 分类置顶
- `category.setLevel` 分类设级
- `category.sort` 分类排序
- `discount.offline` 活动下线

## Base 有、内核未映射

- `apply_status_check` 报名状态权威核查（enterTime判定） · 跨平台 · 只读
- `chat_records_query` 聊天记录库查询 · 跨平台 · 只读
- `festival_pipeline` 节日备货流水线（价格雷达+成本核算+报名核查+款式BOM） · 跨平台 · 只读
- `l1_validate` rule-judge L1 schema 校验器（动作契约校验） · 跨平台 · 只读
- `message_registry_scan` 消息数据登记扫描 · 跨平台 · 只读
- `promo_batch_plan` 大促联动批量计划 · 跨平台 · 只读
- `verify_registry` 全原语状态判定器（verify+反向用例自检） · 跨平台 · 只读
- `accept` 接单 · 美团 · 低
- `alerts_handle` 告警处理 · 美团 · 低
- `bill_deduction_detail` 账单扣项分项（扣点构成唯一来源） · 美团 · 只读
- `bill_reconcile` 账单对账查询（商家实收唯一来源） · 美团 · 只读
- `close_store` 关店（休息中） · 美团 · 高
- `customer_need_classify` 客户诉求分类 · 美团 · 只读
- `desk_status` 桌态状态 · 美团 · 只读
- `export_products` 商品导出(下载全部) · 美团 · 只读
- `export_report` 报表/财务导出 · 美团 · 低
- `finance_export` 门店财务明细导出（商家实收口径） · 美团 · 低
- `fulfillment_duration` 配送履约时长查询 · 美团 · 只读
- `im_backlog` IM积压会话 · 美团 · 只读
- `im_overdue` IM超时监控 · 美团 · 只读
- `im_send` 客服消息发送 · 美团 · 低
- `im_session_handle` IM会话处理 · 美团 · 低
- `im_timeout` IM回复时效统计 · 美团 · 只读
- `im_window_fix` IM工作台窗口修复 · 美团 · 低
- `import_products` 商品导入(Excel批量新建) · 美团 · 高
- `income_reconcile` 双口径到手率对照 · 美团 · 只读
- `main_page_ensure` 商家版主页面巡检修复 · 美团 · 低
- `mosaic_refresh` 聚合数据刷新 · 美团 · 只读
- `navigate` 页面跳转 · 美团 · 只读
- `open_store` 开店（营业中） · 美团 · 高
- `order_frequency` 进单频率查询（超时告警） · 美团 · 只读
- `platform_notice_extract` 平台消息中心提取 · 美团 · 只读
- `price_analysis` 价格策略分析（锚定/大促抬价/SKU/时间维度） · 美团 · 只读
- `product_download` 商品销售订单数据导出 · 美团 · 低
- `product_traffic_detail` 商品级曝光明细采集 · 美团 · 只读
- `promo_rehearsal` 大促节奏预演 · 美团 · 只读
- `query_orders` 查询待处理订单 · 美团 · 只读
- `reject` 拒单 · 美团 · 高
- `reply_refund` 售后回复（退款/投诉） · 美团 · 低
- `reply_review` 评价回复 · 美团 · 低
- `reply_template_recommend` 话术模板推荐 · 美团 · 只读
- `report_export_afterSalesOrderDetails` 报表导出·售后订单数据 · 美团 · 低
- `report_export_deliveryFee` 报表导出·配送费用数据 · 美团 · 低
- `report_export_evaluate` 报表导出·评价数据 · 美团 · 低
- `report_export_hotSaleClassify` 报表导出·商品分类销售 · 美团 · 低
- `report_export_hotSaleSingle` 报表导出·商品销售 · 美团 · 低
- `report_export_order` 报表导出·问题订单数据 · 美团 · 低
- `report_export_poiDataDetail` 报表导出·门店成交明细 · 美团 · 低
- `report_export_poiFinanceDetail` 报表导出·门店财务明细 · 美团 · 低
- `report_export_poiTrafficDetail` 报表导出·门店流量明细(旧) · 美团 · 低
- `report_export_product` 报表导出·商品数据 · 美团 · 低
- `report_export_trafficChannelDetail` 报表导出·流量渠道明细(新) · 美团 · 低
- `report_export_trafficDetail` 报表导出·流量明细(新) · 美团 · 低
- `resource_check` 资源监控（并发决策依据） · 美团 · 只读
- `return_photos_extract` 客服返图提取+反馈登记 · 美团 · 只读
- `review_query` 评价查询 · 美团 · 只读
- `review_scrape` 评价抓取（DOM法·含回复状态） · 美团 · 只读
- `store_health_card` 门店健康度卡 · 美团 · 只读
- `violation_list` 违规列表查询 · 美团 · 只读
- `window_bounds` 窗口精确定位与置前 · 美团 · 低
- `activity_list_query` 报名活动列表查询 · 美团 · 只读
- `activity_type_query` 活动类型枚举查询 · 美团 · 只读
- `listPageModel` 读平台配置(分类上限/多标签上限等) · 美团 · 只读
- `H5guard.sign` API签名(所有业务API必须签名否则403,必须在主世界执行) · 美团 · 只读
