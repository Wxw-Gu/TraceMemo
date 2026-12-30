import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { PersonalWechatSendCapability } from '../../src/shared/personal-wechat'
import type { NormalizedIncomingMessage } from '../../src/main/services/message-listener-service'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/tracememo-auto-dl-test-user-data' } }))

function makeCapability(ready: boolean, overrides: Partial<PersonalWechatSendCapability> = {}): PersonalWechatSendCapability {
  return {
    supported: true,
    ready,
    status: ready ? 'ready' : 'unconfigured',
    capabilities: {
      text: ready,
      image: ready,
      voice: ready,
      video: ready,
      file: ready
    },
    senderStatus: {
      platform: 'win32',
      arch: 'x64',
      sipDisabled: true,
      endpoint: ready ? '127.0.0.1:4290' : '',
      state: ready ? 'online' : 'error',
      wechatRunning: ready,
      runtimeReady: ready,
      endpointReady: ready,
      attachReady: ready,
      baseAddressReady: ready,
      textHookInstalled: ready,
      textHookReady: ready,
      imageHookInstalled: ready,
      imageHookReady: ready,
      messageListenerReady: ready,
      canSend: ready,
      canSendText: ready,
      canSendImage: ready,
      canSendVoice: ready,
      canSendVideo: ready,
      canSendFile: ready,
      message: ready ? 'Windows 微信发送能力已连接，可以发送消息' : '尚未配置微信发送能力端口'
    },
    message: ready ? 'Windows 微信发送能力已连接，可以发送消息' : '尚未配置微信发送能力端口',
    ...(ready ? {} : { error: '请先输入端口并检测后保存' }),
    ...overrides
  }
}

function makeImageMessage(overrides: Partial<NormalizedIncomingMessage> = {}): NormalizedIncomingMessage {
  return {
    sessionId: 'wxid_fixture_friend_1',
    localId: '1001',
    createTime: 1_796_799_000,
    messageType: 3,
    isSelf: false,
    isGroup: false,
    content: '<msg><img md5="0123456789abcdef0123456789abcdef" /></msg>',
    mentionTargets: [],
    ...overrides
  }
}

async function createServiceInDir(dir: string) {
  process.env.WE_SETTINGS_DIR = dir
  vi.resetModules()
  const mod = await import('../../src/main/services/auto-download-original-image-service')
  const store = await import('../../src/main/services/settings-store')
  return { service: new mod.AutoDownloadOriginalImageService(), store }
}

