type TextContent = { type: 'text'; content: string }
type VoiceContent = { type: 'voice'; duration?: number }
type LocationContent = {
  type: 'location'
  poiname?: string
  label?: string
  lat: number
  lng: number
}
type CardContent = { type: 'card'; username: string; nickname: string; avatarUrl?: string }
type ShareArticle = {
  title: string
  description?: string
  url: string
  coverUrl?: string
}
type ShareContent = {
  type: 'share'
  title: string
  des?: string
  url: string
  appname?: string
  typeVal?: string
  fileExt?: string
  fileSize?: number
  fileMd5?: string
  articles?: ShareArticle[]
}
type ForwardedMessageItem = {
  messageType: number
  sender?: string
  sourceHeadUrl?: string
  sentAt?: string
  text: string
  title?: string
  dataId?: string
  dataIndex?: number
  imageMd5?: string
  thumbMd5?: string
  imageDatName?: string
  cdnFileId?: string
  cdnAesKey?: string
  cdnFileType?: number
  rawXml?: string
  exportMediaUrl?: string
  dataSize?: number
  thumbSize?: number
  fileExt?: string
  linkUrl?: string
  nestedTitle?: string
  nested?: ForwardedMessageItem[]
}
type ForwardBundleContent = {
  type: 'forwardBundle'
  title: string
  description?: string
  recordDir?: string
  items: ForwardedMessageItem[]
}
type MiniProgramContent = {
  type: 'miniProgram'
  title: string
  description?: string
  appName?: string
  iconUrl?: string
  thumbMd5?: string
  thumbDatName?: string
  thumbDataUrl?: string
}
type RedPacketContent = {
  type: 'redPacket'
  title: string
  description?: string
  url?: string
}
type VoipContent = { type: 'voip'; duration?: number; status: string; roomType?: number }
type ImageContent = {
  type: 'image'
  md5?: string
  datName?: string
  aeskey?: string
  encrypVer?: number
}
type VideoContent = {
  type: 'video'
  md5?: string
  newMd5?: string
  rawMd5?: string
  byteLength?: number
  duration?: number
  width?: number
  height?: number
}
type StickerContent = {
  type: 'sticker'
  md5?: string
  url?: string
  thumbUrl?: string
  encryptUrl?: string
  aeskey?: string
}
type QuoteContent = {
  type: 'quote'
  title?: string
  content?: string
  sender?: string
  quotedContent?: string
  quotedSender?: string
  quotedType?: string
  quotedImageMd5?: string
  quotedImageDatName?: string
}
type SystemContent = {
  type: 'system'
  content: string
  raw?: string
  pat?: boolean
  recall?: {
    targetId?: string
    targetIds?: string[]
    replacement: string
    actor?: string
    sessionId?: string
    recallTime?: number
  }
}
type UnknownContent = { type: 'unknown'; raw: string; messageType?: string | number }

export type ParsedContent =
  | TextContent
  | VoiceContent
  | LocationContent
  | CardContent
  | ShareContent
  | ForwardBundleContent
  | MiniProgramContent
  | RedPacketContent
  | VoipContent
  | ImageContent
  | VideoContent
  | StickerContent
  | QuoteContent
  | SystemContent
  | UnknownContent

export function parseMessageContent(content: string, messageType: number): ParsedContent {
  // Voice rows may keep their binary payload outside msgContent, so an empty
  // content string is still a valid voice message.
  if (messageType === 34) {
    const duration = parseVoiceDurationSeconds(content)
    return duration === undefined ? { type: 'voice' } : { type: 'voice', duration }
  }
  if (!content || typeof content !== 'string') {
    return { type: 'unknown', raw: content || '' }
  }

  const normalized = content.trim()

  switch (messageType) {
    case 1:
      return { type: 'text', content: normalized }
    case 3:
      return parseImageMessage(normalized)
    case 42:
      return parseCardMessage(normalized)
    case 43:
      return parseVideoMessage(normalized)
    case 47:
      return parseStickerMessage(normalized)
    case 48:
      return parseLocationMessage(normalized)
    case 49:
      return parseShareMessage(normalized)
    case 50:
      return parseVoipMessage(normalized)
    case 10000:
    case 10002:
      return parseSystemMessage(normalized)
    default:
      return { type: 'unknown', raw: normalized, messageType }
  }
}

/**
 * 语音时长藏在解压后的 message_content 里：`<voicemsg ... voicelength="1600" ...>`，单位毫秒。
 * Msg_* 表没有 voice_length 列，这是唯一来源。
 *
 * `<voicemsg>` 上两个极易混淆的属性（真机实测，同一条 1.6 秒语音，2026-09-20）：
 *
 *   - `voicelength="1600"` → **毫秒时长**。这条语音微信气泡显示 2"（1.6 秒四舍五入）。
 *     **要取的是它。**
 *   - `length="6672"` → **SILK 编码数据的字节数，与时长无关**。
 *     已验证：`wcdb_get_voice_data` 取出的 SILK 恰好是 6672 字节，
 *     解码后为 51200 字节 PCM（1.6 秒）。误取它会算出 6.672 秒，把 2" 显示成 0:07。
 *
 * 换算成秒后**刻意保留小数**（1600ms → 1.6）：在这里取整会把精度永久丢掉，
 * 后面显示层再怎么四舍五入都对不回微信的口径（微信是四舍五入到整秒）。
 *
 * 注：`<videomsg length="...">` 的 `length` 同理是字节数，不是时长。
 */
function parseVoiceDurationSeconds(content: string): number | undefined {
  if (!content || typeof content !== 'string') return undefined
  const decoded = decodeXmlEntities(stripChatroomPrefix(content))
  const rawLength = extractXmlAttribute(decoded, 'voicemsg', 'voicelength')
  if (!rawLength) return undefined
  const milliseconds = Number(rawLength)
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return undefined
  return milliseconds / 1000
}

