# 全模块 UX/UI 审查

## 标准

```text
Design standards v0.1.0
数据表格 recipe
后台仪表盘 recipe
设置表单 recipe
空态 recipe
```

## 页面清单与证据状态

| # | 页面 | 截图 | 状态 |
| --- | --- | --- | --- |
| 1 | 今日经营 | 01-today.png | 已审 |
| 2 | 财务结算 | 02-finance-force2.png | 已审 |
| 3 | 店铺管理 | 03-shop.png | 已审 |
| 4 | 多店画面 | 04-screen.png | 已审 |
| 5 | IM 聚合 | 05-im-force.png | 已审 |
| 6 | 跨店运营 | 06-ops.png | 已审 |
| 7 | 商品管理 | 07-products.png | 已审 |
| 8 | 商品中心 | 08-master.png | 已审 |
| 9 | 数据视图 | 09-data-force.png | 已审 |
| 10 | 门店分析 | 10-analytics.png | 已审 |
| 11 | 行为热力图 | 11-telemetry.png | 已审 |
| 12 | 活动缺口 | 12-activity.png | 已审 |

拼图：

```text
.mwall-dev/ui-audit/contact-sheet.png
```

## 已确认的跨模块问题

### G1 · P1 · 双层导航过重

```text
左侧：渠道/门店树
顶部：12 个一级 Tab
页内：页头 + 筛选 + 操作
```

现状：

```text
同一屏出现 3 层导航
窄屏没有“更多”收纳
```

建议：

```text
顶部只保留 6–8 个主 Tab
低频模块进“更多”
或改为左侧一级模块 + 右侧二级
```

### G2 · P1 · 表格普遍缺分页

```text
店铺管理
商品管理
商品中心
门店分析
今日经营渠道列表
```

现状：

```text
长表直接滚动或 slice
没有总数 / 页码 / 每页条数
```

### G3 · P1 · 空态与加载态不统一

```text
今日经营：0 值直接显示
跨店运营：提示“还没有数据，点刷新加载”
活动缺口：0 / 0 / 0% 直接显示
```

建议统一：

```text
loading skeleton
empty：无数据 + 下一步
error：原因 + 重试
```

### G4 · P2 · 触控目标不统一

```text
顶部 Tab 高度约 30px
行内操作 12px 文本
侧栏筛选 21–30px
```

### G5 · P2 · 页面头部不统一

有的页面：

```text
标题 + 数据截至 + 实时连接 + 采集全部 + 刷新 + 新增店铺
```

有的页面：

```text
只有 Tab 下内容
```

建议统一 PageHeader 结构。

## 分页结论（首批）

### 今日经营

优点：

```text
KPI 4 卡
待处理列表
渠道经营
平台分布
```

问题：

```text
KPI 无 loading/error
0 值没有区分“无数据/未采集”
待处理项没有批量处理
```

### 店铺管理

优点：

```text
平台分组
登录态
账号/手机号/门店编号信息完整
```

问题：

```text
表格列极多，右侧操作被截断
没有分页
“未保存/已保存”状态弱
```

### 多店画面

优点：

```text
四店并排
独立浏览器画面
真实平台上下文
```

问题：

```text
内嵌浏览器 + 控制按钮密度高
小屏不可用
无“只看异常店”过滤
```

### 跨店运营

优点：

```text
跨店折扣/预算
批量任务
```

问题：

```text
“还没有数据，点刷新加载”是空态但不是行动按钮
批量表单缺少结果预览入口
```

### 商品管理

优点：

```text
商品列表 + 标签 + 细分属性 + 历史任务
```

问题：

```text
列密度高
无分页
行选择与批量提交的距离远
```

### 商品中心

优点：

```text
编辑 + 更多
问题中心
全字段编辑
批量编辑台
```

问题：

```text
长表无分页
行高密度
问题/ChangeSet 是二级弹层
```

### 门店分析

优点：

```text
KPI + 排名 + 明细
```

问题：

```text
KPI 无 loading/error
表格无分页
```

### 行为热力图

优点：

```text
热力图 + 事件/点击指标
```

问题：

```text
热力图依赖颜色，需要图例/文本摘要
空数据时没有明确说明
```

### 活动缺口

优点：

```text
缺口覆盖率 KPI
按门店/品牌筛选
```

问题：

```text
0 值时没有解释“无活动”还是“未扫描”
缺少“开始扫描”主动作
```

## 下一步

```text
1. 补拍财务结算 / IM 聚合 / 数据视图
2. 每页按 P0–P3 出 ReviewReport
3. 统一 PageHeader / 空态 / 分页
4. 最后出跨模块一致性矩阵
```

