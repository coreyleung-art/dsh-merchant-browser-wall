# 跨店商品迁移能力规划

## 1. 定义

跨店商品迁移 = 把一个门店的商品复制到另一个门店。

默认是 **copy**，不是 move：

```text
源商品保留
目标店创建新商品
价格 / 库存 / 上下架可重新设置
```

## 2. 测试范围

只允许：

```text
mw-11 守白
mw-21 花千束
```

当前预览实测：

```text
mw-11 SPU 20874876245
→ mw-21
```

结果：

```text
blockers:
TARGET_CATEGORY_UNMAPPED
ROLLBACK_UNAVAILABLE
```

这是真实结论，不是代码失败。

## 3. 迁移需要搬运的字段

```text
商品名称
主图
平台类目
类目属性
标签
SKU / 规格
价格
库存
上下架
```

不能只复制标题和价格。

## 4. 当前已实现

```text
POST /product/migration/preview
POST /product/migration/draft
merchant_wall_product_migration_preview
merchant_wall_product_migration_draft
```

支持：

```text
单商品
多商品
多目标门店
测试门店限制
只读阻断项
基于目标店保存模板生成创建 payload 草稿
```

不创建商品。

草稿实测：

```text
mw-11 母亲节花束 SPU 20875227323
→ mw-21
targetCategoryId=200001483
draft 生成成功
spuId=0
skuCount=1
```

预校验：

```text
第一次：商品分类为空 / 图片格式
修复：保留模板 tagList、去掉图片 @尺寸后缀
第二次：stage=validated code=0 legal=1
```

真实创建入口已接，并完成受控测试：

```text
POST /product/migration/create
→ created=true
→ productId/spuId=28672885602
→ skuId=54806115613
→ 删除成功
→ 删除后详情查询失败，商品已清理
```

## 5. 核心阻断

### 5.1 目标类目映射

源店类目名称不能直接当目标店类目 ID。

需要：

```text
migration-category-map.json
{
  "mw-21": {
    "节日庆典用品": 目标类目ID
  }
}
```

没有映射：

```text
TARGET_CATEGORY_UNMAPPED
```

### 5.2 创建与删除已闭环

已增加：

```text
POST /product/migration/validate
POST /product/migration/create
POST /product/delete/apply
```

`validate` 调用 `uniPreValidate`：

```text
legal=1
```

`create` 调用 `uniSaveOrUpdate`，受控测试成功：

```text
spuId=28672885602
skuId=54806115613
```

删除调用：

```text
POST /reuse/sc/product/food/w/batchDelete
```

结果：

```text
删除成功
删除后商品详情查询失败
```

因此不再保留 `ROLLBACK_UNAVAILABLE` 阻断。

## 6. 单品迁移流程

```text
选择源店 + 源商品
选择目标店
映射目标类目
生成迁移计划
检查阻断项
生成创建草稿
人工确认
创建商品
写后读回
失败回滚 / 清理
```

## 7. 批量迁移流程

已接异步 job：

```text
POST /product/migration/batch
GET  /product/migration/batch/jobs
GET  /product/migration/batch/jobs/:id
```

流程：

```text
选择源店
选择多个商品
选择多个目标店
逐商品创建
逐商品读回
可选自动清理
```

实测（测试门店）：

```text
job=migjob-1793989974194-0v7e
status=succeeded
item.status=created_and_cleaned
createdSpuId=28669392423
skuIds=[54806421451]
readback.name=MWTESTB-20875227323-...
readback.skuCount=1
删除后详情查询失败
```

限制建议：

```text
单批商品 ≤ 20
单批目标门店 ≤ 5
单批创建 ≤ 50
```

## 8. 计划数据结构

```json
{
  "id": "mig-...",
  "mode": "copy",
  "sourceStoreId": "mw-11",
  "sourceSpuId": 20874876245,
  "targetStoreId": "mw-21",
  "targetCategoryId": 0,
  "status": "blocked",
  "blockers": [],
  "draft": {},
  "createdSpuId": 0,
  "readback": {},
  "createdAt": 0,
  "updatedAt": 0
}
```

## 9. 开发阶段

### Phase 0 已完成

```text
只读迁移预览
多商品/多门店
测试门店限制
阻断项
```

### Phase 1

```text
类目映射配置
目标类目树
图片可访问性检查
属性/标签映射检查
```

### Phase 2

```text
单品创建 API 捕获
创建草稿
人工确认
写后读回
```

### Phase 3

```text
批量迁移 job
逐商品状态
失败隔离
重试
```

### Phase 4

```text
回滚 / 删除刚创建的测试商品
审计
RBAC
```

## 10. 安全要求

```text
必须 dry-run
必须人工确认
必须测试门店
必须记录 createdSpuId
必须读回
失败不能静默成功
不允许跨过商品创建 API 直接猜表单
```

## 11. 当前待办

```text
目标类目映射数据
商品创建真实接口
图片上传
属性复制
标签复制
单品创建测试
批量 job
回滚
```

## 12. 结论

```text
跨店商品迁移的“计划/预检”能力已经可用。
“真实创建”还不具备，必须先补类目映射和商品创建 API。
```
