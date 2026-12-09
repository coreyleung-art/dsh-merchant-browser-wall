# ERP 销售导入契约（sales-ingest）

> 更新：2026-11-09  
> 来源：ERP 开发端修复反馈 + 生产只读验收  
> 原则：先 preview，后 import；批次可 revoke；不在插件里猜字段。

## 1. 新契约

```text
POST /api/erp/sales-ingest/preview
POST /api/erp/sales-ingest/import
GET  /api/erp/orders/batches/:batchId/revoke-preview
POST /api/erp/orders/batches/:batchId/revoke
```

请求：

```json
{
  "channel": "meituan",
  "storeId": "store-fs",
  "bizDate": "2026-11-09",
  "dryRun": true,
  "orders": [
    {
      "orderNo": "MT-123456",
      "lines": [
        { "productName": "玫瑰", "quantity": 2, "amount": 200 },
        { "productName": "百合", "quantity": 1, "amount": 100 }
      ]
    }
  ]
}
```

关键规则：

```text
门店归属：顶层 storeId
订单号：orders[].orderNo
多商品：orders[].lines[]，1..200 行，不拆单
读回：sales_orders.order_no
rawOrderId：可选，不作为唯一权威
```

## 2. 插件工具

```text
merchant_wall_erp_sales_ingest_preview
merchant_wall_erp_sales_ingest_apply
```

预览：

```text
channel + storeId + bizDate + orders
零写入
返回 batchId=PREVIEW-...
```

导入：

```text
必须 confirm=true
返回 batchId=IMP-...
```

撤销：

```text
GET /erp/sales-ingest/batches/:id/revoke-preview
POST /erp/sales-ingest/batches/:id/revoke
```

## 3. 凭据

DSH 当前身份使用 MCP gate key，不再使用 ERP admin 账号：

```text
凭据名：p51-dsh插件
类型：mcp_gate_key
请求头：X-MCP-Key
owner：dsh-当班mtm
范围：store-th（只读）
```

本地凭据别名：

```text
merchant-browser-wall/erp-mcp
```

历史 admin 凭据已从插件 ERP 租户清除：

```text
adminConfigured=false
agentConfigured=false
keyConfigured=true
```

`/api/feedback` 仍只接受 admin JWT，但本会话不再用 admin 登录；需要反馈时再单独申请机器身份。

## 4. 实测

```text
POST preview
storeId=store-fs
orders=1
lines=2
amountIn=300
consistent=true
```

导入 guard 实测：

```text
confirm=false → 拒绝
```

## 5. 边界

```text
不能在无 storeId 时导入
不能把多门店混在一批
不能在未 preview 时直接 apply
不能把 dry-run 结果当成已写入
```

## 6. 与销售缺口扫描的关系

标准化总契约：
- [ERP-STANDARD-INTEGRATION-SPEC.md](ERP-STANDARD-INTEGRATION-SPEC.md)

销售域详细规范：
- [ERP-SALES-INGEST-SPEC.md](ERP-SALES-INGEST-SPEC.md)

缺口扫描见：

- [ERP-SALES-GAP-2026-11-09](../../.mwall-dev/ERP-SALES-GAP-2026-11-09.md)

新导入解决：

```text
门店归属
多商品拆单
订单号缺失
dry-run 零写入
批次回滚
```

不解决：

```text
历史 137 天缺失
906 行历史 SKU 缺失
只有美团渠道
```
