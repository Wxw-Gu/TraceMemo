import { createHash } from 'crypto'
import {
  normalizeAutoDownloadOriginalImageScope,
  type AutoDownloadOriginalImageScope,
  type AutoDownloadOriginalImageStatus,
  type DownloadOriginalImageResult,
  type DownloadVideoResult,
  type OriginalImageDownloadedEvent,
  type SetAutoDownloadOriginalImageResult,
  type VideoDownloadedEvent
} from '../../shared/image-message-xml'
import type { PersonalWechatSendCapability } from '../../shared/personal-wechat'
import type { NormalizedIncomingMessage } from './message-listener-service'
import { getPersonalWechatSendCapability } from './personal-wechat-capability-service'
import { loadSettings, saveSettings } from './settings-store'

/**
 * 自动下载原图与视频服务。
 *
 * 职责与门禁：
 * 1. 图片与视频开关均默认关闭；只有具备「已授权且就绪的微信发送能力」时才允许开启；
 * 2. 开启/触发都在主进程实测 `getPersonalWechatSendCapability()`，即使外部修改
 *    `settings.json` 或绕过前端置灰直接发 IPC，也返回与「微信发送」相同的能力报错；
 * 3. 收到新图片（messageType === 3）或新视频（messageType === 43/62）消息时，
 *    按群聊/联系人过滤范围进入有界并发队列静默拉取并写入持久化缓存，同时广播给渲染层实时更新。
 */

const IMAGE_MESSAGE_TYPE = 3
const APP_MESSAGE_TYPE = 49
const VIDEO_MESSAGE_TYPES = new Set([43, 62])
const MAX_CONCURRENCY = 2
const MAX_QUEUE_SIZE = 100
const SEEN_TTL_MS = 30 * 60 * 1000
const SEEN_MAX_ENTRIES = 2_000
const CAPABILITY_CACHE_TTL_MS = 15_000

// 微信 4.x 将 appmsg 子类型编码在 local_type 高 32 位，需取低 32 位识别 49。
function normalizeBaseMessageType(messageType: number): number {
  if (!Number.isFinite(messageType)) return 0
  return messageType > 0xffffffff ? messageType >>> 0 : Math.trunc(messageType)
}

function mightBeForwardBundleMessage(message: NormalizedIncomingMessage): boolean {
  const raw = String(message.content || '')
  if (!raw) return true
  return /<recorditem\b|<dataitem\b|<type>\s*19\s*<\/type>/i.test(raw)
}

export interface ForwardAutoDownloadOutcome {
  skipped?: boolean
  downloadedCount?: number
  failedCount?: number
  lastError?: string
  events?: OriginalImageDownloadedEvent[]
}

export interface AutoDownloadOriginalImageDependencies {
  getSendCapability: () => Promise<PersonalWechatSendCapability>
  resolveConversationId?: (sessionId: string) => string | undefined
  downloadForMessage: (message: NormalizedIncomingMessage) => Promise<{
    skipped?: boolean
    result?: DownloadOriginalImageResult
    event?: OriginalImageDownloadedEvent
  }>
  downloadForwardForMessage?: (
    message: NormalizedIncomingMessage
  ) => Promise<ForwardAutoDownloadOutcome>
  downloadVideoForMessage?: (message: NormalizedIncomingMessage) => Promise<{
    skipped?: boolean
    result?: DownloadVideoResult
    event?: VideoDownloadedEvent
  }>
  onDownloaded?: (event: OriginalImageDownloadedEvent) => void
  onVideoDownloaded?: (event: VideoDownloadedEvent) => void
  now?: () => number
}

interface QueueEntry {
  key: string
  kind: 'image' | 'video' | 'forward'
  message: NormalizedIncomingMessage
}

export class AutoDownloadOriginalImageService {
  private deps: AutoDownloadOriginalImageDependencies | null = null
  private readonly seen = new Map<string, number>()
  private readonly queue: QueueEntry[] = []
  private activeCount = 0
  private downloadedCount = 0
  private videoDownloadedCount = 0
  private failedCount = 0
  private lastError: string | undefined
  private lastDownloadedAt: number | undefined
  private cachedCapability: { value: PersonalWechatSendCapability; checkedAt: number } | null = null

  bind(deps: AutoDownloadOriginalImageDependencies): void {
    this.deps = deps
  }

  private now(): number {
    return this.deps?.now ? this.deps.now() : Date.now()
  }

