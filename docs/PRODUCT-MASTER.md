# 统一商品主数据与跨店商品中心

## 主数据

```text
canonical_product
  canonical_id
  name_key
  name
  category
  tags
  updated_at

product_mapping
  canonical_id
  store_id
  spu_id
```

生成规则：

```text
名称规范化（小写、去空格和标点）
→ 同名商品合并为一个 canonical
→ 每个门店 SPU 建立映射
```

## 接口

```text
GET  /product/master?limit=...
POST /product/master/rebuild
```

实测：

```text
5 个统一商品
同名商品可跨 3 家门店
价格区间来自各店 SKU
```

## 跨店商品中心

入口：

```text
插件顶部 → 商品中心
```

交互：

```text
统一商品行
→ 展开各店变体
→ 点击价格 / 库存进入编辑
→ 上下架直接选择
→ 门店/SKU 数可展开为 SKU 行
→ 分类 / 标签点击编辑（本地主数据）
→ 单行保存 / 勾选批量保存 / 保存全部修改 / 撤销全部
→ 每行显示保存中 / 成功 / 失败
```

SKU 行级反馈：

```text
点击门店行的 SKU 数展开
每个 SKU 单独一行
显示 SKU ID / 规格 / 价格 / 库存 / 上下架
每个 SKU 可单独勾选
SKU 多选后可批量：改价 / 改库存 / 上下架 / 标签
批处理 job matrix 的逐 SKU 状态映射到对应行
成功 / 失败 / 错误原因
```

粒度说明：

```text
价格 / 库存 / 上下架：SKU 级
标签 / 分类 / 属性：SPU 级
折扣：活动级，尚未接入 SKU 批处理
```

持久化：

```text
product-batch-jobs.json
商品中心「最近批处理结果」
刷新后仍可查看
展开显示 门店 / 商品 / SKU / 状态 / 错误
```

批量保存已支持：

```text
不同行可以有不同目标值
按 action + value 拆成多个 job 顺序执行
行状态合并
```

保存链路：

```text
batch dry-run
→ batch approve
→ 逐 SKU 读回
→ 行状态
```

主数据编辑：

```text
PATCH /product/master/:canonicalId
{
  "category": "礼品鲜花",
  "tags": "花束,生日"
}
```

人工合并/拆分：

```text
POST /product/master/merge
{ "sourceIds": ["cp-a"], "targetId": "cp-b" }

POST /product/master/split
{ "canonicalId": "cp-b", "storeId": "mw-19", "spuId": 123 }
```

合并/拆分写入 `product_mapping_lock`，重新生成主数据时不会被名称规则覆盖。

只改插件自己的统一主数据，不改平台商品类目。

## 全店编辑（2026-11-13）

统一商品行增加 `全店编辑`：

```text
价格 / 库存 / 上下架
空字段保持原值
预览后保存
```

保存仍走：

```text
batch dry-run → approval/job → 逐 SKU 读回
```

只改填写的字段，不会因为只改库存而覆盖价格。

## 聚合内容 / 属性 / 类目

```text
全店编辑：价格/库存/上下架，带 before/after 预览抽屉
属性差异：按门店读取属性，只读对比
内容下发：标题/主图/详情/平台类目 ID，逐店 dry-run → approve → 读回
批量编辑台：名称/标签/细分属性行内编辑，提交后逐行状态
批量编辑台提交走 Host job:
  POST /product/content/jobs
  GET  /product/content/jobs/:id
```

内容与类目写入仍受：

```text
测试门店白名单
保存模板存在
审批 + confirm
读回校验
```

## 读回重试

平台保存后读模型可能短暂返回旧值。`verifyBatchWrite` 现在最多重试 3 次：

```text
第 1 次立即读
失败 → 0.9s
失败 → 1.5s
```

避免把真实成功误判为 verification_failed。

## 当前限制

```text
主数据只按商品名合并，未做人工别名合并
分类和标签编辑只写本地主数据，不写平台
标签目录可加载，但 SPU 标签关联未读
批量保存同一动作要求同一目标值
单次最多 50 个 SKU
```

## 商品管理 2.0

商品问题中心、质量分、跨店一致性、ChangeSet 执行/回滚和 blocked 字段模型见：

```text
docs/PRODUCT-OPS-2.0-PLAN.md
```

## 下一步

```text
人工合并/拆分 canonical
主数据分类和标签编辑
平台分类批量归类
SPU 标签关联读取
```
