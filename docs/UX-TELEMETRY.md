# 用户行为遥测与热力图

> 2026-11-09

## 1. 目标

记录插件使用过程中的：

```text
点击
指针移动
指针按下
键盘
滚动
视图切换
API 调用成功 / 失败 / 耗时
前端异常
未处理 Promise 异常
在线 / 离线
页面可见 / 隐藏
```

并生成：

```text
点击热力图
移动热力图
Top 点击目标
最近异常
事件 / 会话 / API 汇总
```

## 2. 数据落点

```text
SQLite：<dataDir>/ux-telemetry.db
表：
  ux_session
  ux_event
  ux_meta
```

`ux_event` 字段：

```text
session_id
at            毫秒时间戳
kind          click / move / pointer / key / scroll / view / api / exception / lifecycle
view          当前视图
store_id
target        脱敏后的元素描述
action        动作或 API
ok            成功/失败
duration_ms   API/耗时
x, y, vw, vh  视口坐标
error
meta
```

索引：

```text
at
(kind, at)
(view, at)
(session_id, at)
```

## 3. 接口

```text
POST /merchant-wall/api/telemetry/events
GET  /merchant-wall/api/telemetry/summary?from=&to=&view=
GET  /merchant-wall/api/telemetry/heatmap?kind=&from=&to=&view=&bins=
GET  /merchant-wall/api/telemetry/events?from=&to=&view=&limit=
```

工具：

```text
merchant_wall_telemetry_summary
merchant_wall_telemetry_heatmap
```

## 4. 客户端上报

```text
批量队列
每 2.2 秒 flush
每批最多 120 条
页面隐藏 / pagehide 用 sendBeacon
队列上限 600 条
```

指针移动：

```text
100ms 采样，保留热力位置，不记录每一个像素
```

## 5. 隐私边界

```text
不记录输入框内容
不记录密码
不记录剪贴板内容
不记录页面截图
敏感字段只记录 sensitive-field
```

目标只保留：

```text
tag / id / class / role / aria-label / 文本摘要
```

## 6. 保留期

```text
30 天
每小时最多清理一次
```

## 7. UI

新增顶部模式：

```text
行为热力图
```

包含：

```text
1d / 7d / 30d
全部视图 / 单视图过滤
点击 / 移动
事件、会话、点击、移动、API、异常卡片
API 成功率 / P95 / 异常率
高频错误分组
异常率 >10% 或 API 成功率 <95% 时告警
热力画布
Top 目标
最近异常
原始事件流
导出 CSV
```

## 8. 设计选择

```text
行为日志和业务日志分开：
  action-ledger.db 记录写操作和审批
  ux-telemetry.db 记录用户行为与异常

不在浏览器里直接访问 ERP/平台
遥测只发同源 /merchant-wall/api
```

## 9. 验收

```text
POST 5 条事件 → inserted=5
summary → events/sessions/clicks/moves/api/errors
heatmap click → 分箱坐标
工具 summary/heatmap → 200
```

## 10. 刷新

客户端采集代码更新后需要刷新 DSH 页面，旧 bundle 不会自动替换。