function parseVideoMessage(content: string): ParsedContent {
  const decoded = decodeXmlEntities(stripChatroomPrefix(content))
  const md5 = normalizeMd5(extractXmlAttribute(decoded, 'videomsg', 'md5'))
  const newMd5 = normalizeMd5(extractXmlAttribute(decoded, 'videomsg', 'newmd5'))
  const rawMd5 = normalizeMd5(extractXmlAttribute(decoded, 'videomsg', 'rawmd5'))
  const byteLength = Number(extractXmlAttribute(decoded, 'videomsg', 'length')) || undefined
  const duration = Number(extractXmlAttribute(decoded, 'videomsg', 'playlength')) || undefined
  const width = Number(extractXmlAttribute(decoded, 'videomsg', 'cdnthumbwidth')) || undefined
  const height = Number(extractXmlAttribute(decoded, 'videomsg', 'cdnthumbheight')) || undefined
  return { type: 'video', md5, newMd5, rawMd5, byteLength, duration, width, height }
}

function parseSystemMessage(content: string): ParsedContent {
  const stripped = stripChatroomPrefix(content)
  const decoded = decodeXmlEntities(stripped)
  const recall = extractRecallMessage(decoded)
  if (recall) {
    return {
      type: 'system',
      content: recall.replacement,
      raw: content,
      recall
    }
  }
  const templateText = extractSysmsgTemplateText(decoded)
  if (templateText) {
    return {
      type: 'system',
      content: templateText,
      raw: content
    }
  }
  const delChatroomMemberText = extractDelChatroomMemberText(decoded)
  if (delChatroomMemberText) {
    return {
      type: 'system',
      content: normalizeSystemText(delChatroomMemberText),
      raw: content
    }
  }
  // <link_list> 里放的是富文本片段（可能含 hidden="1" 的可点击按钮），
  // 不是消息正文；先剥掉再走通用提取，避免把按钮文案当成整条系统消息。
  const withoutLinkList = stripSysmsgLinkList(decoded)
  const plainText =
    extractXmlNodeText(withoutLinkList, 'plain') ||
    extractXmlNodeText(withoutLinkList, 'text') ||
    extractXmlNodeText(withoutLinkList, 'title') ||
    extractXmlValue(withoutLinkList, 'plain') ||
    extractXmlValue(withoutLinkList, 'text') ||
    extractXmlValue(withoutLinkList, 'title') ||
    ''

  const normalized = normalizeSystemText(plainText || fallbackSystemText(withoutLinkList))
  return {
    type: 'system',
    content: normalized || '[系统消息]',
    raw: content
  }
}

function extractRecallMessage(xml: string):
  | {
      targetId?: string
      targetIds?: string[]
      replacement: string
      actor?: string
      sessionId?: string
      recallTime?: number
    }
  | undefined {
  if (!/<revokemsg\b/i.test(xml)) return undefined

  const replacement = normalizeSystemText(
    extractXmlValue(xml, 'replacemsg') ||
      extractXmlNodeText(xml, 'replacemsg') ||
      extractXmlValue(xml, 'content') ||
      extractXmlNodeText(xml, 'content')
  )
  if (!replacement) return undefined

  const actorMatch =
    /^["“](.+?)["”]\s*撤回了一条消息/.exec(replacement) ||
    /^(.+?)\s*撤回了一条消息/.exec(replacement)

  const targetIds = Array.from(
    new Set(
      [
        extractXmlValue(xml, 'newmsgid'),
        extractXmlValue(xml, 'msgid'),
        extractXmlValue(xml, 'clientmsgid')
      ].filter(Boolean)
    )
  )

  return {
    targetId: targetIds[0] || undefined,
    targetIds,
    replacement,
    actor: actorMatch?.[1]?.trim() || undefined,
    sessionId: extractXmlValue(xml, 'session') || undefined,
    recallTime: Number(extractXmlValue(xml, 'revoketime')) || undefined
  }
}

function parseImageMessage(content: string): ParsedContent {
  // 尝试 XML 格式: <img md5="..." aeskey="..."/>
  let md5 = extractXmlAttribute(content, 'img', 'md5') || extractXmlValue(content, 'md5') || ''
  let aeskey =
    extractXmlAttribute(content, 'img', 'aeskey') || extractXmlValue(content, 'aeskey') || undefined
  const encrypVerStr =
    extractXmlAttribute(content, 'img', 'encrypver') || extractXmlValue(content, 'encrypver') || '0'
  let datName = ''

  // 如果 XML 格式解析失败，尝试 JSON 格式
  if (!md5) {
    try {
      const json = JSON.parse(content)
      // 可能是引用消息格式 { type: "...", content: "md5", ... }
      if (
        json.content &&
        typeof json.content === 'string' &&
        /^[a-f0-9]{32}$/i.test(json.content)
      ) {
        md5 = json.content
      } else if (json.md5 && typeof json.md5 === 'string') {
        md5 = json.md5
      }
      if (json.datName && typeof json.datName === 'string') {
        datName = json.datName
      }
      if (json.imageDatName && typeof json.imageDatName === 'string') {
        datName = json.imageDatName
      }
      // 尝试从其他字段获取 aeskey
      if (!aeskey && json.aeskey) {
        aeskey = json.aeskey
      }
      if (!aeskey && json.aeskey_v2) {
        aeskey = json.aeskey_v2
      }
    } catch {
      // 不是 JSON 格式
    }
  }

  const encrypVer = parseInt(encrypVerStr, 10)

  // 企业微信插件的图片消息：message_content 解压后是 `<img aeskey="..." encryver="0"
  // cdnthumburl="..." cdnmidimgurl="..." cdnbigimgurl="..." length="..." hdlength="..."/>`，
  // **没有 md5 属性**（datName 也藏在 packed_info_data 的 protobuf 里，由
  // parseImageDatNameFromRow 从 row 提取）。普通微信图片的 <img> 带 md5，这里按 aeskey
  // 存在与否补判图片身份，避免这类消息被误判成「不支持的消息」。
  if (!md5 && !datName && !aeskey) {
    return { type: 'unknown', raw: content }
  }

  return { type: 'image', md5: md5 || undefined, datName: datName || undefined, aeskey, encrypVer }
}

