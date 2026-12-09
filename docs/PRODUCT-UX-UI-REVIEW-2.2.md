# 商品管理 UX/UI 评审 2.2

## 范围

```text
跨店商品中心
商品问题中心
ChangeSet 草稿箱
全字段编辑抽屉
商品行操作区
```

依据：

```text
真实截图：
.mwall-dev/ui-2.2-detail-4.png
.mwall-dev/ui-fullfield-6.png
.mwall-dev/ui-2.2-workbench-1.png

实现：
merchant-browser-wall/client.js
DSH 宿主语义令牌 --dsw-alias-*
MTM 黄铜品牌强调色 --mbw-brass
```

## 设计中枢资源结论

设计中枢当前有 19 个设计系统、13 个设计引擎。

与本项目最接近：

```text
antd      React / 企业后台 / 4 层令牌 / 高映射
shadcn    React / CSS 变量 / 低改造成本
radix     headless / 无障碍原语
```

结论：

```text
不整体引入 antd / shadcn
当前 UI 已深度使用 DSH 宿主语义令牌和自定义黄铜皮肤
整体换系统会引入双主题、双令牌和包体成本
```

采用方式：

```text
参考 antd 的企业表格信息层级与操作收纳
参考 Radix 的 Dialog / focus / escape 行为
继续使用 DSH 语义令牌 + --mbw-brass
用 design_validate 做确定性验收
```

## 确定性检查

对问题中心核心 CSS/结构运行 design_validate：

```text
FAIL 80/100
1 error / 1 warning
```

error：

```text
state.focus-visible
实际：未发现焦点样式
```

说明：

```text
全局 .mbw-btn:focus-visible 已存在
但 .mbw-linkbtn 没有 focus-visible
问题中心大量操作使用 linkbtn
```

warning：

```text
space.grid
padding 6 / 18 / 14 / 9 / 10 脱离 4px 网格
```

## 主要发现

### R1 · P0 · 执行/回滚缺少二次确认

where：

```text
ChangeSet 草稿箱行内“执行”“回滚”
```

actual：

```text
点击立即调用 execute-async / rollback-async
没有确认、没有展示动作数、没有展示影响门店
```

expected：

```text
执行前确认：
  变更集标题
  动作数
  门店范围
  不可逆提示
回滚前确认：
  恢复目标
  影响项数
```

fix：

```text
新增 ConfirmDialog
执行/回滚必须先确认
确认按钮使用危险动作样式
```

### R2 · P1 · 弹层纵向层级过长

where：

```text
商品问题中心
```

actual：

```text
扫描摘要、blocked、跨店、筛选、批量、表格、ChangeSet、历史、footer
全部在一个滚动容器里
底部 ChangeSet 操作和关闭按钮容易被折叠
```

expected：

```text
固定头部（标题 + 扫描状态 + 关闭）
固定筛选/批量工具条
中间单一滚动区
固定 footer 或分段 Tab
```

fix：

```text
改为三段式：header / toolbar / scroll body / sticky footer
或拆成“问题 / 变更”两个 Tab
```

### R3 · P1 · 商品行操作过载

where：

```text
商品行：全店编辑 / 属性差异 / 内容下发 / 全字段 / SKU / 问题
```

actual：

```text
6 个同级文字链接
12px 字号、无分组
主操作不突出，误点概率高
```

expected：

```text
1 个主操作 + “更多”菜单
危险/写操作与查看操作分组
```

fix：

```text
主操作：编辑
更多菜单：属性差异 / 内容下发 / 全字段 / SKU / 问题
```

### R4 · P1 · linkbtn 缺少可见焦点

where：

```text
.mbw-linkbtn
```

actual：

```text
只有 hover 下划线
没有 :focus-visible
```

expected：

```text
2px 品牌色 focus ring，offset 1–2px
```

fix：

```text
.mbw-linkbtn:focus-visible {
  outline: 2px solid var(--mbw-brass);
  outline-offset: 2px;
  border-radius: 2px;
}
```

### R5 · P1 · 筛选计数语义不清

where：

```text
问题中心筛选条
```

actual：

```text
20 / 20 个商品
```

expected：

```text
显示 20 / 共 20 个商品
当前筛选：库存为 0
已选 1 项
```

fix：

```text
增加“显示/共”标签
增加可移除的筛选 chip
```

### R6 · P2 · 状态语义偏弱

where：

```text
ChangeSet 状态 pill
failed / previewed / verified
```

actual：

```text
以中性 pill 文本为主
没有图标，颜色区分弱
```

expected：

```text
图标 + 文案 + 颜色
failed 使用错误色
previewed 使用信息色
verified 使用成功色
```

### R7 · P2 · 扫描缺少进度与取消

where：

```text
“正在扫描商品问题…”
```

actual：

```text
只有一行文本
没有已扫描数量、耗时、取消
```

expected：

```text
进度（已扫描/总数）
可取消
超时提示
```

