import { createHash } from 'crypto'
import { Wcdb4Client } from './wcdb4-client'
import {
  createDefaultAudioDecoderRegistry,
  detectVoiceCodec,
  type DecodedVoiceAudio,
  type EncodedVoiceSource,
  type VoiceAudioCodec
} from './voice-pipeline/audio-decoder'
import { voiceAccountIdentity, voiceMessageIdentity } from './voice-pipeline/voice-message-identity'

export {
  findSilkWasmRuntimeLocation,
  getSilkWasmRuntimeLocations,
  type SilkWasmRuntimeLocation
} from './voice-pipeline/audio-decoder'

export const DEFAULT_VOICE_CACHE_MAX_BYTES = 32 * 1024 * 1024
export const DEFAULT_PCM_CACHE_MAX_BYTES = 32 * 1024 * 1024
const MAX_FALLBACK_CONCURRENCY = 2

export interface VoiceServiceOptions {
  /** 是否启用内存缓存（批量导出应关闭，交互播放默认开启） */
  cacheEnabled?: boolean
  /** WAV Base64 缓存字节上限（默认 32 MB） */
  maxVoiceCacheBytes?: number
  /** PCM Buffer 缓存字节上限（默认 32 MB） */
  maxPcmCacheBytes?: number
}

export interface VoiceCacheStats {
  cacheEnabled: boolean
  voiceEntries: number
  voiceBytes: number
  maxVoiceBytes: number
  pcmEntries: number
  pcmBytes: number
  maxPcmBytes: number
}

export interface ResolvedPcmAudio {
  pcm: Buffer
  sampleRate: number
  channels: number
  codec: VoiceAudioCodec
  sourceHash: string
}

export type ResolvePcmResult =
  | { success: true; audio: ResolvedPcmAudio }
  | { success: false; error: string }

export type ResolveSourceResult =
  | { success: true; source: EncodedVoiceSource }
  | { success: false; error: string }

export interface VoiceWavBufferResult {
  success: boolean
  wav?: Buffer
  decoded?: DecodedVoiceAudio
  error?: string
}

export interface VoiceReference {
  sessionId: string
  localId: number
  createTime: number
  svrId?: string | number
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (!items.length) return []
  const results = new Array<R>(items.length)
  const limit = Math.max(1, Math.min(concurrency, items.length))
  let nextIndex = 0
  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const current = nextIndex
      if (current >= items.length) break
      nextIndex += 1
      results[current] = await worker(items[current], current)
    }
  })
  await Promise.all(runners)
  return results
}

export class VoiceService {
  private wcdb4Client: Wcdb4Client
  private readonly accountIdentity: string
  private readonly cacheEnabled: boolean
  private readonly maxVoiceCacheBytes: number
  private readonly maxPcmCacheBytes: number
  private voiceCache = new Map<string, { data: string; bytes: number }>()
  private voiceCacheBytes = 0
  private pcmCache = new Map<string, { audio: ResolvedPcmAudio; bytes: number }>()
  private pcmCacheBytes = 0
  private readonly decoderRegistry = createDefaultAudioDecoderRegistry()

  constructor(
    wcdb4Client: Wcdb4Client,
    accountRoot?: string,
    options: VoiceServiceOptions = {}
  ) {
    this.wcdb4Client = wcdb4Client
    const clientWithRoot = wcdb4Client as unknown as { getAccountRoot?: () => string }
    const resolvedRoot = accountRoot || clientWithRoot.getAccountRoot?.() || 'unbound-account'
    this.accountIdentity = voiceAccountIdentity(resolvedRoot)
    this.cacheEnabled = options.cacheEnabled !== false
    this.maxVoiceCacheBytes = Math.max(
      0,
      options.maxVoiceCacheBytes ?? DEFAULT_VOICE_CACHE_MAX_BYTES
    )
    this.maxPcmCacheBytes = Math.max(0, options.maxPcmCacheBytes ?? DEFAULT_PCM_CACHE_MAX_BYTES)
  }

