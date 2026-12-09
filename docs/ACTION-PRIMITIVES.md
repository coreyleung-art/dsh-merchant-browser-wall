# 动作原语目录

> 更新：2026-11-08  
> 说明：本表是插件当前动作契约。原语不是“页面脚本”，而是带输入、风险、审批、读回和审计的最小动作。  
> 总架构见 [平台经营能力内核](PLATFORM-CAPABILITY-KERNEL.md)：动作原语是内核的契约单元，DSH 只是宿主之一。  
> Base 对账：[BASE-PRIMITIVE-GAP.md](BASE-PRIMITIVE-GAP.md)（83 条 Base 原语 vs 当前 33 条内核动作，其中 12 条为 contract-only）。  
> 分组：[BASE-PRIMITIVE-TRIAGE.md](BASE-PRIMITIVE-TRIAGE.md)。

---

## 1. 原语通用字段

```text
id
name
kind          read | write | control
scope         store | sku | spu | multi-store
risk          low | medium | high
approval      required | optional | none
idempotent    yes | no | conditional
verify        必填，写动作必须有读回
rollback      可回滚 / 不可回滚
```

### ActionContract v2 扩展

```text
sourceTable / sourceRecordId
targetType
preconditions
negativeControls
baseline
inverse
compensation
reversibleClass   reversible | baseline | compensable | irreversible | read-only
verifyPrimary
verifySecondary
verdictStates
gateIds
changeId
evidence
adapterVersion
```

写动作统一：

```text
dry-run → approval → job → write → readback → audit
```

---

## 2. 控制类原语

| id | 动作 | 风险 | 说明 |
|---|---|---|---|
| `store.start` | 启动门店浏览器 | low | 独立 Profile，CDP |
| `store.stop` | 停止门店 | low | 只停目标门店 |
| `store.reload` | 刷新页面 | low | 运行中 |
| `store.back` | 后退 | low | 运行中 |
| `store.open_url` | 打开 URL | low | 运行中 |
| `store.fill_login` | 填充账号 | medium | 不提交 |
| `store.fill_password` | 填充密码 | medium | 不提交 |
| `store.clear_session` | 清理登录态 | high | 需确认 |
| `store.focus` | 切前台 | low | 主页面/IM |

---

## 3. 只读原语

| id | 动作 | 平台 | 数据 |
|---|---|---|---|
| `product.list` | 商品列表 | 美团 | SPU/SKU/价格/库存/状态 |
| `product.detail` | 商品详情 | 美团 | 类目、属性、标签、SKU |
| `product.tags` | 店铺分类 TagTree | 美团 | tagId/父子/层级 |
| `product.tag.links` | 商品-分类关联 | 美团 | spu/sku/tag |
| `category.tree` | 平台商品类目 | 美团 | categoryId/path |
| `discount.list` | 折扣活动列表 | 美团 | 活动/SKU/状态 |
| `discount.detail` | 活动详情 | 美团 | 活动配置 |
| `platform.fields` | 平台字段字典 | 通用 | 原始字段 |
| `platform.entities` | 原始实体 | 通用 | raw JSON |
| `platform.values` | 字段值 | 通用 | 路径/值 |
| `erp.read` | ERP 只读 | ERP | 订单/商品/库存 |
| `batch.status` | 批任务状态 | 通用 | 进度/错误 |

只读原语不得触发写接口。

---

## 4. 商品写入原语

| id | 动作 | 作用域 | 审批 | 读回 | 回滚 |
|---|---|---|---|---|---|
| `product.price.write` | 改价 | SKU | 可选 | 价格 | 有 before |
| `product.stock.write` | 改库存 | SKU | 可选 | 库存 | 有 before |
| `product.shelf.write` | 上下架 | SKU | 可选 | 状态 | 有 before |
| `product.batch.price` | 批量改价 | 多 SKU | 可选 | 逐 SKU | 有矩阵 |
| `product.batch.stock` | 批量库存 | 多 SKU | 可选 | 逐 SKU | 有矩阵 |
| `product.batch.shelf` | 批量上下架 | 多 SKU | 可选 | 逐 SKU | 有矩阵 |
| `product.tag.write` | 加入/移出店铺分类 | SPU/SKU | 必须 | 标签列表 | 可反向 |
| `product.category.write` | 改平台类目 | SPU | 必须 | categoryId | 可反向 |
| `product.title.write` | 改标题 | SPU | 必须 | 标题 | 内容不可自动回滚 |
| `product.detail.write` | 改文字详情 | SPU | 必须 | 详情 | 内容不可自动回滚 |
| `product.image.write` | 改主图 | SPU | 必须 | 主图 | 内容不可自动回滚 |
| `product.delete` | 删除商品 | SPU | 必须 | 回收站 | 回收站语义 |
| `product.migrate` | 跨店迁移 | 多店 | 必须 | 目标店商品 | 需显式清理 |

所有真实写入受测试门店白名单约束：

```text
mw-11
mw-21
```

---

## 5. 分类原语边界

### 店铺分类 TagTree

```text
tagId
```

- 一级分类用于筛选；
- 批量加入/移出只允许叶子分类；
- 写接口：`batchUpdateMultiTag`；
- 写后读回标签列表；
- 写后更新 `product_tag_link`。

### 平台商品类目

```text
categoryId
```

- 与 TagTree 完全分离；
- 需要保存模板；
- 写接口：`uniSaveOrUpdate`；
- 写后读回 `categoryId`；
- 写后更新本地 `product_spu.category`。

---

## 6. 营销原语

| id | 动作 | 状态 | 风险 |
|---|---|---|---|
| `discount.list` | 活动列表 | 可用 | low |
| `discount.offline.preview` | 下线预览 | 可用 | low |
| `discount.offline.apply` | 活动下线 | 可用，测试门店 | high |
| `discount.create` | 新建活动 | 未闭环 | high |
| `discount.sku.join` | 加入活动商品 | 未闭环 | high |
| `promotion.budget.read` | 推广预算 | 可用 | low |
| `promotion.budget.adjust` | 调预算 | 有条件 | high |

---

## 7. 审批与审计

审批记录：

```text
id
kind
storeId
spuId/skuId
before
after
status
expiresAt
readback
verified
error
```

状态：

```text
pending
approved
partial
failed
verification_failed
expired
```

写日志：

```text
action
value
mode
beforeItems
results
verification
```

---

## 8. 不可承诺

```text
只读成功 ≠ 写入成功
写入返回成功 ≠ 读回一致
平台页面成功 ≠ 本地投影已更新
一级分类计数 ≠ 去重商品数
商品类目 ≠ 店铺分类
```
