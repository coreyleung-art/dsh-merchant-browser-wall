### Client 半新增：渠道店铺登录管理器 Tab

用户新需求：在面板里增加一个「渠道店铺登录管理器」，登记不同平台、不同账号的信息，方便多店管理。

面板顶部新增两个 Tab（`店铺大屏` / `登录管理器`，默认 `店铺大屏`，选择存 `localStorage['merchant-browser-wall:tab']`）。
`店铺大屏` 保持现有行为。`登录管理器` 是新增视图：

1. 搜索框（按店铺名 / 登录账号 / 手机号 / 门店编号过滤）+ 平台筛选下拉（全部 / 各平台 / 自定义）。
2. 表格列：
   - 平台（中文标签 + 颜色点）、逻辑 PID、店铺名
   - 登录账号（`account.loginName`，空显示「未登记」）
   - 登录方式（`account.accountType`：password=账号密码 / sms=手机验证码 / qr=扫码 / other=其它）
   - 手机号 / 门店编号（有则显示）
   - 密码状态：`store.secretConfigured ? 已保存 : 未保存`（密码永不回传前端，只有布尔）
   - 备注（截断显示，title 完整）
   - 操作按钮：`编辑资料`、`设置密码`、`填充账号`、`填充密码`、`打开店铺`、`清空密码`
3. `编辑资料` 弹窗字段：登录账号、登录方式（下拉）、手机号、门店编号、备注；保存 → `PUT /merchant-wall/api/stores/:id/account`，body `{loginName, accountType, phone, shopNo, remark}`。
4. `设置密码` 弹窗：password 输入框 + 确认；保存 → `POST /merchant-wall/api/stores/:id/secret`，body `{password}`；成功后仅提示「已保存」，不回显；`清空密码` → `DELETE /merchant-wall/api/stores/:id/secret`（二次确认）。
5. `填充账号` → `POST /merchant-wall/api/stores/:id/fill` body `{field:'login'}`；`填充密码` → `{field:'password'}`。语义：把账号/密码通过 CDP 输入到该店浏览器**当前聚焦的输入框**；成功提示「已填入」；失败（未启动/未登记/未聚焦输入框/未保存密码）显示 Host 返回的 `error` 文案，并提示「先在画面上点一下目标输入框」。
6. 每个店铺行要显示该店当前状态（未启动时填充按钮禁用并 title 提示先启动）。
7. `店铺大屏` 卡片增加「登录」摘要行（登录账号 + 密码状态），以及「编辑资料」「填充账号」「填充密码」入口（可直接复用同一批 action）。
8. 数据来源：`GET /merchant-wall/api/state` 的 `StoreState` 新增字段：
   ```jsonc
   "account": { "loginName": "", "accountType": "password", "phone": "", "shopNo": "", "remark": "", "updatedAt": 0 },
   "secretConfigured": false
   ```
   WS `inventory` / `state` 同样带这两个字段；保存账号/密码后 Host 会广播 `state`，表格实时更新。

新增 i18n 键（en/zh 都要）：`tabWall`、`tabAccounts`、`accountsTitle`、`accountsEmpty`、`accountSearchPlaceholder`、`platformFilterAll`、`colPlatform`、`colStore`、`colLogin`、`colType`、`colPhoneShop`、`colSecret`、`colRemark`、`colActions`、`loginNotSet`、`secretSaved`、`secretMissing`、`accountTypePassword`、`accountTypeSms`、`accountTypeQr`、`accountTypeOther`、`editAccount`、`setPassword`、`clearPassword`、`fillLogin`、`fillPassword`、`fillSuccess`、`fillNeedsFocus`、`accountDialogTitle`、`passwordDialogTitle`、`loginName`、`accountType`、`phone`、`shopNo`、`remark`、`save`、`cancel`、`passwordNeverShown`、`accountSaved`、`passwordSaved`、`passwordCleared`、`clearPasswordConfirm`、`storeNotRunning`。

约束不变：无 JSX/import，只用 require('react')，样式仅 --dsw-alias-* token，组件内 `<style>`，所有新增 socket/定时器仍复用现有实现。改完后 `node --check` 必须通过，并 send_message 汇报。