function parseStickerMessage(content: string): ParsedContent {
  // 表情包消息可能包含 md5 或 url
  const md5 =
    extractXmlAttribute(content, 'emoji', 'md5') ||
    extractXmlValue(content, 'md5') ||
    extractXmlAttribute(content, 'sticker', 'md5') ||
    extractLooseHexMd5(content) ||
    ''
  const url = decodeXmlUrl(
    extractXmlValue(content, 'url') ||
      extractXmlAttribute(content, 'emoji', 'cdnurl') ||
      extractXmlAttribute(content, 'emoji', 'url') ||
      extractXmlAttribute(content, 'emoji', 'thumburl') ||
      extractLooseAttribute(content, 'cdnurl') ||
      extractLooseAttribute(content, 'url') ||
      extractLooseAttribute(content, 'thumburl') ||
      ''
  )
  const thumbUrl = decodeXmlUrl(
    extractXmlAttribute(content, 'emoji', 'thumburl') || extractLooseAttribute(content, 'thumburl')
  )
  const encryptUrl = decodeXmlUrl(
    extractXmlAttribute(content, 'emoji', 'encrypturl') ||
      extractLooseAttribute(content, 'encrypturl')
  )
  const aeskey =
    extractXmlAttribute(content, 'emoji', 'aeskey') ||
    extractLooseAttribute(content, 'aeskey') ||
    undefined

  if (!md5 && !url && !thumbUrl && !encryptUrl) {
    return { type: 'unknown', raw: content }
  }

  return {
    type: 'sticker',
    md5,
    url: url || thumbUrl || undefined,
    thumbUrl: thumbUrl || undefined,
    encryptUrl: encryptUrl || undefined,
    aeskey
  }
}

export function parseStickerMessageFromRow(
  row: Record<string, unknown>,
  content: string
): ParsedContent {
  const supplementalPayload = [
    content,
    pickRowString(row, ['emoji_md5', 'emojiMd5', 'md5']),
    pickRowString(row, ['emoji_cdn_url', 'emojiCdnUrl', 'cdnurl', 'emoji_url', 'emojiUrl']),
    decodeSupplementalPayload(
      pickRowString(row, [
        'packed_info_data',
        'packed_info',
        'packedInfoData',
        'packedInfo',
        'PackedInfoData',
        'PackedInfo',
        'WCDB_CT_packed_info_data',
        'WCDB_CT_packed_info'
      ])
    ),
    decodeSupplementalPayload(pickRowString(row, ['reserved0', 'Reserved0', 'WCDB_CT_reserved0']))
  ]
    .filter(Boolean)
    .join('\n')

  const directMd5 = normalizeMd5(pickRowString(row, ['emoji_md5', 'emojiMd5', 'md5']))
  const directUrl = decodeXmlUrl(
    String(
      pickRowString(row, ['emoji_cdn_url', 'emojiCdnUrl', 'cdnurl', 'emoji_url', 'emojiUrl']) || ''
    )
  )
  const parsed = parseStickerMessage(supplementalPayload)

  if (parsed.type === 'sticker') {
    return {
      ...parsed,
      md5: parsed.md5 || directMd5,
      url: parsed.url || directUrl || undefined
    }
  }

  if (directMd5 || directUrl) {
    return {
      type: 'sticker',
      md5: directMd5,
      url: directUrl || undefined
    }
  }

  return parsed
}

function parseCardMessage(content: string): ParsedContent {
  const username =
    extractXmlValue(content, 'username') || extractXmlValue(content, 'cardUsername') || ''
  const nickname =
    extractXmlValue(content, 'nickname') || extractXmlValue(content, 'cardNickname') || ''
  const avatarUrl =
    extractXmlValue(content, 'avatarUrl') ||
    extractXmlValue(content, 'smallHeadImgUrl') ||
    undefined

  if (!username && !nickname) {
    return { type: 'unknown', raw: content }
  }

  return { type: 'card', username, nickname, avatarUrl }
}

function parseLocationMessage(content: string): ParsedContent {
  const poiname = extractXmlValue(content, 'poiname') || extractXmlValue(content, 'poiName') || ''
  const label = extractXmlValue(content, 'label') || ''

  const latStr =
    extractXmlAttribute(content, 'location', 'x') ||
    extractXmlAttribute(content, 'location', 'latitude') ||
    '0'
  const lngStr =
    extractXmlAttribute(content, 'location', 'y') ||
    extractXmlAttribute(content, 'location', 'longitude') ||
    '0'

  const lat = parseFloat(latStr)
  const lng = parseFloat(lngStr)

  if (!poiname && lat === 0 && lng === 0) {
    return { type: 'unknown', raw: content }
  }

  return { type: 'location', poiname, label, lat, lng }
}

