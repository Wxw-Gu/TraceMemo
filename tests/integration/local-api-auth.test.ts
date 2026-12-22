import fs from 'fs-extra'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  root: `/tmp/wxe-local-api-auth-${process.pid}`,
  storageAvailable: true,
  skillVersion: '9.9.9',
  contacts: [
    {
      m_nsUsrName: 'wxid_fixture',
      m_nsNickName: '测试联系人',
      md5: 'fixture-md5',
      type: 'user' as const
    }
  ],
  chatlogMessages: [
    {
      id: 'message:1',
      type: '图片',
      content: '',
      contentData: { type: 'image', md5: 'fixture-md5', aeskey: 'do-not-return' },
      media: {
        type: 'image',
        available: true,
        url: '/api/v1/media/message%3A1'
      }
    }
  ],
  readMessages: vi.fn(),
  syncReadMessages: vi.fn(),
  testSend: vi.fn(async () => ({ success: true, status: 'sent' }))
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => fixture.root,
    getAppPath: () => fixture.root,
    getVersion: () => 'test-version',
    isPackaged: false
  },
  shell: {
    openPath: async () => '',
    openExternal: async () => undefined
  },
  safeStorage: {
    isEncryptionAvailable: () => fixture.storageAvailable,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8').replace(/^encrypted:/, '')
  }
}))

vi.mock('../../src/main/services/chat-service', () => ({
  isReady: () => true,
  listContacts: () => fixture.contacts,
  listContactsAsync: async () => fixture.contacts,
  listMessages: fixture.syncReadMessages,
  listMessagesAsync: fixture.readMessages,
  getGroupSnapshot: () => ({ members: [] }),
  listRecentChat: () => [],
  resolveMd5: () => fixture.contacts[0]
}))

vi.mock('../../src/main/group-report-service', () => ({
  exportGroupReport: vi.fn(async () => ({ success: true }))
}))

vi.mock('../../src/main/services/agent-group-report-service', () => ({
  generateAgentGroupReport: vi.fn(async () => ({ success: true }))
}))

vi.mock('../../src/main/services/agent-hub-service', () => ({
  agentHubService: {
    getStatus: () => ({
      hub: 'online',
      connector: 'online',
      dataApi: 'online',
      databaseReady: true
    }),
    testSend: fixture.testSend
  }
}))

import { apiTokenStore } from '../../src/main/api-token-store'
import {
  apiServer,
  setLocalVoiceTranscriptSnapshotProvider,
  startHttpServer,
  type HttpServerHandle
} from '../../src/main/http-server'
import type { LocalQueryApiService } from '../../src/main/services/local-query-api-service'
import { decodeMessageRef } from '../../src/shared/local-query-api'
import { HttpMediaError } from '../../src/main/http-media-service'
import {
  buildLocalApiCurlCommand,
  testLocalApiRequest
} from '../../src/main/services/local-api-test-service'

const VALID_TOKEN = 'A'.repeat(43)
const handles: HttpServerHandle[] = []

function baseUrl(handle: HttpServerHandle): string {
  return `http://${handle.host}:${handle.port}`
}

async function startFixtureServer(
  tokenProvider = (): string => VALID_TOKEN,
  mediaProvider?: (messageId: string) => Promise<{ buffer: Buffer; mimeType: string }>
): Promise<HttpServerHandle> {
  const handle = await startHttpServer('127.0.0.1', 0, { tokenProvider, mediaProvider })
  handles.push(handle)
  return handle
}

