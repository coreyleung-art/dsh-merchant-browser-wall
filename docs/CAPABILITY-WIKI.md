# 商户浏览器墙：能力 Wiki

> 更新：2026-11-08  
> 定位：多门店、多渠道账号的浏览器操作与商品/营销数据工作台。  
> 原则：配置驱动、平台适配、读写分离、审批可审计、测试门店隔离。  
> 总架构：[平台经营能力内核](PLATFORM-CAPABILITY-KERNEL.md)（一个内核，多种宿主；一套契约，多个平台）。  
> 现状对齐与分阶段计划：[能力内核路线图](PLATFORM-KERNEL-ROADMAP.md)。

---

## 1. 插件是什么

`dsh-merchant-browser-wall` 是一个 DSH Host/Client 插件：

- 每个渠道账号使用独立浏览器进程和持久化 Profile；
- 通过 CDP 操作真实商家后台，不依赖 Playwright；
- 读取平台页面/接口，落入本地原始层、投影层和功能视图；
- 写操作走“预览 → 审批 → 异步任务 → 平台写入 → 读回 → 审计”；
- 测试门店可配置，非测试门店默认禁止写。

---

## 2. 能力内核

插件内已注册平台能力内核：

```text
capability-kernel.js
adapters/meituan.js
```

内核查询：

```text
GET /capabilities
GET /capabilities/meituan
```

每个写动作必须声明：

```text
verify
inverse 或 compensation 或 irreversible
```

总架构见 [平台经营能力内核](PLATFORM-CAPABILITY-KERNEL.md)。

## 3. 账号与门店

### 配置驱动

同步、启停、诊断都从当前账号配置读取，不写死门店 ID 或数量。

```text
账号配置有多少
→ 就检查多少账号
→ 只同步已登录且平台支持的账号
```

当前测试数据：

| 账号 | 平台 | 物理门店 |
|---|---|---|
| mw-11 | meituan | ps-03 |
| mw-17 | meituan | ps-03 |
| mw-18 | meituan | ps-01 |
| mw-19 | meituan | ps-01 |
| mw-20 | meituan | ps-04 |
| mw-21 | meituan | ps-03 |
| mw-22 | eleme | ps-03 |

示例数量不代表能力边界；新增账号后同步范围自动扩大。

### 登录态

```text
running + logged_in  → 可同步
running + login_required → 跳过并报告
stopped → 可选自动启动后再判断
```

### 平台支持

当前商品快照、TagTree、商品类目：

```text
meituan    已实现
eleme      未实现
```

未支持平台会被明确跳过，不会伪装成功。

---

## 3. 商品数据能力

### 商品快照

- 商品列表、SKU、价格、库存、上下架、商品类目；
- 原始平台响应保存在 `platform_entity` / `platform_value`；
- 本地投影到 `product_spu` / `product_sku`；
- 支持单店同步与批量同步。

### 店铺分类 TagTree

- 来源：`/reuse/sc/product/retail/r/tagList`
- 表：`store_tag`
- 商品关联：`product_tag_link`
- 支持一级/二级分类；
- 一级分类自动包含全部子分类；
- 商品页左侧使用 TagTree；
- 支持加入/移出叶子分类；
- 写入后自动更新本地关联。

### 平台商品类目

- 来源：`/reuse/sc/product/uniapi/product/listCategoryByParentId`
- 本地：`category-tree.json`
- 级联选择一级/二级/三级/叶子；
- `categoryId` 与 TagTree `tagId` 完全分离；
- 写入需要商品保存模板；
- 预览显示模板是否就绪。

### 标签写入门禁

```text
预览：允许所有门店
真实写入：仅测试门店
```

默认测试门店：

```text
mw-11
mw-21
```

---

## 4. 批量同步

### 单店

```text
同步平台商品
```

### 多店

```text
POST /product/sync-all
{
  "startStores": true,
  "stopAfter": true
}
```

流程：

```text
读取账号配置
→ 按需启动门店
→ 检查登录态
→ 跳过未登录/不支持平台
→ 商品快照
→ TagTree
→ 商品-分类关联
→ 按需停止本次启动的门店
```

### 数据新鲜度

商品页显示：

```text
快照时间
TagTree 同步时间
```

超过 24 小时标黄。

全店状态：

```text
门店 / 运行状态 / 快照 / TagTree / 关联 / 商品数
```

---

## 5. 商品写能力

| 能力 | 状态 | 审批 | 读回 |
|---|---|---|---|
| 改价 | 可用 | 可选 | 是 |
| 改库存 | 可用 | 可选 | 是 |
| 上下架 | 可用 | 可选 | 是 |
| 标签/店铺分类 | 可用 | 是 | 是 |
| 平台类目 | 可用 | 是 | 是 |
| 标题 | 可用 | 是 | 是 |
| 文字详情 | 可用 | 是 | 是 |
| 主图 | 可用 | 是 | 是 |
| 商品删除 | 测试门店 | 是 | 回收站语义 |
| 批量迁移 | 可用 | 是 | 是 |

### 通用写入链路

```text
dry-run
→ approval
→ async job
→ platform write
→ readback
→ audit
```

失败会按 SKU 隔离，不阻塞其他 SKU。

---

## 6. 营销与折扣

- 折扣活动列表、活动 SKU、活动版本；
- 价格观察、折扣下线；
- 活动下线预览/执行；
- 活动创建接口尚未完成闭环；
- 折扣与商品数据通过本地表关联，不把“活动分类”和“商品分类”混用。

---

## 7. 数据层

```text
platform_entity / platform_field / platform_value
        ↓
类型投影表
        ↓
功能视图
```

数据库：

```text
product.db
discount.db
platform.db
```

关键表：

```text
product_spu
product_sku
store_tag
product_tag_link
platform_entity
platform_field
platform_value
```

---

## 8. 安全边界

```text
读写分离
测试门店白名单
显式 confirm
审批过期
写后读回
kill switch
审计日志
```

不把“预览成功”当成“写入成功”。

---

## 9. 当前限制

- 饿了么商品/TagTree/类目未接入；
- 平台商品类目树是全局通用类目，不是单店专属；
- TagTree 一级分组只用于筛选，批量写只允许叶子；
- 商品保存模板未就绪时不能改类目；
- 活动创建闭环未完成；
- 每日定时同步尚未配置执行时间。

---

## 10. 运维入口

- Web GUI：DSH 当前地址；
- API 前缀：`/merchant-wall/api/`；
- 插件能力登记 Base：https://my.feishu.cn/base/QZIibYiH4aAOTxsgwkTcfDVtn1g
- 能力状态：`/product/data-status-all`
- 批量同步：`POST /product/sync-all`
- 全店状态：商品管理 → 全店数据状态
