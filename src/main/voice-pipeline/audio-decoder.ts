import { app } from 'electron'
import { existsSync } from 'fs'
import { createRequire } from 'module'
import { join } from 'path'
import { isPackagedRuntime } from '../runtime-mode'

const nodeRequire = createRequire(import.meta.url)

export interface EncodedVoiceSource {
  data: Buffer
  codec: string
  sourceHash: string
}

export interface DecodedVoiceAudio {
  pcm: Buffer
  sampleRate: number
  channels: number
  sourceHash: string
}

export interface VoiceAudioDecoder {
  readonly codec: string
  decode(source: EncodedVoiceSource): Promise<DecodedVoiceAudio>
}

export interface EncodedSilkAudio {
  data: Buffer
  durationMs: number
}

export type SilkWasmRuntimeLocation = {
  packagePath: string
  wasmPath: string
  source: 'unpacked' | 'resources' | 'asar' | 'development'
}

export function getSilkWasmRuntimeLocations(options?: {
  packaged?: boolean
  resourcesPath?: string
  appPath?: string
}): SilkWasmRuntimeLocation[] {
  const packaged = options?.packaged ?? isPackagedRuntime()
  const resourcesPath = options?.resourcesPath ?? process.resourcesPath
  const appPath = options?.appPath ?? app.getAppPath()
  const location = (
    packagePath: string,
    source: SilkWasmRuntimeLocation['source']
  ): SilkWasmRuntimeLocation => ({
    packagePath,
    wasmPath: join(packagePath, 'lib', 'silk.wasm'),
    source
  })

  if (!packaged) {
    return [location(join(appPath, 'node_modules', 'silk-wasm'), 'development')]
  }
  return [
    location(join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'silk-wasm'), 'unpacked'),
    location(join(resourcesPath, 'node_modules', 'silk-wasm'), 'resources'),
    location(join(appPath, 'node_modules', 'silk-wasm'), 'asar')
  ]
}

export function findSilkWasmRuntimeLocation(
  locations: SilkWasmRuntimeLocation[]
): SilkWasmRuntimeLocation | null {
  return locations.find((location) => existsSync(location.wasmPath)) || null
}

export class SilkAudioDecoder implements VoiceAudioDecoder {
  readonly codec = 'silk'

  async decode(source: EncodedVoiceSource): Promise<DecodedVoiceAudio> {
    const locations = getSilkWasmRuntimeLocations()
    const runtime = findSilkWasmRuntimeLocation(locations)
    if (!runtime) throw new Error('silk.wasm 未找到')
    const silkWasm = nodeRequire(runtime.packagePath) as {
      decode?: (data: Buffer, sampleRate: number) => Promise<{ data: Uint8Array }>
    }
    if (!silkWasm.decode) throw new Error('silk-wasm 运行时无效')
    const result = await silkWasm.decode(source.data, 16000)
    const pcm = Buffer.from(result.data)
    if (!pcm.length) throw new Error('Silk 解码结果为空')
    return {
      pcm,
      sampleRate: 16000,
      channels: 1,
      sourceHash: source.sourceHash
    }
  }
}

export class SilkAudioEncoder {
  async encode(pcm: Buffer, sampleRate: number): Promise<EncodedSilkAudio> {
    const locations = getSilkWasmRuntimeLocations()
    const runtime = findSilkWasmRuntimeLocation(locations)
    if (!runtime) throw new Error('silk.wasm 未找到')
    const silkWasm = nodeRequire(runtime.packagePath) as {
      encode?: (
        data: Buffer,
        sampleRate: number
      ) => Promise<{ data: Uint8Array; duration?: number }>
    }
    if (!silkWasm.encode) throw new Error('silk-wasm 运行时无效')
    const result = await silkWasm.encode(pcm, sampleRate)
    return { data: Buffer.from(result.data), durationMs: Math.round(Number(result.duration) || 0) }
  }
}

export type VoiceAudioCodec = 'silk' | 'opus'

