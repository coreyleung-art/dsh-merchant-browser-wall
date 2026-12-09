# 推广预算调整：技术复盘与可靠性修复

> 事件：2026-11-06 江南西 / 初蘅天河 / 佛山禅城预算调整多次失败，累计耗时接近 1 小时。
> 结论：不是“预算设计没做”，而是实现层仍是原型级 UI 自动化。

## 1. 失败时间线

```text
江南西 +50：
- 第一次：CDP 连接已关闭
- 重试：没有找到“一站式推广”入口
- 再次：tool call aborted

初蘅天河 +50：
- CDP 未连接
- 重启浏览器后再次 aborted

佛山 +50：
- 未执行
```

没有确认成功的预算写入。

## 2. 根因

### 2.1 固定等待，不是条件等待

原流程：

```text
打开首页 → sleep
点门店推广 → sleep
导航推广页 → sleep
点一站式推广 → sleep
```

页面慢或加载失败时，固定等待会：

```text
太短：找不到入口
太长：每次多等 20–40 秒
```

三店顺序执行，很容易到分钟级。

### 2.2 CDP 断开没有自动恢复

浏览器 target 被关闭或重载后：

```text
session.state 仍是 running
cdp.closed = true
```

原实现没有自动重启/重连，下一次操作直接失败。

### 2.3 同步长任务

预算调整在 tool call 内同步执行：

```text
读预算 → 打开推广页 → 打开一站式 → 改预算 → 读回
```

单次 30–60 秒，多店更久。调用被中断后，没有 job id、没有断点续跑。

### 2.4 选择器脆弱

依赖文本：

```text
门店推广
一站式推广
每日预算
立即更新
```

页面改版、加载慢、弹窗未关闭时，都会找不到。

### 2.5 没有锁和幂等

重复点击/重复调用可能：

```text
重复导航
重复加预算
成功写入但读回失败后又重试
```

### 2.6 操作时机太晚

第一次尝试时江南西已经 91% 使用率，后续重试期间直接耗尽。预算调整是“预防动作”，不应该在断推后反复抢救。

## 3. 已修复

### 3.1 预检

新增：

```text
GET /promotion/preflight?storeId=mw-19
```

返回：

```text
STORE_STOPPED
CDP_CLOSED
CDP_TIMEOUT
OK
```

预检失败时不再进入长流程。

### 3.2 CDP 断开自动重启

预算调整前如果发现：

```text
CDP_CLOSED
CDP_TIMEOUT
```

会尝试：

```text
stop 门店
launch 门店
重新预检
```

仍失败则立即报错，不再盲等。

### 3.3 条件等待

推广页改为等待文本：

```text
商家首页
推广首页
省心推模式
```

不再只靠固定 sleep。

### 3.4 门店级锁

同一门店同时只允许一个预算操作：

```text
该门店已有预算操作进行中
```

### 3.5 幂等与前置校验

```text
目标预算 = 当前预算 → 直接返回无需写入
expectedBefore 不匹配 → 拒绝
确认前只预览，不写
```

### 3.6 结果

预检：

```text
ok=true
code=OK
title=闪购商家端
```

江南西预览：

```text
当前日预算 200
+50 目标 250
requiresConfirmation=true
```

## 3.7 异步任务与幂等台账（已实现）

新增：

```text
POST /promotion/budget/jobs
GET  /promotion/budget/jobs
GET  /promotion/budget/jobs/:id
POST /promotion/budget/jobs/:id/retry
```

任务状态：

```text
queued → running → succeeded / failed / cancelled
```

幂等：

```text
operationId 相同 → 返回已有任务
已完成 operationId → 不再重复写
门店存在 queued/running → 拒绝新任务
```

失败证据：

```text
storeId
state
preflight code
title
url
页面文本片段
error
```

工作台：

```text
预算任务
- 状态
- 错误
- 失败现场
- 重试
```

## 3.8 直接 API 优先 / UI 兜底

当前结论：

```text
平台预算修改接口尚未确认
modifyActivity-v2 可能是入口，但不能猜 payload
所以当前仍以 UI 路径执行，API 适配器保留为后续
```

不在未确认接口的情况下写预算。

## 4. 还没解决

### 4.1 异步任务队列

现状：

```text
tool call 仍然同步执行
```

目标：

```text
创建 job → 立即返回 jobId
后台执行
UI 轮询状态
```

状态：

```text
queued → running → verifying → succeeded / failed / cancelled
```

### 4.2 直接平台 API

UI 路径仍然是兜底。优先找：

```text
预算查询接口
预算修改接口
消费记录接口
```

### 4.3 操作幂等台账

需要：

```text
operationId
storeId
before
target
status
attempts
lastError
```

崩溃后按 operationId 恢复，不重复加预算。

### 4.4 失败证据

失败时保存：

```text
当前 URL
页面标题
关键 DOM 文本
截图
CDP 状态
```

## 5. 目标 SLA

```text
单店预检：< 5 秒
单店读取：< 15 秒
单店预算写入：< 30 秒
失败必须给出错误码，不进入无限等待
多店串行不超过 2 分钟
```

## 6. 原则

```text
预算调整是预防性动作，不是事后抢救。
必须在高峰前完成，不能等耗尽后反复重试。
```

## 7. 当前状态

```text
江南西：日预算 200，今日已耗尽，+50 未写入
初蘅天河：日预算 200，今日已耗尽，未写入
佛山禅城：日预算 200，今日已耗尽，未写入
营业已结束，停止写入
```

## 8. 2026-11-06 23:13 追加事故

在尝试捕获预算修改 API 时，JS 层拦截没有阻止平台原生保存：

```text
江南西日预算：200 → 201
```

尝试恢复 200 时，平台提示：

```text
当前投放周期进行中，仅支持向上调整预算
```

所以 201 当天无法降回 200。明天需要手动确认并恢复。

这说明：

```text
JS monkey patch 不能作为“只捕获不写入”的安全方案
下一版必须使用 CDP Fetch.enable 拦截请求并显式 failRequest
或者直接使用已确认的平台 API
```

在确认安全之前，停止任何预算写入实验。

