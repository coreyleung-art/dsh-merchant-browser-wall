# 平台分类批量归类与 SPU 标签关联

## 平台分类批量

### 预览

```text
POST /product/category/batch/preview
{
  "storeId": "mw-19",
  "categoryId": 200001484,
  "items": [{ "spuId": 25759590361 }]
}
```

返回每个 SPU 的：

```text
当前类目
目标类目
必填属性
缺失属性
是否可行
```

只读，不创建审批。

### 执行

```text
POST /product/category/batch/apply
{
  "storeId": "mw-19",
  "categoryId": 200001484,
  "categoryName": "鲜花",
  "items": [{ "spuId": 25759590361 }],
  "confirm": true
}
```

流程：

```text
逐 SPU category dry-run
→ approval
→ product batch job
→ 写后读回
```

限制：

```text
必须显式 confirm=true
必须有商品写权限
单批最多 20 个 SPU
需要真实 categoryId，不能按名称猜
```

## SPU 标签关联

```text
GET /product/tags/associations?storeId=mw-19&spuIds=25759590361,...
```

返回：

```text
tags[]
categoryId
categoryName
```

限制：

```text
需要门店浏览器运行
单次最多 50 个 SPU
读取商品详情，不写平台
```

面板「商品管理」增加：

```text
批量归类
输入目标类目 ID
预览归类
确认归类
逐 SPU job 状态
加载标签关联
```

标签列显示平台标签名。

## 当前状态

```text
分类批量预览：API + 面板已接，江南西实测通过
分类批量执行：API + 面板 + job 已接
SPU 标签关联：API + 面板已接，江南西实测通过
类目树：可导入本地树；平台树接口未找到
```

### 类目树导入

```text
GET  /product/category/tree
POST /product/category/tree
{
  "nodes": [
    { "id": 200001483, "name": "礼品鲜花", "parentId": 0 }
  ]
}
```

有树时面板用下拉选择；没有树时手输 categoryId。  
不内置伪造的平台分类树。
