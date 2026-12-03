/**
 * 扩展系统的稳定错误码。
 *
 * 调用方（UI / 扩展 SDK / 自动化 runner）只依赖这里的 `code`，
 * 不解析 `message` —— 文案会改，错误码不会。
 */

export const EXTENSION_ERROR_CODES = [
  'EXTENSION_NOT_FOUND',
  'EXTENSION_DISABLED',
  'EXTENSION_INCOMPATIBLE',
  'EXTENSION_ALREADY_INSTALLED',
  'EXTENSION_INSTALL_FAILED',
  'EXTENSION_INVALID_MANIFEST',
  'EXTENSION_INVALID_PATH',
  'EXTENSION_HOST_UNAVAILABLE',
  'PERMISSION_DENIED',
  'CAPABILITY_UNAVAILABLE',
  'LICENSE_REQUIRED',
  'DATABASE_NOT_READY',
  'SEND_NOT_SUPPORTED',
  /** 实时消息路由：扩展未注册处理器 / 匹配失败 / 执行失败。 */
  'ROUTING_NOT_SUPPORTED',
  'MATCH_FAILED',
  'ROUTE_EXECUTE_FAILED',
  /** 发送未携带有效认领票据，或票据与账号 / 会话 / 事件 / 扩展不匹配。 */
  'ROUTE_CLAIM_INVALID',
  'ACTION_TIMEOUT',
  'ACTION_FAILED',
  'RATE_LIMITED',
  'INVALID_REQUEST',
  'STORAGE_LIMIT_EXCEEDED',
  /** 状态文件损坏且无法恢复；写入被拒绝，现场保留。 */
  'EXTENSION_REGISTRY_UNREADABLE',
  /** 扩展配置损坏且没有可用备份；写入被拒绝。 */
  'EXTENSION_STORAGE_CORRUPTED',
  /** 开发模式的源码目录被移动或删除；Registry 与配置保留。 */
  'EXTENSION_SOURCE_MISSING',
  /** 目标目录已有文件 / 目标不可写；创建项目被拒绝。 */
  'EXTENSION_PROJECT_EXISTS',
  /** 检测到安装副本被用户修改，拒绝自动覆盖。 */
  'EXTENSION_MODIFIED_LOCALLY',
  'MEDIA_NOT_FOUND',
  'MEDIA_UNSUPPORTED',
  'ACCOUNT_MISMATCH',
  'CONCURRENCY_LIMITED',
  'RENDER_FAILED'
] as const

export type ExtensionErrorCode = (typeof EXTENSION_ERROR_CODES)[number]

export const EXTENSION_ERROR_MESSAGES: Record<ExtensionErrorCode, string> = {
  EXTENSION_NOT_FOUND: '找不到该扩展',
  EXTENSION_DISABLED: '扩展当前未启用',
  EXTENSION_INCOMPATIBLE: '扩展与当前 TraceMemo 版本不兼容',
  EXTENSION_ALREADY_INSTALLED: '已安装同名扩展',
  EXTENSION_INSTALL_FAILED: '扩展安装失败',
  EXTENSION_INVALID_MANIFEST: '扩展 manifest 不合法',
  EXTENSION_INVALID_PATH: '扩展资源路径不合法',
  EXTENSION_HOST_UNAVAILABLE: '扩展后台进程不可用',
  PERMISSION_DENIED: '扩展没有该权限',
  CAPABILITY_UNAVAILABLE: '当前环境不具备该能力',
  LICENSE_REQUIRED: '需要有效授权',
  DATABASE_NOT_READY: '微信数据库尚未连接',
  SEND_NOT_SUPPORTED: '当前发送能力不支持该消息类型',
  ROUTING_NOT_SUPPORTED: '该扩展未注册消息路由处理器',
  MATCH_FAILED: '路由匹配阶段执行失败',
  ROUTE_EXECUTE_FAILED: '路由执行失败',
  ROUTE_CLAIM_INVALID: '发送缺少有效的认领票据',
  ACTION_TIMEOUT: '扩展处理超时',
  ACTION_FAILED: '扩展执行失败',
  RATE_LIMITED: '触发频率限制，请稍后再试',
  INVALID_REQUEST: '请求格式不合法',
  STORAGE_LIMIT_EXCEEDED: '扩展存储已超出上限',
  EXTENSION_REGISTRY_UNREADABLE: '扩展状态文件损坏且无法恢复',
  EXTENSION_STORAGE_CORRUPTED: '扩展配置已损坏',
  EXTENSION_SOURCE_MISSING: '开发源码目录不可用',
  EXTENSION_PROJECT_EXISTS: '目标项目目录不可用',
  EXTENSION_MODIFIED_LOCALLY: '扩展代码已被本地修改',
  MEDIA_NOT_FOUND: '找不到该消息对应的媒体资源',
  MEDIA_UNSUPPORTED: '该消息类型不支持当前媒体操作',
  ACCOUNT_MISMATCH: '消息引用不属于当前已连接账号',
  CONCURRENCY_LIMITED: '并发任务已达上限，请稍后再试',
  RENDER_FAILED: '页面渲染失败'
}

export interface ExtensionErrorPayload {
  code: ExtensionErrorCode
  message: string
  /** 可选的机器可读细节；**不允许**放聊天正文、文件路径、wxid。 */
  detail?: string
}

export class ExtensionError extends Error {
  readonly code: ExtensionErrorCode

  constructor(code: ExtensionErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message || EXTENSION_ERROR_MESSAGES[code], options)
    this.name = 'ExtensionError'
    this.code = code
  }
}

export function extensionError(code: ExtensionErrorCode, message?: string): ExtensionError {
  return new ExtensionError(code, message)
}

export function isExtensionErrorCode(value: unknown): value is ExtensionErrorCode {
  return typeof value === 'string' && (EXTENSION_ERROR_CODES as readonly string[]).includes(value)
}

/** 任意异常 → 可跨进程传输的错误载荷。未知异常一律落到 `ACTION_FAILED`。 */
export function toExtensionErrorPayload(error: unknown): ExtensionErrorPayload {
  if (error instanceof ExtensionError) {
    return { code: error.code, message: error.message }
  }
  if (error && typeof error === 'object') {
    const candidate = error as { code?: unknown; message?: unknown }
    if (isExtensionErrorCode(candidate.code)) {
      return {
        code: candidate.code,
        message:
          typeof candidate.message === 'string'
            ? candidate.message
            : EXTENSION_ERROR_MESSAGES[candidate.code]
      }
    }
    if (typeof candidate.message === 'string' && candidate.message.trim()) {
      return { code: 'ACTION_FAILED', message: candidate.message.trim() }
    }
  }
  return { code: 'ACTION_FAILED', message: EXTENSION_ERROR_MESSAGES.ACTION_FAILED }
}
