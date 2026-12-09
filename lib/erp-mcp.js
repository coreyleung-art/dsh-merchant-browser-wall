/**
 * 通用 ERP MCP 客户端（仅 Host 端）。
 *
 * ERP 的 MCP 为受 X-MCP-Key 保护的无状态/有状态 Streamable HTTP：
 * POST JSON-RPC 2.0，响应可能是 application/json，也可能是 text/event-stream。
 *
 * 本模块只负责协议，不做业务映射、不写平台、不把 Key 暴露给调用方。
 * Key 由调用方从凭据服务读取后传入；本模块不落盘。
 */

export const DEFAULT_ERP_ENDPOINT = ''
export const DEFAULT_PROTOCOL_VERSION = '2025-03-26'
const INIT_TIMEOUT_MS = 12000
const CALL_TIMEOUT_MS = 60000
const MAX_RESULT_CHARS = 60000

export class ErpError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ErpError'
    this.code = code
  }
}

export function resolveErpEndpoint(config) {
  const raw = typeof config?.endpoint === 'string' ? config.endpoint.trim() : ''
  const endpoint = raw || DEFAULT_ERP_ENDPOINT
  if (endpoint === '') throw new ErpError('ERP_CONFIG', '尚未配置 ERP MCP 地址')
  let parsed
  try {
    parsed = new URL(endpoint)
  } catch {
    throw new ErpError('ERP_CONFIG', 'ERP MCP 地址不是合法 URL')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ErpError('ERP_CONFIG', 'ERP MCP 地址必须是 http(s) URL')
  }
  return endpoint.replace(/\/+$/, '')
}

export function erpConfigured(config) {
  return typeof config?.key === 'string' && config.key.trim() !== ''
}

function decodeRpcResponse(contentType, text) {
  if (typeof text !== 'string' || text === '') return null
  const looksLikeSse = /text\/event-stream/i.test(contentType ?? '') || /^\s*(event|data):/m.test(text)
  if (!looksLikeSse) {
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }
  const messages = []
  let buffer = ''
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('data:')) buffer += line.slice(5).trim()
    else if (line.trim() === '' && buffer !== '') {
      messages.push(buffer)
      buffer = ''
    }
  }
  if (buffer !== '') messages.push(buffer)
  const decoded = []
  for (const raw of messages) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed !== null && typeof parsed === 'object') decoded.push(parsed)
    } catch {}
  }
  for (const item of decoded) if (item.result !== undefined || item.error !== undefined) return item
  return decoded[0] ?? null
}

async function postRpc(config, payload, timeoutMs, sessionId = '') {
  if (!erpConfigured(config)) throw new ErpError('ERP_AUTH', '未配置 ERP MCP Key')
  const endpoint = resolveErpEndpoint(config)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('erp mcp timeout')), timeoutMs)
  try {
    const rpcHeaders = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'X-MCP-Key': config.key.trim(),
    }
    if (typeof config.agentId === 'string' && config.agentId.trim() !== '') rpcHeaders['X-AI-Agent-Id'] = config.agentId.trim()
    if (typeof config.agentToken === 'string' && config.agentToken.trim() !== '') {
      rpcHeaders['X-AI-Agent-Token'] = config.agentToken.trim()
      rpcHeaders['X-Client-Channel'] = 'mcp'
    }
    if (sessionId) rpcHeaders['mcp-session-id'] = sessionId
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: rpcHeaders,
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const text = await response.text()
    if (response.status === 401 || response.status === 403) {
      throw new ErpError('ERP_AUTH', 'ERP MCP 鉴权失败（HTTP ' + String(response.status) + '）：请检查 X-MCP-Key')
    }
    if (response.status === 404) {
      throw new ErpError('ERP_UNSUPPORTED', 'ERP MCP 端点不存在（HTTP 404）：请检查地址')
    }
    if (response.status >= 400) {
      throw new ErpError('ERP_HTTP', 'ERP MCP 请求失败（HTTP ' + String(response.status) + '）：' + text.slice(0, 300))
    }
    const decoded = decodeRpcResponse(response.headers.get('content-type') ?? '', text)
    if (decoded === null) throw new ErpError('ERP_PROTOCOL', 'ERP MCP 响应不是合法 JSON-RPC')
    if (decoded.error !== undefined && decoded.error !== null) {
      const message = typeof decoded.error.message === 'string' ? decoded.error.message : JSON.stringify(decoded.error)
      throw new ErpError('ERP_TOOL', 'ERP MCP 错误：' + message.slice(0, 500))
    }
    return { result: decoded.result, sessionId: response.headers.get('mcp-session-id') || sessionId }
  } catch (error) {
    if (error instanceof ErpError) throw error
    if (controller.signal.aborted) throw new ErpError('ERP_OFFLINE', 'ERP MCP 请求超时：' + endpoint)
    throw new ErpError('ERP_OFFLINE', '无法连接 ERP MCP ' + endpoint + '：' + String(error && error.message ? error.message : error))
  } finally {
    clearTimeout(timer)
  }
}

