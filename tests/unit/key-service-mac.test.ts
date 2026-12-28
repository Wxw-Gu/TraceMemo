import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/tracememo-key-service-test')
  }
}))

import {
  SIP_ENABLED_ERROR,
  buildAppleSiliconKeyHelperInvocation,
  buildGetKeyHelperArguments,
  buildPosixShellCommand,
  mapGetKeyHelperFailure,
  parseGetKeyHelperOutput,
  parseSipEnabled,
  resolveVerificationDbPath
} from '../../src/main/key-service-mac'

const TIMEOUT_ERROR =
  '等待期间微信没有触发密钥生成。请让微信停留在登录界面，点击“自动获取密钥”授权后，再手动点击微信“登录”。'

describe('parseGetKeyHelperOutput', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns a valid helper key without exposing raw progress output', () => {
    const output =
      '{"success":true,"key":"abababababababababababababababababababababababababababababababab"}'
    const parsed = parseGetKeyHelperOutput(output)
    expect(parsed.success).toBe(true)
    expect(parsed.key).toBe('abababababababababababababababababababababababababababababababab')
    expect(parsed.details).toEqual([
      `密钥：abababababababababababababababababababababababababababababababab`
    ])
  })

  it('maps a login-time capture timeout to an actionable message', () => {
    const result = parseGetKeyHelperOutput(
      JSON.stringify({
        success: false,
        result: 'hardware breakpoint armed\ntimeout waiting for breakpoint hit'
      })
    )
    expect(result).toEqual({ success: false, code: 'CAPTURE_TIMEOUT', error: TIMEOUT_ERROR })
  })

  it('does not expose raw helper diagnostics for an unknown failure', () => {
    const result = parseGetKeyHelperOutput(
      JSON.stringify({
        success: false,
        result: 'private diagnostic secret-detail-marker'
      })
    )
    expect(result).toEqual({
      success: false,
      code: 'HELPER_RESULT_INVALID',
      error: '密钥工具未返回有效密钥，请确认微信仍在运行后重试。'
    })
    expect(result.error).not.toContain('secret-detail-marker')
  })

  it('sanitizes diagnostics returned through an AppleScript command error', () => {
    const result = mapGetKeyHelperFailure(
      'hardware breakpoint armed\nERROR:HELPER_FAILED:no_breakpoint_hit',
      'OSASCRIPT_1'
    )
    expect(result).toEqual({ success: false, code: 'CAPTURE_TIMEOUT', error: TIMEOUT_ERROR })
  })

  it('extracts a helper error embedded in AppleScript diagnostics without leaking code text', () => {
    expect(
      mapGetKeyHelperFailure(
        'hardware breakpoint armed\n{"success":false,"result":"ERROR:HELPER_FAILED:ptrace"}',
        'OSASCRIPT_1'
      )
    ).toEqual({
      success: false,
      code: 'HELPER_FAILED',
      error: '密钥工具执行未完成，请确认微信仍在运行后重试。'
    })
  })
})

describe('parseSipEnabled', () => {
  it.each<[string, boolean]>([
    ['System Integrity Protection status: enabled.', true],
    ['System Integrity Protection status: disabled.', false],
    ['System Integrity Protection status: unknown (Custom Configuration).', false],
    ['System Integrity Protection status: enabled (Apple Internal).', true],
    ['System Integrity Protection status: disabled (Apple Internal).', false]
  ])('reads "%s" as %s', (statusOutput, expected) => {
    expect(parseSipEnabled(statusOutput)).toBe(expected)
  })

  it('only reads the status field, not the word enabled elsewhere in the output', () => {
    expect(
      parseSipEnabled('System Integrity Protection status: disabled.\nKernel Extensions: enabled')
    ).toBe(false)
  })
})

describe('SIP blocking message', () => {
  it('names the prerequisite and the next action', () => {
    expect(SIP_ENABLED_ERROR).toContain('SIP')
    expect(SIP_ENABLED_ERROR).toMatch(/关闭 SIP|手动粘贴/)
  })
})

describe('unified get_key_helper invocation', () => {
  it('builds the helper argument contract', () => {
    expect(buildGetKeyHelperArguments(60037, 190, '/tmp/message_0.db')).toEqual([
      '--pid',
      '60037',
      '--db',
      '/tmp/message_0.db',
      '--timeout',
      '190'
    ])
  })

  it('quotes db paths with spaces and single quotes for shell execution', () => {
    const cmd = buildPosixShellCommand('/tmp/get key helper', [
      '--db',
      "/tmp/wechat files/o'clock.db",
      '--timeout',
      '190'
    ])
    expect(cmd).toBe(
      `'/tmp/get key helper' '--db' '/tmp/wechat files/o'\\''clock.db' '--timeout' '190'`
    )
  })

  it('uses get_key_helper for every Apple Silicon WeChat version with one timeout contract', () => {
    expect(buildAppleSiliconKeyHelperInvocation(60037, 60_000, '/tmp/message_0.db')).toEqual({
      resourceName: 'get_key_helper',
      args: ['--pid', '60037', '--db', '/tmp/message_0.db', '--timeout', '190'],
      waitMs: 180_000,
      timeoutSeconds: 190,
      execTimeoutMs: 195_000
    })
  })

  it('returns null when no database can be located', () => {
    expect(resolveVerificationDbPath('')).toBeNull()
    expect(resolveVerificationDbPath('/nonexistent/account/root')).toBeNull()
  })

  it('parses the minimal helper success payload', () => {
    const key = 'a'.repeat(64)
    const output = [
      '[2/3] attached to pid 60037 (task port 7427), locating PBKDF2...',
      JSON.stringify({ success: true, key })
    ].join('\n')
    const parsed = parseGetKeyHelperOutput(output)
    expect(parsed.success).toBe(true)
    expect(parsed.key).toBe(key)
    expect(parsed.details).toEqual([`密钥：${key}`])
  })

  it('maps busy, dead target, db read, resolve, and permission errors', () => {
    expect(mapGetKeyHelperFailure('{"success":false,"result":"ERROR:HELPER_BUSY:busy"}').code).toBe(
      'HELPER_BUSY'
    )
    expect(
      mapGetKeyHelperFailure(
        '{"success":false,"result":"ERROR:WECHAT_NOT_RUNNING:target WeChat process is not alive"}'
      ).code
    ).toBe('WECHAT_NOT_RUNNING')
    expect(mapGetKeyHelperFailure('{"success":false,"result":"ERROR:DB_READ_FAILED:x"}').code).toBe(
      'DB_READ_FAILED'
    )
    expect(mapGetKeyHelperFailure('{"success":false,"result":"ERROR:RESOLVE_FAILED:x"}').code).toBe(
      'RESOLVE_FAILED'
    )
    expect(
      mapGetKeyHelperFailure(
        '{"success":false,"result":"ERROR:PERMISSION_DENIED:task_for_pid failed kr=0x5"}'
      ).code
    ).toBe('PERMISSION_DENIED')
  })
})