function parseShareMessage(content: string): ParsedContent {
  const appMsgType = extractAppMsgType(content)
  const isFileMessage = appMsgType === '6' || appMsgType === '74'
  if (appMsgType === '19') {
    return parseForwardBundle(content)
  }
  if (!isFileMessage && /<recorditem\b|<dataitem\b/i.test(content)) {
    const forwardBundle = parseForwardBundle(content)
    if (forwardBundle.items.length > 0) return forwardBundle
  }
  if (appMsgType === '47' || /<(?:emoji|sticker|emoticon)\b/i.test(content)) {
    const sticker = parseStickerMessage(content)
    if (sticker.type === 'sticker') return sticker
  }
  if (appMsgType === '57' || content.includes('<refermsg>')) {
    const quote = parseQuoteMessage(content)
    const title = extractXmlValue(content, 'title') || undefined
    return {
      type: 'quote',
      title,
      content: title,
      quotedContent: quote.content || '[引用消息]',
      quotedSender: quote.sender,
      quotedType: quote.type,
      quotedImageMd5: quote.imageMd5,
      quotedImageDatName: quote.imageDatName
    }
  }

  if (appMsgType === '33' || appMsgType === '36') {
    return {
      type: 'miniProgram',
      title: extractXmlValue(content, 'title') || '小程序',
      description: extractXmlValue(content, 'des') || undefined,
      appName:
        extractXmlValue(content, 'sourcedisplayname') ||
        extractXmlValue(content, 'appname') ||
        '小程序',
      iconUrl: decodeXmlUrl(extractXmlValue(content, 'weappiconurl')) || undefined,
      thumbMd5: normalizeMd5(
        extractXmlValue(content, 'cdnthumbmd5') || extractXmlValue(content, 'md5')
      )
    }
  }

  if (appMsgType === '2001') {
    return {
      type: 'redPacket',
      title: extractXmlValue(content, 'title') || '微信红包',
      description: extractXmlValue(content, 'des') || '恭喜发财，大吉大利',
      url: decodeXmlUrl(extractXmlValue(content, 'url')) || undefined
    }
  }

  const articles = parseShareArticles(content)
  const title = articles[0]?.title || decodeXmlEntities(extractXmlValue(content, 'title')) || ''
  const des =
    articles[0]?.description ||
    decodeXmlEntities(extractXmlValue(content, 'des') || extractXmlValue(content, 'desc')) ||
    ''
  const url = articles[0]?.url || decodeXmlUrl(extractXmlValue(content, 'url')) || ''
  const appname =
    decodeXmlEntities(
      extractXmlValue(content, 'appname') ||
        extractXmlValue(content, 'publisher') ||
        extractXmlValue(content, 'appInfo')
    ) || ''
  const typeVal = extractXmlValue(content, 'type') || ''
  const contentWithoutRefer = isFileMessage
    ? content.replace(/<refermsg\b[^>]*>[\s\S]*?<\/refermsg>/gi, '')
    : ''
  const attachScope = isFileMessage
    ? /<appattach\b[^>]*>([\s\S]*?)<\/appattach>/i.exec(contentWithoutRefer)?.[1] || ''
    : ''
  const readFileXmlField = (tag: string): string =>
    (attachScope ? extractXmlValue(attachScope, tag) : '') ||
    extractXmlValue(contentWithoutRefer, tag)
  const fileExt = isFileMessage
    ? readFileXmlField('fileext').trim().replace(/^\.+/, '').toLowerCase() || undefined
    : undefined
  const parsedFileSize = isFileMessage
    ? Number.parseInt(readFileXmlField('totallen') || '0', 10)
    : 0
  const fileSize = parsedFileSize > 0 ? parsedFileSize : undefined
  const fileMd5 = isFileMessage ? normalizeMd5(readFileXmlField('md5')) : undefined

  if (!title && !url) {
    return { type: 'unknown', raw: content }
  }

  return {
    type: 'share',
    title,
    des,
    url,
    appname,
    typeVal,
    ...(fileExt ? { fileExt } : {}),
    ...(fileSize ? { fileSize } : {}),
    ...(fileMd5 ? { fileMd5 } : {}),
    articles: articles.length > 1 ? articles : undefined
  }
}

