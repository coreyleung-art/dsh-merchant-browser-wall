# Base 原语路径实测

> 日期：2026-11-08  
> 测试门店：mw-11  
> 原则：只读探针 + 写 dry-run；真实写入一律不走本测试。

## 1. 只读路径

| Base 原语 | 插件路径 | 结果 |
|---|---|---|
| `chrome_session` | `/stores` | 200 |
| `product_list_query` / `searchListPageNew` | `/product/db/skus` | 200，5 条样本 |
| `tagList` | `/product/tags/tree` | 200，45 个分类 |
| `category_list` | `/product/category/tree` | 200，427 个类目 |
| `uniDetail` | `/product/tags/associations` | 200，1 个 SPU |
| `query_discounts` / `activity_query` | `/product/discounts` | 200 |
| `product.category.preflight` | `/product/category/preflight` | 200 |
| `product.data-status` | `/product/data-status` | 200 |
| `save-template` | `/product/save-templates` | 200，2 个模板 |

结论：

```text
9 条只读路径全部 200
```

## 2. 写 dry-run 路径

测试 SKU：

```text
skuId=46427328743
spuId=25027151503
```

| 动作 | dry-run | 审批 |
|---|---|---|
| `product.price.write` | 200 pending | 拒绝 200 |
| `product.stock.write` | 200 pending | 拒绝 200 |
| `product.shelf.write` | 200 pending | 拒绝 200 |

结论：

```text
dry-run 路径正确
审批拒绝路径正确
没有执行平台写
```

## 3. 已真实验证过的写动作

此前已完成：

```text
TagTree 加入 / 移出
平台类目写入 / 恢复
```

对应：

```text
product.tag.write
product.category.write
```

## 4. 仍不能测试的路径

```text
contract-only 12 条
未映射 64 条
```

原因：

```text
没有执行实现
或 Base 只有旧仓库脚本，当前插件没有对应 API
```

## 5. 分类 CRUD 预检路径

新增：

```text
POST /product/tag-structure/preflight
```

支持：

```text
create-root
create-child
rename
delete
sort
```

mw-11 实测：

```text
create-root 测试分类 → feasible=true
delete 有 5 条商品关联的分类 → blocked
delete 0 商品分类未确认运营位 → blocked
delete 0 商品分类 confirmOperational=true → feasible
create-child → feasible
sort → feasible
```

这一步只返回预检结果，不写平台。

## 6. 结论

```text
已映射的只读路径：通过
已映射的写 dry-run：通过
TagTree / 类目真实写入：已验证
contract-only / 未映射：未通过插件路径验证
```

不能把“Base 有原语”当成“插件路径已验证”。
