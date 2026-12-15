import {
  Wcdb4Client,
  Wcdb4CloseOptions,
  Wcdb4GroupMember,
  Wcdb4MessageQueryOptions
} from './wcdb4-client'
import { wcdbDebugLog } from './wcdb-debug'
import { isGroupSession } from '../shared/wechat-identities'

export interface UserContact {
  m_nsUsrName: string
  nickname: string
  avatar?: string
  wechatNickname?: string
  remark?: string
  alias?: string
  wechatId?: string
  wxid?: string
  legacyIdentifier?: string
  isFolded?: boolean
  isMuted?: boolean
}

export interface WechatMessage {
  mesLocalID: string
  mesDes: number
  messageType: string
  msgCreateTime: string
  msgContent: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any
}

export interface Contact {
  m_nsUsrName: string
  m_nsNickName: string
  md5: string
  type: 'user' | 'group'
  avatar?: string
}

export interface GroupMemberInfo {
  m_nsUsrName: string
  nickname: string
  m_nsHeadImgUrl: string
}

function mergeExportMessages(messages: WechatMessage[]): WechatMessage[] {
  const merged = new Map<string, WechatMessage>()
  for (const message of messages) {
    const serverId = String(message.serverId || '')
    const recovered = Boolean(message.raw?.['_wxe_recovered'] || message['_wxe_recovered'])
    const identity =
      serverId && serverId !== '0'
        ? `server:${serverId}`
        : `local:${message.mesLocalID}:${message.msgCreateTime}`
    merged.set(recovered ? `recovered:${identity}` : identity, message)
  }
  return Array.from(merged.values()).sort(
    (left, right) =>
      Number(left.msgCreateTime || 0) - Number(right.msgCreateTime || 0) ||
      Number(left.mesLocalID || 0) - Number(right.mesLocalID || 0)
  )
}

type ChatTables = ReturnType<Wcdb4Client['getChatTables']>

export class WechatDb {
  private wcdb4Client: Wcdb4Client
  private chatMd5ToUsername = new Map<string, string>()
  private mappedChatTables?: ChatTables

  static async create(rawKey: string, accountRoot?: string): Promise<WechatDb> {
    const client = new Wcdb4Client(rawKey, accountRoot)
    await client.openAsync()
    return new WechatDb(rawKey, accountRoot, client)
  }

  constructor(
    rawKey: string,
    accountRoot?: string,
    clientOverride?: Wcdb4Client,
    initialChatTables?: ChatTables
  ) {
    console.log(`Initializing WechatDb with key length: ${rawKey.trim().length}`)
    const client = clientOverride || new Wcdb4Client(rawKey, accountRoot)
    if (!clientOverride) client.open()
    this.wcdb4Client = client
    if (initialChatTables) this.ensureChatTableMapping(initialChatTables)
  }

  private ensureChatTableMapping(tables: ChatTables): void {
    if (this.mappedChatTables === tables) return
    this.chatMd5ToUsername.clear()
    for (const table of tables) {
      if (table.name.startsWith('Chat_')) {
        this.chatMd5ToUsername.set(table.name.substring(5), table.db_number)
      }
    }
    this.mappedChatTables = tables
  }

  private resolveChatUsername(userMd5: string): string | undefined {
    const cached = this.chatMd5ToUsername.get(userMd5)
    if (cached) return cached

    // 会话缓存失效后，WCDB 会返回新的聊天表数组。仅在未命中时检查，避免每次收到消息都重建映射。
    this.ensureChatTableMapping(this.wcdb4Client.getChatTables())
    return this.chatMd5ToUsername.get(userMd5)
  }

  public getUserList(nicknameFilter?: string): UserContact[] {
    const keyword = (nicknameFilter || '').trim().toLowerCase()
    return this.wcdb4Client
      .getSessions()
      .map((session) => ({
        m_nsUsrName: session.username,
        nickname: session.nickname || session.username,
        avatar: session.avatar,
        wechatNickname: session.wechatNickname,
        remark: session.remark,
        alias: session.alias,
        wechatId:
          session.wechatId || this.wcdb4Client.getContactIdentity(session.username)?.wechatId,
        wxid:
          session.wxid ||
          this.wcdb4Client.getContactIdentity(session.username)?.wxid ||
          session.username,
        legacyIdentifier:
          session.legacyIdentifier ||
          this.wcdb4Client.getContactIdentity(session.username)?.legacyIdentifier,
        isFolded: session.isFolded,
        isMuted: session.isMuted
      }))
      .filter((contact) => {
        if (!keyword) return true
        return [
          contact.remark,
          contact.wechatNickname,
          contact.nickname,
          contact.alias,
          contact.wechatId,
          contact.wxid,
          contact.m_nsUsrName
        ].some((value) => value?.toLocaleLowerCase().includes(keyword))
      })
  }

  public async hydrateContactIdentitiesAsync(): Promise<void> {
    const sessions = this.wcdb4Client.getSessions()
    await this.wcdb4Client.hydrateContactIdentitiesAsync(
      sessions.map((session) => session.username)
    )
  }

