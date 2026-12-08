import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'wxe-voice-runtime-'))

vi.mock('electron', () => ({ app: { getAppPath: () => join(root, 'development-app') } }))
vi.mock('../../src/main/runtime-mode', () => ({ isPackagedRuntime: () => false }))
vi.mock('../../src/main/wcdb4-client', () => ({ Wcdb4Client: class {} }))

import {
  findSilkWasmRuntimeLocation,
  getSilkWasmRuntimeLocations
} from '../../src/main/voice-service'
import {
  OpusAudioDecoder,
  detectVoiceCodec,
  splitWxOpusFrames
} from '../../src/main/voice-pipeline/audio-decoder'

function writeWasm(packagePath: string): void {
  mkdirSync(join(packagePath, 'lib'), { recursive: true })
  writeFileSync(join(packagePath, 'lib', 'silk.wasm'), Buffer.from([0, 97, 115, 109]))
}

describe('silk-wasm runtime discovery', () => {
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('prefers the unpacked package and still recognizes the legacy asar layout', () => {
    const resourcesPath = join(root, 'Resources')
    const appPath = join(resourcesPath, 'app.asar')
    const asarPackage = join(appPath, 'node_modules', 'silk-wasm')
    writeWasm(asarPackage)

    const locations = getSilkWasmRuntimeLocations({ packaged: true, resourcesPath, appPath })
    expect(findSilkWasmRuntimeLocation(locations)).toMatchObject({ source: 'asar' })

    writeWasm(join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'silk-wasm'))
    expect(findSilkWasmRuntimeLocation(locations)).toMatchObject({ source: 'unpacked' })
  })

  it('uses the regular node_modules package in development', () => {
    const appPath = join(root, 'development-app')
    const locations = getSilkWasmRuntimeLocations({ packaged: false, appPath })

    expect(locations).toEqual([
      expect.objectContaining({
        source: 'development',
        packagePath: join(appPath, 'node_modules', 'silk-wasm')
      })
    ])
  })
})

function buildWxOpusPayload(frames: Buffer[]): Buffer {
  const header = Buffer.concat([Buffer.from('#!OPUS_RAW_V1', 'latin1'), Buffer.from([0x02, 0x01, 0x00])])
  const parts: Buffer[] = [header]
  for (const frame of frames) {
    const length = Buffer.alloc(2)
    length.writeUInt16LE(frame.length, 0)
    parts.push(length, frame)
  }
  return Buffer.concat(parts)
}

describe('voice codec detection and Opus decoding', () => {
  it('detects opus and silk headers with or without leading 0x02 byte', () => {
    expect(detectVoiceCodec(Buffer.from('#!OPUS_RAW_V1\x02\x01\x00', 'latin1'))).toBe('opus')
    expect(detectVoiceCodec(Buffer.from('\x02#!SILK_V3\x10\x00', 'latin1'))).toBe('silk')
    expect(detectVoiceCodec(Buffer.from('#!SILK_V3\x10\x00', 'latin1'))).toBe('silk')
    expect(detectVoiceCodec(Buffer.from([0x00, 0x01]))).toBe('silk')
  })

  it('splits length-prefixed Opus frames with 3-byte DTX packets and stops on invalid tails', () => {
    const dtxFrame = Buffer.from([0xb8, 0xff, 0xfe])
    const largerFrame = Buffer.from([0xb8, 0x01, 0x02, 0x03, 0x04, 0x05])
    const expectedFrames = [
      ...Array.from({ length: 6 }, () => dtxFrame),
      largerFrame,
      Buffer.from([0xf8, 0xff, 0xfe])
    ]
    const withTrailingByte = Buffer.concat([buildWxOpusPayload(expectedFrames), Buffer.from([0x01])])
    expect(splitWxOpusFrames(withTrailingByte)).toEqual(expectedFrames)

    const withZeroLengthTerminator = Buffer.concat([
      buildWxOpusPayload([dtxFrame]),
      Buffer.from([0x00, 0x00, 0x03, 0x00, 0xb8, 0xff, 0xfe])
    ])
    expect(splitWxOpusFrames(withZeroLengthTerminator)).toEqual([dtxFrame])

    const withTruncatedFrame = Buffer.concat([
      buildWxOpusPayload([dtxFrame]),
      Buffer.from([0x10, 0x00, 0xb8, 0xff])
    ])
    expect(splitWxOpusFrames(withTruncatedFrame)).toEqual([dtxFrame])
  })

  it('decodes #!OPUS_RAW_V1 streams containing 3-byte DTX packets to 16kHz mono PCM', async () => {
    const dtxFrame = Buffer.from([0xb8, 0xff, 0xfe])
    const celtSilentFrame = Buffer.from([0xf8, 0xff, 0xfe])
    const frames = [
      ...Array.from({ length: 6 }, () => dtxFrame),
      celtSilentFrame,
      celtSilentFrame
    ]
    const payload = buildWxOpusPayload(frames)
    const decoded = await new OpusAudioDecoder().decode({
      data: payload,
      codec: 'opus',
      sourceHash: 'fixture-opus-hash'
    })

    expect(decoded.sampleRate).toBe(16_000)
    expect(decoded.channels).toBe(1)
    expect(decoded.sourceHash).toBe('fixture-opus-hash')
    expect(decoded.pcm.length).toBe(frames.length * 320 * 2)
  })
})
