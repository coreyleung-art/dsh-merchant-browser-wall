# 折扣聚合：维度字段与拓扑

## 1. 目标

同一张聚合表要回答两类问题：

1. 这个门店，什么商品，什么时候，设置了什么折扣，原价多少，预计到手价多少。
2. 同一个商品，在不同门店，什么时候，设置了什么折扣，原价多少，预计到手价多少。

因此数据模型不能只存“活动列表”，要按 **门店 × 商品 × 活动 × 时间** 建事实表。

## 2. 核心实体拓扑

```text
租户 / 品牌
  └─ 门店（物理门店 + 平台门店）
       ├─ 平台账号
       ├─ 商品上架关系（门店商品）
       │    └─ SKU / SPU
       └─ 折扣活动
            └─ 活动商品（活动 × SKU）

商品 SPU
  └─ SKU
       ├─ 门店商品（价格、库存、上下架）
       └─ 活动商品（活动价、折扣、限购）

折扣活动
  ├─ 活动规则（时间、周期、时段、面向用户、自动延期）
  ├─ 价格规则（原价、活动价、折扣率、补贴方）
  └─ 效果数据（曝光、订单、销量、优惠成本）
```

## 3. 事实表粒度

建议主粒度：

```text
store_id + sku_id + activity_id + snapshot_date
```

如果只做实时活动列表，可以先用：

```text
store_id + sku_id + activity_id
```

后续做趋势、效果、比价时，再增加 `snapshot_date`。

## 4. 维度分组

### A. 门店维度

| 字段 | 作用 | 优先级 |
|---|---|---|
| store_id | 内部门店 ID | P0 |
| platform_store_id | 平台门店 ID | P0 |
| store_name | 门店名 | P0 |
| brand_name | 品牌 | P1 |
| platform | 美团 / 淘宝闪购 / 京东 / 抖音 | P1 |
| city / district | 城市 / 区域 | P1 |
| account_name | 平台账号 | P1 |
| tenant_id | ERP 租户 | P2 |
| business_status | 营业 / 休息 | P1 |
| delivery_radius | 配送范围 | P2 |

### B. 商品维度

| 字段 | 作用 | 优先级 |
|---|---|---|
| spu_id | 商品 SPU | P0 |
| sku_id | 商品 SKU | P0 |
| product_name | 商品名 | P0 |
| spec | 规格 | P1 |
| sku_code / upc | 平台编码 | P2 |
| category_path | 类目路径 | P1 |
| main_material | 主花材 | P2 |
| color | 色系 | P2 |
| count | 枝数 / 朵数 | P2 |
| image_url | 主图 | P2 |
| shelf_status | 在售 / 下架 | P1 |
| stock | 库存 | P1 |
| cost | 成本 | P2 |
| list_price | 日常价 | P1 |

### C. 活动维度

| 字段 | 作用 | 优先级 |
|---|---|---|
| activity_id | 活动 ID | P0 |
| item_act_id | 活动商品 ID | P1 |
| activity_type | 折扣 / 满减 / 券 / X 件优惠 | P0 |
| activity_source | 商家中心 / 平台 / Excel | P1 |
| activity_status | 未开始 / 进行中 / 已结束 / 已下线 | P0 |
| start_at / end_at | 活动起止 | P0 |
| weeks | 周期日 | P1 |
| period | 生效时段 | P1 |
| audience | 全部 / 闪购新客 / 门店新客 | P1 |
| auto_delay_days | 自动延期天数 | P2 |
| day_limit / order_limit | 限购 | P2 |
| creator / operator | 创建人 / 操作人 | P2 |
| subsidy_bearer | 商家 / 美团 / 合作商承担 | P1 |

### D. 价格维度

| 字段 | 作用 | 优先级 |
|---|---|---|
| original_price | 原价 | P0 |
| expected_price / act_price | 预计到手价 / 活动价 | P0 |
| discount | 折扣率 | P0 |
| discount_label | 9折 / 8.5折 | P0 |
| savings | 优惠金额 | P1 |
| discount_amount | 折扣金额 | P1 |
| gross_margin | 毛利额 | P2 |
| gross_margin_rate | 毛利率 | P2 |
| price_band | 价格带 | P2 |