describe('Local API authentication', () => {
  beforeAll(() => {
    fs.ensureDirSync(fixture.root)
    fs.outputFileSync(
      join(fixture.root, 'docs', 'skill', 'tracememo-reader', 'SKILL.md'),
      `---\nname: tracememo-reader\nversion: ${fixture.skillVersion}\ndescription: fixture\n---\n\n# TraceMemo Reader fixture\n`
    )
  })

  beforeEach(() => {
    fixture.storageAvailable = true
    fixture.readMessages.mockReset().mockImplementation(async () => fixture.chatlogMessages)
    fixture.syncReadMessages.mockReset().mockImplementation(() => fixture.chatlogMessages)
  })

  afterEach(async () => {
    await Promise.all(handles.splice(0).map((handle) => handle.close()))
    await apiServer.stop()
    fixture.testSend.mockClear()
  })

  afterAll(() => fs.removeSync(fixture.root))

  it('keeps health public while protecting contact with a real HTTP request', async () => {
    const handle = await startFixtureServer()
    const health = await fetch(`${baseUrl(handle)}/api/v1/health`)
    expect(health.status).toBe(200)
    const healthBody = await health.json()
    expect(healthBody).toMatchObject({
      ok: true,
      service: 'TraceMemo Reader',
      version: 'test-version'
    })
    expect(JSON.stringify(healthBody)).not.toMatch(
      /token|authorization|wxid|databasePath|provider/i
    )
    await expect(fetch(`${baseUrl(handle)}/api/v1/contact`)).resolves.toMatchObject({ status: 401 })
    await expect(
      fetch(`${baseUrl(handle)}/api/v1/contact`, {
        headers: { Authorization: 'Bearer invalid' }
      })
    ).resolves.toMatchObject({ status: 401 })
    const response = await fetch(`${baseUrl(handle)}/api/v1/contact`, {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` }
    })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ count: 1 })
  })

  it('advertises the Reader Skill version on health and serves SKILL.md to authenticated agents', async () => {
    const handle = await startFixtureServer()

    const health = await (await fetch(`${baseUrl(handle)}/api/v1/health`)).json()
    expect(health).toMatchObject({
      ok: true,
      skill: { name: 'tracememo-reader', version: fixture.skillVersion, available: true }
    })

    const path = `${baseUrl(handle)}/api/v1/skill/tracememo-reader`
    expect((await fetch(path)).status).toBe(401)

    const response = await fetch(path, { headers: { Authorization: `Bearer ${VALID_TOKEN}` } })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ name: 'tracememo-reader', version: fixture.skillVersion })
    expect(body.markdown).toContain(`version: ${fixture.skillVersion}`)
    expect(body.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(body)).not.toMatch(/token|authorization|wxid|databasePath|provider/i)
  })

  // 外部 Agent 靠 health 上的 skill.version 判断 Skill 是否过期，
  // 所以首选位置读不到时也必须正常回答（回退到下一个候选），不能整条 500。
  it('falls back to the next Skill candidate and still answers health', async () => {
    const handle = await startFixtureServer()
    const skillPath = join(fixture.root, 'docs', 'skill', 'tracememo-reader', 'SKILL.md')
    const backup = fs.readFileSync(skillPath, 'utf-8')
    fs.removeSync(skillPath)
    try {
      const response = await fetch(`${baseUrl(handle)}/api/v1/health`)
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.ok).toBe(true)
      expect(body.skill).toMatchObject({ name: 'tracememo-reader', available: true })
      expect(body.skill.version).toMatch(/^\d+\.\d+\.\d+$/)
    } finally {
      fs.outputFileSync(skillPath, backup)
    }
  })

  it.each([
    ['POST', '/api/v1/health', 'GET'],
    ['PATCH', '/api/v1/current_time', 'GET'],
    ['POST', '/api/v1/contact', 'GET'],
    ['POST', '/api/v1/chatroom', 'GET'],
    ['POST', '/api/v1/recent_chat', 'GET'],
    ['POST', '/api/v1/chatlog', 'GET'],
    ['POST', '/api/v1/group_snapshot', 'GET'],
    ['POST', '/api/v1/resolve', 'GET'],
    ['POST', '/api/v1/agent/status', 'GET'],
    ['GET', '/api/v1/report', 'POST'],
    ['PATCH', '/api/v1/query/capabilities', 'GET'],
    ['GET', '/api/v1/query/messages', 'POST'],
    ['POST', '/api/v1/media/image-1', 'GET, HEAD']
  ])('rejects unsupported methods with Allow: %s', async (method, pathname, allow) => {
    const handle = await startFixtureServer()
    const requestId = 'phase1:method-guard'
    const response = await fetch(`${baseUrl(handle)}${pathname}`, {
      method,
      headers: { 'X-Request-Id': requestId }
    })

    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe(allow)
    expect(response.headers.get('x-request-id')).toBe(requestId)
    await expect(response.json()).resolves.toMatchObject({ requestId })
  })

  it('rejects oversized JSON request bodies with 413 and a request ID', async () => {
    const handle = await startFixtureServer()
    const requestId = 'phase1:body-limit'
    const response = await fetch(`${baseUrl(handle)}/api/v1/report`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${VALID_TOKEN}`,
        'Content-Type': 'application/json',
        'X-Request-Id': requestId
      },
      body: 'x'.repeat(1024 * 1024 + 1)
    })

    expect(response.status).toBe(413)
    expect(response.headers.get('x-request-id')).toBe(requestId)
    await expect(response.json()).resolves.toMatchObject({ status: 413, requestId })
  })

  it('replaces malformed or oversized client request IDs with a server UUID', async () => {
    const handle = await startFixtureServer()
    const malformedId = 'x'.repeat(129)
    const response = await fetch(`${baseUrl(handle)}/api/v1/health`, {
      headers: { 'X-Request-Id': malformedId }
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/i)
    expect(response.headers.get('x-request-id')).not.toBe(malformedId)
  })

  it('exposes the query capability catalog only with the existing bearer token', async () => {
    const handle = await startFixtureServer()
    const path = `${baseUrl(handle)}/api/v1/query/capabilities`
    expect((await fetch(path)).status).toBe(401)
    const response = await fetch(path, { headers: { Authorization: `Bearer ${VALID_TOKEN}` } })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      version: 1,
      tools: { query_messages: { limitMax: 200 } }
    })
  })

  it.each([
    ['GET', '/api/v1/current_time'],
    ['GET', '/api/v1/contact'],
    ['GET', '/api/v1/chatroom'],
    ['GET', '/api/v1/recent_chat'],
    ['GET', '/api/v1/chatlog'],
    ['GET', '/api/v1/media/message-1'],
    ['GET', '/api/v1/group_snapshot'],
    ['GET', '/api/v1/resolve'],
    ['POST', '/api/v1/report'],
    ['GET', '/api/v1/agent/status'],
    ['POST', '/api/v1/agent/group-report'],
    ['POST', '/api/v1/agent/send'],
    ['GET', '/api/v1/query/capabilities'],
    ['POST', '/api/v1/query/messages'],
    ['POST', '/api/v1/query/voice-transcribe'],
    ['GET', '/api/v1/skill/tracememo-reader']
  ])('protects every non-health route: %s %s', async (method, pathname) => {
    const handle = await startFixtureServer()
    const response = await fetch(`${baseUrl(handle)}${pathname}`, {
      method,
      ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {})
    })
    expect(response.status).toBe(401)
  })

  it('returns image bytes from the authenticated media route without exposing a path', async () => {
    const provider = vi.fn(async (messageId: string) => {
      expect(messageId).toBe('message:1')
      return { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mimeType: 'image/jpeg' }
    })
    const handle = await startFixtureServer(() => VALID_TOKEN, provider)
    const response = await fetch(
      `${baseUrl(handle)}/api/v1/media/${encodeURIComponent('message:1')}`,
      {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` }
      }
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('image/jpeg')
    expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    expect(provider).toHaveBeenCalledOnce()
    expect(JSON.stringify(response.headers)).not.toMatch(/path|token|database/i)
  })

  it('preserves authenticated HEAD requests for media without returning a body', async () => {
    const provider = vi.fn(async () => ({
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      mimeType: 'image/jpeg'
    }))
    const handle = await startFixtureServer(() => VALID_TOKEN, provider)
    const response = await fetch(`${baseUrl(handle)}/api/v1/media/message-1`, {
      method: 'HEAD',
      headers: { Authorization: `Bearer ${VALID_TOKEN}` }
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('4')
    expect((await response.arrayBuffer()).byteLength).toBe(0)
    expect(provider).toHaveBeenCalledOnce()
  })

  it('keeps health responsive while an authenticated chatlog read is pending', async () => {
    const handle = await startFixtureServer()
    let finishRead!: (messages: typeof fixture.chatlogMessages) => void
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    fixture.readMessages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve
          markStarted()
        })
    )
    const pending = fetch(
      `${baseUrl(handle)}/api/v1/chatlog?talker=fixture&time=2026-11-10/07:51~2026-11-10/07:56`,
      {
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
          'X-Request-Id': 'fixture-reader-pending'
        }
      }
    )
    await started
    try {
      const health = await fetch(`${baseUrl(handle)}/api/v1/health`, {
        signal: AbortSignal.timeout(2000)
      })
      expect(health.status).toBe(200)
      expect(fixture.syncReadMessages).not.toHaveBeenCalled()
      expect(fixture.readMessages).toHaveBeenCalledWith(
        'fixture-md5',
        expect.any(Number),
        expect.any(Number),
        undefined,
        'fixture-reader-pending'
      )
    } finally {
      finishRead([])
      const response = await pending
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ count: 0, messages: [] })
    }
  })

  it.each(['1.5', '1.0', '0', '-1', '-20', '1e2', '0x10', 'abc', '', '   '])(
    'rejects non-positive-integer chatlog limit (%s) with HTTP 400',
    async (rawLimit) => {
      const handle = await startFixtureServer()
      const response = await fetch(
        `${baseUrl(handle)}/api/v1/chatlog?talker=fixture&limit=${encodeURIComponent(rawLimit)}`,
        {
          headers: { Authorization: `Bearer ${VALID_TOKEN}` }
        }
      )
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toMatchObject({
        status: 400,
        error: '参数 limit 必须是正整数'
      })
      expect(fixture.readMessages).not.toHaveBeenCalled()
    }
  )

  it('rejects duplicate chatlog limit parameters and forwards valid integer limits capped at 5000', async () => {
    const handle = await startFixtureServer()
    const headers = { Authorization: `Bearer ${VALID_TOKEN}` }

    const duplicate = await fetch(
      `${baseUrl(handle)}/api/v1/chatlog?talker=fixture&limit=5&limit=10`,
      { headers }
    )
    expect(duplicate.status).toBe(400)
    expect(fixture.readMessages).not.toHaveBeenCalled()

    const ok = await fetch(`${baseUrl(handle)}/api/v1/chatlog?talker=fixture&limit=5`, {
      headers: { ...headers, 'X-Request-Id': 'fixture-limit-5' }
    })
    expect(ok.status).toBe(200)
    await expect(ok.json()).resolves.toMatchObject({
      query: { talker: 'fixture', limit: 5 }
    })
    expect(fixture.readMessages).toHaveBeenCalledWith(
      'fixture-md5',
      undefined,
      undefined,
      { limit: 5 },
      'fixture-limit-5'
    )

    fixture.readMessages.mockClear()
    const capped = await fetch(`${baseUrl(handle)}/api/v1/chatlog?talker=fixture&limit=9999`, {
      headers: { ...headers, 'X-Request-Id': 'fixture-limit-capped' }
    })
    expect(capped.status).toBe(200)
    await expect(capped.json()).resolves.toMatchObject({
      query: { talker: 'fixture', limit: 5000 }
    })
    expect(fixture.readMessages).toHaveBeenCalledWith(
      'fixture-md5',
      undefined,
      undefined,
      { limit: 5000 },
      'fixture-limit-capped'
    )
  })

  it('returns a failed chatlog read as an error instead of an empty success', async () => {
    const handle = await startFixtureServer()
    fixture.readMessages.mockRejectedValueOnce(new Error('fixture-shard-read-failed'))
    const response = await fetch(`${baseUrl(handle)}/api/v1/chatlog?talker=fixture`, {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` }
    })
    expect(response.status).toBe(500)
    expect(await response.json()).not.toHaveProperty('messages')
    expect(fixture.syncReadMessages).not.toHaveBeenCalled()
  })

  it('adds media metadata to chatlog while redacting image keys', async () => {
    const handle = await startFixtureServer()
    const response = await fetch(`${baseUrl(handle)}/api/v1/chatlog?talker=测试联系人`, {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` }
    })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.messages[0]).toMatchObject({
      id: 'message:1',
      media: {
        type: 'image',
        available: true,
        url: '/api/v1/media/message%3A1'
      }
    })
    expect(body.messages[0].contentData).not.toHaveProperty('aeskey')
  })

  it('adds cached voice transcripts and a messageRef to chatlog voice messages', async () => {
    const voice = {
      id: '41',
      type: '语音',
      content: '[语音消息]',
      sessionId: 'wxid_fixture',
      localId: 41,
      createTime: 1_785_895_200
    }
    fixture.chatlogMessages.push(voice as never)
    const snapshot = vi.fn(() => ({ state: 'transcribed' as const, transcript: '合成的转写文本' }))
    setLocalVoiceTranscriptSnapshotProvider(snapshot)
    try {
      const handle = await startFixtureServer()
      const response = await fetch(`${baseUrl(handle)}/api/v1/chatlog?talker=fixture`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` }
      })
      const body = await response.json()
      expect(body.messages[0]).not.toHaveProperty('voiceTranscriptState')
      expect(body.messages[1]).toMatchObject({
        id: '41',
        voiceTranscript: '合成的转写文本',
        voiceTranscriptState: 'transcribed'
      })
      expect(decodeMessageRef(body.messages[1].messageRef)).toEqual({
        conversationId: 'fixture-md5',
        messageId: '41'
      })
      expect(snapshot).toHaveBeenCalledWith({
        sessionId: 'wxid_fixture',
        localId: 41,
        createTime: 1_785_895_200,
        svrId: undefined
      })
    } finally {
      setLocalVoiceTranscriptSnapshotProvider(undefined)
      fixture.chatlogMessages.pop()
    }
  })

  it('maps a full voice transcription queue to 429 with Retry-After', async () => {
    const queryApiService = {
      transcribeVoice: vi.fn(async () => ({ status: 'busy', retryAfterSeconds: 12, hint: '队列已满' }))
    } as unknown as LocalQueryApiService
    const handle = await startHttpServer('127.0.0.1', 0, {
      tokenProvider: () => VALID_TOKEN,
      queryApiService
    })
    handles.push(handle)
    const response = await fetch(`${baseUrl(handle)}/api/v1/query/voice-transcribe`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${VALID_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageRefs: ['ref'] })
    })
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('12')
    await expect(response.json()).resolves.toMatchObject({ status: 'busy', retryAfterSeconds: 12 })
  })

  it('serves opaque media handles while preserving the chatlog message id', async () => {
    const mediaId = `image:${'a'.repeat(64)}`
    const previousUrl = fixture.chatlogMessages[0].media.url
    fixture.chatlogMessages[0].media.url = `/api/v1/media/${encodeURIComponent(mediaId)}`
    try {
      const provider = vi.fn(async (id: string) => {
        expect(id).toBe(mediaId)
        return { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), mimeType: 'image/jpeg' }
      })
      const handle = await startFixtureServer(() => VALID_TOKEN, provider)
      const headers = { Authorization: `Bearer ${VALID_TOKEN}` }
      const chatlog = await fetch(`${baseUrl(handle)}/api/v1/chatlog?talker=fixture`, { headers })
      const body = await chatlog.json()
      expect(body.messages[0].id).toBe('message:1')
      expect(body.messages[0].media.url).not.toContain('message')
      const response = await fetch(`${baseUrl(handle)}${body.messages[0].media.url}`, { headers })
      expect(response.status).toBe(200)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        Buffer.from([0xff, 0xd8, 0xff, 0xd9])
      )
      expect(provider).toHaveBeenCalledOnce()
    } finally {
      fixture.chatlogMessages[0].media.url = previousUrl
    }
  })

  it.each([
    ['NOT_FOUND', '未找到图片消息', 404],
    ['NOT_FOUND', '图片文件不存在', 404],
    ['NOT_IMAGE', '消息不是可读取的图片消息', 422]
  ] as const)('maps %s (%s) to HTTP %s', async (code, message, status) => {
    const handle = await startFixtureServer(
      () => VALID_TOKEN,
      async () => {
        throw new HttpMediaError(code, message)
      }
    )
    const response = await fetch(`${baseUrl(handle)}/api/v1/media/image%3Aunresolved`, {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` }
    })
    expect(response.status).toBe(status)
    await expect(response.json()).resolves.toMatchObject({ status, error: message })
  })

  it.each(['%ZZ', 'image%2Finvalid', 'image%5Cinvalid'])(
    'rejects malformed media identifiers (%s) before lookup',
    async (identifier) => {
      const provider = vi.fn(async () => ({ buffer: Buffer.from('image'), mimeType: 'image/png' }))
      const handle = await startFixtureServer(() => VALID_TOKEN, provider)
      const response = await fetch(`${baseUrl(handle)}/api/v1/media/${identifier}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` }
      })
      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toMatchObject({ status: 422 })
      expect(provider).not.toHaveBeenCalled()
    }
  )

  it.each(['Basic xxx', 'Bearer', 'bearer xxx', 'Bearer    xxx', 'xxx'])(
    'rejects the invalid Authorization format %s',
    async (authorization) => {
      const handle = await startFixtureServer()
      const response = await fetch(`${baseUrl(handle)}/api/v1/contact`, {
        headers: { Authorization: authorization }
      })
      expect(response.status).toBe(401)
      await expect(response.json()).resolves.toMatchObject({
        error: 'unauthorized',
        message: 'Valid API token required',
        requestId: expect.any(String)
      })
    }
  )

  it('protects agent/send before entering its original handler', async () => {
    const handle = await startFixtureServer()
    const url = `${baseUrl(handle)}/api/v1/agent/send`
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'fixture', text: 'test' })
    }
    expect((await fetch(url, init)).status).toBe(401)
    expect(
      (
        await fetch(url, {
          ...init,
          headers: { ...init.headers, Authorization: 'Bearer invalid' }
        })
      ).status
    ).toBe(401)
    expect(fixture.testSend).not.toHaveBeenCalled()
    expect(
      (
        await fetch(url, {
          ...init,
          headers: { ...init.headers, Authorization: `Bearer ${VALID_TOKEN}` }
        })
      ).status
    ).toBe(200)
    expect(fixture.testSend).toHaveBeenCalledOnce()
  })

  it('rejects external template refs on the legacy report HTTP API', async () => {
    const handle = await startFixtureServer()
    const response = await fetch(`${baseUrl(handle)}/api/v1/report`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${VALID_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        report: {},
        metadata: {},
        templateRef: { id: 'community.github.example.template', version: '1.0.0' }
      })
    })
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      status: 400,
      error: 'HTTP API 暂不支持外部日报模板，请使用内置 templateId',
      details: { code: 'external_template_unsupported' }
    })
  })

  it.each([
    'http://localhost',
    'http://localhost:5173',
    'http://127.0.0.1',
    'http://127.0.0.1:5173',
    'http://[::1]',
    'http://[::1]:5173'
  ])('allows the trusted CORS origin %s', async (origin) => {
    const handle = await startFixtureServer()
    const response = await fetch(`${baseUrl(handle)}/api/v1/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Authorization'
      }
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    expect(response.headers.get('access-control-allow-methods')).toContain('PATCH')
    expect(response.headers.get('access-control-allow-methods')).toContain('DELETE')
    expect(response.headers.get('access-control-allow-headers')).toBe(
      'Content-Type, Authorization, X-Request-Id'
    )
  })

  it.each([
    'https://localhost',
    'http://localhost.example.com',
    'http://foo.localhost',
    'http://localhost.',
    'http://127.0.0.2',
    'http://2130706433',
    'https://example.com',
    'http://example.com'
  ])('rejects the untrusted CORS origin %s', async (origin) => {
    const handle = await startFixtureServer()
    const response = await fetch(`${baseUrl(handle)}/api/v1/health`, {
      method: 'OPTIONS',
      headers: { Origin: origin }
    })
    expect(response.status).toBe(403)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('allows clients without an Origin header', async () => {
    const handle = await startFixtureServer()
    const response = await fetch(`${baseUrl(handle)}/api/v1/contact`, {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` }
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('rotates immediately, authenticates the API Center client, and stops cleanly', async () => {
    const state = await apiServer.start('127.0.0.1', 0)
    expect(state.running).toBe(true)
    const serviceUrl = `http://${state.host}:${state.port}`
    const oldToken = apiTokenStore.revealToken().token
    expect(oldToken).toBeTruthy()
    expect(
      (
        await fetch(`${serviceUrl}/api/v1/contact`, {
          headers: { Authorization: `Bearer ${oldToken}` }
        })
      ).status
    ).toBe(200)
    await expect(testLocalApiRequest({ endpointId: 'contact' })).resolves.toMatchObject({
      ok: true,
      status: 200
    })
    expect(apiTokenStore.rotateToken().success).toBe(true)
    const newToken = apiTokenStore.revealToken().token
    expect(newToken).not.toBe(oldToken)
    expect(
      (
        await fetch(`${serviceUrl}/api/v1/contact`, {
          headers: { Authorization: `Bearer ${oldToken}` }
        })
      ).status
    ).toBe(401)
    expect(
      (
        await fetch(`${serviceUrl}/api/v1/contact`, {
          headers: { Authorization: `Bearer ${newToken}` }
        })
      ).status
    ).toBe(200)
    await expect(testLocalApiRequest({ endpointId: 'contact' })).resolves.toMatchObject({
      ok: true,
      status: 200
    })
    const curl = buildLocalApiCurlCommand({ endpointId: 'contact', query: { type: 'group' } })
    expect(curl.success).toBe(true)
    expect(curl.command).toContain(`Authorization: Bearer ${newToken}`)
    expect(curl.command).not.toContain(`token=${newToken}`)

    await apiServer.stop()
    await expect(fetch(`${serviceUrl}/api/v1/health`)).rejects.toThrow()
  })

  it('fails closed when Electron safeStorage is unavailable', async () => {
    fixture.storageAvailable = false
    const state = await apiServer.start('127.0.0.1', 0)
    expect(state).toMatchObject({ running: false, host: '127.0.0.1', port: 0 })
    expect(state.error).toContain('系统安全存储不可用')
    expect(apiServer.isRunning()).toBe(false)
  })
})
