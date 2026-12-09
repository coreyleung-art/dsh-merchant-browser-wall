# 配方分页与 DOM 列表能力

> 2026-11-04 · 已在 `wall-core.js` 实现并通过离线自测。

## 1. 用法

配方页新增两个可选字段：

```jsonc
{
  "id": "violation-list",
  "name": "违规列表",
  "url": "https://...",
  "wait": { "contains": "违规", "timeoutMs": 20000 },
  "steps": [
    { "type": "click", "selector": ".some-tab", "waitMs": 800 }
  ],
  "pagination": {
    "maxPages": 10,
    "next": { "selector": "li a[aria-label='Next']", "waitMs": 1200 },
    "list": {
      "itemSelector": ".violation-item",
      "dedupeKey": "id",
      "fields": [
        { "key": "id", "selector": ".id", "attr": "data-id" },
        { "key": "title", "selector": ".title" },
        { "key": "time", "selector": ".time", "pattern": "([0-9]{4}-[0-9]{2}-[0-9]{2})" }
      ]
    }
  },
  "fields": [ /* 第一页字段；分页后页会用文本/DOM 重新提取 */ ]
}
```

执行顺序：

```
导航 → 页面等待 → steps 点击 → 网络接口等待 → 第一页字段/列表提取
  → 循环：点“下一页” → 等待 → 重新提取字段/列表 → 合并
```

## 2. 行为

- `pagination.maxPages`：上限 30（防死循环）；
- `next`：支持 `selector` / `text` / `contains`，只点可见元素；
- 点击前检查 `disabled`/`aria-disabled`，点不动就停；
- 有 `list` 时按页追加 items，`dedupeKey` 去重；
- 如果点了但本页没有新增列表项，也会停下（防止最后一页空点）；
- 返回 `pagination: { pagesVisited, maxPages, pageFields, list:{items} }`。

## 3. 已测

本地 3 页、每页 2 项、第 3 页 next 按钮 disabled：

- `pagesVisited = 3`
- `list.items.length = 6`，id=1..6
- 第 4 页不会继续点（disabled / 无新增项）

之前还测过：25 次点击上限、`maxPages` 截断、无 next 元素直接停止。

## 4. 限制

- **网络字段只取第一页**：分页后的字段用文本/DOM 重新提取；网络接口若按页返回列表，暂不自动合并；
- `list` 目前是 **DOM 列表**，需要平台选择器；不同平台要分别配置；
- 不支持滚动加载、输入框分页、页码直接跳转；
- 分页会改变当前页面（只读采集，但会离开首页）；配方应在结束前可接受这个副作用；
- 平台 DOM 改版时 `itemSelector` 会失效，需要重新嗅探。

## 5. 下一步

1. 给违规列表配置真实 DOM 选择器，把 50 条全部拿回；
2. 给商品列表配置分页，拿全 485 条；
3. 增加 `list` 的 **network JSON 数组**模式（一次请求拿全量，优于翻页）；
4. 给分页加 `maxPages` + 覆盖率/条数校验，避免「数据不全却成功」。
