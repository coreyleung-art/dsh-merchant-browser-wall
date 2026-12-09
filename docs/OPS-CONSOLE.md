# 跨店运营面板

## 入口

插件主面板顶部：

```text
跨店运营
```

## 能力

```text
门店多选
刷新跨店折扣
刷新跨店推广预算
批量登录检查
批量同步订单
跨店批量改价 / 上下架
```

## 跨店批量流程

```text
选择门店
→ 加载商品
→ 勾选 SKU（单次最多 50）
→ 选择改价或上下架
→ 生成预览
→ 查看 before / after
→ 确认写入
→ 读回结果
```

安全边界：

```text
预览只创建 approval，不写平台
确认写走既有 batch approve
写后逐 SKU 读回
门店未运行会失败，不会静默成功
超过 50 SKU 直接拦截
```

## 当前限制

```text
写操作仍要求门店浏览器在运行
没有跨店预算批量调整
没有跨店商品创建/删除
折扣收入未接入
```

## 相关接口

```text
GET  /product/db/skus
POST /product/writes/batch/dry-run
POST /product/writes/batch/:id/approve
GET  /product/discounts?stores=...
GET  /promotion/budgets?stores=...
POST /batch/tasks
```
