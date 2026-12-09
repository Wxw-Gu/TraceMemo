import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd()
  }
}))

import type { Wcdb4Client } from '../../src/main/wcdb4-client'
import { VoiceService } from '../../src/main/voice-service'
import { SilkAudioEncoder } from '../../src/main/voice-pipeline/audio-decoder'
import { VoicePipeline } from '../../src/main/voice-pipeline/voice-pipeline'
import { PcmAudioProcessor } from '../../src/main/voice-pipeline/audio-processor'
import { SqliteTranscriptRepository } from '../../src/main/voice-pipeline/transcript-repository'
import { voiceMessageIdentity } from '../../src/main/voice-pipeline/voice-message-identity'
import { VoiceRecognitionUseCase } from '../../src/main/voice-pipeline/voice-recognition-use-case'

function makeTonePcm(sampleCount: number, freqHz = 440, sampleRate = 16000): Buffer {
  const pcm = Buffer.alloc(sampleCount * 2)
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 12000)
    pcm.writeInt16LE(sample, i * 2)
  }
  return pcm
}

async function makeRealSilkHex(durationMs = 200, freqHz = 440): Promise<string> {
  const encoder = new SilkAudioEncoder()
  const samples = Math.round((16000 * durationMs) / 1000)
  const encoded = await encoder.encode(makeTonePcm(samples, freqHz, 16000), 16000)
  return encoded.data.toString('hex')
}