  getCacheStats(): VoiceCacheStats {
    return {
      cacheEnabled: this.cacheEnabled,
      voiceEntries: this.voiceCache.size,
      voiceBytes: this.voiceCacheBytes,
      maxVoiceBytes: this.maxVoiceCacheBytes,
      pcmEntries: this.pcmCache.size,
      pcmBytes: this.pcmCacheBytes,
      maxPcmBytes: this.maxPcmCacheBytes
    }
  }

  clearCaches(): void {
    this.voiceCache.clear()
    this.voiceCacheBytes = 0
    this.pcmCache.clear()
    this.pcmCacheBytes = 0
  }

  async resolveVoice(
    sessionId: string,
    localId: number,
    createTime: number,
    svrId?: string | number
  ): Promise<{ success: boolean; data?: string; error?: string }> {
    const reference = { sessionId, localId, createTime, svrId }
    const cacheKey = this.buildCacheKey(reference)

    const cached = this.getVoiceCache(cacheKey)
    if (cached) {
      console.log('[VoiceService] cache hit for', cacheKey)
      return { success: true, data: cached }
    }

    const pcmResult = await this.resolvePcm(sessionId, localId, createTime, svrId)
    if (!pcmResult.success) return pcmResult
    const pcmData = pcmResult.audio.pcm

    const wavData = this.createWavBuffer(
      pcmData,
      pcmResult.audio.sampleRate,
      pcmResult.audio.channels
    )
    const base64Data = wavData.toString('base64')
    // duration 由 PCM 字节数反算（wavData 去掉 44 字节头即 PCM），
    // 用来和用户实际听到的长度对齐、排查「时长显示不对」这类问题。
    // 注意它**不是权威值**：权威时长在消息 XML 的 <voicemsg voicelength>（毫秒），
    // 显示层以那个为准；这里只是解码结果的自证。
    const durationSeconds =
      pcmData.length / (pcmResult.audio.sampleRate * pcmResult.audio.channels * 2)
    console.log(
      '[VoiceService] wavData length:',
      wavData.length,
      'base64 length:',
      base64Data.length,
      'duration:',
      `${durationSeconds.toFixed(2)}s`
    )

    this.setVoiceCache(cacheKey, base64Data)

    return { success: true, data: base64Data }
  }

  async resolveVoiceWavBuffer(
    sessionId: string,
    localId: number,
    createTime: number,
    svrId?: string | number,
    options?: { includeDecoded?: boolean }
  ): Promise<VoiceWavBufferResult> {
    const pcmResult = await this.resolvePcm(sessionId, localId, createTime, svrId)
    if (!pcmResult.success) return { success: false, error: pcmResult.error }
    const wav = this.createWavBuffer(
      pcmResult.audio.pcm,
      pcmResult.audio.sampleRate,
      pcmResult.audio.channels
    )
    return {
      success: true,
      wav,
      ...(options?.includeDecoded
        ? {
            decoded: {
              pcm: pcmResult.audio.pcm,
              sampleRate: pcmResult.audio.sampleRate,
              channels: pcmResult.audio.channels,
              sourceHash: pcmResult.audio.sourceHash
            }
          }
        : {})
    }
  }

