# 商品管理页复刻计划（竞品交互）

日期：2026-11-16  
参考：两张竞品商品管理截图  
目标位置：当班-外卖管理聚合中心 · 商品管理 / ProductWorkbenchView

## 1. 视觉扫描结论

### 页面上半部

```text
筛选行 1：
  商品名 输入 + 搜索
  sku id 输入
  价格区间 原价+活动价 / 最低价 - 最高价
筛选行 2：
  月售区间 最低 - 最高
  是否折扣 / 是否上架 / 有无平台活动
提示条：
  红色平台提示 + 刷新活动商品
```

### 批量工具区

```text
左侧：搜索 / 启用高清图 / 起始序号 / 结束序号 / 批量勾选
右侧：已选择 N 项 / 反选 / 按分类勾选 / 按商品名勾选
      查询商品 / 刷新平台活动商品 / 批量删除
      商品功能 / 折扣活动功能 / 主图功能
第二行：图片详情功能 / 其他功能
```

### 表格

```text
列：
  checkbox
  序号
  排序（上/下箭头）
  商品名
  图片
  规格
  所属分类
  编辑（独立小图标）
  库存（可排序）
  日志
  活动排序（可排序）
  操作（下线折扣/置顶/更新信息/商品详情/删除/主图框/图片详情）
```

视觉特征：

```text
高密度、行高较大（商品名换行）
表头浅灰、正文白底
绿色库存/状态强调
操作以文字链接为主，危险操作红色
```

## 2. 原生 table 规范

必须使用：

```html
<table>
  <caption>商品管理列表</caption>
  <colgroup>...</colgroup>
  <thead>
    <tr>
      <th scope="col">...</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>...</td>
    </tr>
  </tbody>
</table>
```

要求：

```text
caption 视觉隐藏但可读
colgroup 固定列宽，商品名列自适应
thead sticky
首列 checkbox + 序号固定
th scope=col
排序列表头 aria-sort
行操作按钮有 aria-label
空态用 tr > td colSpan
```

## 3. 数据映射

| 竞品列 | 当前可用数据 |
| --- | --- |
| 商品名 | `row.name` |
| 图片 | `row.picture` |
| 规格 | `row.skuCodes[0]`（不足时 —） |
| 所属分类 | `row.category` |
| 库存 | `row.stock` |
| 门店 | `row.storeName` |
| SKU | `row.skuId` |
| 价格 | `row.price` |
| 上架 | `row.sellStatus` |

暂缺：

```text
月售
是否折扣
有无平台活动
活动排序
商品日志（已有全局日志，但行级日志待接）
```

这些列先显示 `—` 或禁用，不造假数据。

## 4. 分阶段

### P0 结构（已完成）

```text
原生 table + colgroup + caption
12 列结构
首列/表头 sticky
行选择、全选、反选（表头）
空态/加载
```

证据：

```text
客户端截图：.mwall-dev/prodtable-final.png
表格：mbw-catalog-table-pro
caption/colgroup/th scope 已写入
```

### P1 工具栏（已完成）

```text
已选 N 项
反选
按分类勾选
按商品名勾选
刷新活动商品
批量删除（待接审批，禁用）
批量改价 / 批量上下架
SKU 筛选
价格区间
```

证据：

```text
.mwall-dev/prodtable-p2.png
```

### P2 行操作（进行中）

```text
详情：只读弹层已接入
改价 / 改库存 / 上下架：复用批量台
主图 / 图片详情：待接
日志：行级日志待接
删除：待接审批
置顶 / 活动排序：待接
```

### P3 筛选与竞品对齐

```text
sku id
月售区间
是否折扣
是否上架
有无平台活动
```

### P4 验收

```text
1280 截图
768 横向滚动
320 容器滚动
键盘 Tab 可达
UIA 选择/反选/批量
```

## 5. 非目标

```text
不复制竞品绿色主题皮肤
不复制红色平台提示原文
不做平台没有数据支撑的假列
不做未验证的删除/折扣写入
```

## 6. 当前验收状态（2026-11-16）

```text
design_validate：PASS 100/100
error=0 / warning=0
原生 table 语义通过
focus-visible 使用 --dsw-alias-brand-primary
```

已实测：

```text
分页：第 1/21 页 · 1019 条
每页 50 行
库存排序
```

证据：

```text
.mwall-dev/prodtable-p3.png
```

manual 待办：

```text
触控目标 44px
320 / 768 / 1280 实机
状态齐全
文案
许可
```
