import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  decodeExtensionMessageRef,
  encodeExtensionMessageRef,
  type ExtensionMessageRef
} from '../../shared/extensions/media'

const SIGNATURE_BYTES = 16

/**
 * messageRef 用运行期密钥 + 账号世代签名，防止扩展伪造引用；
 * 世代随账号切换递增，切号前签发的旧引用必须全部失效。
 */
export class ExtensionMessageRefSigner {
  private readonly secret: Buffer
  private generation = 1
  private currentAccountId = ''

  constructor(secret?: Buffer) {
    this.secret = secret && secret.length >= 16 ? secret : randomBytes(32)
  }

  /** 账号变化时递增世代，让切号前签发的所有 messageRef 失效。 */
  syncAccount(accountId: string): void {
    const normalized = String(accountId || '').trim()
    if (!normalized) return
    if (this.currentAccountId && this.currentAccountId !== normalized) {
      this.generation += 1
    }
    this.currentAccountId = normalized
  }

  sign(ref: ExtensionMessageRef): string {
    this.syncAccount(ref.accountId)
    const unsigned = encodeExtensionMessageRef(ref)
    const mac = this.computeMac(unsigned, this.generation)
    return `${unsigned}.${mac}`
  }

  verify(rawRef: unknown, expectedAccountId: string): ExtensionMessageRef | null {
    if (typeof rawRef !== 'string') return null
    const trimmed = rawRef.trim()
    const dotIndex = trimmed.lastIndexOf('.')
    if (dotIndex <= 0 || dotIndex === trimmed.length - 1) return null

    const unsigned = trimmed.slice(0, dotIndex)
    const providedSig = trimmed.slice(dotIndex + 1)
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(providedSig)) return null

    const normalizedAccount = String(expectedAccountId || '').trim()
    if (!normalizedAccount) return null
    this.syncAccount(normalizedAccount)

    const expectedSig = this.computeMac(unsigned, this.generation)
    const providedBuf = Buffer.from(providedSig, 'utf8')
    const expectedBuf = Buffer.from(expectedSig, 'utf8')
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      return null
    }

    const decoded = decodeExtensionMessageRef(unsigned)
    if (!decoded || decoded.accountId !== normalizedAccount) return null
    return decoded
  }

  private computeMac(unsigned: string, generation: number): string {
    return createHmac('sha256', this.secret)
      .update(`${generation}:${unsigned}`)
      .digest()
      .subarray(0, SIGNATURE_BYTES)
      .toString('base64url')
  }
}