  async resolveVoiceWavBuffers(
    references: VoiceReference[],
    options?: { includeDecodedForIndices?: ReadonlySet<number> }
  ): Promise<VoiceWavBufferResult[]> {
    if (!references.length) return []
    const results: Array<VoiceWavBufferResult | undefined> = new Array(references.length)
    const missing: Array<{ index: number; reference: VoiceReference }> = []
    const includeDecoded = options?.includeDecodedForIndices

    references.forEach((reference, index) => {
      const wantDecoded = Boolean(includeDecoded?.has(index))
      const cacheKey = this.buildCacheKey(reference)
      const cachedPcm = this.getPcmCache(cacheKey)
      if (cachedPcm) {
        results[index] = {
          success: true,
          wav: this.createWavBuffer(cachedPcm.pcm, cachedPcm.sampleRate, cachedPcm.channels),
          ...(wantDecoded
            ? {
                decoded: {
                  pcm: cachedPcm.pcm,
                  sampleRate: cachedPcm.sampleRate,
                  channels: cachedPcm.channels,
                  sourceHash: cachedPcm.sourceHash
                }
              }
            : {})
        }
        return
      }
      if (!wantDecoded) {
        const cachedVoice = this.getVoiceCache(cacheKey)
        if (cachedVoice) {
          results[index] = { success: true, wav: Buffer.from(cachedVoice, 'base64') }
          return
        }
      }
      missing.push({ index, reference })
    })

    if (!missing.length) return results as VoiceWavBufferResult[]

    let sources: Array<{ success: boolean; hex?: string; error?: string }> = []
    try {
      sources = await this.wcdb4Client.getVoiceDataBatch(
        missing.map(({ reference }) => ({
          sessionId: reference.sessionId,
          createTime: reference.createTime,
          localId: reference.localId,
          svrId: reference.svrId,
          candidates: this.buildCandidates(reference.sessionId)
        }))
      )
    } catch (error) {
      console.warn('[VoiceService] batch voice lookup threw, falling back to bounded single reads:', error)
      sources = []
    }

    const failed: Array<{ index: number; reference: VoiceReference }> = []
    for (const [{ index, reference }, source] of missing.map(
      (item, sourceIndex) => [item, sources[sourceIndex]] as const
    )) {
      if (!source?.success || !source.hex) {
        failed.push({ index, reference })
        continue
      }
      const rawData = this.decodeVoiceBlob(source.hex)
      if (!rawData?.length) {
        results[index] = { success: false, error: '语音数据为空' }
        continue
      }
      try {
        const codec = detectVoiceCodec(rawData)
        const sourceHash = createHash('sha256').update(rawData).digest('hex')
        const decoded = await this.decoderRegistry.decode({
          data: rawData,
          codec,
          sourceHash
        })
        const wav = this.createWavBuffer(decoded.pcm, decoded.sampleRate, decoded.channels)
        const cacheKey = this.buildCacheKey(reference)
        this.setPcmCache(cacheKey, { ...decoded, codec })
        results[index] = {
          success: true,
          wav,
          ...(includeDecoded?.has(index) ? { decoded } : {})
        }
      } catch (error) {
        results[index] = {
          success: false,
          error: error instanceof Error ? error.message : '语音解码失败'
        }
      }
    }

    if (failed.length) {
      const retried = await mapWithConcurrency(
        failed,
        MAX_FALLBACK_CONCURRENCY,
        ({ index, reference }) =>
          this.resolveVoiceWavBuffer(
            reference.sessionId,
            reference.localId,
            reference.createTime,
            reference.svrId,
            { includeDecoded: Boolean(includeDecoded?.has(index)) }
          )
      )
      failed.forEach(({ index }, retryIndex) => {
        results[index] = retried[retryIndex]
      })
    }

    return results as VoiceWavBufferResult[]
  }