  private async fetchLiveCapability(): Promise<PersonalWechatSendCapability> {
    const fn = this.deps?.getSendCapability ?? getPersonalWechatSendCapability
    const value = await fn()
    this.cachedCapability = { value, checkedAt: this.now() }
    return value
  }

  private async getCapabilityForRuntime(): Promise<PersonalWechatSendCapability> {
    const now = this.now()
    if (
      this.cachedCapability &&
      now - this.cachedCapability.checkedAt < CAPABILITY_CACHE_TTL_MS
    ) {
      return this.cachedCapability.value
    }
    return this.fetchLiveCapability()
  }

  invalidateCapabilityCache(): void {
    this.cachedCapability = null
  }

  private resolveConversationIdForSession(sessionId: string): string {
    const resolved = this.deps?.resolveConversationId?.(sessionId)
    if (resolved) return resolved
    return createHash('md5').update(sessionId).digest('hex')
  }

  private getCurrentScope(): AutoDownloadOriginalImageScope {
    return normalizeAutoDownloadOriginalImageScope(loadSettings().autoDownloadOriginalImageScope)
  }

  private isSessionAllowed(sessionId: string, scope: AutoDownloadOriginalImageScope): boolean {
    if (scope.mode !== 'selected') return true
    if (scope.conversationIds.length === 0) return false
    const conversationId = this.resolveConversationIdForSession(sessionId)
    return (
      scope.conversationIds.includes(conversationId) || scope.conversationIds.includes(sessionId)
    )
  }

