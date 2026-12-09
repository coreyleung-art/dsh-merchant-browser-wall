# 渠道账号画面审计

> 2026-11-09

## 方法

对 7 个配置账号逐个：

```text
start
→ 等 running
→ POST /focus
→ GET /snapshot
→ GET /frame
→ stop
```

## 结果

| 账号 | 平台 | 登录 | focus | snapshot | frame |
|---|---|---|---|---|---|
| mw-11 守白 | meituan | logged_in | 200 | 200/8.4KB | 200/17.3KB |
| mw-17 初蘅天河 | meituan | logged_in | 200 | 200/8.4KB | 200/17.1KB |
| mw-18 客村/越秀 | meituan | logged_in | 200 | 200/35.5KB | 200/45.8KB |
| mw-19 江南西 | meituan | logged_in | 200 | 200/90.7KB | 200/92.0KB |
| mw-20 佛山禅城 | meituan | logged_in | 200 | 200/99.9KB | 200/103.3KB |
| mw-21 花千束 | meituan | logged_in | 200 | 200/102.3KB | 200/103.1KB |
| mw-22 初黛花园 | eleme | login_required | 200 | 200/31.0KB | 200/34.1KB |

结论：

```text
没有账号在 focus 后出现 frame 204
没有账号 snapshot 缺失
前端 StoreCanvas 修复对所有账号统一生效
```

## 账号差异

```text
mw-22：登录页，login_required，需要重新登录
mw-11 / mw-18：当前停在 IM 客服工作台
  页面内容是 IM，不是空白
  需要回商家首页时点击后退/打开 URL
```

## 同类问题修复覆盖

```text
大屏卡片：snapshotUrl 已有
聚焦：snapshotUrl 已补
全屏：snapshotUrl 已补
snapshot 失败：回退 /frame
聚焦：调用 /focus
聚焦：scope 自动对齐
canvas：注销身份校验
```

## 验收

```text
聚焦 mw-18 / mw-20 / mw-21 → 帧 200
聚焦 mw-22 → 登录页，属于预期
全屏 → 复用同一 StoreCanvas
```

审计结束后所有账号已恢复 stopped。
