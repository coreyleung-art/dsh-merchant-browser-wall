# 技术规范表

> 更新：2026-11-08  
> 适用：`dsh-merchant-browser-wall`  
> 总架构：见 [平台经营能力内核](PLATFORM-CAPABILITY-KERNEL.md)。本文件描述当前实现规范；目标态是内核 + 平台适配包 + 可移植宿主。

---

## 1. 运行时架构

| 层 | 组件 | 职责 |
|---|---|---|
| Host | `index.js` | 工具注册、插件生命周期 |
| Host | `wall-core.js` | 门店/浏览器/CDP/API/审批/任务 |
| Host | `product-db.js` | 商品、TagTree、统一商品 |
| Host | `discount-db.js` | 折扣活动与 SKU |
| Host | `platform-db.js` | 原始实体、字段、值、投影 |
| Kernel | `capability-kernel.js` | 动作契约、平台注册、漂移状态 |
| Kernel | `action-ledger.js` | 反写账本：before/after/inverse/verdict/evidence |
| Kernel | `verification.js` | 双通道验证：consistent/disagree/单通道/无数据/双失败 |
| Adapter | `adapters/meituan.js` | 美团能力清单 |
| Adapter | `adapters/meituan-gates.js` | 分类操作结构门 |
| Client | `client.js` | DSH Web 工作台 |
| Bridge | `lib/bridge-ui.html` | 独立桥接工作台 |
| Transport | HTTP `/merchant-wall/api/` | REST |
| Transport | WS `/merchant-wall/ws` | 实时事件 |

---

## 2. 账号与登录

| 项 | 规范 |
|---|---|
| 账号来源 | 当前插件账号配置 |
| 隔离 | 每账号独立 Edge/Chromium 进程 |
| Profile | 持久化目录 |
| 控制 | CDP，不使用 Playwright |
| 状态 | `stopped / starting / running / error` |
| 登录态 | `logged_in / login_required / unknown` |
| 同步范围 | 配置内全部账号，按登录态和平台能力过滤 |

禁止：

```text
按固定门店 ID 写死同步范围
把“配置里没有”当成“平台没有”
```

---

## 3. 平台支持矩阵

| 能力 | 美团 | 饿了么 |
|---|---|---|
| 浏览器/登录 | 支持 | 支持 |
| 商品快照 | 支持 | 未支持 |
| TagTree | 支持 | 未支持 |
| 商品类目 | 支持 | 未支持 |
| 价格/库存/上下架 | 支持 | 未支持 |
| 折扣活动 | 支持 | 未支持 |
| ERP | 独立 | 独立 |

未支持平台必须返回：

```text
platform_unsupported
```

不能静默跳过或伪成功。

---

## 4. 数据分层

```text
platform_capture_run
platform_entity
platform_field
platform_value
        ↓
投影表
        ↓
功能视图
```

原始层不覆盖、不丢失；投影可重建。

---

## 5. 商品数据表

| 表 | 主键/维度 | 用途 |
|---|---|---|
| `product_spu` | store_id + spu_id | 商品主体、类目名称 |
| `product_sku` | store_id + sku_id | SKU、价格、库存、状态 |
| `product_snapshot` | store_id + captured_at | 快照 |
| `store_tag` | store_id + tag_id | 店铺分类 TagTree |
| `product_tag_link` | store_id + spu_id + sku_id + tag_id | 商品-分类关联 |
| `canonical_product` | canonical_id | 跨店统一商品（本地） |

### 关键语义

```text
store_tag             店铺分类，tagId
product_spu.category  平台商品类目名称
canonical_product     本地统一主数据，不写平台
```

三者不得互相替代。

---

## 6. 分类规范

| 项 | 店铺分类 TagTree | 平台商品类目 |
|---|---|---|
| ID | `tagId` | `categoryId` |
| 来源 | `tagList` | `listCategoryByParentId` |
| 层级 | 一级/二级 | 一级/二级/三级 |
| 批量写 | `batchUpdateMultiTag` | `uniSaveOrUpdate` |
| 写前 | 叶子分类 | 保存模板 + 叶子类目 |
| 写后 | 标签列表读回 | `categoryId` 读回 |
| 本地更新 | `product_tag_link` | `product_spu.category` |

### 计数规范

```text
linkedCount   按 product_tag_link 去重 SPU
productCount  平台聚合值，可能重复
```

UI 默认使用 `linkedCount`。