function parseShareArticles(content: string): ShareArticle[] {
  if (!/<mmreader\b/i.test(content)) return []
  const articles = Array.from(
    content.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi),
    (match) => match[1] || ''
  )
    .map((item): ShareArticle | null => {
      const title = decodeXmlEntities(extractXmlValue(item, 'title'))
      const url = decodeXmlUrl(extractXmlValue(item, 'url'))
      if (!title && !url) return null
      const description = decodeXmlEntities(
        extractXmlValue(item, 'digest') ||
          extractXmlValue(item, 'summary') ||
          extractXmlValue(item, 'des')
      )
      const coverUrl = decodeXmlUrl(
        extractXmlValue(item, 'cover') || extractXmlValue(item, 'cover_1_1')
      )
      return {
        title: title || '公众号文章',
        url,
        description: description || undefined,
        coverUrl: coverUrl || undefined
      }
    })
    .filter((article): article is ShareArticle => Boolean(article))

  const seen = new Set<string>()
  return articles.filter((article) => {
    const key = `${article.url}|${article.title}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function parseForwardBundle(content: string): ForwardBundleContent {
  const normalized = decodeXmlEntities(stripChatroomPrefix(content))
  const title = decodeXmlEntities(extractXmlValue(normalized, 'title')) || '聊天记录'
  const description = decodeXmlEntities(extractXmlValue(normalized, 'des')) || undefined
  const containers = splitBalancedXmlTags(normalized, 'recorditem').map((node) => node.inner)
  const sources = containers.length ? containers : [normalized]
  const items = dedupeForwardedItems(sources.flatMap((source) => parseForwardedItems(source)))
  return { type: 'forwardBundle', title, description, items }
}

/**
 * 按标签嵌套深度提取顶层 XML 元素，避免合并转发套娃（<dataitem> 内嵌套 <recordxml><dataitem>）
 * 时被非贪婪正则在第一个内层 </dataitem> 处截断。
 */
function splitBalancedXmlTags(
  source: string,
  tagName: string
): Array<{ attrs: string; inner: string }> {
  const xml = source || ''
  if (!xml) return []
  const pattern = new RegExp(`<(/?)${tagName}\\b([^>]*)>`, 'gi')
  const result: Array<{ attrs: string; inner: string }> = []
  let match: RegExpExecArray | null
  let depth = 0
  let openStart = -1
  let openEnd = -1
  let openAttrs = ''

  while ((match = pattern.exec(xml)) !== null) {
    const isClosing = match[1] === '/'
    const attrs = match[2] || ''
    const rawTag = match[0] || ''
    const selfClosing = !isClosing && /\/\s*>$/.test(rawTag)

    if (!isClosing) {
      if (depth === 0) {
        openStart = match.index
        openEnd = pattern.lastIndex
        openAttrs = attrs
      }
      if (!selfClosing) {
        depth += 1
      } else if (depth === 0 && openEnd >= 0) {
        result.push({ attrs: openAttrs, inner: '' })
        openStart = -1
        openEnd = -1
        openAttrs = ''
      }
      continue
    }

    if (depth <= 0) continue
    depth -= 1
    if (depth === 0 && openEnd >= 0 && openStart >= 0) {
      result.push({
        attrs: openAttrs,
        inner: xml.slice(openEnd, match.index)
      })
      openStart = -1
      openEnd = -1
      openAttrs = ''
    }
  }
  return result
}

function parseForwardedItems(container: string, depth = 0): ForwardedMessageItem[] {
  if (!container || depth > 8) return []
  const variants: string[] = []
  const pushVariant = (value: string): void => {
    const trimmed = String(value || '').trim()
    if (trimmed && !variants.includes(trimmed)) variants.push(trimmed)
  }

  for (const match of container.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    if (match[1]) {
      pushVariant(match[1])
      pushVariant(decodeXmlEntities(match[1]))
    }
  }
  pushVariant(container)
  pushVariant(decodeXmlEntities(container))

  for (const variant of variants) {
    const dataItemNodes = splitBalancedXmlTags(variant, 'dataitem')
    if (dataItemNodes.length === 0) continue

    const items: ForwardedMessageItem[] = []
    dataItemNodes.forEach((node, index) => {
      const attributes = node.attrs || ''
      const body = node.inner || ''
      const nestedXml = splitBalancedXmlTags(body, 'recordxml')[0]?.inner || ''
      // 剥离嵌套 <recordxml> 后再提取外层字段，防止内层 <dataitem> 的 fullmd5/datadesc/sourcename 泄漏到外层 datatype=17 节点。
      const ownBody = nestedXml
        ? body.replace(/<recordxml\b[^>]*>[\s\S]*<\/recordxml>/i, '')
        : body
      const attrType = /datatype\s*=\s*["']?(\d+)/i.exec(attributes)?.[1]
      const dataId = /dataid\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1] || undefined
      const messageType = Number.parseInt(
        attrType || extractXmlValue(ownBody, 'datatype') || '0',
        10
      )
      const normalizedType = Number.isFinite(messageType) ? messageType : 0
      const sender = decodeXmlEntities(extractXmlValue(ownBody, 'sourcename')) || undefined
      const sourceHeadUrl = decodeXmlUrl(extractXmlValue(ownBody, 'sourceheadurl')) || undefined
      const sentAt = extractXmlValue(ownBody, 'sourcetime') || undefined
      const title = decodeXmlEntities(extractXmlValue(ownBody, 'datatitle')) || undefined
      const description = decodeXmlEntities(
        extractXmlValue(ownBody, 'datadesc') || extractXmlValue(ownBody, 'content')
      )
      const isNestedRecord = normalizedType === 17
      const imageMd5 =
        !isNestedRecord && normalizedType === 2
          ? normalizeMd5(
              extractXmlValue(ownBody, 'fullmd5') ||
                extractXmlValue(ownBody, 'md5') ||
                extractXmlValue(ownBody, 'datamd5')
            )
          : undefined
      const thumbMd5 =
        !isNestedRecord && normalizedType === 2
          ? normalizeMd5(extractXmlValue(ownBody, 'thumbfullmd5'))
          : undefined
      const cdnDataUrl = !isNestedRecord && normalizedType === 2 ? extractXmlValue(ownBody, 'cdndataurl') : ''
      const cdnDataKey = !isNestedRecord && normalizedType === 2 ? extractXmlValue(ownBody, 'cdndatakey') : ''
      const cdnThumbUrl = !isNestedRecord && normalizedType === 2 ? extractXmlValue(ownBody, 'cdnthumburl') : ''
      const cdnThumbKey = !isNestedRecord && normalizedType === 2 ? extractXmlValue(ownBody, 'cdnthumbkey') : ''
      const useDataCdn = Boolean(cdnDataUrl && cdnDataKey)
      const useThumbCdn = !useDataCdn && Boolean(cdnThumbUrl && cdnThumbKey)
      const cdnFileId =
        !isNestedRecord && normalizedType === 2
          ? (useDataCdn ? cdnDataUrl : useThumbCdn ? cdnThumbUrl : cdnDataUrl || cdnThumbUrl) ||
            undefined
          : undefined
      const cdnAesKey =
        !isNestedRecord && normalizedType === 2
          ? (useDataCdn ? cdnDataKey : useThumbCdn ? cdnThumbKey : cdnDataKey || cdnThumbKey) ||
            undefined
          : undefined
      const parsedCdnFileType =
        !isNestedRecord && normalizedType === 2
          ? Number.parseInt(
              extractXmlValue(ownBody, useThumbCdn ? 'thumbfiletype' : 'filetype') || '0',
              10
            )
          : 0
      const cdnFileType =
        Number.isInteger(parsedCdnFileType) && parsedCdnFileType > 0
          ? parsedCdnFileType
          : undefined
      const rawXml =
        !isNestedRecord && normalizedType === 2
          ? `<dataitem${attributes ? ` ${attributes.trim()}` : ''}>${ownBody}</dataitem>`
          : undefined
      const dataSize =
        Number.parseInt(extractXmlValue(ownBody, 'datasize') || '0', 10) || undefined
      const thumbSize =
        Number.parseInt(extractXmlValue(ownBody, 'thumbsize') || '0', 10) || undefined
      const fileExt = extractXmlValue(ownBody, 'fileext') || undefined
      const linkUrl =
        decodeXmlUrl(extractXmlValue(ownBody, 'link') || extractXmlValue(ownBody, 'streamweburl')) ||
        undefined
      const nestedTitle = isNestedRecord
        ? decodeXmlEntities((nestedXml && extractXmlValue(nestedXml, 'title')) || title || '') ||
          '聊天记录'
        : undefined
      const nested =
        isNestedRecord && nestedXml ? parseForwardedItems(nestedXml, depth + 1) : undefined
      const text =
        normalizedType === 2
          ? '[图片]'
          : isNestedRecord
            ? nestedTitle || '[聊天记录]'
            : description || title || forwardedTypeLabel(normalizedType)
      if (!sender && !text && !nested?.length && !imageMd5 && !thumbMd5) return
      items.push({
        messageType: normalizedType,
        sender,
        sourceHeadUrl,
        sentAt,
        text: text || '[消息]',
        title,
        dataId,
        dataIndex: index,
        imageMd5,
        thumbMd5,
        cdnFileId,
        cdnAesKey,
        cdnFileType,
        rawXml,
        dataSize,
        thumbSize,
        fileExt,
        linkUrl,
        nestedTitle,
        nested: nested?.length ? nested : undefined
      })
    })
    if (items.length > 0) return dedupeForwardedItems(items)
  }
  return []
}

export function attachForwardBundleRecordDir(
  bundle: ForwardBundleContent,
  recordDir?: string
): ForwardBundleContent {
  const normalizedDir = String(recordDir || '').trim()
  if (!normalizedDir) return bundle
  const attachItems = (items: ForwardedMessageItem[], depth = 0): ForwardedMessageItem[] => {
    if (depth > 8) return items
    return items.map((item, idx) => {
      const dataIndex = typeof item.dataIndex === 'number' ? item.dataIndex : idx
      const nested = item.nested?.length ? attachItems(item.nested, depth + 1) : item.nested
      if (item.messageType === 2 && !item.imageDatName) {
        return {
          ...item,
          dataIndex,
          imageDatName: `rec:${normalizedDir}:${dataIndex}`,
          ...(nested ? { nested } : {})
        }
      }
      return nested !== item.nested ? { ...item, nested } : item
    })
  }
  return {
    ...bundle,
    recordDir: normalizedDir,
    items: attachItems(bundle.items)
  }
}

export function collectForwardBundleImages(
  bundle: ForwardBundleContent,
  depth = 0
): ForwardedMessageItem[] {
  const result: ForwardedMessageItem[] = []
  const walk = (items: ForwardedMessageItem[], currentDepth: number): void => {
    if (currentDepth > 8) return
    for (const item of items) {
      if (item.nested?.length) {
        walk(item.nested, currentDepth + 1)
        continue
      }
      if (item.messageType === 2) {
        result.push(item)
      }
    }
  }
  walk(bundle.items, depth)
  return result
}

function dedupeForwardedItems(items: ForwardedMessageItem[]): ForwardedMessageItem[] {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = [
      item.messageType,
      item.dataId || '',
      item.dataIndex ?? '',
      item.sender || '',
      item.sentAt || '',
      item.imageMd5 || '',
      item.text
    ].join('|')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function forwardedTypeLabel(messageType: number): string {
  switch (messageType) {
    case 2:
      return '[图片]'
    case 3:
    case 34:
      return '[语音]'
    case 4:
    case 43:
      return '[视频]'
    case 5:
      return '[链接]'
    case 6:
      return '[位置]'
    case 8:
    case 49:
      return '[文件或分享]'
    case 17:
      return '[聊天记录]'
    case 22:
      return '[视频号]'
    case 37:
    case 47:
      return '[表情包]'
    default:
      return '[消息]'
  }
}

function parseQuoteMessage(content: string): {
  content?: string
  sender?: string
  type?: string
  imageMd5?: string
  imageDatName?: string
} {
  const referMsgStart = content.indexOf('<refermsg>')
  const referMsgEnd = content.indexOf('</refermsg>')
  if (referMsgStart === -1 || referMsgEnd === -1) return {}

  const referMsgXml = content.substring(referMsgStart, referMsgEnd + '</refermsg>'.length)
  const displayName = sanitizeQuotedContent(extractXmlValue(referMsgXml, 'displayname'))
  const chatUser = sanitizeQuotedSenderId(extractXmlValue(referMsgXml, 'chatusr'))
  const fromUser = sanitizeQuotedSenderId(extractXmlValue(referMsgXml, 'fromusr'))
  const sender = displayName || chatUser || fromUser || undefined
  const referContent = extractXmlValue(referMsgXml, 'content')
  const referType = extractXmlValue(referMsgXml, 'type')

  switch (referType) {
    case '1':
      return { sender, content: sanitizeQuotedContent(referContent), type: referType }
    case '3': {
      const image = parseImageMessage(referContent)
      return {
        sender,
        content: '[图片]',
        type: referType,
        imageMd5: image.type === 'image' ? image.md5 : undefined,
        imageDatName: image.type === 'image' ? image.datName : undefined
      }
    }
    case '34':
      return { sender, content: '[语音]', type: referType }
    case '43':
      return { sender, content: '[视频]', type: referType }
    case '47':
      return { sender, content: '[表情]', type: referType }
    case '49':
      return {
        sender,
        content: extractXmlValue(referMsgXml, 'title') || '[分享消息]',
        type: referType
      }
    default:
      return {
        sender,
        content: sanitizeQuotedContent(referContent) || '[引用消息]',
        type: referType
      }
  }
}

function extractAppMsgType(content: string): string {
  const appmsgMatch = /<appmsg[\s\S]*?>([\s\S]*?)<\/appmsg>/i.exec(content)
  if (!appmsgMatch) return extractXmlValue(content, 'type')
  const inner = appmsgMatch[1]
    .replace(/<refermsg[\s\S]*?<\/refermsg>/gi, '')
    .replace(/<patMsg[\s\S]*?<\/patMsg>/gi, '')
    .replace(/<weappinfo[\s\S]*?<\/weappinfo>/gi, '')
    .replace(/<appattach[\s\S]*?<\/appattach>/gi, '')
    .replace(/<wcpayinfo[\s\S]*?<\/wcpayinfo>/gi, '')
    .replace(/<findernamecard[\s\S]*?<\/findernamecard>/gi, '')
  const typeMatch = /<type>([\s\S]*?)<\/type>/i.exec(inner)
  return typeMatch?.[1]?.trim() || ''
}

function sanitizeQuotedContent(content: string): string {
  const decoded = String(content || '')
    .replace(/^wxid_[^:\n]+:\s*/i, '')
    .trim()
  if (/^(wxid_[\w-]+|[a-z][a-z0-9_-]{5,})$/i.test(decoded)) return ''
  return decoded
}

function sanitizeQuotedSenderId(value: string): string {
  return decodeXmlEntities(String(value || '')).trim()
}

function stripChatroomPrefix(content: string): string {
  return String(content || '')
    .replace(/^[0-9a-z_-]+@chatroom:\s*/i, '')
    .replace(/^wxid_[^:\n]+:\s*/i, '')
    .trim()
}

function normalizeSystemText(content: string): string {
  return String(content || '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .trim()
}

function parseVoipMessage(content: string): ParsedContent {
  const roomTypeStr = extractXmlValue(content, 'room_type')
  const msg = extractXmlValue(content, 'msg') || ''
  const durationStr = extractXmlValue(content, 'duration') || '0'

  const roomType = roomTypeStr ? parseInt(roomTypeStr, 10) : 0
  const duration = parseInt(durationStr, 10)

  let status = msg
  if (!status) {
    status = roomType === 1 ? '[视频通话]' : '[语音通话]'
  }

  return { type: 'voip', duration, status, roomType }
}

function extractXmlValue(xml: string, tagName: string): string {
  const patterns = [
    new RegExp(`<${tagName}[^>]*><!\\[CDATA\\[([^\\]]*)\\]\\]></${tagName}>`, 'i'),
    new RegExp(`<${tagName}[^>]*><!\\[CDATA\\[([^\\]]*)\\]\\]></${tagName}>`, 'i'),
    new RegExp(`<${tagName}[^>]*>([^<]*)</${tagName}>`, 'i'),
    new RegExp(`${tagName}=["']([^"']*)["']`, 'i')
  ]

  for (const pattern of patterns) {
    const match = xml.match(pattern)
    if (match && match[1]) {
      return match[1].trim()
    }
  }

  return ''
}

function extractXmlAttribute(xml: string, tagName: string, attrName: string): string {
  const pattern = new RegExp(
    `<${tagName}\\b[^>]*?(?:\\s|^)${attrName}\\s*=\\s*["']([^"']*)["']`,
    'i'
  )
  const match = xml.match(pattern)
  return match ? match[1].trim() : ''
}

function extractLooseAttribute(content: string, attrName: string): string {
  const quoted = new RegExp(`${attrName}\\s*=\\s*["']([^"']+)["']`, 'i').exec(content)
  if (quoted?.[1]) return quoted[1].trim()
  const unquoted = new RegExp(`${attrName}\\s*=\\s*([^"']+?)(?=\\s|/|>)`, 'i').exec(content)
  return unquoted?.[1]?.trim() || ''
}

function decodeXmlUrl(value: string): string {
  const normalized = String(value || '')
    .replace(/&amp;/g, '&')
    .trim()
  if (!normalized) return ''
  if (!normalized.includes('%')) return normalized
  try {
    return decodeURIComponent(normalized)
  } catch {
    return normalized
  }
}

function decodeXmlEntities(value: string): string {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function extractXmlNodeText(xml: string, tagName: string): string {
  const match = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i').exec(xml)
  if (!match?.[1]) return ''
  return normalizeSystemText(
    decodeXmlEntities(
      match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ')
    )
  )
}

function fallbackSystemText(xml: string): string {
  return normalizeSystemText(
    decodeXmlEntities(
      String(xml || '')
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/<[^>]+>/g, ' ')
    )
  )
}

function extractDelChatroomMemberText(xml: string): string {
  if (!/<sysmsg[^>]+delchatroommember/i.test(xml)) return ''
  const plainMatch = /<plain[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/plain>/i.exec(xml)
  if (plainMatch?.[1]) return plainMatch[1].trim()
  const textMatch = /<text[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/text>/i.exec(xml)
  if (textMatch?.[1]) return textMatch[1].trim()
  return ''
}

/** 剥掉 <link_list> 区块 —— 其中的文案属于富文本片段，不是消息正文。 */
function stripSysmsgLinkList(xml: string): string {
  return String(xml || '').replace(/<link_list\b[\s\S]*?<\/link_list>/gi, ' ')
}

/**
 * 微信 4.x 起，部分系统消息改成「模板」格式，正文不再写在 <plain> 里。
 *
 * 旧格式（正文就在 <plain>，取到即可）：
 *
 *   <sysmsg type="delchatroommember"><delchatroommember>
 *     <plain><![CDATA["成员昵称"通过扫描你分享的二维码加入群聊]]></plain>
 *     <link><scene>qrcode</scene><text><![CDATA[撤销]]></text>…</link>
 *   </delchatroommember></sysmsg>
 *
 * 新格式（<plain> 变空，正文挪进 <template>，用 $名称$ 引用 <link_list> 里的 link）：
 *
 *   <sysmsg type="sysmsgtemplate"><sysmsgtemplate>
 *     <content_template type="tmpl_type_profilewithrevokeqrcode">
 *       <plain><![CDATA[]]></plain>
 *       <template><![CDATA["$adder$"通过扫描你分享的二维码加入群聊  $revoke$]]></template>
 *       <link_list>
 *         <link name="adder" type="link_profile">
 *           <memberlist><member><nickname><![CDATA[成员昵称]]></nickname></member></memberlist>
 *         </link>
 *         <link name="revoke" type="link_revoke_qrcode" hidden="1">
 *           <title><![CDATA[撤销]]></title>
 *         </link>
 *       </link_list>
 *     </content_template>
 *   </sysmsgtemplate></sysmsg>
 *
 * 两个要点：
 *   1. 正文取自 <template>，其中的 $名称$ 占位符按 <link_list> 的 link name 回填；
 *   2. hidden="1" 的 link 在微信里是可点击按钮，纯文本展示时省略其文案。
 *
 * 漏掉这段会让新格式消息落进通用提取链：<plain> 为空、又没有 <text>，
 * 于是取到 <title> —— 也就是那个隐藏按钮的标题，整条系统消息只剩一个按钮名。
 */
function extractSysmsgTemplateText(xml: string): string {
  if (!/<sysmsgtemplate\b|<content_template\b/i.test(xml)) return ''

  const template = extractXmlNodeText(xml, 'template')
  if (!template) return ''

  const links = new Map<string, { text: string; hidden: boolean }>()
  const linkPattern = /<link\b([^>]*)>([\s\S]*?)<\/link>/gi
  let linkMatch: RegExpExecArray | null
  while ((linkMatch = linkPattern.exec(xml)) !== null) {
    const name = extractXmlValue(linkMatch[1], 'name')
    if (!name) continue
    links.set(name, {
      // title 用于按钮文案，nickname 用于成员展示名，text 作最后兜底。
      text:
        extractXmlNodeText(linkMatch[2], 'title') ||
        extractXmlNodeText(linkMatch[2], 'nickname') ||
        extractXmlNodeText(linkMatch[2], 'text') ||
        '',
      hidden: /hidden\s*=\s*["']1["']/i.test(linkMatch[1])
    })
  }

  const rendered = template.replace(/\$([A-Za-z0-9_]+)\$/g, (_raw, name: string) => {
    const link = links.get(name)
    return link && !link.hidden ? link.text : ''
  })

  return normalizeSystemText(rendered)
}

function normalizeMd5(value: unknown): string | undefined {
  const md5 = String(value || '')
    .trim()
    .toLowerCase()
  return /^[a-f0-9]{32}$/.test(md5) ? md5 : undefined
}

function extractLooseHexMd5(content: string): string | undefined {
  if (!content) return undefined
  const match =
    /(?:emoji|sticker|md5)[^a-fA-F0-9]{0,32}([a-fA-F0-9]{32})/i.exec(content) ||
    /([a-fA-F0-9]{32})/i.exec(content)
  return normalizeMd5(match?.[1] || match?.[0])
}

function decodeSupplementalPayload(raw: unknown): string {
  if (!raw) return ''
  if (typeof raw === 'string' && !/^[a-fA-F0-9]+$/.test(raw.trim())) return raw.trim()
  const buffer = decodePackedInfo(raw)
  if (!buffer || buffer.length === 0) return ''
  const decoded = buffer.toString('utf-8')
  const replacementCount = (decoded.match(/\uFFFD/g) || []).length
  if (replacementCount < decoded.length * 0.2) {
    return decoded.replace(/\uFFFD/g, '')
  }
  return Array.from(buffer)
    .map((byte) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ' '))
    .join('')
}

export function parseImageDatNameFromRow(row: Record<string, unknown>): string | undefined {
  const packed = pickRowString(row, [
    'packed_info_data',
    'packed_info',
    'packedInfoData',
    'packedInfo',
    'PackedInfoData',
    'PackedInfo',
    'WCDB_CT_packed_info_data',
    'WCDB_CT_packed_info',
    'WCDB_CT_PackedInfoData',
    'WCDB_CT_PackedInfo'
  ])
  const buffer = decodePackedInfo(packed)
  if (!buffer || buffer.length === 0) return undefined

  const printable = Array.from(buffer).map((byte) => (byte >= 0x20 && byte <= 0x7e ? byte : 0x20))
  const text = Buffer.from(printable).toString('utf-8')
  const match = /([0-9a-fA-F]{8,})(?:\.t)?\.dat/.exec(text)
  if (match?.[1]) return match[1].toLowerCase()
  const hexMatch = /([0-9a-fA-F]{16,})/.exec(text)
  return hexMatch?.[1]?.toLowerCase()
}

export function parseImageBufferDataUrlFromRow(row: Record<string, unknown>): string | undefined {
  const raw = pickRowString(row, [
    'ImgBuf',
    'imgBuf',
    'img_buf',
    'imageBuffer',
    'image_buffer',
    'thumbBuffer',
    'thumb_buffer',
    'WCDB_CT_img_buf',
    'WCDB_CT_ImgBuf'
  ])
  const buffer = decodeInlineImageBuffer(raw)
  if (!buffer || buffer.length === 0) return undefined
  const mime = detectImageMime(buffer)
  return mime ? `data:${mime};base64,${buffer.toString('base64')}` : undefined
}

function decodeInlineImageBuffer(raw: unknown): Buffer | null {
  if (!raw) return null
  if (Buffer.isBuffer(raw)) return raw
  if (raw instanceof Uint8Array) return Buffer.from(raw)
  if (Array.isArray(raw)) return Buffer.from(raw)
  if (typeof raw === 'object') {
    const record = raw as { buffer?: unknown; data?: unknown }
    return decodeInlineImageBuffer(record.buffer ?? record.data)
  }
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  const dataUrl = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(value)
  const encoded = dataUrl?.[1] || value
  if (!/^[a-z0-9+/]+={0,2}$/i.test(encoded)) return null
  try {
    return Buffer.from(encoded, 'base64')
  } catch {
    return null
  }
}

function detectImageMime(buffer: Buffer): string | undefined {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer.subarray(1, 4).toString('ascii') === 'PNG'
  ) {
    return 'image/png'
  }
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString('ascii'))) {
    return 'image/gif'
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return undefined
}

function pickRowString(row: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key)) return row[key]
    const foundKey = Object.keys(row).find(
      (candidate) => candidate.toLowerCase() === key.toLowerCase()
    )
    if (foundKey) return row[foundKey]
  }
  return undefined
}

function decodePackedInfo(raw: unknown): Buffer | null {
  if (!raw) return null
  if (Buffer.isBuffer(raw)) return raw
  if (raw instanceof Uint8Array) return Buffer.from(raw)
  if (Array.isArray(raw)) return Buffer.from(raw)
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^[a-fA-F0-9]+$/.test(trimmed) && trimmed.length % 2 === 0) {
      try {
        return Buffer.from(trimmed, 'hex')
      } catch {
        // Try base64 below.
      }
    }
    try {
      return Buffer.from(trimmed, 'base64')
    } catch {
      // Unsupported packed_info encoding.
    }
  }
  if (typeof raw === 'object' && raw && Array.isArray((raw as { data?: unknown }).data)) {
    return Buffer.from((raw as { data: number[] }).data)
  }
  return null
}
