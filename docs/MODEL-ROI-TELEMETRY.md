# 模型 / 策略投入产出数据模型

> 目标：回答“这个模型/策略用了多久、带来多少流量、花了多少投流预算和成本、每个时间段投产如何、是否划算”。

## 1. 实体

### 模型

```text
model_registry
- id
- name
- version
- category
- status
- target_roi
- hourly_cost
- started_at
- ended_at
- notes
```

### 使用记录

```text
model_usage
- model_id
- store_id
- channel
- start_at
- end_at
- duration_ms
- requests
- tokens
- traffic
- conversions
- revenue
- ad_spend
- cost
- meta_json
```

粒度：

```text
模型 × 门店 × 渠道 × 使用时段
```

## 2. 指标

```text
使用时长 = sum(duration_ms) / 3600000
总投入 = ad_spend + cost
贡献 = revenue - 总投入
ROI = 贡献 ÷ 总投入
ROAS = revenue ÷ ad_spend
每次请求成本 = 总投入 ÷ requests
每流量成本 = 总投入 ÷ traffic
每小时收入 = revenue ÷ 使用小时
```

## 3. 是否划算

```text
贡献 > 0
且 ROI >= target_roi
→ 划算
```

否则：

```text
不划算
```

target_roi 由模型配置，默认 1.5。

## 4. 时间维度

支持：

```text
hour：按小时
day：按天
```

每个时间段输出：

```text
使用时长
请求
流量
投流
成本
收入
贡献
ROI
ROAS
每请求成本
每流量成本
是否划算
```

## 5. API

```text
POST /models
GET  /models

POST /models/:id/usage
GET  /models/:id/roi?from=&to=&bucket=hour|day
```

## 6. Agent 工具

```text
merchant_wall_model_telemetry
action=status|register|record|report
```

## 7. 工作台

```text
模型投入产出
- 登记模型
- 记录使用：时长、请求、流量、投流、成本、收入
- 按小时/天查看
- 总投入、收入、贡献、ROI
- 划算 / 不划算
```

## 8. 数据质量要求

```text
model_id 必填
start_at / end_at 必填
没有收入时 ROI 显示“—”
没有投流和成本时不计算 ROI
不使用估算值冒充真实收入
```

## 9. 真实日志接入

来源：

```text
C:\Users\YOUR_USERNAME\.dsh\profiles\desktop\api-router\usage\*.jsonl
```

字段：

```text
id
at
provider
model
promptTokens
completionTokens
totalTokens
cost
currency
latencyMs
status
```

导入：

```text
POST /models/import
```

导入逻辑：

```text
provider-model 自动注册为模型
at - latencyMs 作为开始时间
latencyMs 作为使用时长
totalTokens 作为 tokens
cost 作为成本
external_id 去重
```

实测：

```text
文件：1
导入：1
重复导入：duplicates=1
```

真实记录：

```text
模型：deepseek-deepseek-chat
tokens：8
cost：0.000022 CNY
ROI：-1
是否划算：否
```

当前没有收入数据，所以 ROI 为负是正确结果，不是伪造。

## 10. 门店归属与推广/折扣对齐

导入时可以指定归属门店：

```text
POST /models/import
{
  "dir": "...",
  "storeId": "mw-19",
  "channel": "meituan"
}
```

已有记录可补归属：

```text
PATCH /models/usage/:id/attribution
{
  "storeId": "mw-19",
  "channel": "meituan"
}
```

对齐报告：

```text
GET /models/:id/roi/context?bucket=hour&storeId=mw-19
```

新增字段：

```text
promotionSpend
discountRows
totalSpend = 模型成本 + 推广花费
alignedContribution
alignedRoi
revenueAvailable
```

说明：

```text
推广花费取小时快照的今日累计最大值
折扣数为该小时快照行数
折扣收入尚未接入，不用估算值代替
```

实测：

```text
用量 id=2 归属到 mw-19
报告 recordCount=1
promotionSpend=0（用量时间不在当前推广快照范围）
totalSpend=0.000022
```

## 11. 后续

1. 接入真实模型使用日志
2. 按小时自动汇总
3. 增加停用/归档
4. 增加目标 ROI 调整历史
5. 把模型 ROI 与推广预算、折扣聚合打通
6. 加入能力护照：模型投入产出属于 I1/I2，读取和报表高价值低风险
