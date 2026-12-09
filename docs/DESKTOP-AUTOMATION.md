# 桌面鼠标自动化（DSH 内测工具）

日期：2026-11-13  
状态：已集成到 `merchant-browser-wall`，工具名 `merchant_wall_desktop_automation`

## 1. 为什么不是 PyAutoGUI

调研结果：

```text
PyAutoGUI 主包：BSD
但它拉入的依赖：
  mouseinfo 0.1.3 → GPLv3+
  pymsgbox 2.0.1  → GPLv3+
```

虽然可以只在本地测试时使用，但不适合作为 DSH 插件依赖分发。  
已把 vendor 目录删除，没有把 GPL 包留在插件里。

其他方案：

```text
nut.js：有商业授权/定价限制
Playwright：Apache-2.0，但用于当前已运行的 Electron 窗体不合适
robotjs：原生构建、维护状态差
```

参考：

- [PyAutoGUI](https://pyautogui.readthedocs.io/)
- [PyAutoGUI PyPI](https://pypi.org/project/PyAutoGUI/)
- [nut.js pricing](https://nutjs.dev/pricing)
- [Playwright](https://github.com/microsoft/playwright)

## 2. 实际集成

使用 Windows 自带 Win32 API，无第三方运行时依赖：

```text
merchant-browser-wall/tools/desktop-automation.ps1
```

支持：

```text
info        屏幕尺寸、当前鼠标位置
move        移动鼠标
click       左/右/中键，1-3 次
scroll      滚轮
screenshot  全屏截图
```

不提供：

```text
键盘输入
窗口枚举
进程控制
网络访问
```

## 3. DSH 工具

```text
merchant_wall_desktop_automation
  action: info | move | click | scroll | screenshot
  x, y: 物理屏幕坐标
  button: left | right | middle
  clicks: 1-3
  delta: 滚轮
  out: 截图路径（仅允许插件 dataDir 下）
  confirm: click/scroll/screenshot 必须 true
```

## 4. 安全边界

```text
click/scroll/screenshot 必须 confirm=true
click 坐标必须在屏幕内
screenshot 只能写插件 dataDir
不接收任意 shell 命令
不接收键盘输入
不读取页面 Cookie/密码
不发起网络请求
```

## 5. 审计结论

```text
第三方 GPL 依赖：已移除
原生依赖：无
安装脚本：无
网络行为：无
权限面：鼠标 + 截图
```

适合作为 DSH 内部的鼠标点击回归工具；不建议暴露给不可信会话。

## 6. 用法

```text
merchant_wall_desktop_automation({ action: "info" })
merchant_wall_desktop_automation({ action: "click", x, y, confirm: true })
merchant_wall_desktop_automation({ action: "screenshot", confirm: true })
```

注意坐标是**物理屏幕像素**，不是截图缩放后的 CSS 像素。
