# 单店商品管理目录

## 目标

把单店全量商品拉进插件，结构上对齐商家后台「商品管理」：

```text
左侧分类
顶部搜索 / 状态
全量商品表
底部批量操作
```

## 已实现

```text
单店切换
分类侧栏与数量
商品图片、名称、SPU、SKU、规格
价格 / 库存 / 上下架状态
搜索商品 / SKU / 编码
全部 / 在售 / 下架
勾选商品
批量改价预览 + 确认
批量上下架预览 + 确认
批量添加 / 移除平台标签
```

## 数据来源

```text
GET /product/db/skus?storeId=&limit=5000
GET /stores/:id/product-tags/list
POST /product/writes/batch/dry-run
POST /product/writes/batch/:id/approve
POST /products/batch  (tag)
```

## 明确未完成

```text
分类改名 / 新建 / 排序
批量修改平台类目
商品编辑弹窗
商品创建 / 删除
逐商品标签显示
```

平台类目修改目前只有单 SPU 的 dry-run / approve，并且需要 categoryId；
在这些接口确认前，不把分类编辑做成“看起来能改”的假按钮。

## 安全

```text
改价 / 上下架走 dry-run + approval
批量确认逐 SKU 读回
标签写入有二次确认
超过 50 SKU 的预览会被后端拦截
```

## 当前限制

```text
商品快照需要先同步
标签加载依赖门店浏览器运行
单次最多 50 个 SKU
分类侧栏只是筛选，不是平台分类编辑器
```
