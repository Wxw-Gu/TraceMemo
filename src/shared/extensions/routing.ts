/**
 * 扩展消息路由：运行模式、优先级配置与诊断记录的类型契约。
 *
 * 三件事必须区分清楚：
 * - `mode` 决定参与哪一轮（exclusive 串行认领 / observer 并行观察 / fallback 兜底）；
 * - `priority` 只在同一轮内决定先后，数值越小越先；
 * - `eventId + accountId + conversationId` 三件套是认领幂等键，不能只用 eventId。
 */

export const EXTENSION_ROUTING_MODES = ['exclusive', 'observer', 'fallback'] as const
export type ExtensionRoutingMode = (typeof EXTENSION_ROUTING_MODES)[number]

export const EXTENSION_ROUTE_STATUSES = [
  'skipped',
  'claimed',
  'completed',
  'failed',
  'timed_out',
  'rejected'
] as const
export type ExtensionRouteStatus = (typeof EXTENSION_ROUTE_STATUSES)[number]

export interface ExtensionRoutingEntry {
  extensionId: string
  mode: ExtensionRoutingMode
  /** 越小越先；exclusive 与 fallback 各自独立排序。 */
  priority: number
  updatedAt: number
}

export interface ExtensionRoutingConfig {
  enabled: boolean
  entries: ExtensionRoutingEntry[]
  updatedAt: number
}

/** 宿主签发给扩展的执行上下文：扩展不得自行构造或跨事件复用。 */
export interface ExtensionRouteContext {
  eventId: string
  accountId: string
  conversationId: string
  extensionId: string
  claimToken: string
  /** 毫秒时间戳，仅用于诊断。 */
  claimedAt: number
}

export interface ExtensionRouteParticipant {
  extensionId: string
  mode: ExtensionRoutingMode
  priority: number
  status: ExtensionRouteStatus
  reason: string
  elapsedMs: number
}

export interface ExtensionRouteRecord {
  id: string
  at: number
  accountId: string
  conversationId: string
  messageType: string
  mentionsMe: boolean
  /** 只保留诊断需要的最小内容；不落完整聊天正文。 */
  preview: string
  participants: ExtensionRouteParticipant[]
  claimedBy: string
  status: ExtensionRouteStatus
  usedFallback: boolean
  elapsedMs: number
  /** 未参与认领的原因：停用、未授权、传统广播模式等。 */
  excluded: Array<{ extensionId: string; reason: string }>
}

export interface ExtensionRoutingSnapshot {
  config: ExtensionRoutingConfig
  defaults: ExtensionRoutingEntry[]
  /** 运行时可用性：停用 / 未授权 / host 未运行 / 是否支持新协议。 */
  availability: Array<{
    extensionId: string
    available: boolean
    reason: string
    supportsRouting: boolean
    recommendedMode?: ExtensionRoutingMode
  }>
}

/** 官方扩展的默认顺序；用户改过之后不再覆盖。 */
export const DEFAULT_ROUTING_ENTRIES: ReadonlyArray<{
  extensionId: string
  mode: ExtensionRoutingMode
  priority: number
}> = Object.freeze([
  { extensionId: 'com.example.morning-digest', mode: 'exclusive', priority: 10 },
  { extensionId: 'com.example.video-api-bot', mode: 'exclusive', priority: 20 },
  { extensionId: 'com.example.douyin-sender', mode: 'exclusive', priority: 30 },
  { extensionId: 'com.example.keyword-bot', mode: 'exclusive', priority: 40 },
  { extensionId: 'com.example.group-chat-bot', mode: 'fallback', priority: 90 },
  { extensionId: 'com.example.smart-monitor', mode: 'observer', priority: 100 }
])

export const ROUTING_PRIORITY_MIN = 1
export const ROUTING_PRIORITY_MAX = 999

export function isExtensionRoutingMode(value: unknown): value is ExtensionRoutingMode {
  return typeof value === 'string' && (EXTENSION_ROUTING_MODES as readonly string[]).includes(value)
}

export function isExtensionRouteStatus(value: unknown): value is ExtensionRouteStatus {
  return (
    typeof value === 'string' && (EXTENSION_ROUTE_STATUSES as readonly string[]).includes(value)
  )
}

/** 认领后无论结果如何都不允许接管：只有这两种状态表示"还没人认领"。 */
export function allowsTakeover(status: ExtensionRouteStatus): boolean {
  return status === 'skipped' || status === 'rejected'
}