  async resolveVoices(
    references: VoiceReference[]
  ): Promise<Array<{ success: boolean; data?: string; error?: string }>> {
    const results: Array<{ success: boolean; data?: string; error?: string } | undefined> =
      new Array(references.length)
    const missing: Array<{ index: number; reference: VoiceReference }> = []
    references.forEach((reference, index) => {
      const cached = this.getVoiceCache(this.buildCacheKey(reference))
      if (cached) results[index] = { success: true, data: cached }
      else missing.push({ index, reference })
    })
    if (!missing.length)
      return results as Array<{ success: boolean; data?: string; error?: string }>

    let sources: Array<{ success: boolean; hex?: string; error?: string }> = []
    try {
      sources = await this.wcdb4Client.getVoiceDataBatch(
        missing.map(({ reference }) => ({
          sessionId: reference.sessionId,
          createTime: reference.createTime,
          localId: reference.localId,
          svrId: reference.svrId,
          candidates: this.buildCandidates(reference.sessionId)
        }))
      )
    } catch (error) {
      console.warn('[VoiceService] batch voice lookup threw, falling back to bounded single reads:', error)
      sources = []
    }
    const failed: Array<{ index: number; reference: VoiceReference }> = []
    for (const [{ index, reference }, source] of missing.map(
      (item, sourceIndex) => [item, sources[sourceIndex]] as const
    )) {
      if (!source?.success || !source.hex) {
        failed.push({ index, reference })
        continue
      }
      const silkData = this.decodeVoiceBlob(source.hex)
      if (!silkData?.length) {
        results[index] = { success: false, error: '语音数据为空' }
        continue
      }
      try {
        const codec = detectVoiceCodec(silkData)
        const decoded = await this.decoderRegistry.decode({
          data: silkData,
          codec,
          sourceHash: createHash('sha256').update(silkData).digest('hex')
        })
        const wavData = this.createWavBuffer(
          decoded.pcm,
          decoded.sampleRate,
          decoded.channels
        )
        const data = wavData.toString('base64')
        const cacheKey = this.buildCacheKey(reference)
        this.setVoiceCache(cacheKey, data)
        this.setPcmCache(cacheKey, { ...decoded, codec })
        results[index] = { success: true, data }
      } catch (error) {
        results[index] = {
          success: false,
          error: error instanceof Error ? error.message : '语音解码失败'
        }
      }
    }
    if (failed.length) {
      const retried = await mapWithConcurrency(
        failed,
        MAX_FALLBACK_CONCURRENCY,
        ({ reference }) =>
          this.resolveVoice(
            reference.sessionId,
            reference.localId,
            reference.createTime,
            reference.svrId
          )
      )
      failed.forEach(({ index }, retryIndex) => {
        results[index] = retried[retryIndex]
      })
    }
    return results as Array<{ success: boolean; data?: string; error?: string }>
  }

  async resolvePcm(
    sessionId: string,
    localId: number,
    createTime: number,
    svrId?: string | number
  ): Promise<ResolvePcmResult> {
    const cacheKey = this.buildCacheKey({ sessionId, localId, createTime, svrId })
    const cached = this.getPcmCache(cacheKey)
    if (cached) return { success: true, audio: cached }

    const sourceResult = await this.resolveSource(sessionId, localId, createTime, svrId)
    if (!sourceResult.success) return sourceResult

    try {
      const decoded = await this.decoderRegistry.decode(sourceResult.source)
      const audio: ResolvedPcmAudio = {
        ...decoded,
        codec: detectVoiceCodec(sourceResult.source.data)
      }
      this.setPcmCache(cacheKey, audio)
      return { success: true, audio }
    } catch (error) {
      console.error('[VoiceService] audio decode failed:', error)
      return { success: false, error: error instanceof Error ? error.message : '语音解码失败' }
    }
  }

  async resolveSource(
    sessionId: string,
    localId: number,
    createTime: number,
    svrId?: string | number
  ): Promise<ResolveSourceResult> {
    const candidates = this.buildCandidates(sessionId)
    const voiceResult = await this.wcdb4Client.getVoiceData(
      sessionId,
      createTime,
      candidates,
      localId,
      svrId || 0
    )
    if (!voiceResult.success || !voiceResult.hex) {
      return { success: false, error: voiceResult.error || '获取语音数据失败' }
    }

    const silkData = this.decodeVoiceBlob(voiceResult.hex)
    if (!silkData?.length) return { success: false, error: '语音数据为空' }

    return {
      success: true,
      source: {
        data: silkData,
        codec: detectVoiceCodec(silkData),
        sourceHash: createHash('sha256').update(silkData).digest('hex')
      }
    }
  }

