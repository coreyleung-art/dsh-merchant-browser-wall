# Base 原语 → 代码静态核对

> 只做静态符号核对；“code-verified”不代表平台实测。

| Base 原语 | 内核动作 | 代码符号 | 状态 |
|---|---|---|---|
| `activity_query` | `discount.list` | `queryStoreDiscounts` | code-verified |
| `change_price` | `product.price.write` | `batchProductWrite` | code-verified |
| `chrome_session` | `store.start` | `startStore` | code-verified |
| `edit_discount` | `discount.edit` | `—` | contract-only |
| `off_shelf` | `product.shelf.write` | `batchProductWrite` | code-verified |
| `on_shelf` | `product.shelf.write` | `batchProductWrite` | code-verified |
| `product_batch_downshelf` | `product.shelf.write` | `batchProductWrite` | code-verified |
| `product_batch_stock` | `product.stock.write` | `batchProductWrite` | code-verified |
| `product_batch_upshelf` | `product.shelf.write` | `batchProductWrite` | code-verified |
| `product_list_query` | `product.list` | `syncStoreProducts` | code-verified |
| `query_discounts` | `discount.list` | `queryStoreDiscounts` | code-verified |
| `discount_create` | `discount.create` | `—` | contract-only |
| `batchUpdateMultiTag` | `product.tag.write` | `batchProductWrite` | code-verified |
| `tagList` | `product.tags` | `readStoreProductTags` | code-verified |
| `batchSaveTags` | `tag.save` | `—` | contract-only |
| `tag/delete` | `tag.delete` | `—` | contract-only |
| `batchUpdateTagSequence` | `tag.sort` | `—` | contract-only |
| `searchListPageNew` | `product.list` | `syncStoreProducts` | code-verified |
| `uniDetail` | `product.detail` | `readProductDetail` | code-verified |

## 统计

- code-verified: 14
- contract-only: 5