const SILK_MAGIC = '#!SILK_V3'
const OPUS_RAW_MAGIC = '#!OPUS_RAW_V1'

/**
 * 按魔数区分微信老格式 Silk 与新格式 Opus；未命中时回退 silk 由解码器兜底报错。
 */
export function detectVoiceCodec(data: Buffer): VoiceAudioCodec {
  if (
    data.length >= OPUS_RAW_MAGIC.length &&
    data.subarray(0, OPUS_RAW_MAGIC.length).toString('latin1') === OPUS_RAW_MAGIC
  ) {
    return 'opus'
  }
  if (data.length >= SILK_MAGIC.length) {
    const head = data.subarray(0, SILK_MAGIC.length + 1).toString('latin1')
    if (head.startsWith(SILK_MAGIC) || head === '\x02' + SILK_MAGIC) return 'silk'
  }
  return 'silk'
}

/**
 * '#!OPUS_RAW_V1' 布局：13 字节魔数 + 3 字节参数（02 01 00）+ 重复的 [u16le 包长][opus 包]。
 * 末尾不足 2 字节的残片直接丢弃。
 */
export function splitWxOpusFrames(data: Buffer): Buffer[] {
  const frames: Buffer[] = []
  let pos = OPUS_RAW_MAGIC.length + 3
  while (pos + 2 <= data.length) {
    const length = data.readUInt16LE(pos)
    if (length === 0 || pos + 2 + length > data.length) break
    frames.push(data.subarray(pos + 2, pos + 2 + length))
    pos += 2 + length
  }
  return frames
}

export class OpusAudioDecoder implements VoiceAudioDecoder {
  readonly codec = 'opus'

  async decode(source: EncodedVoiceSource): Promise<DecodedVoiceAudio> {
    const frames = splitWxOpusFrames(source.data)
    if (!frames.length) throw new Error('Opus 帧解析失败')
    // 纯 wasm 解码器，无 native 依赖；直接输出 16k 单声道，省掉下游重采样
    const opus = nodeRequire('opus-decoder') as {
      OpusDecoder: new (options: { sampleRate: number; channels: number }) => {
        ready: Promise<void>
        decodeFrames: (frames: Uint8Array[]) => {
          channelData: Float32Array[]
          samplesDecoded: number
          sampleRate: number
          errors: unknown[]
        }
        free: () => void
      }
    }
    const decoder = new opus.OpusDecoder({ sampleRate: 16000, channels: 1 })
    await decoder.ready
    try {
      const result = decoder.decodeFrames(frames.map((frame) => new Uint8Array(frame)))
      const channel = result.channelData[0]
      if (!channel || !result.samplesDecoded) throw new Error('Opus 解码结果为空')
      const pcm = Buffer.alloc(result.samplesDecoded * 2)
      for (let index = 0; index < result.samplesDecoded; index += 1) {
        const value = Math.max(-1, Math.min(1, channel[index]))
        pcm.writeInt16LE(Math.round(value * 32767), index * 2)
      }
      return { pcm, sampleRate: result.sampleRate, channels: 1, sourceHash: source.sourceHash }
    } finally {
      decoder.free()
    }
  }
}

export class AudioDecoderRegistry {
  private readonly decoders = new Map<string, VoiceAudioDecoder>()

  register(decoder: VoiceAudioDecoder): this {
    if (this.decoders.has(decoder.codec))
      throw new Error(`Decoder already registered: ${decoder.codec}`)
    this.decoders.set(decoder.codec, decoder)
    return this
  }

  decode(source: EncodedVoiceSource): Promise<DecodedVoiceAudio> {
    const decoder = this.decoders.get(source.codec)
    if (!decoder) throw new Error(`Unsupported voice codec: ${source.codec}`)
    return decoder.decode(source)
  }
}

export function createDefaultAudioDecoderRegistry(): AudioDecoderRegistry {
  return new AudioDecoderRegistry()
    .register(new SilkAudioDecoder())
    .register(new OpusAudioDecoder())
}