### E. 时间维度

| 字段 | 作用 | 优先级 |
|---|---|---|
| start_at | 活动开始 | P0 |
| end_at | 活动结束 | P0 |
| duration_days | 活动天数 | P1 |
| remaining_days | 剩余天数 | P1 |
| weekday | 星期 | P2 |
| time_slot | 生效时段 | P1 |
| holiday / season | 节日 / 季节 | P2 |
| created_at / updated_at | 创建 / 更新时间 | P1 |

### F. 效果维度（有订单数据后）

| 字段 | 作用 | 优先级 |
|---|---|---|
| impressions | 曝光 | P2 |
| clicks | 点击 | P2 |
| orders | 订单数 | P2 |
| units | 销量 | P2 |
| gmv | 销售额 | P2 |
| discount_cost | 优惠成本 | P2 |
| roi | 投入产出比 | P2 |
| new_customer_ratio | 新客占比 | P2 |
| stock_depletion | 库存消耗 | P2 |

### G. 风险 / 合规维度

| 字段 | 作用 | 优先级 |
|---|---|---|
| overlap_conflict | 活动互斥 | P2 |
| min_margin_breach | 低于毛利 | P2 |
| max_discount_breach | 超折扣上限 | P2 |
| budget_breach | 超预算 | P2 |
| price_anomaly | 价格异常 | P2 |
| audit_status | 审批 / 审计状态 | P1 |

## 5. 跨店比较字段

同一个商品跨门店聚合时，建议增加：

| 字段 | 含义 |
|---|---|
| store_count | 参与门店数 |
| min_expected_price | 最低到手价 |
| max_expected_price | 最高到手价 |
| avg_expected_price | 平均到手价 |
| price_spread | 最高价 - 最低价 |
| best_price_store | 最低价门店 |
| max_discount_store | 折扣最大门店 |
| discount_consistency | 各店折扣是否一致 |
| missing_store_count | 未配置该商品折扣的门店数 |

## 6. 表格展示建议

### 按门店

列：

```text
门店
商品（SKU / 规格）
活动时间（周期 / 时段）
折扣
原价
预计到手价
优惠金额
状态
```

### 按商品

列：

```text
商品（门店数 / SKU）
门店
活动时间
折扣
原价
预计到手价
状态
```

商品组头显示：

```text
商品名 · 3 个门店 · 最低 ¥199 · 最高 ¥259 · 价差 ¥60
```

## 7. P0 / P1 / P2 落地顺序

### P0（当前页面必须有）

- 门店
- 商品名
- SKU
- 活动时间
- 折扣
- 原价
- 预计到手价
- 状态

### P1（下一步加）

- 品牌 / 城市
- 规格 / 类目
- 周期 / 时段 / 面向用户
- 优惠金额
- 跨店最低价 / 最高价 / 价差
- 活动来源 / 补贴承担

### P2（有数据再加）

- 成本 / 毛利 / 毛利率
- 销量 / GMV / 优惠成本 / ROI
- 互斥 / 预算 / 毛利预警
- 历史价格与活动趋势

## 8. 不建议第一版就塞进表格的字段

- 曝光、点击、ROI：没有稳定数据源，容易变成假精确。
- 成本、毛利率：商品成本不完整时会误导。
- 平台编码、UPC：扫读价值低，放详情。
- 创建人、操作人：审计用，放展开行或详情。
- 竞品价格：外部数据不稳定，先不做。

## 9. 推荐的第一版信息架构

```text
顶部：运行门店 / 活动数 / 商品数 / 跨店商品数
筛选：商品或门店搜索
切换：按门店 / 按商品
表格：门店、商品、时间、折扣、原价、到手价、状态
组头：跨店商品显示门店数、最低价、最高价、价差
底部：数据更新时间 + 口径说明
```
