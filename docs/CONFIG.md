# 运行期配置与换机指南

插件不再把本机端口、数据目录、ERP 域名或浏览器路径写死在业务代码里。所有和机器/环境相关的值都从运行期配置解析。

## 1. 配置来源

| 配置 | 来源 | 用途 | 是否必需 |
|---|---|---|---|
| `DSH_WEB_URL` | DSH 运行时 / 环境变量 | 当前 Host 地址，供同步、对账、点击回归回连 | 是 |
| `MERCHANT_WALL_HOST` | 显式环境变量 | 覆盖 Host 地址 | 可选 |
| `DSH_HOME` | DSH 运行时 | 默认数据根目录 | DSH 自动 |
| `MERCHANT_WALL_DATA_DIR` | 环境变量 | 覆盖插件数据目录；支持 `~` | 可选 |
| `DSH_PROFILE` | DSH 运行时 | 当前 profile | DSH 自动 |
| `DSH_MERCHANT_WALL_BROWSER` | 环境变量 | 覆盖浏览器可执行文件 | 可选 |
| `ERP_BASE` | 环境变量 / 插件配置 | ERP 根地址；用于只读脚本 | 对账/汇总时必需 |
| `ERP_USER` | 环境变量 | 每日自动对账管理员账号 | 对账时必需 |
| `ERP_PASSWORD` | 环境变量 | 每日自动对账管理员密码 | 对账时必需；不落盘 |
| `MERCHANT_WALL_EDGE` | 环境变量 | 点击回归浏览器路径 | 可选 |
| `MERCHANT_WALL_CDP_PORT` | 环境变量 | 点击回归 CDP 端口 | 可选，默认 9333 |

> `Dsh` 当前地址以运行中的 `DSH_WEB_URL` 为准。不要写死 `127.0.0.1:60459` 或任何固定端口。

## 2. 数据目录

优先级：

```text
WallCore options.dataDir
→ MERCHANT_WALL_DATA_DIR
→ DSH_PROFILE_DIR / merchant-browser-wall
→ 默认 profile 目录
```

插件数据：

```text
platform-orders.db
bridge-jobs.json
bridge-batches.json
bridge-schedule.json
bridge-reports/
bridge-cost-cache.json
erp-config.json          # 默认租户的兼容镜像
erp-tenants.json         # tenantId 级 ERP 配置
erp-bridge.json          # 旧映射兼容表
erp-bindings.json        # 门店→租户→ERP 门店的有效期绑定
secrets/凭据服务
```

这些文件不随插件包分发。

## 3. 多租户 ERP

每个租户独立保存：

```text
tenantId / name / endpoint / enabled / mode / agentId
```

接口：

```text
GET  /erp/tenants
POST /erp/tenants
POST /erp/tenants/default
POST /erp/config              body.tenantId
GET  /erp/status?tenantId=...
POST /erp/test?tenantId=...
```

默认租户兼容旧 `erp-config.json` 和旧密钥；非默认租户使用独立凭据键。

## 4. 门店绑定

绑定表：`erp-bindings.json`

```text
storeId + tenantId + erpStoreId
+ effectiveFrom + effectiveTo
```

接口：

```text
GET  /bridge/bindings?storeId=&date=
POST /bridge/bindings
DELETE /bridge/bindings/:id
```

导入预检会按订单业务日期选择有效绑定；同一门店同一天不能有重叠的 active 绑定。

## 5. 浏览器路径

浏览器探测顺序：

1. `DSH_MERCHANT_WALL_BROWSER`
2. Windows 常见 Chrome/Edge 安装位置
3. 系统 `ProgramFiles` / `LOCALAPPDATA` 下的候选

点击回归脚本额外支持：

```text
MERCHANT_WALL_EDGE
MERCHANT_WALL_CDP_PORT
```

## 4. 换电脑自检

启动 DSH 后：

```text
GET /merchant-wall/api/config
```

或让 Agent 调用：

```text
merchant_wall_config
```

应检查：

- `hostOrigin` 是当前 DSH 地址
- `dataDir` 可写
- `browser.ok = true`
- `erp.endpoint` 正确
- `erp.mode` 符合预期

然后跑：

```text
merchant_wall_ui_regression
merchant_wall_selfcheck
```

## 5. 脚本约定

- `sync-platform-orders.mjs`：必须由 Host 注入 `MERCHANT_WALL_HOST` 或 `DSH_WEB_URL`；缺配置直接报错，不回退旧端口。
- `check-platform-vs-erp.mjs`：优先使用 `--db`；没有 db 才需要 Host 地址。
- `ui-click-regression.mjs`：必须配置 `DSH_WEB_URL` 或 `MERCHANT_WALL_HOST`；浏览器路径自动探测。
- 所有脚本都不包含商户域名、门店、账号、POI 或业务数据作为默认值。

## 6. 本地策略与模型配置

这些不是插件代码常量，放在数据目录，按部署环境配置：

```text
test-store-policy.json
{
  "testStoreIds": ["mw-11", "mw-21"]
}

promotion-config.json
{
  "defaultStoreIds": ["mw-19", "mw-17"]
}

model-telemetry-config.json
{
  "usageDirs": ["C:\\path\\to\\api-router\\usage"]
}
```

说明：

```text
testStoreIds：测试门店白名单，空数组表示没有测试门店
defaultStoreIds：推广预算默认读取门店，空数组表示所有运行门店
usageDirs：真实模型日志目录，空数组表示不自动导入
```

修改后调用：

```text
POST /config/reload-policies
```

不需要重启插件。

## 7. 安全

- 配置摘要不返回密钥。
- `ERP_PASSWORD` 只在进程环境中使用，不写配置文件。
- 批处理对账密码不落盘；重启后需要重新提供。
- 凭据由 DSH 凭据服务或本机 secrets 管理。
