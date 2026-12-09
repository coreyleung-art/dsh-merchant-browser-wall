# 安全迭代原则（merchant-browser-wall）

> 来源：`docs/incident-2026-11-03-dsh-startup-credential-keys.md` 与
> `docs/agent-rules/credential-safety.rules.json`。
> 适用范围：本插件写入 Harness 启动期共享状态（`.credentials.yaml`、profile/bundle/patch 等）的所有改动。
> 这些原则是硬门槛：没有证据，不算完成。

## 1. 先验证宿主文法，再写共享状态

- 往 `.credentials.yaml` 写记录前，键必须满足：
  ```
  ^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$
  ```
  即 `<scope>/<id>`、两段小写字母开头、只含 `a-z0-9-`、只能一个斜杠。
- 凭据键只能由 `credentialKey()` 生成；`credentialKey()` 内部调用
  `sanitizeCredentialId()` + `assertCredentialKey()`。
- 禁止在调用点手拼键，禁止第二套拼接。
- 非法键必须**拒绝落盘**，并把可读错误抛到 UI（HTTP 400 / 现有 actionFailed banner）。
- 运行时“保存成功”不等于下次能启动；凭据插件是 required 插件，坏键会让整个 DSH 起不来。

## 2. 共享状态改动必须验证「下一次干净启动」

每次改完凭据相关代码或真实写入一次凭据，至少完成：

1. 单元/脚本测试（`node tools/test-credential-keys.mjs`）；
2. 真实保存一次测试密码，只检查键名，不打印明文；
3. 运行随包审计：
   ```powershell
   $node = '<runtime-node>'
   cd <workspace>\merchant-browser-wall
   & $node tools\audit-credentials.mjs
   ```
   必须输出 `OK: no active credential record violates the key grammar.`；
4. 重载插件/重启 DSH，确认 `credentials` 正常激活；
5. 回归：读密码、删密码、账号资料保存。

优先使用宿主解析器/临时 profile 冷启动；拿不到时用审计脚本 + 冷启动同语义验证，并在报告里贴命令、退出码、原始输出。

## 3. 写前备份，失败可回滚

- 真实写 `.credentials.yaml` 前，插件自动复制到
  `~/.dsh/.credentials.yaml.bak-<timestamp>`；
- 写入失败必须抛错，不能静默回退到 `secrets.json`；
- 凭据服务不可用（`ctx.get('credentials')` 为空）才允许本地 fallback；
- 失败时给出可执行修复步骤：恢复备份 / 删除非法记录 / 重新录入密码。

## 4. 只修自己的键，不动别人的记录

- 不取消 `.credentials.yaml` 中已注释的非法记录；
- 不迁移旧密码（无法安全迁移），让用户重新录入；
- 不删除/修改 `client-connection/*`、`deepseek-account-platform/*` 等合法记录；
- 不修 `api-router` 或其他插件；它们各自负责自己的键。

## 5. 单点生成与单点测试

- 所有 `readRecord / modifyRecord / deleteRecord / describeRecord` 调用统一走
  `credentialKey(storeId)`；
- `sanitizeCredentialId` 必须覆盖：`mw-11`、`MW_11`、`../x`、空值、数字开头、纯符号；
- 测试要包含正例和反例（非法键必须被拒绝且不调用 `modifyRecord`）；
- 新增调用点必须同步更新测试；不允许“只测了新写的路径，没测读/删”。

## 6. 变更记录要求

每次涉及共享启动状态的改动，报告里必须包含：

- 改动文件与关键 diff；
- 测试命令、退出码、原始输出；
- 审计前后记录键（不打印值）；
- 下一次启动验证方式与结果；
- 已知限制/未覆盖项（例如未能实际重启 DSH 时要说清）。

## 7. 事故处置顺序

1. **只读核对影响面**：哪些键、哪个插件写的、当前能否启动；
2. 先备份 `.credentials.yaml`；
3. 修自己插件的生成/校验逻辑；
4. 再决定是否清理坏记录（不要只靠注释当长期修复）；
5. 最后做下一次启动验证。

> 一句话：**共享启动态是“所有插件的共同命门”；键先验证、写前备份、写后审计、失败可回滚，才算完成。**