## 财务结算源码审查（截图待补）

结构：

```text
页头：日期范围 + 拉取全部门店
5 个 KPI：门店进度 / 成功失败 / 待结算 / 已结算 / 流水净额
表格：门店 / 状态 / 待结算 / 已结算 / 账户流水 / 平台记录 / 说明
空态：还没有开始拉取。选择日期后点击“拉取全部门店”。
```

优点：

```text
空态有明确下一步
导出进度可轮询
失败门店有状态与说明
金额格式化统一两位小数
```

问题：

```text
KPI 无 loading / error 态
表格无 caption / scope
无分页（门店多时整表滚动）
失败门店无逐店重试
导出记录没有历史列表
“流水净额”没有说明正负含义
```

Tab 切换限制：

```text
财务结算为 ControlType.TabItem
只有 SelectionItemPattern，没有 InvokePattern
Select / Enter / 坐标点击均未触发 React 切页
```

## 数据视图源码审查（截图待补）

结构：

```text
PageHeader：数据视图 + 说明 + 刷新全部
全局 error / message banner
二级 Tab：概览 / 字段字典 / 原始实体 / 投影表 / 折扣关系
```

优点：

```text
页面标题与说明清楚
刷新有 loading 文案
错误 banner
二级 Tab 有 role=tablist / role=tab / aria-selected
```

问题：

```text
二级 Tab 仍是按钮模拟，不是原生 tab 键盘模型
各 Tab 是否有 empty/error 未统一
原始实体/投影表无分页
字段表列多，无列设置
```

## IM 聚合源码审查（截图待补）

结构：

```text
门店选择按钮列表
未读筛选
会话列表
会话详情只读
```

优点：

```text
门店状态（ready/inactive/error）可见
未读筛选
选中门店/会话有状态
```

问题：

```text
没有门店时缺空态
没有会话时缺空态
未读只靠角标数字，无文本摘要
会话详情只读但缺少“去单店回复”的明显行动
```

## 覆盖结论

```text
12/12 一级页面已审查：
  12 页均有真实截图
  财务 / IM / 数据视图通过临时默认 Tab 补拍
```

剩余验收：

```text
每页 P0–P3
一致性矩阵
商品管理 2.3 复核已包含
```

## 每页 P0–P3

### 今日经营

```text
P0 无
P1 KPI 无 loading/error；0 值不区分“未采集”
P2 待处理项无批量处理
P3 渠道列表无分页
```

### 财务结算

```text
P0 无
P1 KPI 无 loading/error；失败门店无逐店重试
P2 表格无 caption/scope；导出记录无历史
P3 流水净额正负含义未解释
```

### 店铺管理

```text
P0 无
P1 无分页；列多导致右侧操作截断
P2 状态“未保存/已保存”弱
P3 行高与列密度不统一
```

### 多店画面

```text
P0 无
P1 小屏不可用
P2 无“只看异常店”
P3 内嵌浏览器控制按钮密度高
```

### IM 聚合

```text
P0 无
P1 无门店/无会话缺空态
P2 未读只靠角标
P3 去单店回复的行动不够突出
```

### 跨店运营

```text
P0 无
P1 空态不是按钮行动
P2 批量表单缺少结果预览
P3 折扣/预算卡片信息层级平
```

### 商品管理

```text
P0 无
P1 无分页；批量操作距离远
P2 列密度高
P3 行选择反馈弱
```

### 商品中心

```text
P0 无
P1 无分页
P2 长表中问题/ChangeSet 是二级弹层
P3 行操作仍需滚动才能看全
```

### 数据视图

```text
P0 无
P1 原始实体/投影表无分页
P2 字段表列多无列设置
P3 Tab 持久化 bug（已修 data 白名单）
```

### 门店分析

```text
P0 无
P1 KPI 无 loading/error
P2 表格无分页
P3 排名与明细的切换不显眼
```

### 行为热力图

```text
P0 无
P1 热力图依赖颜色，无文本摘要
P2 空数据说明不足
P3 图例不够显式
```

### 活动缺口

```text
P0 无
P1 0 值不解释“无活动/未扫描”
P2 缺“开始扫描”主动作
P3 缺口明细无分页
```

## 跨模块一致性矩阵