  private buildStatus(
    desiredEnabled: boolean,
    desiredVideoEnabled: boolean,
    capability: PersonalWechatSendCapability,
    scope: AutoDownloadOriginalImageScope = this.getCurrentScope()
  ): AutoDownloadOriginalImageStatus {
    const canEnable = capability.ready === true
    return {
      desiredEnabled,
      effectiveEnabled: desiredEnabled && canEnable,
      desiredVideoEnabled,
      effectiveVideoEnabled: desiredVideoEnabled && canEnable,
      canEnable,
      scope,
      capabilityStatus: capability.status,
      capabilityMessage: capability.message,
      ...(capability.error ? { capabilityError: capability.error } : {}),
      downloadedCount: this.downloadedCount,
      videoDownloadedCount: this.videoDownloadedCount,
      failedCount: this.failedCount,
      inFlightCount: this.activeCount + this.queue.length,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.lastDownloadedAt ? { lastDownloadedAt: this.lastDownloadedAt } : {})
    }
  }

  /** 读取当前状态（实时检测发送能力，不信任旧缓存）。 */
  async getStatus(): Promise<AutoDownloadOriginalImageStatus> {
    const settings = loadSettings()
    const desired = settings.autoDownloadOriginalImage === true
    const desiredVideo = settings.autoDownloadVideo === true
    const capability = await this.fetchLiveCapability()
    return this.buildStatus(desired, desiredVideo, capability)
  }

  /**
   * 切换自动下载原图开关。
   * - 关闭永远允许；
   * - 开启必须在主进程实测微信发送能力就绪，否则拒绝落盘并返回与「微信发送」一致的错误。
   */
  async setEnabled(enabled: boolean): Promise<SetAutoDownloadOriginalImageResult> {
    const current = loadSettings()
    const desiredVideo = current.autoDownloadVideo === true
    if (!enabled) {
      saveSettings({ ...current, autoDownloadOriginalImage: false })
      const capability = await this.fetchLiveCapability()
      return {
        success: true,
        status: this.buildStatus(false, desiredVideo, capability)
      }
    }

    const capability = await this.fetchLiveCapability()
    if (!capability.ready) {
      if (current.autoDownloadOriginalImage) {
        saveSettings({ ...current, autoDownloadOriginalImage: false })
      }
      const errorMessage =
        capability.error ||
        capability.message ||
        '未检测到已授权的微信发送能力，无法开启自动下载原图'
      this.lastError = errorMessage
      return {
        success: false,
        status: this.buildStatus(false, desiredVideo, capability),
        errorCode: 'SEND_CAPABILITY_REQUIRED',
        error: errorMessage
      }
    }

    saveSettings({ ...current, autoDownloadOriginalImage: true })
    this.lastError = undefined
    return {
      success: true,
      status: this.buildStatus(true, desiredVideo, capability)
    }
  }

  /**
   * 切换自动下载视频开关（与自动下载原图同等级发送能力门禁）。
   */
  async setVideoEnabled(enabled: boolean): Promise<SetAutoDownloadOriginalImageResult> {
    const current = loadSettings()
    const desiredImage = current.autoDownloadOriginalImage === true
    if (!enabled) {
      saveSettings({ ...current, autoDownloadVideo: false })
      const capability = await this.fetchLiveCapability()
      return {
        success: true,
        status: this.buildStatus(desiredImage, false, capability)
      }
    }

    const capability = await this.fetchLiveCapability()
    if (!capability.ready) {
      if (current.autoDownloadVideo) {
        saveSettings({ ...current, autoDownloadVideo: false })
      }
      const errorMessage =
        capability.error ||
        capability.message ||
        '未检测到已授权的微信发送能力，无法开启自动下载视频'
      this.lastError = errorMessage
      return {
        success: false,
        status: this.buildStatus(desiredImage, false, capability),
        errorCode: 'SEND_CAPABILITY_REQUIRED',
        error: errorMessage
      }
    }

    saveSettings({ ...current, autoDownloadVideo: true })
    this.lastError = undefined
    return {
      success: true,
      status: this.buildStatus(desiredImage, true, capability)
    }
  }

  /** 保存群聊/联系人过滤范围（不改变主开关状态）。 */
  async setScope(
    rawScope: AutoDownloadOriginalImageScope
  ): Promise<SetAutoDownloadOriginalImageResult> {
    const current = loadSettings()
    const normalized = normalizeAutoDownloadOriginalImageScope(rawScope)
    saveSettings({ ...current, autoDownloadOriginalImageScope: normalized })
    const capability = await this.fetchLiveCapability()
    return {
      success: true,
      status: this.buildStatus(
        current.autoDownloadOriginalImage === true,
        current.autoDownloadVideo === true,
        capability,
        normalized
      )
    }
  }

  /** 收到实时消息时由 MessageListener 消费者投递。 */
  handleIncomingMessage(message: NormalizedIncomingMessage): void {
    if (!this.deps) return
    const settings = loadSettings()

    let kind: 'image' | 'video' | 'forward' | null = null
    const baseType = normalizeBaseMessageType(message.messageType)
    if (baseType === IMAGE_MESSAGE_TYPE) {
      if (settings.autoDownloadOriginalImage === true) kind = 'image'
    } else if (baseType === APP_MESSAGE_TYPE) {
      if (
        settings.autoDownloadOriginalImage === true &&
        this.deps.downloadForwardForMessage &&
        mightBeForwardBundleMessage(message)
      ) {
        kind = 'forward'
      }
    } else if (VIDEO_MESSAGE_TYPES.has(baseType)) {
      if (settings.autoDownloadVideo === true && this.deps.downloadVideoForMessage) {
        kind = 'video'
      }
    }
    if (!kind) return

    const localIdNum = Math.trunc(Number(message.localId) || 0)
    if (!message.sessionId || localIdNum <= 0) return

    const scope = normalizeAutoDownloadOriginalImageScope(settings.autoDownloadOriginalImageScope)
    if (!this.isSessionAllowed(message.sessionId, scope)) return

    const now = this.now()
    this.evictSeen(now)
    const key = `${kind}:${message.sessionId}:${message.createTime}:${localIdNum}`
    if (this.seen.has(key)) return
    this.seen.set(key, now)
    this.trimSeen()

    if (this.queue.length >= MAX_QUEUE_SIZE) {
      // 队列满时丢弃最老待下载项，优先保证最新收到的媒体被下载
      this.queue.shift()
    }
    this.queue.push({ key, kind, message })
    this.pump()
  }

  private pump(): void {
    if (!this.deps) return
    while (this.activeCount < MAX_CONCURRENCY && this.queue.length > 0) {
      const entry = this.queue.shift()!
      this.activeCount += 1
      void this.processEntry(entry).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1)
        this.pump()
      })
    }
  }

  private async processEntry(entry: QueueEntry): Promise<void> {
    if (!this.deps) return
    const settings = loadSettings()
    if ((entry.kind === 'image' || entry.kind === 'forward') && settings.autoDownloadOriginalImage !== true) {
      return
    }
    if (entry.kind === 'video' && settings.autoDownloadVideo !== true) return

    const scope = normalizeAutoDownloadOriginalImageScope(settings.autoDownloadOriginalImageScope)
    if (!this.isSessionAllowed(entry.message.sessionId, scope)) return

    // 运行期二次鉴权：即使 settings.json 被手改开启，缺少已授权发送能力也会被拦下
    const capability = await this.getCapabilityForRuntime()
    if (!capability.ready) {
      this.failedCount += 1
      this.lastError =
        capability.error ||
        capability.message ||
        (entry.kind === 'video'
          ? '未检测到已授权的微信发送能力，无法自动下载视频'
          : '未检测到已授权的微信发送能力，无法自动下载原图')
      console.warn(
        `[AutoDownloadOriginalImage] blocked kind=${entry.kind} capabilityStatus=${capability.status}`
      )
      return
    }

    try {
      if (entry.kind === 'video') {
        const videoFn = this.deps.downloadVideoForMessage
        if (!videoFn) return
        const outcome = await videoFn(entry.message)
        if (outcome.skipped) return
        if (outcome.result?.success) {
          this.videoDownloadedCount += 1
          this.lastDownloadedAt = this.now()
          this.lastError = undefined
          if (outcome.event) {
            this.deps.onVideoDownloaded?.(outcome.event)
          }
          console.log(
            `[AutoDownloadVideo] downloaded bytes=${outcome.result.fileSize ?? 0} ` +
              `raw=${outcome.result.isRaw === true}`
          )
        } else {
          this.failedCount += 1
          this.lastError = outcome.result?.error || '自动下载视频失败'
          console.warn(
            `[AutoDownloadVideo] failed code=${outcome.result?.errorCode ?? 'UNKNOWN'}`
          )
        }
        return
      }

      if (entry.kind === 'forward') {
        const forwardFn = this.deps.downloadForwardForMessage
        if (!forwardFn) return
        const outcome = await forwardFn(entry.message)
        if (outcome.skipped) return
        const downloaded = Math.max(0, Math.trunc(outcome.downloadedCount || 0))
        const failed = Math.max(0, Math.trunc(outcome.failedCount || 0))
        if (downloaded > 0) {
          this.downloadedCount += downloaded
          this.lastDownloadedAt = this.now()
          if (failed === 0) this.lastError = undefined
        }
        if (outcome.events?.length) {
          for (const event of outcome.events) {
            this.deps.onDownloaded?.(event)
          }
        }
        if (failed > 0) {
          this.failedCount += failed
          this.lastError = outcome.lastError || '自动下载合并转发图片失败'
          console.warn(
            `[AutoDownloadOriginalImage] forward partial/failed downloaded=${downloaded} failed=${failed}`
          )
        } else if (downloaded > 0) {
          console.log(`[AutoDownloadOriginalImage] forward downloaded=${downloaded}`)
        }
        return
      }

      const outcome = await this.deps.downloadForMessage(entry.message)
      if (outcome.skipped) return
      if (outcome.result?.success) {
        this.downloadedCount += 1
        this.lastDownloadedAt = this.now()
        this.lastError = undefined
        if (outcome.event) {
          this.deps.onDownloaded?.(outcome.event)
        }
        console.log(
          `[AutoDownloadOriginalImage] downloaded bytes=${outcome.result.fileSize ?? 0} ` +
            `verify=${outcome.result.verification ?? 'unknown'}`
        )
      } else {
        this.failedCount += 1
        this.lastError = outcome.result?.error || '自动下载原图失败'
        console.warn(
          `[AutoDownloadOriginalImage] failed code=${outcome.result?.errorCode ?? 'UNKNOWN'}`
        )
      }
    } catch (error) {
      this.failedCount += 1
      this.lastError = error instanceof Error ? error.message : String(error)
      console.warn(
        `[AutoDownloadOriginalImage] exception kind=${entry.kind}: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }

  private evictSeen(now: number): void {
    for (const [key, ts] of this.seen) {
      if (now - ts <= SEEN_TTL_MS) break
      this.seen.delete(key)
    }
  }

  private trimSeen(): void {
    if (this.seen.size <= SEEN_MAX_ENTRIES) return
    const overflow = this.seen.size - SEEN_MAX_ENTRIES
    let removed = 0
    for (const key of this.seen.keys()) {
      this.seen.delete(key)
      removed += 1
      if (removed >= overflow) break
    }
  }
}

export const autoDownloadOriginalImageService = new AutoDownloadOriginalImageService()