### R8 · P2 · 空态与错误态缺少下一步

where：

```text
ChangeSet 为空
扫描失败
批量勾选为空
```

actual：

```text
“暂无 ChangeSet”
错误文本
```

expected：

```text
空态说明 + 主行动
错误原因 + 重试
批量选择为空时解释“仅库存为 0 可批量”
```

### R9 · P2 · 触控目标偏小

where：

```text
30px 按钮
12px 文字链接
```

actual：

```text
桌面密度可接受
移动/触控不足 44px
```

expected：

```text
移动端 ≥44px
桌面至少 32px
```

### R10 · P3 · 间距脱离 4px 网格

where：

```text
问题中心 padding 6 / 18 / 14 / 9 / 10
```

expected：

```text
4 / 8 / 12 / 16 / 24
```

fix：

```text
统一 4px 基准
保留表格密度例外并记录
```

### R11 · P3 · 历史缺少审计上下文

where：

```text
最近任务
```

actual：

```text
job id / operation / status / attempts
```

expected：

```text
时间、操作者、ChangeSet 标题、失败项
```

### R12 · P3 · 弹层叠加风险

where：

```text
问题中心内打开全字段/SKU 弹层
```

actual：

```text
多个 mbw-modalbackdrop 叠加
没有统一 dialog stack
```

expected：

```text
同一时间只保留一个主弹层
或使用抽屉替换二级弹层
```

## 优先修复顺序

```text
P0
1. 执行/回滚二次确认

P1
2. 问题中心三段式布局 / sticky footer
3. 商品行操作收纳为“编辑 + 更多”
4. linkbtn focus-visible
5. 筛选计数与筛选 chip

P2
6. 状态图标与颜色
7. 扫描进度/取消
8. 空态与错误态
9. 触控目标

P3
10. 4px 网格
11. 历史审计上下文
12. 弹层栈治理
```

## 建议先落地的 3 项

```text
1. 执行/回滚确认弹窗
2. linkbtn focus-visible
3. 筛选计数改为“显示 X / 共 Y 个商品”
```

这三项风险低、可验证、不会改变信息架构。

## 落地验收（2026-11-14）

### 1. 执行/回滚确认

UIA 实测：

```text
点击“执行”
→ 出现“确认执行变更”
→ 取消
→ 没有平台写入
```

结论：PASS。

### 2. linkbtn focus-visible

已增加：

```css
.mbw-linkbtn:focus-visible {
  outline: 2px solid var(--mbw-brass);
  outline-offset: 2px;
}
```

### 3. 筛选计数

```text
显示 20 / 共 20 个商品
```

### design_validate 复验

```text
PASS 100/100
0 error / 0 warning
```

手动清单仍未覆盖：

```text
44px 触控目标
320 / 768 / 1280 响应式
空态 / 错误态 / loading
状态不只靠颜色
```

## 下一步

```text
P1 问题中心三段式布局 / sticky footer
P1 商品行操作收纳为“编辑 + 更多”
P2 状态图标与颜色
P2 扫描进度/取消
P2 空态与错误态
```

## 2.3 跟进验收（2026-11-14）

商品行操作分层已落地并截图确认：

```text
编辑
更多
  全店编辑 / 属性差异 / 内容下发 / SKU / 问题
```

证据：

```text
.mwall-dev/ui-row-menu-3.png
```

结论：P1 商品行操作过载已修复。

## 2.3 交互优化验收（2026-11-14）

### 已完成

```text
商品行：编辑 + 更多（截图确认展开 5 项）
问题中心：三段式布局 + sticky footer
ChangeSet：状态图标与语义色
扫描：已等待秒数 + 取消并关闭
空态：ChangeSet 空态、筛选空态均给下一步
错误态：重试扫描
响应式：≤760px 全屏、筛选纵向、表格容器滚动
触控：粗指针 32/40/44px
```

### 响应式证据

```text
1280 截图：.mwall-dev/responsive-issue-1280b.png
768 截图：.mwall-dev/responsive-issue-768.png
```

1280：

```text
问题中心单列
筛选仍横向
表格内部滚动
footer 固定
```

768：

```text
modal 接近全屏
搜索/类型/门店纵向堆叠
批量按钮全宽
表格保持容器滚动
```

320 限制：

```text
DSH 宿主存在最小窗口宽度
SetWindowPos 无法稳定缩到 320
CSS 断点已覆盖 ≤760px，但未取得 320 截图
```

### UIA 回归

```text
12 PASS / 0 FAIL
最终库存：0 → 10 → 0
```

覆盖：

```text
搜索 / 批量勾选 / 批量草稿
详情 / 执行确认 / 回滚确认
跨店草稿
商品行问题入口
```

报告：

```text
.mwall-dev/ui-recheck/20261114-185002/report.json
```

结论：

```text
2.3 交互优化完成
320 宽度受宿主最小宽度限制，记录为验收边界
```



