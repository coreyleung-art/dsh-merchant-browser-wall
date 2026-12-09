# 商品管理 UX/UI 标准审查

## 审查依据

来自设计中枢：

```text
Design standards v0.1.0
数据表格 recipe
后台仪表盘 recipe
```

执行：

```text
design_validate：WARN 95/100
0 error / 1 warning
```

warning：

```text
space.grid
padding 6 / 18 / 10 / 9 脱离 4px 网格
```

## 范围

```text
跨店商品中心
商品问题中心
ChangeSet 草稿箱
商品行操作区
全字段抽屉
```

依据截图：

```text
.mwall-dev/ui-row-menu-3.png
.mwall-dev/responsive-issue-1280b.png
.mwall-dev/responsive-issue-768.png
.mwall-dev/ui-2.2-detail-4.png
```

## 自动规则结果

| 规则 | 结果 | 说明 |
| --- | --- | --- |
| color.contrast.text | 未触发 | 使用宿主语义令牌 |
| color.contrast.ui | 未触发 | 黄铜强调色用于按钮/链接 |
| color.hardcoded | 未触发于本次片段 | 皮肤层仍有令牌定义色值 |
| token.required-slots | 未触发 | 宿主令牌覆盖 |
| type.min-size | 未触发 | 控件 12px，正文未低于 12px |
| state.focus-visible | 通过 | `.mbw-btn` / `.mbw-linkbtn` 均有焦点环 |
| motion.reduced | 未触发于片段 | 全局仍缺 prefers-reduced-motion |
| a11y.button-label | 未触发 | 图标按钮有关闭名称 |
| space.grid | WARN | 6/18/10/9 不在 4px 网格 |
| a11y.alt-text | 需人工 | 商品图片未逐张核对 alt |
| a11y.click-target | 未触发 | 行操作已改 button |
| manual.* | 部分通过 | 见下 |

## Manual checklist

### manual.touch-target · 部分通过

```text
问题中心 coarse pointer：32 / 40 / 44px
商品行 linkbtn：32px
桌面 30px
```

问题：

```text
商品行“更多”和菜单项在触控设备上仍低于 44px
```

结论：WARN。

### manual.color-only · 通过

ChangeSet 状态已变为：

```text
图标 + 文案 + 语义色
```

失败/成功/待执行不只靠颜色。

### manual.states · 部分通过

已有：

```text
hover / focus-visible / disabled
loading（扫描中）
empty（ChangeSet / 筛选）
error（重试扫描）
selected（批量勾选）
```

缺：

```text
表格排序状态
分页 loading
行级操作 pending
```

### manual.responsive · 部分通过

1280：

```text
单列，表格内部滚动，footer 固定
```

768：

```text
筛选纵向堆叠
按钮全宽
表格容器滚动
```

320：

```text
DSH 宿主有最小窗口宽度
SetWindowPos 无法稳定缩到 320
没有 320 截图
```

配方要求：

```text
<768 允许横向滚动并固定首列
```

现状：允许横向滚动，但**没有固定首列**。

### manual.content · 部分通过

已改善：

```text
ChangeSet 空态给出生成下一步
筛选空态提示清空/重扫
错误态提供“重试扫描”
```

仍缺：

```text
“详情 / 执行 / 回滚”按钮没有携带 ChangeSet 标题或 ID
屏幕阅读器听到多个同名按钮时无法区分
```

### manual.licensing · 未完成

```text
图标为内联字符/DSH 既有图标
未逐项核对第三方图标/图片许可
```

## 数据表格 recipe 对照

| 配方要求 | 现状 | 结论 |
| --- | --- | --- |
| 工具栏 | 有刷新/批量/问题中心/全字段 | 通过 |
| 筛选区 | 有搜索/类型/门店 | 部分通过 |
| 筛选 chips | 无 | 缺失 |
| 表格排序 | 无 | 缺失 |
| 行选择 | 有 | 通过 |
| 批量栏 | 始终显示 | 应为选中后显示/强化 |
| 批量计数播报 | 无 aria-live | 缺失 |
| 分页 | 无；slice 500/200 | 缺失 |
| 空态 | 有 | 通过 |
| 错误态 | 有重试 | 通过 |
| 固定首列 | 无 | 缺失 |
| 表格 caption/scope | 无 | 缺失 |
| 行操作键盘可达 | button | 通过 |

## 后台仪表盘 recipe 对照

| 要求 | 现状 | 结论 |
| --- | --- | --- |
| 页头与筛选 | 有 | 通过 |
| KPI 卡片 | 无 | 商品中心是表格型，不强制 |
| 主数据区 | 有 | 通过 |
| 活动/洞察 | ChangeSet/任务历史 | 部分通过 |
| 首屏 3 秒可读 | 扫描 40 个商品需等待 | 部分通过 |
| 刷新 aria-live | 无 | 缺失 |
| 侧栏 768–1023 收起 | 宿主侧栏固定 | 不适用 |

## 主要发现

### S1 · P1 · 分页缺失

where：

```text
商品中心 visibleGroups.slice(0, 500)
问题中心 issueFilteredItems.slice(0, 200)
```

actual：

```text
超过上限直接截断，没有总数、页码、每页条数
```

expected：

```text
分页或虚拟滚动
显示“第 1–50 / 共 800”
```

### S2 · P1 · 表格语义不完整

where：

```text
mbw-table
```

actual：

```text
有 table/thead/th
没有 caption、scope、aria-label
```

expected：

```text
caption 或 aria-label
th scope="col"
可聚焦的空态/错误态
```

### S3 · P1 · 行操作可访问名称重复

where：

```text
ChangeSet 行“详情 / 执行 / 回滚”
```

actual：

```text
多个同名按钮
```

expected：

```text
aria-label="详情 cs-..."
aria-label="执行 cs-..."
```

### S4 · P1 · 批量栏没有选中播报

where：

```text
已选 N 项
```

actual：

```text
普通 span
```

expected：

```text
aria-live="polite"
筛选/批量结果变化可播报
```

### S5 · P2 · 触控目标不足

where：

```text
商品行 linkbtn 32px
```

expected：

```text
移动端 ≥44px
```

### S6 · P2 · 固定首列缺失

where：

```text
<768 表格横向滚动
```

expected：

```text
首列 sticky
```

### S7 · P2 · 4px 网格

where：

```text
6 / 18 / 10 / 9px padding
```

expected：

```text
4 / 8 / 12 / 16 / 24
```

### S8 · P2 · reduced-motion 缺失

where：

```text
transition 动画
```

expected：

```text
@media (prefers-reduced-motion: reduce)
```

### S9 · P3 · 错误/空态可聚焦性

where：

```text
空态/错误态
```

expected：

```text
可聚焦，屏幕阅读器能读到
```

## 结论

```text
自动规则：WARN 95/100
0 error，1 warning
不能算完全通过
```

阻塞项：

```text
分页缺失
表格 caption/scope
行按钮可访问名称重复
批量计数无 aria-live
320 截图缺失
商品行触控 <44px
```

建议修复顺序：

```text
1. ChangeSet 行按钮 aria-label
2. 表格 caption/scope
3. 批量计数 aria-live
4. 分页/总数
5. 固定首列 + 44px 行操作
6. 4px 网格 + reduced-motion
7. 320 视口验收
```

## 与上一版结论的关系

```text
上一版已修复 P0 误操作、焦点、计数语义、状态图标
本版按设计中枢标准发现更深层问题：
  数据表格完整性
  屏幕阅读器上下文
  分页与大数据量
  触控与响应式边界
```