describe('VoiceService caching, WAV buffer batch API, and fallback concurrency', () => {
  it('stores zero cache entries when cacheEnabled is false', async () => {
    const silkA = await makeRealSilkHex(200, 440)
    const silkB = await makeRealSilkHex(200, 660)
    const client = {
      getVoiceDataBatch: vi.fn(async (requests: Array<{ localId: number }>) =>
        requests.map((req) => ({
          success: true,
          hex: req.localId === 1 ? silkA : silkB
        }))
      ),
      getVoiceData: vi.fn()
    } as unknown as Wcdb4Client

    const service = new VoiceService(client, 'D:\\fake\\account', { cacheEnabled: false })
    const batch = await service.resolveVoiceWavBuffers(
      [
        { sessionId: 'sess', localId: 1, createTime: 1000 },
        { sessionId: 'sess', localId: 2, createTime: 1001 }
      ],
      { includeDecodedForIndices: new Set([0]) }
    )

    expect(batch).toHaveLength(2)
    expect(batch[0].success).toBe(true)
    expect(Buffer.isBuffer(batch[0].wav)).toBe(true)
    expect(batch[0].wav?.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(batch[0].decoded?.sampleRate).toBe(16000)
    expect(batch[1].success).toBe(true)
    expect(batch[1].wav?.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(batch[1].decoded).toBeUndefined()
    expect(service.getCacheStats()).toEqual({
      cacheEnabled: false,
      voiceEntries: 0,
      voiceBytes: 0,
      maxVoiceBytes: 32 * 1024 * 1024,
      pcmEntries: 0,
      pcmBytes: 0,
      maxPcmBytes: 32 * 1024 * 1024
    })
  })

  it('evicts least-recently-used WAV and PCM entries when exceeding byte caps', async () => {
    const silk1 = await makeRealSilkHex(200, 440)
    const silk2 = await makeRealSilkHex(200, 550)
    const silk3 = await makeRealSilkHex(200, 660)
    const client = {
      getVoiceData: vi.fn(
        async (_sessionId: string, _createTime: number, _c: string[], localId: number) => ({
          success: true,
          hex: localId === 1 ? silk1 : localId === 2 ? silk2 : silk3
        })
      )
    } as unknown as Wcdb4Client

    // 200ms 16kHz mono PCM = ~6400 bytes; WAV base64 length ~8592 bytes.
    // Cap at 20KB WAV / 15KB PCM so at most 2 entries fit at once.
    const service = new VoiceService(client, 'D:\\fake\\account', {
      cacheEnabled: true,
      maxVoiceCacheBytes: 20_000,
      maxPcmCacheBytes: 15_000
    })

    const r1 = await service.resolveVoice('sess', 1, 1001)
    const r2 = await service.resolveVoice('sess', 2, 1002)
    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    expect(service.getCacheStats().voiceEntries).toBe(2)

    // Touch entry 1 so entry 2 becomes least-recently-used.
    await service.resolveVoice('sess', 1, 1001)
    expect(client.getVoiceData).toHaveBeenCalledTimes(2)

    // Inserting entry 3 should evict entry 2, keeping 1 and 3.
    const r3 = await service.resolveVoice('sess', 3, 1003)
    expect(r3.success).toBe(true)
    expect(service.getCacheStats().voiceEntries).toBe(2)
    expect(service.getCacheStats().voiceBytes).toBeLessThanOrEqual(20_000)
    expect(service.getCacheStats().pcmBytes).toBeLessThanOrEqual(15_000)

    // Entry 1 should still be a cache hit; entry 2 should miss and refetch.
    await service.resolveVoice('sess', 1, 1001)
    expect(client.getVoiceData).toHaveBeenCalledTimes(3)
    await service.resolveVoice('sess', 2, 1002)
    expect(client.getVoiceData).toHaveBeenCalledTimes(4)
  })

  it('bounds single-item fallback concurrency to at most 2 when batch lookup fails', async () => {
    let activeCalls = 0
    let maxActiveCalls = 0
    const silkHex = await makeRealSilkHex(120, 440)
    const client = {
      getVoiceDataBatch: vi.fn(async () => {
        throw new Error('batch query failed')
      }),
      getVoiceData: vi.fn(async () => {
        activeCalls += 1
        maxActiveCalls = Math.max(maxActiveCalls, activeCalls)
        await new Promise((resolve) => setTimeout(resolve, 15))
        activeCalls -= 1
        return { success: true, hex: silkHex }
      })
    } as unknown as Wcdb4Client

    const service = new VoiceService(client, 'D:\\fake\\account', { cacheEnabled: false })
    const refs = Array.from({ length: 8 }, (_, index) => ({
      sessionId: 'sess',
      localId: index + 1,
      createTime: 2000 + index
    }))
    const results = await service.resolveVoiceWavBuffers(refs)

    expect(results.every((item) => item.success && item.wav?.subarray(0, 4).toString('ascii') === 'RIFF')).toBe(true)
    expect(maxActiveCalls).toBeLessThanOrEqual(2)
    expect(maxActiveCalls).toBeGreaterThanOrEqual(1)
  })

  it('reuses predecodedAudio in VoicePipeline without calling sourceResolver or decoderRegistry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tm-voice-pipeline-'))
    const repo = new SqliteTranscriptRepository(join(dir, 'transcripts.db'))
    try {
      const sourceResolver = { resolve: vi.fn() }
      const decoderRegistry = { decode: vi.fn() }
      const recognizer = {
        metadata: {
          recognizerId: 'sensevoice',
          modelVersion: '2024-07-17',
          modelFingerprint: 'fp-1'
        },
        recognize: vi.fn(async () => ({ text: '预解码复用文本', language: 'zh' })),
        dispose: vi.fn(async () => {})
      }
      const pipeline = new VoicePipeline(
        sourceResolver,
        decoderRegistry as never,
        new PcmAudioProcessor(),
        recognizer,
        repo
      )

      const result = await pipeline.run(
        'acc-1',
        { sessionId: 'sess-1', localId: 9, createTime: 3000 },
        undefined,
        {
          predecodedAudio: {
            pcm: makeTonePcm(3200, 440, 16000),
            sampleRate: 16000,
            channels: 1,
            sourceHash: 'hash-predecoded-9'
          }
        }
      )

      expect(result.transcript).toBe('预解码复用文本')
      expect(result.cached).toBe(false)
      expect(sourceResolver.resolve).not.toHaveBeenCalled()
      expect(decoderRegistry.decode).not.toHaveBeenCalled()
      expect(recognizer.recognize).toHaveBeenCalledOnce()
    } finally {
      repo.close()
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Best-effort temp cleanup on Windows
      }
    }
  })

  it('distinguishes compatible vs latest transcripts, isolates accounts, and never treats failed as transcribed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tm-voice-reusable-'))
    const dbPath = join(dir, 'transcripts.db')
    const useCase = new VoiceRecognitionUseCase({
      modelRoot: join(dir, 'missing-model'),
      databasePath: dbPath,
      workerPath: join(dir, 'missing-worker.js')
    })
    const repo = new SqliteTranscriptRepository(dbPath)
    try {
      const fakeVoiceService = {} as VoiceService
      useCase.connect(fakeVoiceService, 'D:\\fake\\accountA')
      const accountA = useCase.accountIdentity

      const refCompatible = { sessionId: 's1', localId: 1, createTime: 100 }
      const refOtherVersion = { sessionId: 's1', localId: 2, createTime: 101 }
      const refFailed = { sessionId: 's1', localId: 3, createTime: 102 }

      // 1. Compatible transcript (matches current processor + recognizer metadata)
      repo.save({
        accountId: accountA,
        messageIdentity: voiceMessageIdentity(refCompatible),
        audioHash: 'h1',
        processorVersion: 'pcm16-mono-16k-v1',
        recognizerId: 'sensevoice',
        modelVersion: useCase.modelManager.version,
        modelFingerprint: useCase.modelManager.fingerprint,
        transcript: '兼容版本文本',
        durationMs: 1200,
        createdAt: 1000,
        updatedAt: 1000
      })

      // 2. Older model version transcript for same account & message
      repo.save({
        accountId: accountA,
        messageIdentity: voiceMessageIdentity(refOtherVersion),
        audioHash: 'h2',
        processorVersion: 'pcm16-mono-16k-v1',
        recognizerId: 'sensevoice',
        modelVersion: '2023-01-01',
        modelFingerprint: 'older-model-fp',
        transcript: '旧模型版本文本',
        durationMs: 1200,
        createdAt: 1000,
        updatedAt: 1000
      })

      // 3. Failed transcription status
      repo.markFailure(accountA, voiceMessageIdentity(refFailed), '模型推理失败')

      // Zero model status checks needed: works even when model directory does not exist!
      const statusSpy = vi.spyOn(useCase.modelManager, 'getStatus')
      expect(useCase.getReusableTranscript(refCompatible)).toMatchObject({
        state: 'transcribed',
        transcript: '兼容版本文本',
        match: 'compatible'
      })
      expect(useCase.getReusableTranscript(refOtherVersion)).toMatchObject({
        state: 'transcribed',
        transcript: '旧模型版本文本',
        match: 'latest'
      })
      expect(useCase.getReusableTranscript(refFailed)).toMatchObject({
        state: 'failed',
        error: '模型推理失败'
      })
      expect(statusSpy).not.toHaveBeenCalled()

      // Account isolation: connecting account B must NOT read account A transcripts
      useCase.connect(fakeVoiceService, 'D:\\fake\\accountB')
      expect(useCase.getReusableTranscript(refCompatible)).toEqual({ state: 'pending' })
      expect(useCase.getReusableTranscript(refOtherVersion)).toEqual({ state: 'pending' })
    } finally {
      repo.close()
      await useCase.dispose()
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
        // Best-effort temp cleanup on Windows
      }
    }
  })
})