  private getVoiceCache(cacheKey: string): string | undefined {
    if (!this.cacheEnabled) return undefined
    const entry = this.voiceCache.get(cacheKey)
    if (!entry) return undefined
    this.voiceCache.delete(cacheKey)
    this.voiceCache.set(cacheKey, entry)
    const pcmEntry = this.pcmCache.get(cacheKey)
    if (pcmEntry) {
      this.pcmCache.delete(cacheKey)
      this.pcmCache.set(cacheKey, pcmEntry)
    }
    return entry.data
  }

  private setVoiceCache(cacheKey: string, data: string): void {
    if (!this.cacheEnabled || this.maxVoiceCacheBytes <= 0) return
    const bytes = Buffer.byteLength(data, 'utf8')
    if (bytes > this.maxVoiceCacheBytes) return
    const existing = this.voiceCache.get(cacheKey)
    if (existing) {
      this.voiceCacheBytes -= existing.bytes
      this.voiceCache.delete(cacheKey)
    }
    while (this.voiceCacheBytes + bytes > this.maxVoiceCacheBytes && this.voiceCache.size > 0) {
      const oldestKey = this.voiceCache.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const oldest = this.voiceCache.get(oldestKey)
      this.voiceCache.delete(oldestKey)
      if (oldest) this.voiceCacheBytes -= oldest.bytes
    }
    this.voiceCache.set(cacheKey, { data, bytes })
    this.voiceCacheBytes += bytes
  }

  private getPcmCache(cacheKey: string): ResolvedPcmAudio | undefined {
    if (!this.cacheEnabled) return undefined
    const entry = this.pcmCache.get(cacheKey)
    if (!entry) return undefined
    this.pcmCache.delete(cacheKey)
    this.pcmCache.set(cacheKey, entry)
    return entry.audio
  }

  private setPcmCache(cacheKey: string, audio: ResolvedPcmAudio): void {
    if (!this.cacheEnabled || this.maxPcmCacheBytes <= 0) return
    const bytes = audio.pcm.byteLength
    if (bytes > this.maxPcmCacheBytes) return
    const existing = this.pcmCache.get(cacheKey)
    if (existing) {
      this.pcmCacheBytes -= existing.bytes
      this.pcmCache.delete(cacheKey)
    }
    while (this.pcmCacheBytes + bytes > this.maxPcmCacheBytes && this.pcmCache.size > 0) {
      const oldestKey = this.pcmCache.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const oldest = this.pcmCache.get(oldestKey)
      this.pcmCache.delete(oldestKey)
      if (oldest) this.pcmCacheBytes -= oldest.bytes
    }
    this.pcmCache.set(cacheKey, { audio, bytes })
    this.pcmCacheBytes += bytes
  }

  private buildCacheKey(reference: VoiceReference): string {
    return `voice-cache-v2:${this.accountIdentity}:${voiceMessageIdentity(reference)}`
  }

  private buildCandidates(sessionId: string): string[] {
    const candidates: string[] = [sessionId]
    if (sessionId.endsWith('@chatroom')) {
      candidates.push(sessionId.replace('@chatroom', ''))
    }
    return candidates
  }

  private decodeVoiceBlob(hex: string): Buffer | null {
    try {
      const hexClean = hex.replace(/\s+/g, '')
      if (!/^[0-9a-fA-F]+$/.test(hexClean)) {
        return null
      }
      return Buffer.from(hexClean, 'hex')
    } catch {
      return null
    }
  }

  private createWavBuffer(
    pcmData: Buffer,
    sampleRate: number = 16000,
    channels: number = 1
  ): Buffer {
    const pcmLength = pcmData.length
    const header = Buffer.alloc(44)
    header.write('RIFF', 0)
    header.writeUInt32LE(36 + pcmLength, 4)
    header.write('WAVE', 8)
    header.write('fmt ', 12)
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(channels, 22)
    header.writeUInt32LE(sampleRate, 24)
    header.writeUInt32LE(sampleRate * channels * 2, 28)
    header.writeUInt16LE(channels * 2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36)
    header.writeUInt32LE(pcmLength, 40)
    return Buffer.concat([header, pcmData])
  }
}