| 维度 | 今日 | 财务 | 店铺 | 多店 | IM | 跨店 | 商品 | 商品中心 | 数据 | 分析 | 热力 | 活动 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PageHeader | ✓ | ✓ | ✓ | ✓ | ✓ | partial | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| FilterBar | ✓ | ✓ | ✓ | partial | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 表格 | ✓ | ✓ | ✓ | ✗ | list | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✓ |
| 分页 | ✗ | ✗ | ✗ | n/a | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | n/a | ✗ |
| 空态 | partial | ✓ | partial | ✓ | ✗ | partial | partial | ✓ | partial | partial | partial | partial |
| 错误态 | partial | ✓ | partial | ✓ | partial | partial | partial | ✓ | ✓ | partial | partial | partial |
| 批量栏 | ✗ | ✗ | ✓ | ✗ | ✗ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| 移动端 | partial | partial | partial | ✗ | partial | partial | partial | ✓ | partial | partial | partial | partial |
| 44px 触控 | ✗ | ✗ | ✗ | ✗ | partial | ✗ | ✗ | partial | ✗ | ✗ | ✗ | ✗ |
| caption/scope | ✗ | ✗ | ✗ | n/a | n/a | ✗ | ✗ | ✗ | ✗ | ✗ | n/a | ✗ |

## 全局 P0–P3

### P0

```text
无阻塞级问题
```

### P1

```text
1. 表格普遍缺分页
2. 表格缺 caption/scope
3. 空态/加载态不统一
4. 双层导航过重
5. 财务失败门店不能逐店重试
```

### P2

```text
6. 触控目标不统一
7. 热力图依赖颜色
8. IM 空态缺失
9. 活动缺口缺扫描主动作
10. 批量栏不是选中后出现
```

### P3

```text
11. PageHeader 结构不统一
12. 4px 网格
13. reduced-motion
14. 状态/历史上下文不足
```

## 修复顺序建议

```text
1. 统一 PageHeader + FilterBar + EmptyState
2. 全表格分页/总数
3. caption/scope + 行按钮 aria-label
4. 空态/错误态统一
5. 44px 触控
6. 热力图文本摘要
7. 双导航收敛
```

## 本轮修复

```text
readTab / writeTab 白名单补充 data
  数据视图 Tab 现在可持久化
```

## 证据

```text
.mwall-dev/ui-audit/01-today.png
.mwall-dev/ui-audit/02-finance-force2.png
.mwall-dev/ui-audit/03-shop.png
.mwall-dev/ui-audit/04-screen.png
.mwall-dev/ui-audit/05-im-force.png
.mwall-dev/ui-audit/06-ops.png
.mwall-dev/ui-audit/07-products.png
.mwall-dev/ui-audit/08-master.png
.mwall-dev/ui-audit/09-data-force.png
.mwall-dev/ui-audit/10-analytics.png
.mwall-dev/ui-audit/11-telemetry.png
.mwall-dev/ui-audit/12-activity.png
```

## 整改一致性矩阵（2026-11-14）

| 能力 | 商品中心 | 问题中心 | 财务 | 活动缺口 | 门店分析 | 店铺管理 |
| --- | --- | --- | --- | --- | --- | --- |
| PageHeader | 是 | 是 | 是 | 是 | 是 | 是 |
| FilterBar | 是 | 是 | — | — | 等级筛选 | 平台/物理/搜索 |
| EmptyState | 是 | 是 | 是 | 是 | 是 | 是 |
| Pagination | 20/页 | 20/页 | 20/页 | 20/页 | 20/页 | 20/页 |
| 总数/范围 | 是 | 是 | 是 | 是 | 是 | 是 |
| caption | 是 | 是 | 是 | 是 | — | 是 |
| th scope | 部分 | 是 | 是 | 是 | — | 部分 |
| 行操作 aria-label | 是 | 是 | — | — | — | — |
| 44px 触控 | 是 | 是 | 是 | 是 | 是 | 是 |
| 固定首列 | 是 | — | — | — | — | — |
| Dialog 焦点陷阱 | 全局 | 全局 | 全局 | 全局 | 全局 | 全局 |
| 未保存守卫 | 内容/全字段/SKU | — | — | — | — | — |

说明：

```text
“部分”指还没有逐列补 scope
“全局”由 WallPanel 的 dialogFocusTrapEffect 统一处理
未保存守卫覆盖内容下发、全字段编辑、SKU 编辑
```

## 自动化回归

```text
2026-11-14 19:59 UIA：12 PASS / 0 FAIL
商品行“更多 → 问题”入口已通过
最终库存：0
```

S9 修复说明：

```text
aria-haspopup="dialog" 会把“更多”映射为非 Button
移除后 UIA 可按“更多操作”前缀定位
对话框内的“打开问题”按钮使用唯一 aria-label
```




