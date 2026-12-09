# recipes/ — 原语 → 配方种子目录（离线、未上线）

本目录由 `tools/import-primitives.mjs` 生成，**不是可直接执行的配方**，只用于：

1. 记录 `meituan-multi` 仓库里已学习过的只读原语入口/参数/验证线索；
2. 让我们在真实登录态下用 `network-sniff` 快速补全「URL + 接口 + 字段路径 + 正反例」；
3. 验收通过后，才把候选提升为 `wall-core.js` 的 `platformRecipes`。

## 生成

```bash
node tools/import-primitives.mjs \
  --source <meituan-multi 仓库目录> \
  --commit <commit sha> \
  --out recipes
```

输出：

- `primitives.read.json`：只含 `risk_level = "read"` 的 36 条原语（排除 34 条写动作）；
- `primitives.read.md`：人读清单（就绪度/入口/缺口）。

## 字段说明

- `kind`：`platform-api` / `page` / `module` / `ui-note` / `engine` / `unknown`；
- `readiness`：
  - `direct-api`：已有 API path/method，可直接转网络配方；
  - `needs-sniff`：有入口/菜单，需要真实页面 sniff 补字段；
  - `needs-module-port`：逻辑在 `lib/*.js` 模块里，需要先抽出 API/字段；
  - `needs-entry`：只有 steps/selector，缺入口；
  - `not-a-recipe`：分析/计算类，不适合当采集配方。
- `moduleHints`：对 module 类原语，离线扫描源文件得到的 endpoint/API path/selector/分页线索（不含代码、不含 token）。

## 安全边界

- 只吸收 `read`；写动作（accept/reject/改价/上下架/回复等）不进入本目录。
- 不执行原语、不自动上线、不发请求。
- 源仓库里的示例门店/活动数据不写入插件运行数据。
