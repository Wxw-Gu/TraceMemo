import { describe, expect, it } from 'vitest'
import {
  attachForwardBundleRecordDir,
  collectForwardBundleImages,
  parseMessageContent
} from '../../src/main/message-parser'

describe('message parser', () => {
  it('parses image, voice and sticker messages without confusing their types', () => {
    expect(parseMessageContent('<img md5="0123456789abcdef0123456789abcdef" />', 3)).toMatchObject({
      type: 'image',
      md5: '0123456789abcdef0123456789abcdef'
    })
    expect(parseMessageContent('voice fixture', 34)).toEqual({ type: 'voice' })
    expect(parseMessageContent('', 34)).toEqual({ type: 'voice' })
    expect(
      parseMessageContent(
        '<emoji md5="abcdefabcdefabcdefabcdefabcdefab" cdnurl="https://fixture.invalid/a" />',
        47
      )
    ).toMatchObject({ type: 'sticker', md5: 'abcdefabcdefabcdefabcdefabcdefab' })
  })

  it('reads the WeChat voice length in milliseconds and keeps fractional seconds', () => {
    // 真机实测（2026-09-20）：voicelength 才是毫秒时长，length 是编码数据长度——别取错。
    // 属性值取自一条真机采样的语音（1.6 秒，微信气泡显示 2"）。
    const parsed = parseMessageContent(
      '<msg><voicemsg endflag="1" cancelflag="0" forwardflag="0" voiceformat="4" voicelength="1600" length="6672" bufid="0" /></msg>',
      34
    )
    expect(parsed).toEqual({ type: 'voice', duration: 1.6 })
    // 误取 length 会得到 6.672 秒（把 2" 的语音显示成 0:07）——这条断言就是防这个回归。
    expect(parsed).not.toEqual({ type: 'voice', duration: 6.672 })

    // 微信四舍五入到整秒，取整必须在显示层做，不能在解析层丢精度。
    expect(parseMessageContent('<msg><voicemsg voicelength="4211" /></msg>', 34)).toEqual({
      type: 'voice',
      duration: 4.211
    })
  })

  it('leaves the voice duration undefined when the payload is missing or unusable', () => {
    expect(parseMessageContent('', 34)).toEqual({ type: 'voice' })
    expect(parseMessageContent('voice fixture', 34)).toEqual({ type: 'voice' })
    expect(parseMessageContent('<msg><voicemsg voiceformat="4" /></msg>', 34)).toEqual({
      type: 'voice'
    })
    expect(parseMessageContent('<msg><voicemsg voicelength="0" /></msg>', 34)).toEqual({
      type: 'voice'
    })
    expect(parseMessageContent('<msg><voicemsg voicelength="abc" /></msg>', 34)).toEqual({
      type: 'voice'
    })
  })

  it('keeps video metadata when WeChat omits every MD5 field', () => {
    const parsed = parseMessageContent(
      '<msg><videomsg length="6402169" playlength="30" cdnthumbwidth="224" cdnthumbheight="398" aeskey="25201cc658042689d1ad6747cea2b240" rawmd5="" /></msg>',
      43
    )

    expect(parsed).toEqual({
      type: 'video',
      md5: undefined,
      newMd5: undefined,
      rawMd5: undefined,
      byteLength: 6402169,
      duration: 30,
      width: 224,
      height: 398
    })
  })

  it('parses merged forwards and preserves nested visible text', () => {
    const parsed = parseMessageContent(
      '<appmsg><type>19</type><title>转发多条内容</title><recorditem><dataitem datatype="1"><sourcename>测试成员</sourcename><datadesc>脱敏内容</datadesc></dataitem></recorditem></appmsg>',
      49
    )
    expect(parsed.type).toBe('forwardBundle')
    if (parsed.type === 'forwardBundle') {
      expect(parsed.title).toBe('转发多条内容')
      expect(parsed.items.map((item) => item.text).join(' ')).toContain('脱敏内容')
    }
  })

  it('parses forwarded images (datatype=2), nested forwards (datatype=17), and attaches Rec dir refs', () => {
    const xml = `<msg><appmsg><type>19</type><title>群聊的聊天记录</title><recorditem><![CDATA[<recordinfo><title>群聊的聊天记录</title><datalist count="2"><dataitem datatype="2" dataid="img-1"><sourcename>张三</sourcename><sourcetime>2026-01-02 10:00</sourcetime><fullmd5>0123456789abcdef0123456789abcdef</fullmd5><thumbfullmd5>fedcba9876543210fedcba9876543210</thumbfullmd5><datasize>204800</datasize><thumbsize>8192</thumbsize></dataitem><dataitem datatype="17" dataid="nest-1"><sourcename>成员A</sourcename><datatitle>内层聊天记录</datatitle><recordxml><recordinfo><title>内层聊天记录</title><datalist count="2"><dataitem datatype="1" dataid="inner-1"><sourcename>成员B</sourcename><datadesc>内层文本消息</datadesc></dataitem><dataitem datatype="2" dataid="inner-2"><sourcename>成员B</sourcename><fullmd5>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</fullmd5></dataitem></datalist></recordinfo></recordxml></dataitem></datalist></recordinfo>]]></recorditem></appmsg></msg>`
    const parsed = parseMessageContent(xml, 49)
    expect(parsed.type).toBe('forwardBundle')
    if (parsed.type === 'forwardBundle') {
      const attached = attachForwardBundleRecordDir(parsed, 'fixture-rec-0001')
      expect(attached.recordDir).toBe('fixture-rec-0001')
      expect(attached.items).toHaveLength(2)
      expect(attached.items[0]).toMatchObject({
        messageType: 2,
        sender: '张三',
        text: '[图片]',
        dataIndex: 0,
        imageMd5: '0123456789abcdef0123456789abcdef',
        thumbMd5: 'fedcba9876543210fedcba9876543210',
        imageDatName: 'rec:fixture-rec-0001:0',
        dataSize: 204800,
        thumbSize: 8192
      })
      expect(attached.items[1]).toMatchObject({
        messageType: 17,
        nestedTitle: '内层聊天记录'
      })
      expect(attached.items[1].imageMd5).toBeUndefined()
      expect(attached.items[1].thumbMd5).toBeUndefined()
      expect(attached.items[1].nested).toHaveLength(2)
      expect(attached.items[1].nested?.[0]).toMatchObject({
        messageType: 1,
        sender: '成员B',
        text: '内层文本消息'
      })
      expect(attached.items[1].nested?.[1]).toMatchObject({
        messageType: 2,
        text: '[图片]',
        imageMd5: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        imageDatName: 'rec:fixture-rec-0001:1'
      })
      expect(collectForwardBundleImages(attached)).toHaveLength(2)
    }
  })

  it('extracts paired CDN params and filetype for forwarded images', () => {
    const xml = `<msg><appmsg><type>19</type><title>群聊的聊天记录</title><recorditem><![CDATA[<recordinfo><datalist count="2"><dataitem datatype="2" dataid="img-a"><sourcename>张三</sourcename><cdndataurl>3057_data</cdndataurl><cdndatakey>11111111111111111111111111111111</cdndatakey><cdnthumburl>3057_thumb</cdnthumburl><cdnthumbkey>22222222222222222222222222222222</cdnthumbkey><fullmd5>0123456789abcdef0123456789abcdef</fullmd5><filetype>1</filetype><thumbfiletype>3</thumbfiletype></dataitem><dataitem datatype="2" dataid="img-b"><sourcename>李四</sourcename><cdndataurl>3057_no_key</cdndataurl><cdnthumburl>3057_thumb_only</cdnthumburl><cdnthumbkey>33333333333333333333333333333333</cdnthumbkey><thumbfullmd5>fedcba9876543210fedcba9876543210</thumbfullmd5><thumbfiletype>3</thumbfiletype></dataitem></datalist></recordinfo>]]></recorditem></appmsg></msg>`
    const parsed = parseMessageContent(xml, 49)
    expect(parsed.type).toBe('forwardBundle')
    if (parsed.type === 'forwardBundle') {
      expect(parsed.items[0]).toMatchObject({
        cdnFileId: '3057_data',
        cdnAesKey: '11111111111111111111111111111111',
        cdnFileType: 1
      })
      expect(parsed.items[1]).toMatchObject({
        cdnFileId: '3057_thumb_only',
        cdnAesKey: '33333333333333333333333333333333',
        cdnFileType: 3
      })
    }
  })

  it.each([
    ['6', '测试附件.pdf'],
    ['74', '发送中的附件.zip']
  ])(
    'keeps file app message type %s when attachment metadata contains record tags',
    (typeVal, title) => {
      const parsed = parseMessageContent(
        `<appmsg><type>${typeVal}</type><title>${title}</title><des>1 MB</des><appattach><recorditem>legacy metadata</recorditem><dataitem datatype="8"><datatitle>${title}</datatitle></dataitem></appattach></appmsg>`,
        49
      )

      expect(parsed).toMatchObject({
        type: 'share',
        title,
        typeVal
      })
    }
  )

  it('extracts fileExt, fileSize, and fileMd5 from file appmsg XML', () => {
    const parsed = parseMessageContent(
      '<msg><appmsg><type>6</type><title>测试报告.md</title><appname>微信电脑版</appname><appattach><totallen>13003</totallen><fileext>md</fileext><cdnattachurl>3057_fixture</cdnattachurl><aeskey>11111111111111111111111111111111</aeskey></appattach><md5>0123456789abcdef0123456789abcdef</md5></appmsg></msg>',
      49
    )
    expect(parsed).toMatchObject({
      type: 'share',
      title: '测试报告.md',
      appname: '微信电脑版',
      typeVal: '6',
      fileExt: 'md',
      fileSize: 13003,
      fileMd5: '0123456789abcdef0123456789abcdef'
    })
  })

  it('decodes XML entities in file titles used for attachment lookup', () => {
    const parsed = parseMessageContent(
      '<appmsg><type>6</type><title>Check-in Voucher （Samabe Bali Suites &amp; Villas）.pdf</title></appmsg>',
      49
    )

    expect(parsed).toMatchObject({
      type: 'share',
      title: 'Check-in Voucher （Samabe Bali Suites & Villas）.pdf',
      typeVal: '6'
    })
  })

  it('does not classify empty incidental record metadata as a merged forward', () => {
    const parsed = parseMessageContent(
      '<appmsg><type>5</type><title>普通分享</title><recorditem>legacy metadata</recorditem></appmsg>',
      49
    )

    expect(parsed).toMatchObject({ type: 'share', title: '普通分享', typeVal: '5' })
  })

  it('preserves every article in a public-account multi-article message', () => {
    const parsed = parseMessageContent(
      `<appmsg><type>5</type><appname>长江日报</appname><mmreader><category count="3"><item><title><![CDATA[女子吃酒席时意外发现]]></title><url><![CDATA[https://mp.weixin.qq.com/a]]></url><cover><![CDATA[https://img.test/a.jpg]]></cover></item><item><title>霍尔木兹海峡开放临时协议</title><digest>国际油价短期走势</digest><url>https://mp.weixin.qq.com/b</url></item><item><title>东野圭吾新作</title><url>https://mp.weixin.qq.com/c</url></item></category></mmreader></appmsg>`,
      49
    )

    expect(parsed).toMatchObject({ type: 'share', appname: '长江日报' })
    if (parsed.type === 'share') {
      expect(parsed.articles).toHaveLength(3)
      expect(parsed.articles?.map((article) => article.title)).toEqual([
        '女子吃酒席时意外发现',
        '霍尔木兹海峡开放临时协议',
        '东野圭吾新作'
      ])
    }
  })

  it('uses the quoted group member id instead of the chatroom id', () => {
    const parsed = parseMessageContent(
      '<appmsg><type>57</type><title>回复内容</title><refermsg><type>1</type><fromusr>123456789@chatroom</fromusr><chatusr>wxid_fixture_member</chatusr><content>被引用内容</content></refermsg></appmsg>',
      49
    )

    expect(parsed).toMatchObject({
      type: 'quote',
      quotedSender: 'wxid_fixture_member',
      quotedContent: '被引用内容'
    })
  })

  it('renders the templated join-group notice instead of its hidden button label', () => {
    // 微信 4.x 的 sysmsgtemplate：<plain> 为空、正文在 <template> 里用 $名称$ 引用 link，
    // hidden="1" 的 link 是可点击按钮，不应作为正文。
    const parsed = parseMessageContent(
      [
        '<sysmsg type="sysmsgtemplate">',
        '<sysmsgtemplate><content_template type="tmpl_type_profilewithrevokeqrcode">',
        '<plain><![CDATA[]]></plain>',
        '<template><![CDATA["$adder$"通过扫描你分享的二维码加入群聊  $revoke$]]></template>',
        '<link_list>',
        '<link name="adder" type="link_profile"><memberlist><member>',
        '<username><![CDATA[wxid_fixture_member]]></username>',
        '<nickname><![CDATA[成员昵称]]></nickname>',
        '</member></memberlist></link>',
        '<link name="revoke" type="link_revoke_qrcode" hidden="1">',
        '<title><![CDATA[撤销]]></title>',
        '</link>',
        '</link_list>',
        '</content_template></sysmsgtemplate></sysmsg>'
      ].join(''),
      10000
    )

    expect(parsed).toMatchObject({
      type: 'system',
      content: '"成员昵称"通过扫描你分享的二维码加入群聊'
    })
  })

  it('keeps parsing the legacy delchatroommember join-group notice', () => {
    const parsed = parseMessageContent(
      [
        '<sysmsg type="delchatroommember"><delchatroommember>',
        '<plain><![CDATA["成员昵称"通过扫描你分享的二维码加入群聊  ]]></plain>',
        '<text><![CDATA["成员昵称"通过扫描你分享的二维码加入群聊  ]]></text>',
        '<link><scene>qrcode</scene><text><![CDATA[  撤销]]></text>',
        '<memberlist><username><![CDATA[wxid_fixture_member]]></username></memberlist>',
        '</link>',
        '</delchatroommember></sysmsg>'
      ].join(''),
      10000
    )

    expect(parsed).toMatchObject({
      type: 'system',
      content: '"成员昵称"通过扫描你分享的二维码加入群聊'
    })
  })

  it('uses an explicit unknown type for unsupported messages', () => {
    expect(parseMessageContent('opaque fixture payload', 999)).toEqual({
      type: 'unknown',
      raw: 'opaque fixture payload',
      messageType: 999
    })
  })
})