export async function erpInitialize(config) {
  const { result, sessionId } = await postRpc(config, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'dsh-merchant-browser-wall', version: '1.1.0' },
    },
  }, INIT_TIMEOUT_MS)
  return { endpoint: resolveErpEndpoint(config), result, sessionId }
}

export async function erpListTools(config) {
  const session = await erpInitialize(config)
  if (session.sessionId) {
    try {
      await postRpc(config, { jsonrpc: '2.0', method: 'notifications/initialized' }, INIT_TIMEOUT_MS, session.sessionId)
    } catch {}
  }
  const listed = await postRpc(config, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, INIT_TIMEOUT_MS, session.sessionId)
  const tools = Array.isArray(listed.result?.tools) ? listed.result.tools : []
  return { ...session, tools }
}

export async function erpCallTool(config, name, args) {
  if (typeof name !== 'string' || name.trim() === '') throw new ErpError('ERP_CONFIG', 'MCP 工具名不能为空')
  const session = await erpInitialize(config)
  const called = await postRpc(config, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: args !== null && typeof args === 'object' ? args : {} },
  }, CALL_TIMEOUT_MS, session.sessionId)
  const result = called.result
  const content = Array.isArray(result?.content) ? result.content : []
  const text = content
    .filter(item => item !== null && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string')
    .map(item => item.text)
    .join('\n')
  let json
  try {
    json = text === '' ? undefined : JSON.parse(text)
  } catch {}
  return {
    isError: result?.isError === true,
    content,
    text: text.length > MAX_RESULT_CHARS ? text.slice(0, MAX_RESULT_CHARS) + '\n…（结果过长已截断）' : text,
    json,
  }
}

/** 连接状态；不包含 Key，只有 configured 布尔值。 */
export async function erpStatus(config) {
  let endpoint = ''
  try {
    endpoint = resolveErpEndpoint(config)
  } catch (error) {
    return {
      configured: false,
      reachable: false,
      endpoint: '',
      protocolVersion: null,
      serverInfo: null,
      capabilities: [],
      toolCount: 0,
      tools: [],
      error: error instanceof ErpError ? { code: error.code, message: error.message } : { code: 'ERP_CONFIG', message: '尚未配置 ERP MCP 地址' },
    }
  }
  if (!erpConfigured(config)) {
    return { configured: false, reachable: false, endpoint, protocolVersion: null, serverInfo: null, capabilities: [], toolCount: 0, tools: [], error: null }
  }
  try {
    const listed = await erpListTools(config)
    const result = listed.result ?? {}
    return {
      configured: true,
      reachable: true,
      endpoint,
      protocolVersion: typeof result.protocolVersion === 'string' ? result.protocolVersion : null,
      serverInfo: result.serverInfo ?? null,
      capabilities: result.capabilities && typeof result.capabilities === 'object' ? Object.keys(result.capabilities) : [],
      toolCount: listed.tools.length,
      tools: listed.tools.map(tool => ({
        name: typeof tool.name === 'string' ? tool.name : '',
        description: typeof tool.description === 'string' ? tool.description.slice(0, 300) : '',
        inputSchema: tool.inputSchema ?? null,
      })),
      error: null,
    }
  } catch (error) {
    return {
      configured: true,
      reachable: false,
      endpoint,
      protocolVersion: null,
      serverInfo: null,
      capabilities: [],
      toolCount: 0,
      tools: [],
      error: error instanceof ErpError
        ? { code: error.code, message: error.message }
        : { code: 'ERP_INTERNAL', message: String(error && error.message ? error.message : error) },
    }
  }
}