### 一级分类

```text
筛选：包含全部子分类
批量写：只允许叶子分类
```

---

## 7. 写入规范

统一链路：

```text
dry-run → approval → job → platform write → readback → audit
```

| 阶段 | 要求 |
|---|---|
| dry-run | 不写平台，生成 before/after |
| approval | 显式 confirm，带过期 |
| job | 异步，SKU 隔离 |
| write | 单一平台接口 |
| readback | 必填，和 before/after 比较 |
| audit | 写日志、矩阵、错误 |

### 测试门店

```text
mw-11
mw-21
```

非测试门店：

```text
预览允许
真实写入拒绝
```

---

## 8. 同步规范

`POST /product/sync-all`

输入：

```json
{
  "storeIds": [],
  "startStores": true,
  "stopAfter": true
}
```

规则：

```text
storeIds 为空 → 配置内全部账号
逐店启动
检查登录态
跳过未登录/平台不支持
同步商品快照
同步 TagTree
同步商品-分类关联
只停止本次启动的门店
```

返回：

```text
ok
results[]
totals { stores, synced, skipped, failed }
```

---

## 9. 数据新鲜度

```text
/product/data-status?storeId=
/product/data-status-all
```

字段：

```text
snapshotAt
tagAt
tagCount
linkAt
linkCount
productCount
```

超过 24 小时标黄。

---

## 10. 关键 API

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/stores` | 配置内账号 |
| POST | `/stores/:id/start` | 启动 |
| POST | `/stores/:id/stop` | 停止 |
| GET | `/product/db/skus` | 商品/SKU，可按 tagId |
| POST | `/product/tag-structure/preflight` | 分类 CRUD 结构门预检 |
| GET | `/product/tags/tree` | TagTree + linkedCount |
| POST | `/product/tags/tree/sync` | 抓 TagTree |
| POST | `/product/tags/links/sync` | 重算商品-分类关联 |
| POST | `/product/tags/dry-run` | 分类写入预览 |
| POST | `/product/tags/:id/approve` | 分类写入 |
| GET | `/product/category/tree` | 平台类目树 |
| POST | `/product/category/tree/sync` | 抓平台类目树 |
| GET | `/product/category/preflight` | 类目预检 |
| POST | `/product/category/dry-run` | 类目写入预览 |
| POST | `/product/category/:id/approve` | 类目写入 |
| POST | `/product/sync-all` | 配置化批量同步 |
| GET | `/product/data-status-all` | 全店状态 |
| GET | `/capabilities` | 平台能力矩阵 |
| GET | `/capabilities/:platform` | 单平台动作契约 |
| GET | `/capabilities/base` | Base 原语镜像 |
| GET | `/capabilities/coverage` | Base 原语覆盖/决策统计 |
| GET | `/capabilities/base-reconciliation` | Base vs 插件商品/分类/新鲜度对账 |
| GET | `/capabilities/category-reconciliation` | Base 分类结构与插件 TagTree 逐店对账 |
| POST | `/telemetry/events` | 用户行为事件批量上报 |
| GET | `/telemetry/summary` | 行为/API/异常汇总 |
| GET | `/telemetry/heatmap` | 点击/移动热力图分箱 |
| GET | `/telemetry/events` | 原始事件查询 |
| POST | `/product/activity-gap/scan` | 全店在售 SKU 活动缺口扫描 |
| POST | `/product/activity-gap/join-preview` | 缺口 SKU 加入活动只读预览 |
| GET | `/action-ledger` | 反写账本最近记录 |

---

## 11. 不变量

```text
1. 一个账号一个进程和一个 Profile
2. 写操作必须有 before/after
3. 平台写入必须有读回
4. 测试门店之外不真实写
5. dry-run 不写平台
6. TagTree 与商品类目分离
7. 一级分类筛选包含子类，批量写只写叶子
8. 本地关联写入后立即更新
9. 同步范围来自配置，不写死门店
10. 未登录/不支持平台明确跳过
11. contract-only 动作不能被误执行
```

`assertExecutable` 会在运行时拒绝：

```text
未注册动作
implementation != implemented
缺少 verifyPrimary 的写动作
```

---

## 12. 当前缺口

```text
eleme 商品/TagTree/类目未接入
平台类目树为全局通用树
活动创建闭环未完成
每日定时同步尚未配置
TagTree 平台 productCount 与本地 linkedCount 需长期巡检
```