  /**
   * 统一读取群成员：@chatroom 走 native getGroupMembers，@qy_g 走 bizchat 企业群成员。
   */
  private readGroupMembers(roomId: string): Wcdb4GroupMember[] {
    // 这里是「尽力而为的名称映射」路径：企业群读取失败（null）退化为空集合，
    // 由调用方继续用 username 兜底；需要区分失败与空群的地方走 chat-service。
    if (roomId.endsWith('@qy_g')) return this.wcdb4Client.getEnterpriseGroupMembers(roomId) || []
    return this.wcdb4Client.getGroupMembers(roomId)
  }

  public getAllGroupContacts(): Record<string, string> {
    const groupContacts: Record<string, string> = {}
    for (const session of this.wcdb4Client.getSessions()) {
      if (isGroupSession(session.username)) {
        groupContacts[this.md5(session.username)] = session.nickname || session.username
      }
    }
    return groupContacts
  }

  public getAllGroupMembers(): Record<string, string> {
    const members: Record<string, string> = {}
    for (const session of this.wcdb4Client.getSessions()) {
      if (!isGroupSession(session.username)) continue
      for (const member of this.readGroupMembers(session.username)) {
        if (member.m_nsUsrName) {
          members[member.m_nsUsrName] = member.nickname || member.m_nsUsrName
        }
      }
    }
    return members
  }

  public getGroupMembersForChat(userMd5: string): Record<string, string> {
    const username = this.resolveChatUsername(userMd5)
    if (!username || !isGroupSession(username)) return {}

    const members: Record<string, string> = {}
    for (const member of this.readGroupMembers(username)) {
      if (member.m_nsUsrName) {
        members[member.m_nsUsrName] = member.nickname || member.m_nsUsrName
      }
    }
    return members
  }

  public getGroupMember(wxid: string, chatroomId?: string): GroupMemberInfo | null {
    if (!chatroomId) return null
    return (
      this.readGroupMembers(chatroomId).find((member) => member.m_nsUsrName === wxid) ||
      null
    )
  }

  public getAllChatTables(): ChatTables {
    return this.wcdb4Client.getChatTables()
  }

  public getMyAvatarUrl(): string | undefined {
    return this.wcdb4Client.getMyAvatarUrl()
  }

  public getWcdb4Client(): Wcdb4Client {
    return this.wcdb4Client
  }

  public close(options?: Wcdb4CloseOptions): void {
    this.wcdb4Client.close(options)
  }

  public closeAsync(timeoutMs?: number, options?: Wcdb4CloseOptions): Promise<boolean> {
    return this.wcdb4Client.closeAsync(timeoutMs, options)
  }

  public getUserMessages(
    userMd5: string,
    startTime?: number,
    endTime?: number,
    options?: Wcdb4MessageQueryOptions
  ): WechatMessage[] {
    const username = this.resolveChatUsername(userMd5)
    if (!username) return []
    return this.wcdb4Client.getMessages(username, startTime, endTime, options).map((message) => ({
      ...message.raw,
      ...message
    }))
  }

  public async getUserMessagesAsync(
    userMd5: string,
    startTime?: number,
    endTime?: number,
    options?: Wcdb4MessageQueryOptions,
    requestId = 'NO-REQUEST'
  ): Promise<WechatMessage[]> {
    const username = this.resolveChatUsername(userMd5)
    if (!username) return []
    const startedAt = Date.now()
    wcdbDebugLog(`[${requestId}] WechatDb getUserMessagesAsync start username=${username}`)
    const messages = await this.wcdb4Client.getMessagesAsync(
      username,
      startTime,
      endTime,
      options,
      requestId
    )
    const mapped = messages.map((message) => ({ ...message.raw, ...message }))
    wcdbDebugLog(
      `[${requestId}] WechatDb getUserMessagesAsync end rows=${mapped.length} cost=${Date.now() - startedAt}ms`
    )
    return mapped
  }

  public async getUserMessagesForExport(
    userMd5: string,
    startTime?: number,
    endTime?: number
  ): Promise<WechatMessage[]> {
    const username = this.resolveChatUsername(userMd5)
    if (!username) return []
    if (startTime && endTime && startTime > endTime) return []

    // The async client merges cursor and shard-table results while applying the
    // time range in SQLite. Avoid loading the entire conversation when exporting
    // a narrow range; this is especially important for chats with long history.
    const rows = await this.wcdb4Client.getMessagesAsync(username, startTime, endTime)
    const messages = rows.map((message) => ({ ...message.raw, ...message }))
    console.log(
      `[WechatDb] export scan username=${username} raw=${rows.length} filtered=${messages.length} start=${startTime || 0} end=${endTime || 0}`
    )
    return mergeExportMessages(messages)
  }

  public async getUserVoiceMessageCountAsync(
    userMd5: string,
    startTime?: number,
    endTime?: number
  ): Promise<number | null> {
    const username = this.resolveChatUsername(userMd5)
    if (!username) return 0
    return this.wcdb4Client.countVoiceMessagesAsync(username, startTime, endTime)
  }

  public searchAllMessages(keyword: string): string | null {
    const lowerKeyword = keyword.trim().toLowerCase()
    if (!lowerKeyword) return null
    for (const session of this.wcdb4Client.getSessions()) {
      const found = this.wcdb4Client
        .getMessages(session.username)
        .some((message) => message.msgContent.toLowerCase().includes(lowerKeyword))
      if (found) return `Chat_${this.md5(session.username)}`
    }
    return null
  }

  public md5(str: string): string {
    return this.wcdb4Client.md5(str)
  }
}
