/**
 * 当班-外卖管理聚合中心 —— Host 半。
 *
 * 负责在 Harness 的 HTTP 载体上挂载同源 API 与 WebSocket 通道，并驱动
 * wall-core.js 中的 Chromium 进程 / CDP 桥接。Client 半（client.js）负责页面。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WallCore, API_PREFIX, WS_PATH } from './wall-core.js'

/** webServer 的 prefix 路由按 `path` 或 `path + '/'` 边界匹配，注册时不能带结尾斜杠。 */
const ROUTE_PREFIX = API_PREFIX.replace(/\/+$/, '')

/** 需要 Harness 的 Web 载体；没有 Web HTTP 服务的组合下插件保持不激活。 */
export const inject = ['webServer']

export function apply(ctx) {
  let hostOrigin = ''
  try {
    // 桌面外壳页面运行在 dsh-app://app/，客户端的 WebSocket 必须连回 Host 的真实来源。
    hostOrigin = ctx.webServer.getOrigin()
  } catch {
    hostOrigin = ''
  }
  const profileDir = process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
  let bootstrapDataDir = ''
  try {
    const bootstrap = JSON.parse(fs.readFileSync(path.join(profileDir, 'merchant-wall-bootstrap.json'), 'utf8'))
    if (bootstrap && typeof bootstrap.dataDir === 'string') bootstrapDataDir = bootstrap.dataDir
  } catch {}
  const core = new WallCore({
    hostOrigin,
    dataDir: process.env.MERCHANT_WALL_DATA_DIR || bootstrapDataDir || undefined,
    // 可选凭据服务：商店登录密码优先持久化到 Harness 凭据库；没有该服务时回退到本机 secrets.json
    credentials: ctx.get('credentials'),
  })

  ctx.effect(() => {
    const disposeHttp = ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: (req, res) => {
        core.handleHttp(req, res)
      },
    })
    const disposeWs = ctx.webServer.registerUpgrade({
      path: WS_PATH,
      handler: (req, socket, head) => {
        core.handleUpgrade(req, socket, head)
      },
    })
    return () => {
      try {
        disposeWs()
      } catch {}
      try {
        disposeHttp()
      } catch {}
      void core.dispose()
    }
  }, 'merchant-browser-wall: http + ws routes')

  const tools = ctx.get('tools')
  if (tools && typeof tools.register === 'function') {
    const pluginDir = path.dirname(fileURLToPath(import.meta.url))
    const desktopScript = path.join(pluginDir, 'tools', 'desktop-automation.ps1')
    function runDesktopAutomation(args) {
      return new Promise((resolve) => {
        const argv = [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', desktopScript,
          '-Action', String(args.action || 'info'),
          '-X', String(Math.round(Number(args.x) || 0)),
          '-Y', String(Math.round(Number(args.y) || 0)),
          '-Button', String(args.button || 'left'),
          '-Clicks', String(Math.round(Number(args.clicks) || 1)),
          '-Delta', String(Math.round(Number(args.delta) || 0)),
          '-Out', String(args.out || ''),
        ]
        execFile('powershell.exe', argv, { timeout: 30000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
          const text = String(stdout || '').trim()
          let parsed = null
          try { parsed = text ? JSON.parse(text) : null } catch {}
          if (error) {
            resolve({ ok: false, error: error.message, stderr: String(stderr || '').slice(0, 500), result: parsed })
            return
          }
          resolve(parsed || { ok: false, error: 'empty desktop automation result', raw: text.slice(0, 500) })
        })
      })
    }
    const toolOutput = {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        try {
          return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
        } catch {
          return [{ type: 'text', text: String(value) }]
        }
      },
    }
    ctx.effect(() => tools.register({
      name: 'merchant_wall_stores',
      description: '列出当班插件管理的外卖门店，返回人类可读的 displayName、平台、账号、平台门店 ID、物理门店和运行状态。调用其他门店工具时可直接使用 displayName/门店名，不需要记 MW 编号。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        return { ok: true, stores: core.listStores() }
      },
    }), 'merchant-browser-wall: tool merchant_wall_stores')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_find_store',
      description: '按人类说法查找门店：门店名、品牌、账号、物理门店、平台门店 ID 或模糊词都可；返回唯一匹配或候选清单。不启动浏览器、不切页面，只做语义对齐。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '人类说法，例如“示例门店”“某品牌”“account-01”“12345678”' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const query = String(args?.query || '').trim()
          if (!query) return { ok: false, error: '缺少 query' }
          const resolved = core.resolveStoreInput(query)
          if (!resolved.store) {
            return {
              ok: false,
              matched: null,
              candidates: resolved.candidates,
              hint: resolved.candidates.length ? '以下候选均可能匹配，请让用户确认具体门店' : '没有找到匹配；可先调用 merchant_wall_stores',
            }
          }
          const identity = core.storeIdentity(resolved.store.id)
          return { ok: true, matchedBy: resolved.matchedBy, matched: identity, candidates: [] }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_find_store')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_focus_store',
      description: '把指定门店的浏览器页面切到前台并聚焦。优先用门店名/品牌/账号/物理门店/平台门店 ID 作为 store；不需要记 MW 编号。支持模糊匹配；有歧义时返回候选，不擅自选择。可切 main / im，也可导航到 URL。返回门店身份和登录态。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string', description: '门店名、品牌、账号、物理门店或平台门店 ID，可模糊；例如“示例门店”“account-01”' },
          storeId: { type: 'string', description: '可选：内部逻辑 id，仅为兼容；优先用 store' },
          target: { type: 'string', enum: ['main', 'im'], description: '切主页或 IM；默认 main' },
          url: { type: 'string', description: '可选：切换后导航到的地址' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store || args?.storeId)
          if (!resolved.store) {
            return {
              ok: false,
              error: resolved.candidates.length ? '门店匹配有歧义，请从候选里选一个' : '没有找到匹配的门店',
              candidates: resolved.candidates,
              hint: '可先调用 merchant_wall_stores 查看 displayName',
            }
          }
          const result = await core.focusStore(resolved.store.id, args?.target === 'im' ? 'im' : 'main', typeof args?.url === 'string' ? args.url : '')
          return { ok: true, matchedBy: resolved.matchedBy, ...result }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_focus_store')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_store_session',
      description: '读取指定门店当前页面与登录态（login_required / logged_in / unknown）。优先用门店名/品牌/账号/物理门店，不需要记 MW 编号；有歧义时返回候选。不切换页面、不写数据。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string', description: '门店名、品牌、账号、物理门店或平台门店 ID，可模糊' },
          storeId: { type: 'string', description: '可选：内部逻辑 id，仅为兼容；优先用 store' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store || args?.storeId)
          if (!resolved.store) {
            return {
              ok: false,
              error: resolved.candidates.length ? '门店匹配有歧义，请从候选里选一个' : '没有找到匹配的门店',
              candidates: resolved.candidates,
              hint: '可先调用 merchant_wall_stores 查看 displayName',
            }
          }
          const session = core.sessionFor(resolved.store.id)
          if (session.state !== 'running') return { ok: false, error: '店铺未运行', store: session.publicState(), login: { status: 'unknown' } }
          const login = await session.inspectLogin(session.activeTarget)
          return { ok: true, matchedBy: resolved.matchedBy, store: session.publicState(), login }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_store_session')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_finance_export',
      description: '只读导出美团门店财务/结算数据：结算账单、每日入账、账户余额与流水、今日/待结算、报表类型。输出 JSON + CSV 到 finance-exports。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string', description: '门店名/品牌/账号/平台门店 ID；例如 佛山' },
          from: { type: 'string', description: '开始日期 YYYY-MM-DD；默认当年 01-01' },
          to: { type: 'string', description: '结束日期 YYYY-MM-DD；默认今天' },
        },
        required: ['store'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          const result = await core.financeExport({ storeId: resolved.store.id, from: args?.from, to: args?.to })
          return { ok: true, ...result }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_finance_export')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_finance_create_export_task',
      description: '创建美团平台异步账单导出任务（结算账单 Excel/CSV）。任务生成后到财务下载专区下载；必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string', description: '门店名/品牌/账号/平台门店 ID；例如 佛山' },
          from: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          to: { type: 'string', description: '结束日期 YYYY-MM-DD' },
          template: { type: 'number', description: '账单主题；默认 70=结算账单' },
          billTypes: { type: 'array', items: { type: 'number' }, description: '账单内容 key；默认 71,72,73,74,75' },
          confirm: { type: 'boolean', description: '必须为 true' },
        },
        required: ['store', 'from', 'to', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          const result = await core.financeCreateExportTask({ storeId: resolved.store.id, from: args?.from, to: args?.to, template: args?.template, billTypes: args?.billTypes, confirm: args?.confirm === true })
          return result
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_finance_create_export_task')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_finance_export_all',
      description: '启动全部门店的财务/结算聚合导出任务（所有美团门店），返回任务 id；用 merchant_wall_finance_export_jobs 查询进度。',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '开始日期 YYYY-MM-DD；默认当年 01-01' },
          to: { type: 'string', description: '结束日期 YYYY-MM-DD；默认今天' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return await core.financeExportAll({ from: args?.from, to: args?.to })
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_finance_export_all')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_finance_export_jobs',
      description: '查询财务批量导出任务：传 id 查单任务，不传 id 返回最近任务列表。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '批量任务 id；省略则列出最近任务' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return args?.id ? core.financeExportAllStatus(String(args.id)) : core.financeExportAllList()
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_finance_export_jobs')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_erp_read',
      description: '通过已配置的 ERP MCP 桥读取一个白名单内的只读工具，例如 salesOrder.list、product.query、inventory.query、purchaseOrder.list、expense.list、dashboard.kpi、dashboard.profitAnalysis。只读；不会调用写工具。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'ERP 只读工具名' },
          arguments: { type: 'object', description: '工具参数对象，按 ERP 工具定义传' },
          tenantId: { type: 'string', description: '可选 ERP 租户 id；省略用默认租户' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const name = String(args?.name || '').trim()
          if (!name) return { ok: false, error: '缺少 name' }
          const result = await core.erpReadTool(name, args?.arguments || {}, String(args?.tenantId || ''))
          return { ok: result.isError !== true, ...result }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_erp_read')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_erp_sales_ingest_preview',
      description: '按 ERP sales-ingest 新契约做订单导入 dry-run：channel + storeId + orders[].orderNo + orders[].lines[]；零写入。',
      parameters: {
        type: 'object',
        properties: {
          channel: { type: 'string', description: '例如 meituan' },
          storeId: { type: 'string', description: 'ERP 门店 id/code，例如 store-fs' },
          bizDate: { type: 'string', description: 'YYYY-MM-DD' },
          orders: { type: 'array', items: { type: 'object', additionalProperties: true } },
          tenantId: { type: 'string' },
        },
        required: ['channel', 'storeId', 'bizDate', 'orders'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.erpSalesIngestPreview(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_erp_sales_ingest_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_erp_sales_ingest_apply',
      description: '按 ERP sales-ingest 新契约真正导入订单；必须 confirm=true。使用已保存的 ERP 管理员凭据。',
      parameters: {
        type: 'object',
        properties: {
          channel: { type: 'string' },
          storeId: { type: 'string' },
          bizDate: { type: 'string' },
          orders: { type: 'array', items: { type: 'object', additionalProperties: true } },
          tenantId: { type: 'string' },
          confirm: { type: 'boolean' },
        },
        required: ['channel', 'storeId', 'bizDate', 'orders', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.erpSalesIngestApply(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_erp_sales_ingest_apply')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_store_start',
      description: '启动指定门店的独立浏览器，用于后续登录检查或任务。优先用门店名/品牌/账号/平台门店 ID，不需要记 MW 编号。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string', description: '门店名、品牌、账号或平台门店 ID' } },
        required: ['store'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          const store = await core.startStore(resolved.store.id)
          return { ok: true, matchedBy: resolved.matchedBy, store }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_store_start')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_migrate_data_dir',
      description: '把当前插件数据迁移到新目录，并写 bootstrap 配置；重启 DSH 后生效。运行中任务存在时拒绝。可选迁移浏览器 profiles（较大）。',
      parameters: {
        type: 'object',
        properties: {
          targetDir: { type: 'string', description: '目标绝对路径' },
          includeProfiles: { type: 'boolean', description: '是否复制浏览器 profiles，默认 false' },
        },
        required: ['targetDir'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.migrateDataDir({ targetDir: args?.targetDir, includeProfiles: args?.includeProfiles === true })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_migrate_data_dir')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_erp_tenants',
      description: '列出 ERP 租户（tenantId、名称、endpoint、模式、Agent 编码）以及默认租户；不返回密钥。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try {
          return { ok: true, ...(await core.listErpTenants()) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_erp_tenants')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_bindings',
      description: '查询门店的 ERP 有效期绑定；不传 storeId 时列出全部绑定。返回 tenantId、erpStoreId、effectiveFrom/To。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string', description: '门店名、品牌、账号或平台门店 ID' },
          date: { type: 'string', description: 'YYYY-MM-DD；省略取今天' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const storeQuery = String(args?.store || '').trim()
          if (storeQuery) {
            const resolved = core.resolveStoreInput(storeQuery)
            if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
            return { ok: true, binding: await core.activeBinding(resolved.store.id, args?.date || '') }
          }
          const registry = await core.loadBindings()
          return { ok: true, bindings: registry.bindings }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_bindings')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_binding_upsert',
      description: '新增门店到 ERP 租户/门店的有效期绑定。store 用门店名/品牌/账号；必须给 tenantId、erpStoreId、effectiveFrom。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          tenantId: { type: 'string' },
          erpStoreId: { type: 'string' },
          platformStoreId: { type: 'string' },
          effectiveFrom: { type: 'string', description: 'YYYY-MM-DD' },
          effectiveTo: { type: 'string', description: '可选 YYYY-MM-DD；空表示长期' },
          note: { type: 'string' },
        },
        required: ['store', 'tenantId', 'erpStoreId', 'effectiveFrom'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          const binding = await core.upsertBinding({ storeId: resolved.store.id, tenantId: args?.tenantId, erpStoreId: args?.erpStoreId, platformStoreId: args?.platformStoreId, effectiveFrom: args?.effectiveFrom, effectiveTo: args?.effectiveTo, note: args?.note })
          return { ok: true, binding }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_binding_upsert')

    function resolveBatchStores(values) {
      const resolved = []
      const unresolved = []
      for (const value of Array.isArray(values) ? values : []) {
        const result = core.resolveStoreInput(value)
        if (result.store) resolved.push(result.store.id)
        else unresolved.push({ query: value, candidates: result.candidates })
      }
      return { ids: [...new Set(resolved)], unresolved }
    }

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_create',
      description: '创建多店批处理任务。type=sync 同步订单、login 登录检查、reconcile 对账；stores 用门店名/品牌/账号/平台门店 ID 即可。任务由后端逐店排队执行，返回批次 id。',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['sync', 'login', 'reconcile'] },
          stores: { type: 'array', items: { type: 'string' }, description: '门店名、品牌、账号或平台门店 ID' },
          from: { type: 'string', description: 'YYYY-MM-DD；sync/reconcile 必需' },
          to: { type: 'string', description: 'YYYY-MM-DD；sync/reconcile 必需' },
          username: { type: 'string', description: 'reconcile 需要的 ERP 管理员账号' },
          password: { type: 'string', description: 'reconcile 需要的 ERP 管理员密码，不落盘' },
        },
        required: ['type', 'stores'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const type = ['sync', 'login', 'reconcile'].includes(args?.type) ? args.type : ''
          if (!type) return { ok: false, error: 'type 必须是 sync / login / reconcile' }
          const resolved = resolveBatchStores(args?.stores)
          if (resolved.ids.length === 0) return { ok: false, error: '没有匹配的门店', unresolved: resolved.unresolved }
          const batch = await core.startBatch({ type, stores: resolved.ids, from: args?.from, to: args?.to, username: args?.username, password: args?.password })
          return { ok: true, batch, unresolved: resolved.unresolved }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_create')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_status',
      description: '查看一个批处理任务，或列出最近批次。返回每店状态、失败详情、成功/失败计数。Agent 可轮询此工具直到批次结束。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '批处理任务 id；省略则列出最近批次' },
          limit: { type: 'number', description: '列表条数，默认 10' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const id = String(args?.id || '').trim()
          if (id) {
            const batch = core.batchTasks.get(id)
            if (!batch) return { ok: false, error: '批处理任务不存在' }
            return { ok: true, batch: core.batchView(batch) }
          }
          const limit = Math.max(1, Math.min(50, Number(args?.limit) || 10))
          const batches = [...core.batchTasks.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map(batch => core.batchView(batch))
          return { ok: true, batches }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_status')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_cancel',
      description: '取消一个批处理任务，并取消当前正在执行的门店任务。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const batch = await core.cancelBatch(String(args?.id || '').trim())
          return { ok: true, batch }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_cancel')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_retry_failed',
      description: '只重试一个批次里失败/部分成功的门店，成功门店不重跑。对账批次需要重新提供管理员账号密码。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '原批处理任务 id' },
          username: { type: 'string' },
          password: { type: 'string' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const source = core.batchTasks.get(String(args?.id || '').trim())
          if (!source) return { ok: false, error: '批处理任务不存在' }
          const failed = source.stores.filter(row => row.status === 'failed' || row.status === 'partial')
          if (failed.length === 0) return { ok: true, retried: false, message: '没有失败门店' }
          const batch = await core.startBatch({ type: source.type, stores: failed.map(row => row.id), from: source.from, to: source.to, username: args?.username, password: args?.password })
          return { ok: true, retried: true, batch, retriedStores: failed.map(row => row.name) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_retry_failed')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_export',
      description: '导出批处理结果为 CSV 文本，按门店一行，包含状态、详情和任务 id。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const csv = await core.exportBatchCsv(String(args?.id || '').trim())
          return { ok: true, csv: csv.length > 120000 ? csv.slice(0, 120000) : csv, truncated: csv.length > 120000 }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_export')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_autoheal',
      description: '读取批次失败详情，自动判断哪些门店可重试（超时/限流/任务丢失/部分成功），只对可重试门店创建新批次；未运行/需登录等不可自动重试。对账需提供管理员密码。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '原批处理任务 id' },
          username: { type: 'string' },
          password: { type: 'string' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const result = await core.autoRetryBatch(String(args?.id || '').trim(), { username: args?.username, password: args?.password })
          return { ok: true, ...result }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_autoheal')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_diagnose',
      description: '诊断一个批次：逐店给出失败原因、建议动作（auto_retry / start_then_retry / human_login / fix_mapping / inspect）和是否可自动重试。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...core.diagnoseBatch(String(args?.id || '').trim()) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_diagnose')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_snapshot',
      description: 'Phase 0：批量抓取运行中门店的商品快照（价格/库存/上下架），只读，不写平台。stores 用门店名/品牌/账号/平台门店 ID。',
      parameters: {
        type: 'object',
        properties: { stores: { type: 'array', items: { type: 'string' } } },
        required: ['stores'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = resolveBatchStores(args?.stores)
          if (resolved.ids.length === 0) return { ok: false, error: '没有匹配的门店', unresolved: resolved.unresolved }
          const result = await core.productBatchSnapshot({ storeIds: resolved.ids })
          return { ...result, rows: result.rows.slice(0, 20), rowCount: result.rows.length, unresolved: resolved.unresolved }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_snapshot')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_preview',
      description: 'Phase 1：基于商品快照生成改价/库存/上下架 diff 与安全校验，dry-run，不写平台。action=price/stock/shelf。',
      parameters: {
        type: 'object',
        properties: {
          stores: { type: 'array', items: { type: 'string' } },
          action: { type: 'string', enum: ['price', 'stock', 'shelf'] },
          value: { type: 'number' },
          filter: { type: 'string', description: '按商品名/SKU/规格过滤' },
          minPrice: { type: 'number' },
          maxPrice: { type: 'number' },
          maxChangePercent: { type: 'number', description: '价格最大涨跌幅百分比' },
        },
        required: ['stores', 'action', 'value'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = resolveBatchStores(args?.stores)
          if (resolved.ids.length === 0) return { ok: false, error: '没有匹配的门店', unresolved: resolved.unresolved }
          const result = await core.productBatchPreview({ storeIds: resolved.ids, action: args?.action, value: args?.value, filter: args?.filter, minPrice: args?.minPrice, maxPrice: args?.maxPrice, maxChangePercent: args?.maxChangePercent })
          return { ...result, unresolved: resolved.unresolved }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_write_dryrun',
      description: 'Phase 2 前置：对单个 SKU 生成写入审批（before/after），不写平台。approve 时必须显式 confirm=true。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          skuId: { type: 'number' },
          action: { type: 'string', enum: ['price', 'stock', 'shelf'] },
          value: { type: 'number' },
        },
        required: ['store', 'skuId', 'action', 'value'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productWriteDryRun({ storeId: resolved.store.id, skuId: args?.skuId, action: args?.action, value: args?.value, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_write_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_write_approve',
      description: '批准并执行单 SKU 写入，写后自动读回。必须传 confirm=true；只支持 price/stock/shelf。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.approveProductWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_write_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_write_restore',
      description: '把一次已执行的单 SKU 写入恢复到 before 值，写后读回。必须传 confirm=true。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.restoreProductWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_write_restore')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_snapshot_history',
      description: '查看门店/SKU 的快照历史和两个快照之间的价格/库存/上下架差异。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          skuId: { type: 'number' },
          fromAt: { type: 'number' },
          toAt: { type: 'number' },
        },
        required: ['store'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          const history = await core.productSnapshotHistory(resolved.store.id, Number(args?.skuId) || 0)
          const compare = args?.skuId ? await core.compareProductSnapshots(resolved.store.id, Number(args.skuId), Number(args?.fromAt) || 0, Number(args?.toAt) || 0) : null
          return { ok: true, history, compare }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_snapshot_history')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_batch_dryrun',
      description: '生成单店多 SKU 或跨店单 SKU 的批量写入审批（逐 SKU 隔离），不写平台。stores × skus 不得超过 50。',
      parameters: {
        type: 'object',
        properties: {
          stores: { type: 'array', items: { type: 'string' } },
          skus: { type: 'array', items: { type: 'number' } },
          action: { type: 'string', enum: ['price', 'stock', 'shelf'] },
          value: { type: 'number' },
          allowMultiStore: { type: 'boolean' },
        },
        required: ['stores', 'skus', 'action', 'value'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = resolveBatchStores(args?.stores)
          if (resolved.ids.length === 0) return { ok: false, error: '没有匹配的门店', unresolved: resolved.unresolved }
          const items = []
          for (const storeId of resolved.ids) for (const skuId of args?.skus || []) items.push({ storeId, skuId: Number(skuId) })
          return { ok: true, ...(await core.productBatchWriteDryRun({ items, action: args?.action, value: args?.value, allowMultiStore: args?.allowMultiStore === true, requestedBy: 'agent' })), unresolved: resolved.unresolved }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_batch_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_batch_approve',
      description: '批准批量 SKU 写入并进入异步 job，逐 SKU 读回；用 merchant_wall_product_batch_job 查询。必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.confirm !== true) return { ok: false, error: '必须 confirm=true' }
          const job = await core.startProductBatchJob(String(args?.approvalId || ''), 'agent')
          return { ok: true, job, note: '已进入异步 job；用 merchant_wall_product_batch_job action=get 读回' }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_batch_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_batch_job',
      description: '批量商品写入异步任务：创建、查询、列表。创建后立即返回 job，后台执行逐 SKU 读回。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'get', 'list'] },
          approvalId: { type: 'string' },
          id: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.action === 'start') return { ok: true, job: await core.startProductBatchJob(String(args?.approvalId || ''), 'agent') }
          if (args?.action === 'get') return { ok: true, job: await core.productBatchJobStatus(String(args?.id || '')) }
          return { ok: true, jobs: await core.loadProductBatchJobs() }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_batch_job')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_batch_restore',
      description: '把批量写入矩阵中已写入的 SKU 恢复到 before 值，逐 SKU 读回。必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.restoreProductBatchWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_batch_restore')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_capability_status',
      description: '读取 L0–L7 能力认证、kill switch、告警和每日审计摘要。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try { return { ok: true, ...(await core.capabilityStatus()) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_capability_status')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_kill_switch',
      description: '开启/关闭全局写入 kill switch；开启后调度和所有新写入被禁止，自动回滚仍允许。',
      parameters: {
        type: 'object',
        properties: { active: { type: 'boolean' }, reason: { type: 'string' } },
        required: ['active'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const state = await core.setKillSwitch({ active: args?.active === true, reason: args?.reason })
          if (state.active) await core.raiseAlert({ level: 'critical', code: 'KILL_SWITCH', message: state.reason || 'Kill switch 已开启' })
          return { ok: true, ...state }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_kill_switch')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_recover',
      description: '恢复一个因 DSH 重启或中断而失败的批处理任务；只重置失败/中断门店，不重跑成功门店。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.recoverBatch(String(args?.id || ''))) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_recover')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_plan_create',
      description: '创建 L6 商品自动计划（一次确认，按日自动执行）。必须 confirm=true；动作支持 price/stock/shelf。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          stores: { type: 'array', items: { type: 'string' } },
          skus: { type: 'array', items: { type: 'number' } },
          action: { type: 'string', enum: ['price', 'stock', 'shelf'] },
          value: { type: 'number' },
          dailyAt: { type: 'string' },
          confirm: { type: 'boolean' },
        },
        required: ['stores', 'skus', 'action', 'value', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = resolveBatchStores(args?.stores)
          if (resolved.ids.length === 0) return { ok: false, error: '没有匹配的门店', unresolved: resolved.unresolved }
          const items = []
          for (const storeId of resolved.ids) for (const skuId of args?.skus || []) items.push({ storeId, skuId: Number(skuId) })
          return { ok: true, plan: await core.createProductPlan({ name: args?.name, items, action: args?.action, value: args?.value, dailyAt: args?.dailyAt, confirm: args?.confirm === true }), unresolved: resolved.unresolved }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_plan_create')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_plan_run',
      description: '立即执行一个商品计划，或列出计划。force=true 绕过每日时间检查。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' }, force: { type: 'boolean' } },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (!args?.id) return { ok: true, plans: await core.loadProductPlans() }
          return { ok: true, ...(await core.runProductPlan(String(args.id), { force: args?.force === true })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_plan_run')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_rule_create',
      description: '创建 L7 商品自动规则（低库存/价格阈值），带日限额、时段、kill switch。必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          stores: { type: 'array', items: { type: 'string' } },
          skus: { type: 'array', items: { type: 'number' } },
          action: { type: 'string', enum: ['price', 'stock', 'shelf'] },
          value: { type: 'number' },
          conditions: { type: 'object', additionalProperties: true },
          window: { type: 'string' },
          maxPerDay: { type: 'number' },
          maxItems: { type: 'number' },
          confirm: { type: 'boolean' },
        },
        required: ['action', 'value', 'conditions', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, rule: await core.createProductRule({ name: args?.name, stores: args?.stores, skus: args?.skus, action: args?.action, value: args?.value, conditions: args?.conditions, window: args?.window, maxPerDay: args?.maxPerDay, maxItems: args?.maxItems, confirm: args?.confirm === true }) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_rule_create')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_rule_run',
      description: '立即执行一个商品规则，或列出规则。force=true 绕过时段/次数限制。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' }, force: { type: 'boolean' } },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (!args?.id) return { ok: true, rules: await core.loadProductRules() }
          return { ok: true, ...(await core.runProductRule(String(args.id), { force: args?.force === true })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_rule_run')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_tag_dryrun',
      description: '生成标签 add/remove 审批，检查当前标签并给出逐 SKU diff；不写平台。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          tagName: { type: 'string' },
          mode: { type: 'string', enum: ['add', 'remove'] },
          skus: { type: 'array', items: { type: 'number' } },
        },
        required: ['store', 'tagName', 'skus'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          const items = (args?.skus || []).map(skuId => ({ storeId: resolved.store.id, skuId: Number(skuId) }))
          return { ok: true, ...(await core.productTagDryRun({ storeId: resolved.store.id, tagName: args?.tagName, mode: args?.mode, items, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_tag_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_tag_approve',
      description: '批准并执行标签 add/remove，写后逐 SPU 读回。必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.approveProductTagWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_tag_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_attribute_dryrun',
      description: '生成单个 SPU 的属性写入审批，比较当前值与目标值；不写平台。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          spuId: { type: 'number' },
          attributes: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
        required: ['store', 'spuId', 'attributes'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配的门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productAttributeDryRun({ storeId: resolved.store.id, spuId: args?.spuId, attributes: args?.attributes, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_attribute_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_attribute_approve',
      description: '批准并执行单 SPU 属性写入，写后读回。必须 confirm=true；不自动回滚。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.approveProductAttributeWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_attribute_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_capture_template',
      description: '打开商品编辑页并点击保存，捕获 unitySaveOrUpdate 保存模板，供属性写入使用。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' } },
        required: ['store', 'spuId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.captureSaveTemplate(resolved.store.id, Number(args?.spuId) || 0)) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_capture_template')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_category_plan',
      description: '生成跨类目属性迁移计划：自动映射当前属性到目标类目必填属性，不写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' }, categoryId: { type: 'number' }, mapping: { type: 'array', items: { type: 'object', additionalProperties: true } } },
        required: ['store', 'spuId', 'categoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productCategoryPlan({ storeId: resolved.store.id, spuId: args?.spuId, categoryId: args?.categoryId, mapping: args?.mapping })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_category_plan')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_category_preflight',
      description: '跨类目变更前预检：对比目标类目必填属性与商品当前属性，不写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' }, categoryId: { type: 'number' } },
        required: ['store', 'spuId', 'categoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productCategoryPreflight(resolved.store.id, Number(args?.spuId) || 0, Number(args?.categoryId) || 0)) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_category_preflight')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_account_copy_scan',
      description: '扫描账户商品复制：源店全部 SPU、目标店重复项、类目映射、可复制/重复/阻断统计。只读。',
      parameters: {
        type: 'object',
        properties: {
          sourceStoreId: { type: 'string' },
          targetStoreId: { type: 'string' },
          limit: { type: 'number' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.accountCopyScan(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_account_copy_scan')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_account_copy_draft',
      description: '生成账户商品复制草稿：从源商品复制名称/图片/类目属性/SKU，目标店只提供合法结构。不保存。',
      parameters: {
        type: 'object',
        properties: {
          sourceStoreId: { type: 'string' },
          targetStoreId: { type: 'string' },
          sourceSpuId: { type: 'number' },
          targetCategoryId: { type: 'number' },
          targetBaseSpuId: { type: 'number' },
        },
        required: ['sourceSpuId', 'targetCategoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.accountCopyDraft(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_account_copy_draft')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_account_copy_validate',
      description: '账户商品复制草稿平台预校验；不保存。',
      parameters: {
        type: 'object',
        properties: {
          sourceStoreId: { type: 'string' },
          targetStoreId: { type: 'string' },
          sourceSpuId: { type: 'number' },
          targetCategoryId: { type: 'number' },
          targetBaseSpuId: { type: 'number' },
        },
        required: ['sourceSpuId', 'targetCategoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.accountCopyValidate(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_account_copy_validate')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_account_copy_start',
      description: '启动账户商品复制批次；目标仅测试门店，逐项草稿/保存/读回，最多 100 个。必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: {
          sourceStoreId: { type: 'string' },
          targetStoreId: { type: 'string' },
          spuIds: { type: 'array', items: { type: 'number' } },
          maxItems: { type: 'number' },
          nameOverrides: { type: 'object', additionalProperties: { type: 'string' }, description: '按 spuId 覆盖目标商品名，用于敏感词合规改名' },
          confirm: { type: 'boolean' },
        },
        required: ['confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, job: await core.startAccountCopy(args || {}) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_account_copy_start')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_account_copy_retry',
      description: '重试账户商品复制批次中的 failed / verification_failed 项。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, job: await core.retryAccountCopy(String(args?.id || '')) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_account_copy_retry')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_account_copy_jobs',
      description: '查看账户商品复制批次。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const job = await core.accountCopyJobStatus(args?.id ? String(args.id) : '')
          return { ok: true, job }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_account_copy_jobs')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_migration_batch',
      description: '跨店商品批量迁移异步任务：多商品/多目标店逐项创建、读回，可选自动清理；测试门店限制。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'get', 'list'] },
          source: { type: 'string' },
          targets: { type: 'array', items: { type: 'string' } },
          spuIds: { type: 'array', items: { type: 'number' } },
          targetCategoryId: { type: 'number' },
          cleanup: { type: 'boolean' },
          testMode: { type: 'boolean' },
          confirm: { type: 'boolean' },
          id: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.action === 'get') return { ok: true, job: await core.migrationJobStatus(String(args?.id || '')) }
          if (args?.action === 'list') return { ok: true, jobs: await core.loadMigrationJobs() }
          const source = core.resolveStoreInput(args?.source)
          if (!source.store) return { ok: false, error: '源门店无法匹配', candidates: source.candidates }
          const targets = []
          for (const query of (Array.isArray(args?.targets) ? args.targets : [])) {
            const resolved = core.resolveStoreInput(query)
            if (!resolved.store) return { ok: false, error: '目标门店无法匹配：' + query, candidates: resolved.candidates }
            targets.push(resolved.store.id)
          }
          return { ok: true, job: await core.startMigrationBatch({ sourceStoreId: source.store.id, targetStoreIds: targets, spuIds: args?.spuIds, targetCategoryId: args?.targetCategoryId, cleanup: args?.cleanup === true, testMode: args?.testMode === true, confirm: args?.confirm === true }) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_migration_batch')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_migration_validate',
      description: '把迁移草稿送到目标店 uniPreValidate 做只读校验，不调用保存接口。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          spuId: { type: 'number' },
          target: { type: 'string' },
          categoryId: { type: 'number' },
          testMode: { type: 'boolean' },
        },
        required: ['store', 'spuId', 'target', 'categoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const source = core.resolveStoreInput(args?.store)
          if (!source.store) return { ok: false, error: '源门店无法匹配', candidates: source.candidates }
          const target = core.resolveStoreInput(args?.target)
          if (!target.store) return { ok: false, error: '目标门店无法匹配', candidates: target.candidates }
          return { ok: true, ...(await core.productMigrationValidate({ sourceStoreId: source.store.id, sourceSpuId: args?.spuId, targetStoreId: target.store.id, targetCategoryId: args?.categoryId, testMode: args?.testMode === true })) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_migration_validate')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_migration_draft',
      description: '用源商品字段 + 目标店保存模板生成跨店创建草稿；只返回 payload 和阻断项，不发送平台请求。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          spuId: { type: 'number' },
          target: { type: 'string' },
          categoryId: { type: 'number' },
          testMode: { type: 'boolean' },
        },
        required: ['store', 'spuId', 'target', 'categoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const source = core.resolveStoreInput(args?.store)
          if (!source.store) return { ok: false, error: '源门店无法匹配', candidates: source.candidates }
          const target = core.resolveStoreInput(args?.target)
          if (!target.store) return { ok: false, error: '目标门店无法匹配', candidates: target.candidates }
          return { ok: true, ...(await core.productMigrationDraft({ sourceStoreId: source.store.id, sourceSpuId: args?.spuId, targetStoreId: target.store.id, targetCategoryId: args?.categoryId, testMode: args?.testMode === true })) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_migration_draft')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_migration_preview',
      description: '跨店商品迁移只读预览：源店商品复制到目标店的字段、类目映射和阻断项；不创建商品。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          targets: { type: 'array', items: { type: 'string' } },
          spuIds: { type: 'array', items: { type: 'number' } },
          testMode: { type: 'boolean' },
        },
        required: ['store', 'targets', 'spuIds'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const source = core.resolveStoreInput(args?.store)
          if (!source.store) return { ok: false, error: '源门店无法匹配', candidates: source.candidates }
          const targetIds = []
          for (const query of (Array.isArray(args?.targets) ? args.targets : [])) {
            const resolved = core.resolveStoreInput(query)
            if (!resolved.store) return { ok: false, error: '目标门店无法匹配：' + query, candidates: resolved.candidates }
            targetIds.push(resolved.store.id)
          }
          return { ok: true, ...(await core.productMigrationPreview({ sourceStoreId: source.store.id, targetStoreIds: targetIds, spuIds: args?.spuIds, testMode: args?.testMode === true })) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_migration_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_category_batch',
      description: '平台类目批量预览/归类：preview 只读；apply 必须 confirm=true，按 SPU 创建审批并异步执行。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['preview', 'apply'] },
          store: { type: 'string' },
          categoryId: { type: 'number' },
          categoryName: { type: 'string' },
          spuIds: { type: 'array', items: { type: 'number' } },
          confirm: { type: 'boolean' },
        },
        required: ['action', 'store', 'categoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          const items = (Array.isArray(args?.spuIds) ? args.spuIds : []).map(spuId => ({ spuId }))
          if (args?.action === 'apply') {
            return { ok: true, ...(await core.productCategoryBatchApply({ storeId: resolved.store.id, categoryId: args?.categoryId, categoryName: args?.categoryName, items, confirm: args?.confirm === true })) }
          }
          return { ok: true, ...(await core.productCategoryBatchPreview({ storeId: resolved.store.id, categoryId: args?.categoryId, items })) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_category_batch')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_category_dryrun',
      description: '生成单个 SPU 类目变更审批；不写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' }, categoryId: { type: 'number' }, categoryName: { type: 'string' } },
        required: ['store', 'spuId', 'categoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productCategoryDryRun({ storeId: resolved.store.id, spuId: args?.spuId, categoryId: args?.categoryId, categoryName: args?.categoryName, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_category_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_category_approve',
      description: '批准并执行单 SPU 类目写入，写后读回。必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.approveProductCategoryWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_category_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_title_dryrun',
      description: '生成单个 SPU 标题写入审批；L4 内容动作，必须人工确认。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' }, title: { type: 'string' } },
        required: ['store', 'spuId', 'title'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productTitleDryRun({ storeId: resolved.store.id, spuId: args?.spuId, title: args?.title, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_title_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_title_approve',
      description: '批准并执行单 SPU 标题写入，写后读回。必须 confirm=true；不自动回滚内容。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.approveProductTitleWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_title_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_detail_dryrun',
      description: '生成单个 SPU 文字详情写入审批；L4 内容动作，必须人工确认。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' }, text: { type: 'string' } },
        required: ['store', 'spuId', 'text'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productDetailDryRun({ storeId: resolved.store.id, spuId: args?.spuId, text: args?.text, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_detail_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_detail_approve',
      description: '批准并执行单 SPU 文字详情写入，写后读回。必须 confirm=true；不自动回滚。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.approveProductDetailWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_detail_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_image_dryrun',
      description: '生成单个 SPU 主图写入审批；L4 内容动作，必须人工确认。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' }, imageUrl: { type: 'string' } },
        required: ['store', 'spuId', 'imageUrl'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productImageDryRun({ storeId: resolved.store.id, spuId: args?.spuId, imageUrl: args?.imageUrl, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_image_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_image_approve',
      description: '批准并执行单 SPU 主图写入，写后读回。必须 confirm=true；不自动回滚内容。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.approveProductImageWrite(String(args?.approvalId || ''), { confirm: args?.confirm === true })) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_image_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_category_migrate_dryrun',
      description: '生成跨类目迁移审批（类目 + 属性迁移计划），不写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' }, categoryId: { type: 'number' } },
        required: ['store', 'spuId', 'categoryId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productCategoryMigrateDryRun({ storeId: resolved.store.id, spuId: args?.spuId, categoryId: args?.categoryId, requestedBy: 'agent' })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_category_migrate_dryrun')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_category_migrate_approve',
      description: '批准并执行跨类目迁移，写后读回。必须 confirm=true；内容变更不自动回滚。',
      parameters: {
        type: 'object',
        properties: { approvalId: { type: 'string' }, confirm: { type: 'boolean' } },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...(await core.approveProductCategoryMigrate(String(args?.approvalId || ''), { confirm: args?.confirm === true })) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_category_migrate_approve')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_activity_preview',
      description: '折扣活动预检：计算折扣金额/折扣率、预算、多品范围；不创建平台活动。',
      parameters: {
        type: 'object',
        properties: {
          items: { type: 'array', items: { type: 'object', additionalProperties: true } },
          discountType: { type: 'string', enum: ['amount', 'rate'] },
          discountValue: { type: 'number' },
          maxProducts: { type: 'number' },
          budgetCap: { type: 'number' },
        },
        required: ['items', 'discountType', 'discountValue'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try { return { ok: true, ...core.productActivityPreview(args || {}) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_activity_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_create_preview',
      description: '新建商品前预检：校验名称、类目、主图、价格、库存；不写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, name: { type: 'string' }, categoryId: { type: 'number' }, imageUrl: { type: 'string' }, price: { type: 'number' }, stock: { type: 'number' } },
        required: ['store', 'name', 'categoryId', 'imageUrl', 'price', 'stock'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productCreatePreview({ storeId: resolved.store.id, name: args?.name, categoryId: args?.categoryId, imageUrl: args?.imageUrl, price: args?.price, stock: args?.stock })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_create_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_discount_join_preview',
      description: '单 SKU 加入活动写前预览：校验活动、SKU、价格、冲突和契约状态，生成待确认审批。不写平台。',
      parameters: {
        type: 'object',
        properties: {
          storeId: { type: 'string' },
          activityId: { type: 'string' },
          skuId: { type: 'number' },
          requestedBy: { type: 'string' },
        },
        required: ['storeId', 'activityId', 'skuId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.discountJoinPreview(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_discount_join_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_discount_join_apply',
      description: '确认并执行加入活动；必须 confirm=true。契约未验证时只阻断并审计，不写平台。',
      parameters: {
        type: 'object',
        properties: {
          approvalId: { type: 'string' },
          confirm: { type: 'boolean' },
        },
        required: ['approvalId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.discountJoinApply(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_discount_join_apply')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_discount_join_readback',
      description: '读回 SKU 是否已在指定进行中活动。',
      parameters: {
        type: 'object',
        properties: {
          storeId: { type: 'string' },
          activityId: { type: 'string' },
          skuId: { type: 'number' },
        },
        required: ['storeId', 'activityId', 'skuId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.discountJoinReadback(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_discount_join_readback')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_discount_join_rollback',
      description: '把已加入活动的 SKU 下线作为补偿；仅测试门店，必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: {
          storeId: { type: 'string' },
          activityId: { type: 'string' },
          skuId: { type: 'number' },
          confirm: { type: 'boolean' },
        },
        required: ['storeId', 'activityId', 'skuId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.discountJoinRollback(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_discount_join_rollback')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_discount_offline_preview',
      description: '预览把一个 SKU 从美团折扣活动下线：校验测试门店、活动-SKU 关系、平台门店 ID。只读，不写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, activityId: { type: 'string' }, skuId: { type: 'number' } },
        required: ['store', 'activityId', 'skuId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStore(args?.store)
          if (!resolved?.id) return { ok: false, error: '门店不存在', unresolved: resolved?.candidates || [] }
          return { ok: true, ...(await core.discountOfflinePreview({ storeId: resolved.id, activityId: args?.activityId, skuId: args?.skuId })) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_discount_offline_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_discount_offline_apply',
      description: '把一个 SKU 从美团折扣活动下线。仅测试门店 mw-11 / mw-21，必须 confirm=true；执行前先调用 preview。会写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, activityId: { type: 'string' }, skuId: { type: 'number' }, confirm: { type: 'boolean' } },
        required: ['store', 'activityId', 'skuId', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.confirm !== true) return { ok: false, error: '必须显式 confirm=true' }
          const resolved = core.resolveStore(args?.store)
          if (!resolved?.id) return { ok: false, error: '门店不存在', unresolved: resolved?.candidates || [] }
          return { ok: true, ...(await core.discountOfflineApply({ storeId: resolved.id, activityId: args?.activityId, skuId: args?.skuId, confirm: true })) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_discount_offline_apply')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_maintenance_cleanup',
      description: '把非测试门店的历史商品审批、批处理 job 和 PRODUCT_* 失败告警归档到 archive 文件，不删除证据，不写平台。必须 confirm=true。',
      parameters: {
        type: 'object',
        properties: { confirm: { type: 'boolean' } },
        required: ['confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.confirm !== true) return { ok: false, error: '必须显式 confirm=true' }
          return { ok: true, ...(await core.cleanupOffPolicyRecords()) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_maintenance_cleanup')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_platform_fields',
      description: '平台字段目录：查看已 1:1 捕获的平台原始实体、字段路径、类型、样本和字段覆盖。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['summary', 'fields', 'dictionary', 'projections', 'projectionSql', 'applyProjection', 'entities', 'entity', 'values'] },
          confirm: { type: 'boolean' },
          entityType: { type: 'string' },
          storeId: { type: 'string' },
          limit: { type: 'number' },
          id: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.action === 'fields') return { ok: true, fields: core.platformStore.fields(String(args?.entityType || ''), String(args?.storeId || '')) }
          if (args?.action === 'dictionary') return { ok: true, fields: core.platformStore.dictionary(String(args?.entityType || '')) }
          if (args?.action === 'projections') return { ok: true, ...core.platformStore.projectionProposal(String(args?.entityType || '')) }
          if (args?.action === 'projectionSql') return { ok: true, ...core.platformStore.projectionSql(String(args?.entityType || '')) }
          if (args?.action === 'applyProjection') return { ok: true, ...core.platformStore.applyProjection(String(args?.entityType || ''), args?.confirm === true) }
          if (args?.action === 'entities') return { ok: true, entities: core.platformStore.entities(String(args?.entityType || ''), String(args?.storeId || ''), Number(args?.limit) || 100) }
          if (args?.action === 'entity') return { ok: true, entity: core.platformStore.entity(String(args?.id || '')) }
          if (args?.action === 'values') return { ok: true, values: core.platformStore.values(String(args?.id || '')) }
          return { ok: true, ...core.platformStore.summary() }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_platform_fields')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_delete_apply',
      description: '批量删除测试门店商品（平台 batchDelete，回收站语义）；必须 confirm=true，当前只允许 mw-11 / mw-21。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          skuIds: { type: 'array', items: { type: 'number' } },
          confirm: { type: 'boolean' },
          testMode: { type: 'boolean' },
        },
        required: ['store', 'skuIds', 'confirm'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '门店无法匹配', candidates: resolved.candidates }
          return { ok: true, ...(await core.productDeleteApply({ storeId: resolved.store.id, skuIds: args?.skuIds, confirm: args?.confirm === true, testMode: args?.testMode === true })) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_delete_apply')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_delete_preview',
      description: '删除商品前预检：检查在售状态与库存；不写平台。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, spuId: { type: 'number' } },
        required: ['store', 'spuId'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productDeletePreview(resolved.store.id, Number(args?.spuId) || 0)) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_delete_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_alerts_scan',
      description: '扫描失败的 SPU 写入审批，生成去重告警。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try { return { ok: true, ...(await core.scanProductAlerts()) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_alerts_scan')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_capture_network',
      description: '启动门店网络抓包 N 秒，记录 POST/PUT/DELETE 请求，用于探测删除/新建/活动接口。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' }, seconds: { type: 'number' } },
        required: ['store'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.captureNetwork(resolved.store.id, Number(args?.seconds) || 20)) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_capture_network')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_promotion_budget',
      description: '读取推广账户余额、当日预算、今日消费与使用率；只读，不修改预算。',
      parameters: {
        type: 'object',
        properties: { stores: { type: 'array', items: { type: 'string' }, description: '门店名或 ID；留空使用数据目录 promotion-config.json 的默认门店' } },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const storeIds = []
          for (const query of Array.isArray(args?.stores) ? args.stores : []) {
            const resolved = core.resolveStoreInput(query)
            if (resolved.store) storeIds.push(resolved.store.id)
          }
          return { ok: true, ...(await core.promotionBudgets({ storeIds })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_promotion_budget')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_promotion_snapshot',
      description: '立即抓取配置的推广门店预算快照；后台每小时也会自动执行。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try { return { ok: true, ...(await core.capturePromotionSnapshots()) } } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_promotion_snapshot')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_promotion_budget_adjust',
      description: '预览或调整推广日预算（+金额 / 设为指定值）。confirm=true 时创建异步任务，写后读回。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          mode: { type: 'string', enum: ['add', 'set'] },
          amount: { type: 'number' },
          confirm: { type: 'boolean' },
          operationId: { type: 'string' },
        },
        required: ['store', 'mode', 'amount'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          if (args?.confirm !== true) return { ok: true, ...(await core.adjustPromotionBudget({ storeId: resolved.store.id, mode: args?.mode, amount: args?.amount, confirm: false })) }
          const job = await core.createPromotionJob({ storeId: resolved.store.id, mode: args?.mode, amount: args?.amount, operationId: args?.operationId, confirm: true })
          return { ok: true, async: true, job }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_promotion_budget_adjust')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_promotion_budget_job',
      description: '查询或重试推广预算异步任务。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' }, retry: { type: 'boolean' } },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.retry && args?.id) return { ok: true, job: await core.retryPromotionJob(String(args.id)) }
          const jobs = await core.promotionJobs(100)
          return { ok: true, ...(args?.id ? { job: jobs.jobs.find(item => item.id === String(args.id)) || null } : jobs) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_promotion_budget_job')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_control_gate',
      description: '正控/负控自检：正控必须存在，负控绝不能发生；写操作额外要求预览、job、读回、幂等。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['state', 'check'] },
          name: { type: 'string' },
          write: { type: 'boolean' },
          production: { type: 'boolean' },
          controls: { type: 'object', additionalProperties: true },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.action === 'check') return { ok: true, gate: await core.runControlGate(args || {}) }
          return { ok: true, standards: core.controlStandards() }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_control_gate')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_store_snapshot',
      description: '查看门店登录后首页快照是否存在、大小和访问 URL；不截图、不切页面。',
      parameters: {
        type: 'object',
        properties: { store: { type: 'string' } },
        required: ['store'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.storeSnapshotInfo(resolved.store.id)) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_store_snapshot')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_capability_gate',
      description: '能力交付自检闸门：检查 API、工具、UI、审计、测试、文档和写操作 job 约束；缺项只能算 preview。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['state', 'check'] },
          name: { type: 'string' },
          kind: { type: 'string', enum: ['capability', 'one-off'] },
          api: { type: 'array', items: { type: 'string' } },
          tools: { type: 'array', items: { type: 'string' } },
          ui: { type: 'boolean' },
          audit: { type: 'boolean' },
          tests: { type: 'array', items: { type: 'string' } },
          docs: { type: 'array', items: { type: 'string' } },
          write: { type: 'boolean' },
          jobOnly: { type: 'boolean' },
          readback: { type: 'boolean' },
          idempotent: { type: 'boolean' },
          evidence: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          if (args?.action === 'check') return { ok: true, gate: await core.runCapabilityGate(args || {}) }
          return { ok: true, ...(await core.capabilityGateState()) }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_capability_gate')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_model_telemetry',
      description: '模型/策略投入产出：登记模型、记录使用时长/流量/投流预算/收入，按小时或天计算 ROI 与是否划算。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'register', 'record', 'report', 'import', 'attribute'] },
          model: { type: 'object', additionalProperties: true },
          usage: { type: 'object', additionalProperties: true },
          modelId: { type: 'string' },
          usageId: { type: 'number' },
          storeId: { type: 'string' },
          channel: { type: 'string' },
          from: { type: 'number' },
          to: { type: 'number' },
          bucket: { type: 'string', enum: ['hour', 'day'] },
          dir: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const action = args?.action || 'status'
          if (action === 'register') return { ok: true, model: core.modelTelemetry.upsertModel(args?.model || {}) }
          if (action === 'record') return { ok: true, usage: core.modelTelemetry.recordUsage({ ...(args?.usage || {}), modelId: args?.modelId || args?.usage?.modelId }) }
          if (action === 'import') return { ok: true, ...core.modelTelemetry.importUsageDirectory(String(args?.dir || ''), { storeId: args?.storeId, channel: args?.channel }) }
          if (action === 'attribute') return { ok: true, usage: core.modelTelemetry.attributeUsage(Number(args?.usageId), String(args?.storeId || ''), String(args?.channel || '')) }
          if (action === 'report') return { ok: true, ...core.modelTelemetry.roiReport({ modelId: args?.modelId, from: args?.from, to: args?.to, bucket: args?.bucket }) }
          return { ok: true, models: core.modelTelemetry.listModels(), status: core.modelTelemetry.status() }
        } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    }), 'merchant-browser-wall: tool merchant_wall_model_telemetry')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_health_report',
      description: '生成多店健康报告：门店运行/登录状态、最近批次、失败批次、可自动重试项和下一步建议。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try {
          return { ok: true, ...(await core.healthReport()) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_health_report')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_daily_ops',
      description: 'AI native 每日运维：可选启动门店，然后排队登录检查、同步订单、对账。返回批次 id，Agent 用 batch_status 轮询，用 batch_diagnose/autoheal 处理失败。',
      parameters: {
        type: 'object',
        properties: {
          stores: { type: 'array', items: { type: 'string' }, description: '门店名、品牌、账号或平台门店 ID' },
          startStores: { type: 'boolean', description: '是否先启动门店，默认 false' },
          from: { type: 'string', description: 'YYYY-MM-DD，默认昨天' },
          to: { type: 'string', description: 'YYYY-MM-DD，默认昨天' },
          loginEnabled: { type: 'boolean', description: '默认 true' },
          syncEnabled: { type: 'boolean', description: '默认 true' },
          reconcileEnabled: { type: 'boolean', description: '默认 false；需要管理员账号密码' },
          username: { type: 'string' },
          password: { type: 'string' },
        },
        required: ['stores'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = resolveBatchStores(args?.stores)
          if (resolved.ids.length === 0) return { ok: false, error: '没有匹配的门店', unresolved: resolved.unresolved }
          const result = await core.dailyOps({ stores: resolved.ids, startStores: args?.startStores === true, from: args?.from, to: args?.to, loginEnabled: args?.loginEnabled !== false, syncEnabled: args?.syncEnabled !== false, reconcileEnabled: args?.reconcileEnabled === true, username: args?.username, password: args?.password })
          return { ...result, unresolved: resolved.unresolved }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_daily_ops')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_config',
      description: '查看当前插件的运行期配置摘要：Host 地址、数据目录、浏览器路径、ERP 地址/模式和环境变量，不返回任何密钥。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try {
          return { ok: true, config: await core.configSummary() }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_config')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_error_codes',
      description: '返回批次错误码目录：本地错误码与 ERP 原始 code/codeName 的映射。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        return { ok: true, ...core.errorCodeCatalog() }
      },
    }), 'merchant-browser-wall: tool merchant_wall_error_codes')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_batch_prune',
      description: '清理终态批处理历史，可按保留数量、状态、天数清理；运行中/排队中的批次不会删除。默认保留 20 个。',
      parameters: {
        type: 'object',
        properties: {
          keepLast: { type: 'number', description: '保留最近几个，默认 20' },
          statuses: { type: 'array', items: { type: 'string', enum: ['done', 'failed', 'partial', 'cancelled', 'interrupted'] }, description: '只清理这些状态' },
          olderThanDays: { type: 'number', description: '只清理早于 N 天的批次' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.pruneBatches({ keepLast: args?.keepLast })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_batch_prune')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_capability_matrix',
      description: '读取平台能力内核：动作契约、实现状态、可执行性、结构门和漂移状态。只读。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try {
          return { ok: true, ...core.capabilities.matrix() }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_capability_matrix')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_base_coverage',
      description: '读取飞书 Base 原语镜像的覆盖、决策统计和对账状态。只读，不写 Base。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try {
          const items = Array.isArray(core.basePrimitives?.primitives) ? core.basePrimitives.primitives : []
          const byDisposition = {}
          const byDecision = {}
          for (const item of items) {
            byDisposition[item.disposition || 'unknown'] = (byDisposition[item.disposition || 'unknown'] || 0) + 1
            byDecision[item.decision || 'unknown'] = (byDecision[item.decision || 'unknown'] || 0) + 1
          }
          return { ok: true, baseCount: items.length, byDisposition, byDecision, reconciliation: core.baseReconciliation() }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_base_coverage')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_tag_structure_preflight',
      description: '分类 CRUD 结构门预检：create-root/create-child/rename/delete/sort，只预检，不写平台。',
      parameters: {
        type: 'object',
        properties: {
          store: { type: 'string' },
          action: { type: 'string', enum: ['create-root', 'create-child', 'rename', 'delete', 'sort'] },
          tagId: { type: 'number' },
          parentId: { type: 'number' },
          name: { type: 'string' },
          tagIds: { type: 'array', items: { type: 'number' } },
          confirmOperational: { type: 'boolean' },
        },
        required: ['store', 'action'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const resolved = core.resolveStoreInput(args?.store)
          if (!resolved.store) return { ok: false, error: '没有找到匹配门店', candidates: resolved.candidates }
          return { ok: true, ...(await core.productTagStructurePreflight({ storeId: resolved.store.id, action: args?.action, tagId: args?.tagId, parentId: args?.parentId, name: args?.name, tagIds: args?.tagIds, confirmOperational: args?.confirmOperational === true })) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_tag_structure_preflight')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_telemetry_summary',
      description: '读取用户行为遥测汇总：事件、会话、点击、移动、API、异常、Top 目标和最近异常。只读。',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'number', description: '默认 7 天' },
          from: { type: 'string' },
          to: { type: 'string' },
          view: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const to = args?.to || Date.now()
          const from = args?.from || (Number(to) - (Number(args?.days) || 7) * 86400000)
          return { ok: true, ...core.uxTelemetrySummary({ from, to, view: args?.view || '' }) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_telemetry_summary')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_telemetry_heatmap',
      description: '读取点击/移动热力图分箱数据。只读。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['click', 'move', 'pointer', 'scroll'] },
          days: { type: 'number' },
          from: { type: 'string' },
          to: { type: 'string' },
          view: { type: 'string' },
          bins: { type: 'number' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const to = args?.to || Date.now()
          const from = args?.from || (Number(to) - (Number(args?.days) || 7) * 86400000)
          return { ok: true, ...core.uxTelemetryHeatmap({ from, to, kind: args?.kind || 'click', view: args?.view || '', bins: args?.bins || 40 }) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_telemetry_heatmap')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_activity_gap',
      description: '只读扫描门店在售 SKU 是否被进行中活动覆盖，输出覆盖率与缺口明细。不创建/修改活动。',
      parameters: {
        type: 'object',
        properties: {
          stores: { type: 'array', items: { type: 'string' } },
          tagId: { type: 'number' },
          includeZeroStock: { type: 'boolean' },
          includeOffShelf: { type: 'boolean' },
          priceMin: { type: 'number' },
          priceMax: { type: 'number' },
          startStores: { type: 'boolean' },
          includeHistory: { type: 'boolean', description: '默认 true；查历史活动以区分从未/过期/未开始' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.productActivityGapScan(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_activity_gap')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_product_activity_gap_join_preview',
      description: '预览把缺口 SKU 加入指定进行中活动：按活动折扣率估算价格、列出冲突/阻断。只预览，不写平台。',
      parameters: {
        type: 'object',
        properties: {
          storeId: { type: 'string' },
          activityId: { type: 'string' },
          skuIds: { type: 'array', items: { type: 'number' } },
        },
        required: ['storeId', 'activityId', 'skuIds'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          return { ok: true, ...(await core.productActivityGapJoinPreview(args || {})) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_product_activity_gap_join_preview')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_ui_regression',
      description: '运行桥接工作台的真实点击回归（Edge headless + CDP，不使用 Playwright）：点击能力缓存、映射读取、成本加载、任务刷新并返回 PASS/FAIL。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: toolOutput,
      async execute() {
        try {
          const { spawn } = await import('node:child_process')
          const script = new URL('./tools/ui-click-regression.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
          const child = spawn(process.execPath, [script], { windowsHide: true, env: { ...process.env, DSH_WEB_URL: hostOrigin || process.env.DSH_WEB_URL || '' } })
          let output = ''
          child.stdout.on('data', data => { output += String(data) })
          child.stderr.on('data', data => { output += String(data) })
          const code = await new Promise(resolve => {
            const timer = setTimeout(() => { try { child.kill() } catch {} resolve(124) }, 120000)
            child.on('exit', value => { clearTimeout(timer); resolve(value) })
          })
          let parsed = null
          try { parsed = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1)) } catch {}
          return { ok: code === 0 && parsed?.ok === true, exitCode: code, result: parsed || null, raw: parsed ? '' : output.slice(-2000) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_ui_regression')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_selfcheck',
      description: 'AI native 自检：可对运行中的门店创建登录检查批次，轮询到结束，并验证批次历史与 CSV 导出。startStores=true 时会先启动指定门店（最多 3 家）。不需要 Playwright。',
      parameters: {
        type: 'object',
        properties: {
          timeoutSeconds: { type: 'number', description: '默认 30' },
          startStores: { type: 'boolean', description: '没有运行门店时，是否先启动门店，默认 false' },
          stores: { type: 'array', items: { type: 'string' }, description: 'startStores 时指定门店；省略则启动第一家' },
        },
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          let running = core.listStores().filter(store => store.state === 'running')
          const started = []
          if (running.length === 0 && args?.startStores === true) {
            const allStores = core.listStores()
            const refs = Array.isArray(args?.stores) && args.stores.length > 0 ? args.stores : (allStores.length > 0 ? [allStores[0].id] : [])
            const resolved = resolveBatchStores(refs)
            for (const id of resolved.ids.slice(0, 3)) {
              try {
                const store = await core.startStore(id)
                started.push({ id, name: store?.name || id })
              } catch (error) {
                started.push({ id, error: error instanceof Error ? error.message : String(error) })
              }
            }
            running = core.listStores().filter(store => store.state === 'running')
          }
          if (running.length === 0) return { ok: false, skipped: true, reason: '没有运行中的门店；可传 startStores=true', started }
          const batch = await core.startBatch({ type: 'login', stores: running.map(store => store.id) })
          const deadline = Date.now() + Math.max(5, Math.min(120, Number(args?.timeoutSeconds) || 30)) * 1000
          while (Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 1000))
            const current = core.batchTasks.get(batch.id)
            if (current && !['running', 'queued'].includes(current.status)) break
          }
          const current = core.batchView(core.batchTasks.get(batch.id))
          const history = [...core.batchTasks.values()].some(item => item.id === batch.id)
          const csv = await core.exportBatchCsv(batch.id)
          const checks = [
            { name: 'batch_created', pass: Boolean(batch.id) },
            { name: 'batch_terminal', pass: !['running', 'queued'].includes(current.status) },
            { name: 'history_visible', pass: history },
            { name: 'csv_export', pass: csv.charCodeAt(0) === 0xFEFF && csv.includes('batch_id') },
          ]
          return { ok: checks.every(item => item.pass), batch: current, checks, started }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_selfcheck')

    ctx.effect(() => tools.register({
      name: 'merchant_wall_desktop_automation',
      description: '桌面自动化测试工具（仅 Windows）：info / move / click / scroll / screenshot。用于验证 Harness 或插件自身的鼠标点击；click/scroll/screenshot 必须显式 confirm=true，只允许屏幕内坐标，不提供键盘输入。截图默认写到插件 dataDir/desktop-captures。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['info', 'move', 'click', 'scroll', 'screenshot'] },
          x: { type: 'number', description: '物理屏幕坐标 X' },
          y: { type: 'number', description: '物理屏幕坐标 Y' },
          button: { type: 'string', enum: ['left', 'right', 'middle'] },
          clicks: { type: 'number', description: '1-3 次点击' },
          delta: { type: 'number', description: '滚轮增量；正数向下' },
          out: { type: 'string', description: '截图输出路径；仅允许插件 dataDir 下' },
          confirm: { type: 'boolean', description: 'click/scroll/screenshot 必须 true' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: toolOutput,
      async execute(args) {
        try {
          const action = String(args?.action || 'info')
          if (!['info', 'move', 'click', 'scroll', 'screenshot'].includes(action)) {
            return { ok: false, error: '不支持的动作' }
          }
          if (action !== 'info' && action !== 'move' && args?.confirm !== true) {
            return { ok: false, error: 'click/scroll/screenshot 必须显式 confirm=true' }
          }
          if ((action === 'click' || action === 'scroll' || action === 'move') && (!Number.isFinite(Number(args?.x)) || !Number.isFinite(Number(args?.y)))) {
            return { ok: false, error: 'x/y 必须是数字' }
          }
          const info = await runDesktopAutomation({ action: 'info' })
          if (!info || info.ok !== true) return info || { ok: false, error: '无法读取屏幕尺寸' }
          if (action === 'click' || action === 'scroll' || action === 'move') {
            const x = Number(args.x)
            const y = Number(args.y)
            if (x < 0 || y < 0 || x >= info.width || y >= info.height) {
              return { ok: false, error: `坐标越界: ${x},${y} 不在 ${info.width}x${info.height} 内` }
            }
          }
          let out = ''
          if (action === 'screenshot') {
            const root = path.resolve(String(core.dataDir || ''))
            out = typeof args?.out === 'string' && args.out.trim() !== ''
              ? path.resolve(args.out.trim())
              : path.join(root, 'desktop-captures', `screen-${Date.now()}.png`)
            if (!root || (out !== root && !out.startsWith(root + path.sep))) {
              return { ok: false, error: '截图路径必须位于插件 dataDir 下' }
            }
          }
          return await runDesktopAutomation({
            action,
            x: Number(args?.x) || 0,
            y: Number(args?.y) || 0,
            button: args?.button,
            clicks: args?.clicks,
            delta: args?.delta,
            out,
          })
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'merchant-browser-wall: tool merchant_wall_desktop_automation')

  }
}

export { WallCore } from './wall-core.js'
