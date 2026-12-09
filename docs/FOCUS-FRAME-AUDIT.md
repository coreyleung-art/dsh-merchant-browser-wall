# 画面挂载点审计

> 2026-11-09

## 审计目标

找同类问题：`StoreCanvas` 少传 `snapshotUrl` / `frameBus` / 输入回调，导致等待画面或不可交互。

## StoreCanvas 挂载点

| 视图 | snapshotUrl | frameBus | onInput | onAction | onCopySelection |
|---|---|---|---|---|---|
| 大屏卡片 | 有 | 有 | 有 | 有 | 有 |
| 聚焦 | 已补 | 有 | 有 | 有 | 有 |
| 全屏 | 已补 | 有 | 有 | 有 | 已补 |

## 本次修复

```text
聚焦：补 snapshotUrl
全屏：补 snapshotUrl
全屏：补 onCopySelection
snapshot 失败：回退 /stores/:id/frame
聚焦：进入时调用 /stores/:id/focus
聚焦：目标不在 scope 时自动切到目标 physicalStoreId
canvas：注销时校验 canvas 身份，避免旧视图删除新画布
```

## ImFramePane

IM 分屏/全屏使用独立 `ImFramePane`：

```text
frame 来自 WS im-frame
onInput 传入
没有 snapshotUrl，这是设计差异，不是同类 bug
```

如果 IM 没有帧，仍会显示 `waitingImFrame`，属于预期等待。

## 其他画布

```text
DataView / 热力图 canvas：自绘，不依赖 StoreCanvas
ProductMaster：表格，不使用 StoreCanvas
```

## 全屏点击兜底

全屏可能只显示 snapshot，没有实时帧 transform。

已增加：

```text
pointOf():
  优先 frameBus.getTransform()
  没有 transform 时用 snapshot 的 naturalWidth/naturalHeight
  + store.frame 尺寸
  计算 letterbox 的 scale/ox/oy
```

因此：

```text
全屏无实时帧
→ snapshot 可见
→ 点击/滚轮仍能换算到远程坐标
```

## 结论

```text
StoreCanvas 三个挂载点已全部补齐 snapshotUrl
聚焦/全屏不再只依赖实时帧，先显示 snapshot
实时帧到达后 canvas 覆盖
```

## 验收

```text
/snapshot -> 200
/frame -> 200 after focus
聚焦 -> 有图
全屏 -> 有图
```