describe('AutoDownloadOriginalImageService', () => {
  afterAll(() => {
    delete process.env.WE_SETTINGS_DIR
  })

  it('defaults to disabled and blocks enabling without send capability', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracememo-auto-dl-'))
    const { service, store } = await createServiceInDir(dir)
    service.bind({
      getSendCapability: async () => makeCapability(false),
      downloadForMessage: vi.fn()
    })

    const initial = await service.getStatus()
    expect(initial.desiredEnabled).toBe(false)
    expect(initial.effectiveEnabled).toBe(false)
    expect(initial.canEnable).toBe(false)

    const enableAttempt = await service.setEnabled(true)
    expect(enableAttempt.success).toBe(false)
    expect(enableAttempt.errorCode).toBe('SEND_CAPABILITY_REQUIRED')
    expect(enableAttempt.error).toBe('请先输入端口并检测后保存')
    expect(store.loadSettings().autoDownloadOriginalImage).toBe(false)
  })

  it('allows enabling with send capability and auto-downloads incoming image messages once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracememo-auto-dl-'))
    const { service } = await createServiceInDir(dir)
    const downloadForMessage = vi.fn(async () => ({
      result: { success: true, fileSize: 12345, verification: 'md5_verified', data: 'wxe-media://img/1' },
      event: {
        sessionId: 'wxid_fixture_friend_1',
        localId: 1001,
        md5: '0123456789abcdef0123456789abcdef',
        data: 'wxe-media://img/1'
      }
    }))
    const onDownloaded = vi.fn()
    service.bind({
      getSendCapability: async () => makeCapability(true),
      downloadForMessage,
      onDownloaded
    })

    const res = await service.setEnabled(true)
    expect(res.success).toBe(true)
    expect(res.status.effectiveEnabled).toBe(true)

    // 非图片消息不触发
    service.handleIncomingMessage(makeImageMessage({ messageType: 1, localId: '1000' }))
    // 图片消息触发一次，同消息重复到达去重
    service.handleIncomingMessage(makeImageMessage())
    service.handleIncomingMessage(makeImageMessage())

    await vi.waitFor(() => {
      expect(downloadForMessage).toHaveBeenCalledTimes(1)
      expect(onDownloaded).toHaveBeenCalledTimes(1)
    })

    const status = await service.getStatus()
    expect(status.downloadedCount).toBe(1)
    expect(status.failedCount).toBe(0)
  })

  it('blocks runtime execution when settings.json is force-edited without send capability', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracememo-auto-dl-tamper-'))
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ autoDownloadOriginalImage: true }),
      'utf8'
    )
    const { service } = await createServiceInDir(dir)
    const downloadForMessage = vi.fn()
    service.bind({
      getSendCapability: async () =>
        makeCapability(false, {
          status: 'error',
          message: '授权无效',
          error: 'HTTP 403: {"ret":-2,"msg":"license_required"}'
        }),
      downloadForMessage
    })

    const statusBefore = await service.getStatus()
    expect(statusBefore.desiredEnabled).toBe(true)
    expect(statusBefore.effectiveEnabled).toBe(false)
    expect(statusBefore.canEnable).toBe(false)

    service.handleIncomingMessage(makeImageMessage())
    await vi.waitFor(async () => {
      const s = await service.getStatus()
      expect(s.failedCount).toBe(1)
    })
    expect(downloadForMessage).not.toHaveBeenCalled()

    // 关闭永远被允许
    const disableRes = await service.setEnabled(false)
    expect(disableRes.success).toBe(true)
    expect(disableRes.status.desiredEnabled).toBe(false)
  })

  it('filters incoming image messages by selected groups/contacts scope', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracememo-auto-dl-scope-'))
    const { service, store } = await createServiceInDir(dir)
    const downloadForMessage = vi.fn(async (msg: NormalizedIncomingMessage) => ({
      result: { success: true, fileSize: 1024, verification: 'md5_verified', data: 'wxe-media://img/ok' },
      event: {
        sessionId: msg.sessionId,
        localId: Number(msg.localId),
        md5: '0123456789abcdef0123456789abcdef',
        data: 'wxe-media://img/ok'
      }
    }))
    const idMap: Record<string, string> = {
      'group_allowed@chatroom': 'md5_group_allowed',
      'group_muted@chatroom': 'md5_group_muted',
      wxid_fixture_friend_allowed: 'md5_friend_allowed'
    }
    service.bind({
      getSendCapability: async () => makeCapability(true),
      resolveConversationId: (sessionId) => idMap[sessionId],
      downloadForMessage
    })

    await service.setEnabled(true)

    // 1) 仅选中的群聊和联系人：过滤掉未勾选的群聊
    const scopeRes = await service.setScope({
      mode: 'selected',
      conversationIds: ['md5_group_allowed', 'md5_friend_allowed', 'md5_group_allowed']
    })
    expect(scopeRes.success).toBe(true)
    expect(scopeRes.status.scope).toEqual({
      mode: 'selected',
      conversationIds: ['md5_group_allowed', 'md5_friend_allowed']
    })
    expect(store.loadSettings().autoDownloadOriginalImageScope).toEqual({
      mode: 'selected',
      conversationIds: ['md5_group_allowed', 'md5_friend_allowed']
    })

    // 未勾选的群聊消息被跳过
    service.handleIncomingMessage(
      makeImageMessage({ sessionId: 'group_muted@chatroom', localId: '2001', isGroup: true })
    )
    // 已勾选的群聊和联系人消息被下载
    service.handleIncomingMessage(
      makeImageMessage({ sessionId: 'group_allowed@chatroom', localId: '2002', isGroup: true })
    )
    service.handleIncomingMessage(
      makeImageMessage({ sessionId: 'wxid_fixture_friend_allowed', localId: '2003', isGroup: false })
    )

    await vi.waitFor(() => {
      expect(downloadForMessage).toHaveBeenCalledTimes(2)
    })
    expect(downloadForMessage.mock.calls.map(([m]) => m.sessionId)).toEqual([
      'group_allowed@chatroom',
      'wxid_fixture_friend_allowed'
    ])

    // 2) selected + 空数组表示不下载任何会话（区别于 all）
    await service.setScope({ mode: 'selected', conversationIds: [] })
    service.handleIncomingMessage(
      makeImageMessage({ sessionId: 'group_allowed@chatroom', localId: '2004', isGroup: true })
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(downloadForMessage).toHaveBeenCalledTimes(2)

    // 3) 切回 all 后全部放行
    const allRes = await service.setScope({ mode: 'all', conversationIds: ['ignored'] })
    expect(allRes.status.scope).toEqual({ mode: 'all', conversationIds: [] })
    service.handleIncomingMessage(
      makeImageMessage({ sessionId: 'group_muted@chatroom', localId: '2005', isGroup: true })
    )
    await vi.waitFor(() => {
      expect(downloadForMessage).toHaveBeenCalledTimes(3)
    })
  })

  it('gates auto-download video behind send capability and downloads matching video messages', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracememo-auto-dl-video-'))
    const { service, store } = await createServiceInDir(dir)
    let ready = false
    const downloadVideoForMessage = vi.fn(async (msg: NormalizedIncomingMessage) => ({
      result: {
        success: true,
        url: 'wxe-media://video/1',
        fileSize: 654321,
        isRaw: true
      },
      event: {
        sessionId: msg.sessionId,
        localId: Number(msg.localId),
        hashes: ['vid_md5_1'],
        url: 'wxe-media://video/1'
      }
    }))
    const onVideoDownloaded = vi.fn()
    service.bind({
      getSendCapability: async () => makeCapability(ready),
      resolveConversationId: (sid) => `md5_${sid}`,
      downloadForMessage: vi.fn(),
      downloadVideoForMessage,
      onVideoDownloaded
    })

    // 无发送能力时禁止开启视频自动下载
    const blockedRes = await service.setVideoEnabled(true)
    expect(blockedRes.success).toBe(false)
    expect(blockedRes.errorCode).toBe('SEND_CAPABILITY_REQUIRED')
    expect(store.loadSettings().autoDownloadVideo).toBe(false)

    // 发送能力就绪后允许开启，并按会话范围过滤视频消息（messageType === 43）
    ready = true
    const okRes = await service.setVideoEnabled(true)
    expect(okRes.success).toBe(true)
    expect(okRes.status.effectiveVideoEnabled).toBe(true)

    await service.setScope({ mode: 'selected', conversationIds: ['md5_group_ok@chatroom'] })

    // 被过滤的群聊视频不下载
    service.handleIncomingMessage(
      makeImageMessage({
        sessionId: 'group_skip@chatroom',
        localId: '3001',
        messageType: 43,
        isGroup: true,
        content: '<msg><videomsg md5="vid_skip" /></msg>'
      })
    )
    // 命中范围的视频自动下载并广播
    service.handleIncomingMessage(
      makeImageMessage({
        sessionId: 'group_ok@chatroom',
        localId: '3002',
        messageType: 43,
        isGroup: true,
        content: '<msg><videomsg md5="vid_md5_1" /></msg>'
      })
    )

    await vi.waitFor(() => {
      expect(downloadVideoForMessage).toHaveBeenCalledTimes(1)
      expect(onVideoDownloaded).toHaveBeenCalledTimes(1)
    })

    const status = await service.getStatus()
    expect(status.videoDownloadedCount).toBe(1)
    expect(status.failedCount).toBe(0)
  })

  it('auto-downloads images inside merged forward messages including 64-bit WeChat 4 local_type', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracememo-auto-dl-forward-'))
    const { service } = await createServiceInDir(dir)
    const downloadForwardForMessage = vi.fn(async (msg: NormalizedIncomingMessage) => ({
      downloadedCount: 2,
      failedCount: 0,
      events: [
        {
          sessionId: msg.sessionId,
          localId: Number(msg.localId),
          md5: '11111111111111111111111111111111',
          data: 'wxe-media://img/fwd-1'
        },
        {
          sessionId: msg.sessionId,
          localId: Number(msg.localId),
          md5: '22222222222222222222222222222222',
          data: 'wxe-media://img/fwd-2'
        }
      ]
    }))
    const onDownloaded = vi.fn()
    service.bind({
      getSendCapability: async () => makeCapability(true),
      downloadForMessage: vi.fn(),
      downloadForwardForMessage,
      onDownloaded
    })

    await service.setEnabled(true)

    // 普通 appmsg 链接不触发合并转发下载
    service.handleIncomingMessage(
      makeImageMessage({
        localId: '4001',
        messageType: 49,
        content: '<msg><appmsg><type>5</type><title>普通文章</title></appmsg></msg>'
      })
    )
    // 微信 4.x 64 位复合 local_type（49 + 19 * 2^32 = 81604378673）触发合并转发下载
    service.handleIncomingMessage(
      makeImageMessage({
        localId: '4002',
        messageType: 81604378673,
        content:
          '<msg><appmsg><type>19</type><recorditem><dataitem datatype="2"></dataitem></recorditem></appmsg></msg>'
      })
    )

    await vi.waitFor(() => {
      expect(downloadForwardForMessage).toHaveBeenCalledTimes(1)
      expect(onDownloaded).toHaveBeenCalledTimes(2)
    })

    const status = await service.getStatus()
    expect(status.downloadedCount).toBe(2)
    expect(status.failedCount).toBe(0)
  })

  it('gates auto-download file behind send capability and downloads matching file appmsg messages', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracememo-auto-dl-file-'))
    const { service, store } = await createServiceInDir(dir)
    let ready = false
    const downloadFileForMessage = vi.fn(async (msg: NormalizedIncomingMessage) => ({
      result: {
        success: true,
        filePath: '/tmp/fixture-downloads/01234567_report.pdf',
        fileName: 'report.pdf',
        fileSize: 2048,
        verification: 'md5_verified',
        source: 'downloaded' as const
      },
      event: {
        sessionId: msg.sessionId,
        localId: Number(msg.localId),
        filePath: '/tmp/fixture-downloads/01234567_report.pdf',
        fileName: 'report.pdf',
        fileSize: 2048,
        source: 'downloaded' as const
      }
    }))
    const onFileDownloaded = vi.fn()
    service.bind({
      getSendCapability: async () => makeCapability(ready),
      resolveConversationId: (sid) => `md5_${sid}`,
      downloadForMessage: vi.fn(),
      downloadFileForMessage,
      onFileDownloaded
    })

    const blockedRes = await service.setFileEnabled(true)
    expect(blockedRes.success).toBe(false)
    expect(blockedRes.errorCode).toBe('SEND_CAPABILITY_REQUIRED')
    expect(store.loadSettings().autoDownloadFile).toBe(false)

    ready = true
    const okRes = await service.setFileEnabled(true)
    expect(okRes.success).toBe(true)
    expect(okRes.status.effectiveFileEnabled).toBe(true)

    await service.setScope({ mode: 'selected', conversationIds: ['md5_group_ok@chatroom'] })

    service.handleIncomingMessage(
      makeImageMessage({
        sessionId: 'group_skip@chatroom',
        localId: '5001',
        messageType: 49,
        isGroup: true,
        content: '<msg><appmsg><type>6</type><title>skip.pdf</title></appmsg></msg>'
      })
    )
    service.handleIncomingMessage(
      makeImageMessage({
        sessionId: 'group_ok@chatroom',
        localId: '5002',
        messageType: 49,
        isGroup: true,
        content: '<msg><appmsg><type>5</type><title>link.html</title></appmsg></msg>'
      })
    )
    service.handleIncomingMessage(
      makeImageMessage({
        sessionId: 'group_ok@chatroom',
        localId: '5003',
        messageType: 49,
        isGroup: true,
        content: '<msg><appmsg><type>6</type><title>report.pdf</title></appmsg></msg>'
      })
    )

    await vi.waitFor(() => {
      expect(downloadFileForMessage).toHaveBeenCalledTimes(1)
      expect(onFileDownloaded).toHaveBeenCalledTimes(1)
    })

    const status = await service.getStatus()
    expect(status.fileDownloadedCount).toBe(1)
    expect(status.failedCount).toBe(0)
  })
})
