/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const fs = require('fs')
const path = require('path')

function applyGroupMemoryFixtureData(fixture, baseSec, formatDateTime) {
  fixture.contacts = [
    {
      m_nsUsrName: 'group_regular@chatroom',
      m_nsNickName: '产品测试群',
      md5: 'group-regular-md5',
      type: 'group'
    },
    {
      m_nsUsrName: 'group_hiking@chatroom',
      m_nsNickName: '周末徒步测试群',
      md5: 'group-hiking-md5',
      type: 'group'
    },
    {
      m_nsUsrName: 'corp_team@qy_g',
      m_nsNickName: '企业测试群',
      md5: 'group-corp-md5',
      type: 'group'
    },
    {
      m_nsUsrName: 'filehelper',
      m_nsNickName: '文件传输助手',
      md5: 'file-helper-md5',
      type: 'user'
    }
  ]

  fixture.faces = {}
  for (const [i, name] of ['Owl', 'Penguin', 'Parrot', 'Zebra', 'Eagle'].entries()) {
    const file = '/Library/User Pictures/Animals/' + name + '.heic'
    const image = path.join(process.env.WXE_E2E_USER_DATA, name + '.jpeg')
    if (fs.existsSync(file))
      require('node:child_process').execFileSync('/usr/bin/sips', [
        '-s',
        'format',
        'jpeg',
        '-Z',
        '100',
        file,
        '--out',
        image
      ])
    fixture.faces['wxid_member_' + (i + 1)] = fs.existsSync(image)
      ? 'data:image/jpeg;base64,' + fs.readFileSync(image).toString('base64')
      : 'data:image/png;base64,' +
        fs.readFileSync(path.resolve('resources/icon.png')).toString('base64')
  }
  const groupAMessages = [
    [
      'gm-90',
      'wxid_member_1',
      '张三',
      baseSec - 5600,
      '我在苏州做后端开发，最近用 Rust 写自己的效率工具。'
    ],
    ['gm-91', 'wxid_member_3', '王五', baseSec - 5400, '我住上海，周末常去江边拍鸟。'],
    [
      'gm-92',
      'wxid_member_4',
      '测试成员甲',
      baseSec - 5200,
      '线下聚会上我带了自己烘的咖啡豆，最近在筹备开咖啡店。'
    ],
    ['gm-93', 'wxid_member_5', '测试成员乙', baseSec - 5100, '我在杭州做产品设计，周末攀岩。'],
    ['gm-101', 'wxid_member_2', '李四', baseSec - 3600, '今天还是老规矩，「开饭」就是发测试包了。'],
    ['gm-102', 'wxid_member_2', '李四', baseSec - 600, '这周五 16:00 封版，17:00 在群里发测试包。'],
    ['gm-103', 'wxid_member_1', '张三', baseSec - 480, '我用的是 M1 Pro，Mac 包可以发我测。'],
    ['gm-104', 'wxid_member_1', '张三', baseSec - 360, '先给我复现步骤，日志有需要我再找你要。'],
    [
      'gm-105',
      'wxid_member_1',
      '张三',
      baseSec - 360,
      '如果有录屏也可以一起带上，半分钟以内就行。'
    ],
    [
      'gm-106',
      'wxid_member_3',
      '王五',
      baseSec - 240,
      '如果打包来不及，是不是要改到周五 18:00 发测试包？'
    ],
    [
      'gm-107',
      'wxid_member_1',
      '张三',
      baseSec - 120,
      '我平时只喝冰美式，周末常去周边徒步拍照；周五几点开测来着？'
    ]
  ]

  const groupBMessages = [
    ['gm-201', 'wxid_member_2', '李四', baseSec - 1200, '周六早上七点半，地铁站 B 口集合。'],
    ['gm-202', 'wxid_member_1', '张三', baseSec - 900, '这次我带相机，只想走缓坡线拍日出。']
  ]

  const toMsg = ([id, senderId, name, createTime, content], idx, roomId) => ({
    id,
    localId: idx + 1,
    from: 'user',
    type: '普通文本',
    datetime: formatDateTime(createTime),
    content,
    img: fixture.faces[senderId],
    isSender: false,
    name,
    senderId,
    createTime,
    sessionId: roomId,
    contentData: { type: 'text', content }
  })

  fixture.messages = {
    'group-regular-md5': groupAMessages.map((m, i) => toMsg(m, i, 'group_regular@chatroom')),
    'group-hiking-md5': groupBMessages.map((m, i) => toMsg(m, i, 'group_hiking@chatroom')),
    'group-corp-md5': [
      toMsg(
        ['gm-301', 'wxid_member_1', '张三', baseSec - 60, '企业测试群普通消息'],
        0,
        'corp_team@qy_g'
      )
    ],
    'file-helper-md5': [
      toMsg(['gm-401', 'filehelper', '文件传输助手', baseSec - 30, '私聊测试消息'], 0, 'filehelper')
    ]
  }
}

function registerGroupMemoryFixtureHandlers(handle, fixture, userData, nowMs) {
  const { BrowserWindow } = require('electron')
  const statePath = path.join(userData, 'group-memory-e2e-state.json')
  const baseSec = Math.floor(nowMs / 1000)
  let sendCallCount = 0

  const broadcast = (channel, payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload)
      }
    }
  }

  const defaultMemberModules = [
    { kind: 'communication', enabled: true, label: '沟通偏好' },
    { kind: 'interest', enabled: true, label: '兴趣话题' },
    { kind: 'skill', enabled: true, label: '技能与设备' },
    { kind: 'commitment', enabled: true, label: '近期约定' }
  ]
  const defaultGroupModules = [
    { kind: 'group_rule', enabled: true, label: '群内约定' },
    { kind: 'glossary', enabled: true, label: '群梗词典' },
    { kind: 'collaboration', enabled: true, label: '协作习惯' }
  ]

  const createInitialState = () => ({
    accountKey: 'wxid_fixture_self',
    settingsVersion: 1,
    enabledByConv: {
      'group-regular-md5': false,
      'group-hiking-md5': true
    },
    preflightCacheKeys: {},
    tasks: [],
    entries: [
      {
        id: 'gm-entry-comm',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'member', senderId: 'wxid_member_1' }
        },
        kind: 'communication',
        summary: '排查问题时，先看复现步骤，需要时再补日志。',
        origin: 'extract',
        review: 'confirmed',
        allowReply: true,
        locked: false,
        pinned: false,
        evidence: [
          {
            anchorMessageId: 'gm-104',
            sentAtMs: (baseSec - 360) * 1000,
            senderId: 'wxid_member_1',
            sourceFingerprint: 'fp-104'
          }
        ],
        lastEvidenceAtMs: (baseSec - 360) * 1000,
        revision: 1,
        createdAtMs: nowMs - 300_000,
        updatedAtMs: nowMs - 300_000
      },
      {
        id: 'gm-entry-skill',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'member', senderId: 'wxid_member_1' }
        },
        kind: 'skill',
        summary: '使用 M1 Pro，可以帮忙测试 Mac 版。',
        origin: 'extract',
        review: 'confirmed',
        allowReply: false,
        locked: false,
        pinned: false,
        evidence: [
          {
            anchorMessageId: 'gm-103',
            sentAtMs: (baseSec - 480) * 1000,
            senderId: 'wxid_member_1',
            sourceFingerprint: 'fp-103'
          }
        ],
        lastEvidenceAtMs: (baseSec - 480) * 1000,
        revision: 1,
        createdAtMs: nowMs - 300_000,
        updatedAtMs: nowMs - 300_000
      },
      {
        id: 'gm-entry-group-17',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'group' }
        },
        kind: 'group_rule',
        summary: '本周五 16:00 封版，17:00 在群里发测试包。',
        origin: 'extract',
        review: 'confirmed',
        allowReply: true,
        locked: false,
        pinned: true,
        evidence: [
          {
            anchorMessageId: 'gm-102',
            sentAtMs: (baseSec - 600) * 1000,
            senderId: 'wxid_member_2',
            sourceFingerprint: 'fp-102'
          }
        ],
        lastEvidenceAtMs: (baseSec - 600) * 1000,
        expiresAtMs: nowMs + 86_400_000 * 2,
        revision: 1,
        createdAtMs: nowMs - 200_000,
        updatedAtMs: nowMs - 200_000
      },
      {
        id: 'gm-entry-group-glossary',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'group' }
        },
        kind: 'glossary',
        summary: '群内黑话「开饭」特指打包完成并在群内分发测试安装包。',
        origin: 'extract',
        review: 'pending',
        allowReply: false,
        locked: false,
        pinned: false,
        evidence: [
          {
            anchorMessageId: 'gm-101',
            sentAtMs: (baseSec - 3600) * 1000,
            senderId: 'wxid_member_2',
            sourceFingerprint: 'fp-101'
          }
        ],
        lastEvidenceAtMs: (baseSec - 3600) * 1000,
        revision: 1,
        createdAtMs: nowMs - 150_000,
        updatedAtMs: nowMs - 150_000
      },
      {
        id: 'gm-entry-group-collab',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'group' }
        },
        kind: 'collaboration',
        summary: '提报问题默认附复现步骤与 30 秒以内录屏，按需再补完整日志。',
        origin: 'extract',
        review: 'confirmed',
        allowReply: true,
        locked: false,
        pinned: false,
        evidence: [
          {
            anchorMessageId: 'gm-105',
            sentAtMs: (baseSec - 360) * 1000,
            senderId: 'wxid_member_1',
            sourceFingerprint: 'fp-105'
          }
        ],
        lastEvidenceAtMs: (baseSec - 360) * 1000,
        revision: 1,
        createdAtMs: nowMs - 140_000,
        updatedAtMs: nowMs - 140_000
      },
      {
        id: 'gm-entry-group-conflict',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'group' }
        },
        kind: 'group_rule',
        summary: '提议如果打包来不及改到周五 18:00 发测试包。',
        origin: 'extract',
        review: 'conflict',
        allowReply: false,
        locked: false,
        pinned: false,
        isProposal: true,
        conflictWithId: 'gm-entry-group-17',
        evidence: [
          {
            anchorMessageId: 'gm-106',
            sentAtMs: (baseSec - 240) * 1000,
            senderId: 'wxid_member_3',
            sourceFingerprint: 'fp-106'
          }
        ],
        lastEvidenceAtMs: (baseSec - 240) * 1000,
        revision: 1,
        createdAtMs: nowMs - 100_000,
        updatedAtMs: nowMs - 100_000
      },
      {
        id: 'gm-entry-hiking-group',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-hiking-md5',
          subject: { type: 'group' }
        },
        kind: 'group_rule',
        summary: '本周六 07:30 在地铁站 B 口集合。',
        origin: 'extract',
        review: 'confirmed',
        allowReply: true,
        locked: false,
        pinned: true,
        evidence: [
          {
            anchorMessageId: 'gm-201',
            sentAtMs: (baseSec - 1200) * 1000,
            senderId: 'wxid_member_2',
            sourceFingerprint: 'fp-201'
          }
        ],
        lastEvidenceAtMs: (baseSec - 1200) * 1000,
        revision: 1,
        createdAtMs: nowMs - 200_000,
        updatedAtMs: nowMs - 200_000
      }
    ],
    tags: [
      {
        id: 'gm-tag-1',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'member', senderId: 'wxid_member_1' }
        },
        name: '先看步骤',
        source: 'auto',
        entryId: 'gm-entry-comm',
        locked: false,
        createdAtMs: nowMs - 300_000,
        updatedAtMs: nowMs - 300_000
      },
      {
        id: 'gm-tag-2',
        scope: {
          accountKey: 'wxid_fixture_self',
          conversationKey: 'group-regular-md5',
          subject: { type: 'member', senderId: 'wxid_member_1' }
        },
        name: '抓虫搭子',
        source: 'manual',
        locked: true,
        createdAtMs: nowMs - 280_000,
        updatedAtMs: nowMs - 280_000
      }
    ]
  })

  const state = fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
    : createInitialState()
  const engineFile = path.join(userData, 'profile.cjs')
  require('esbuild').buildSync({
    entryPoints: [path.resolve('src/main/group-memory/profile.ts')],
    bundle: true,
    platform: 'node',
    outfile: engineFile
  })
  const { profilePlan, organize, reassess } = require(engineFile)
  const key = 'group-regular-md5'
  const groupSample = state.entries.find((e) => e.id === 'gm-entry-group-glossary')
  const sample = state.entries.find((e) => e.id === 'gm-entry-skill')
  const facts = [
    ['glossary', '开饭', '「开饭」是发测试包的暗号。'],
    ['glossary', '工资低的先下班', '「工资低的先下班」是大家提前收工时的自嘲。'],
    ['glossary', '今天收入零元', '「今天收入零元」是群友晒副业进度的开场白。'],
    ['collaboration', 'AI 编程', '常聊 AI 编程工具和代码补全。'],
    ['collaboration', '设备', '大家会分享显卡装机方案。'],
    ['group_rule', '发版约定', '每周五统一公布下一周的测试安排。'],
    ['group_rule', '线下聚会', '周末线下聚会办成了，大家带着自己的作品来交流。']
  ]
  const makeEntry = (base, id, topic, summary, person, at, kind) => ({
    ...base,
    id,
    summary,
    kind,
    suggestedTag: topic,
    evidence: [{ ...base.evidence[0], senderId: person, anchorMessageId: id, sentAtMs: at }],
    lastEvidenceAtMs: at
  })
  const messages = fixture.messages[key]
  for (let i = 0; i < 519; i++) {
    const [kind, topic, original] = facts[i % facts.length]
    const variant = [
      '发测试包的时候会喊「开饭」。',
      '群友说「工资低的先下班」自嘲。',
      '晒副业进度时会说「今天收入零元」。',
      '常聊 AI 写代码和自动补全。',
      '大家爱聊 GPU 和攒机。',
      original,
      original
    ]
    const summary = Math.floor(i / facts.length) % 2 === 0 ? original : variant[i % facts.length]
    const person = 'wxid_member_' + ((Math.floor(i / facts.length) % 3) + 1)
    const at = nowMs - (i + 1) * 3600000
    const id = 'gm-old-' + i
    if (!state.entries.some((e) => e.id === id))
      state.entries.push(makeEntry(groupSample, id, topic, summary, person, at, kind))
    messages.unshift({
      ...messages[0],
      id,
      content: summary,
      contentData: { type: 'text', content: summary },
      createTime: at / 1000,
      senderId: person,
      name: ['张三', '李四', '王五'][Math.floor(i / facts.length) % 3]
    })
  }
  const extra = [
    [1, '苏州', '在苏州做后端开发。', 'skill', 'gm-90'],
    [1, 'Rust', '最近在用 Rust 写自己的效率工具。', 'commitment', 'gm-90'],
    [1, '摄影', '周末喜欢徒步拍照。', 'interest', 'gm-107'],
    [3, '摄影', '住在上海，周末常去江边拍鸟。', 'interest', 'gm-91'],
    [4, '咖啡', '最近在筹备开咖啡店。', 'commitment', 'gm-92'],
    [5, '攀岩', '杭州产品设计师，周末攀岩。', 'skill', 'gm-93']
  ]
  for (const [n, tag, summary, kind, msg] of extra) {
    const person = 'wxid_member_' + n
    const e = makeEntry(sample, msg + tag, tag, summary, person, nowMs - 6000000, kind)
    e.scope = { ...sample.scope, subject: { type: 'member', senderId: person } }
    e.evidence[0].anchorMessageId = msg
    if (!state.entries.some((x) => x.id === e.id)) state.entries.push(e)
  }
  const demo = process.env.WXE_ATLAS_DEMO === '1'
  const atlasRows = [
    [
      '青岚',
      '深圳湾观鸟哨兵',
      '常去深圳湾拍海鸥，最近在整理观鸟手册。',
      '海边蹲点',
      '周末约群友在红树林记录候鸟。',
      '下一站'
    ],
    [
      '方糖',
      '面包发酵观察员',
      '在家研究天然酵母，开了家周末面包店。',
      '烤箱日志',
      '常给群友分享酸面包配方。',
      '招牌配方'
    ],
    [
      '小池',
      '后端排障队长',
      '做后端开发，擅长排查数据库慢查询。',
      '救场技能',
      '最近在开发一个性能分析工具。',
      '工具箱'
    ],
    [
      '冬瓜',
      '球场约局人',
      '周三组织羽毛球双打，负责订场。',
      '固定开局',
      '喜欢研究球拍穿线磅数。',
      '装备研究'
    ],
    [
      '云朵',
      '像素造城师',
      '在开发像素游戏，负责绘制城镇地图。',
      '城建进度',
      '在群里征集旅店名字。',
      '命名现场'
    ],
    [
      '星野',
      '露营咖啡师',
      '每次露营都带手冲壶，喜欢浅烘咖啡。',
      '帐篷咖啡馆',
      '常分享山地徒步路线。',
      '路书'
    ],
    [
      '海盐',
      '屋顶种植家',
      '在屋顶种了番茄和罗勒，最近开始收成。',
      '丰收季',
      '喜欢做罗勒青酱。',
      '厨房去向'
    ],
    [
      '小栀',
      '剧场赶场人',
      '每个月去看音乐剧，常分享首演观感。',
      '剧场日历',
      '负责组织群友看剧。',
      '拼场搭子'
    ],
    [
      '阿北',
      '夜空追光者',
      '擅长拍摄星轨，正在制作延时摄影短片。',
      '深夜工程',
      '经常提醒群友流星雨时间。',
      '观星闹钟'
    ],
    [
      '南枝',
      '古籍修补匠',
      '学习古籍修复，最近在研究纸张染色。',
      '修复现场',
      '长期收集手工纸样。',
      '抽屉收藏'
    ]
  ]
  if (demo) {
    const out = path.join(userData, 'card.cjs')
    require('esbuild').buildSync({
      entryPoints: [path.resolve('src/main/group-memory/card.ts')],
      platform: 'node',
      external: ['electron'],
      bundle: true,
      outfile: out
    })
    const { renderFriendCard } = require(out)
    handle('group-memory:card', renderFriendCard)
  }
  const profiles = new Map()
  const profileStore = {
    profiles: () => profiles,
    saveProfile: (scope, data) => profiles.set(scope.subject.senderId || '__group__', data),
    listEntries: (scope) =>
      state.entries.filter(
        (e) =>
          e.scope.conversationKey === scope.conversationKey &&
          e.scope.subject.senderId === scope.subject.senderId
      ),
    getEffectiveSettings: () => ({ enabled: true })
  }
  const mockModel = {
    chat: async ({ messages }) => {
      const { clusters, mode } = JSON.parse(messages[1].content)
      if (demo) {
        const row = atlasRows.find((r) => clusters.some((c) => c.facts.includes(r[2])))
        const items = clusters.filter((c) => row || !/[「“]/.test(c.facts[0])).slice(0, 3)
        const first = items.find((c) => c.facts[0] === row?.[2]) || items[0]
        const lead = row
          ? [
              '一到深圳湾就举起镜头拍海鸥',
              '周末开面包店，平日研究天然酵母',
              '数据库慢查询是拿手活',
              '周三的羽毛球场总由他订',
              '负责像素游戏里的城镇地图',
              '露营也要带上手冲壶',
              '屋顶番茄和罗勒到了收成季',
              '每月看音乐剧，还会分享首演观感',
              '把星轨拍成延时摄影短片',
              '从古籍修复钻研到纸张染色'
            ][atlasRows.indexOf(row)]
          : '周五封版，群里等着发测试包。'
        return {
          success: true,
          data: JSON.stringify({
            version: 1,
            title: row?.[1] || '下班后的小型发布会',
            titleIds: [first.id],
            impression: lead,
            sources: [first.id],
            tags: row
              ? [
                  [
                    '海鸥',
                    '面包',
                    '后端',
                    '羽毛球',
                    '像素',
                    '咖啡',
                    '番茄',
                    '音乐剧',
                    '星轨',
                    '古籍'
                  ][atlasRows.indexOf(row)]
                ]
              : [],
            blocks: items.map((c, i) => ({
              kind: ['story', 'signature', 'timeline'][i],
              text: c.facts[0],
              title: row
                ? c.facts.includes(row[2])
                  ? row[3]
                  : row[5]
                : /封版/.test(c.facts[0])
                  ? '周五发布倒计时'
                  : /聚会/.test(c.facts[0])
                    ? '从线上约到线下'
                    : '下周怎么测',
              ids: [c.id]
            }))
          })
        }
      }
      const ids = clusters
        .filter(
          (c) =>
            c.facts.join('').includes(mode === 'group' ? '下班' : '苏州') ||
            c.facts.join('').includes(mode === 'group' ? '测试包' : 'Rust') ||
            (mode === 'group' && c.facts.join('').includes('AI 编程'))
        )
        .map((c) => c.id)
      return {
        success: true,
        data: JSON.stringify({
          impression:
            mode === 'group'
              ? '聊 AI 编程，也聊下班，喊开饭就是发测试包。'
              : '苏州后端开发，最近用 Rust 写自己的效率工具。',
          sources: ids,
          tags:
            mode === 'group' ? ['AI 编程', '下班', '开饭', '显卡'] : ['苏州', '后端开发', 'Rust'],
          cards: clusters.map((c) => ({
            ids: [c.id],
            text: c.facts.join('').includes('「开饭」') ? '群里喊开饭，就是发测试包。' : c.facts[0],
            section: c.section
          }))
        })
      }
    }
  }
  const grants = new Set()
  handle('group-memory:profile', async (req) => {
    if (req.action === 'grant')
      grants[req.enabled ? 'add' : 'delete'](req.extensionId + '/' + req.permission)
    if (req.action === 'grants' || req.action === 'grant') return { grants: [...grants] }
    const scope = { ...req, accountKey: state.accountKey }
    const entries = profileStore.listEntries(scope)
    const profile = profiles.get(req.subject.senderId || '__group__')
    const plan = profilePlan(entries, scope, nowMs, profile)
    if (req.action === 'organize')
      await organize(profileStore, mockModel, scope, nowMs, () => true, req.digest)
    if (req.action === 'favorite')
      profileStore.saveProfile(scope, { ...plan.profile, favorite: req.enabled })
    if (req.action === 'manual')
      profileStore.saveProfile(scope, { ...plan.profile, manual: req.text })
    return {
      matches: [],
      clusters: plan.clusters,
      count: entries.length,
      digest: plan.digest,
      calls: plan.calls,
      tokens: plan.tokens,
      destination: '本地测试模型',
      cost: '费用未知'
    }
  })
  const persist = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2))

  const buildSettingsSnapshot = (conversationKey, senderId) => {
    const enabled = Boolean(state.enabledByConv[conversationKey])
    return {
      accountKey: state.accountKey,
      conversationKey,
      ...(senderId ? { senderId } : {}),
      account: {},
      group: { enabled },
      effective: {
        settingsVersion: state.settingsVersion,
        enabled,
        rangePreset: '30d',
        customStartMs: null,
        customEndMs: null,
        depth: 'standard',
        strategy: 'smart',
        refineTopics: [
          'hobbies',
          'work_study',
          'skills',
          'communication',
          'catchphrases',
          'entertainment',
          'lifestyle',
          'recent_updates',
          'milestones',
          'commitments',
          'preferences_taboos',
          'group_role'
        ],
        groupRefineTopics: [
          'agreements',
          'rules',
          'memes',
          'conclusions',
          'events',
          'collaboration_habits',
          'glossary_terms',
          'project_progress'
        ],
        customPrompt: '',
        maxAiCallsPerRun: 200,
        batchTokenBudget: 3072,
        smartSelectBudget: 60,
        taskBudget: {
          executeAllPlanned: true,
          maxAiCalls: null,
          maxTotalTokens: null,
          maxCostAmount: null,
          concurrency: 1,
          requestIntervalMs: 150,
          maxRetriesPerBatch: 2
        },
        comprehensiveConfig: {
          minMessageCount: 20,
          maxMembers: 20,
          whitelistSenderIds: [],
          blacklistSenderIds: [],
          onlyActiveMembers: true,
          includeGroupMemory: true
        },
        memberModules: defaultMemberModules,
        groupModules: defaultGroupModules,
        extractProvider: null,
        previewProvider: null,
        staleReviewDays: 90,
        excludeFromAnalysis: false,
        forbidReplyReference: false,
        canExtract: enabled,
        canUseInReply: enabled,
        sources: {
          enabled: 'group',
          rangePreset: 'builtin',
          depth: 'builtin',
          strategy: 'builtin',
          refineTopics: 'builtin',
          customPrompt: 'builtin',
          maxAiCallsPerRun: 'builtin',
          batchTokenBudget: 'builtin',
          memberModules: 'builtin',
          groupModules: 'builtin',
          extractProvider: 'builtin',
          previewProvider: 'builtin',
          staleReviewDays: 'builtin',
          excludeFromAnalysis: 'builtin',
          forbidReplyReference: 'builtin'
        }
      }
    }
  }

  const membersByConv = {
    'group-regular-md5': [
      { senderId: 'wxid_member_4', displayName: '测试成员甲', messageCount: 201, tags: [] },
      { senderId: 'wxid_member_5', displayName: '测试成员乙', messageCount: 98, tags: [] },
      {
        senderId: 'wxid_member_1',
        displayName: '张三',
        groupNickname: '张三',
        avatar: '',
        messageCount: 3117,
        activeDays: 26
      },
      {
        senderId: 'wxid_member_2',
        displayName: '李四',
        groupNickname: '李四',
        avatar: '',
        messageCount: 752,
        activeDays: 19
      },
      {
        senderId: 'wxid_member_3',
        displayName: '王五',
        groupNickname: '王五',
        avatar: '',
        messageCount: 390,
        activeDays: 12
      }
    ],
    'group-hiking-md5': [
      {
        senderId: 'wxid_member_1',
        displayName: '张三',
        groupNickname: '张三',
        avatar: '',
        messageCount: 38,
        activeDays: 9
      },
      {
        senderId: 'wxid_member_2',
        displayName: '李四',
        groupNickname: '李四',
        avatar: '',
        messageCount: 54,
        activeDays: 8
      }
    ]
  }

  handle('e2e:getSendCallCount', () => sendCallCount)
  handle('wechat-personal:send', () => {
    sendCallCount += 1
    throw new Error('E2E 禁发哨兵拦截')
  })

  handle('db:getMessagesAround', (userMd5, messageId) => {
    const list = fixture.messages[userMd5] || []
    const found = list.some((m) => m.id === messageId)
    return { messages: list, found, radiusSeconds: 3600, truncated: false }
  })

  if (demo) {
    membersByConv[key] = atlasRows.map(([displayName, , a, t, b, u], i) => {
      const senderId = 'atlas_' + i
      for (const [n, text, title] of [
        [0, a, t],
        [1, b, u]
      ]) {
        const entry = makeEntry(
          sample,
          senderId + '_' + n,
          title,
          text,
          senderId,
          nowMs - (n + 1) * 86400000,
          'skill'
        )
        entry.scope = { ...sample.scope, subject: { type: 'member', senderId } }
        state.entries.push(entry)
      }
      return { senderId, displayName, messageCount: 120 + i * 13, tags: [] }
    })
  }
  handle('group-memory:getOverview', (conversationKey) => {
    const contact = fixture.contacts.find((c) => c.md5 === conversationKey)
    const enabled = Boolean(state.enabledByConv[conversationKey])
    const baseMembers = membersByConv[conversationKey] || []
    const entries = enabled
      ? state.entries.filter((e) => e.scope.conversationKey === conversationKey)
      : []
    const groupEntries = entries.filter((e) => e.scope.subject.type === 'group')
    return {
      accountKey: state.accountKey,
      conversationKey,
      groupName: contact?.m_nsNickName || '产品测试群',
      settings: buildSettingsSnapshot(conversationKey),
      members: baseMembers.map((m) => {
        const mEntries = entries.filter(
          (e) => e.scope.subject.type === 'member' && e.scope.subject.senderId === m.senderId
        )
        return {
          ...m,
          profile: profilePlan(
            mEntries,
            {
              conversationKey,
              accountKey: state.accountKey,
              subject: { type: 'member', senderId: m.senderId }
            },
            nowMs,
            profiles.get(m.senderId)
          ).profile,
          statsFreshness: 'fresh',
          entryCount: mEntries.length,
          pendingCount: mEntries.filter((e) => e.review === 'pending' || e.review === 'conflict')
            .length,
          tags: enabled
            ? state.tags.filter(
                (t) =>
                  t.scope.conversationKey === conversationKey &&
                  t.scope.subject.senderId === m.senderId
              )
            : [],
          isFormerMember: false,
          excludeFromAnalysis: false,
          forbidReplyReference: false
        }
      }),
      lastViewedSenderId: baseMembers[0]?.senderId || null,
      groupEntryCount: groupEntries.length,
      groupPendingCount: groupEntries.filter(
        (e) => e.review === 'pending' || e.review === 'conflict'
      ).length,
      statsFreshness: 'fresh'
    }
  })

  handle('group-memory:getSubjectDetail', async ({ conversationKey, subject }) => {
    const enabled = Boolean(state.enabledByConv[conversationKey])
    const entries = enabled
      ? state.entries.filter(
          (e) =>
            e.scope.conversationKey === conversationKey &&
            e.scope.subject.type === subject.type &&
            (subject.type === 'group' || e.scope.subject.senderId === subject.senderId)
        )
      : []
    const tags =
      enabled && subject.type === 'member'
        ? state.tags.filter(
            (t) =>
              t.scope.conversationKey === conversationKey &&
              t.scope.subject.senderId === subject.senderId
          )
        : []
    const member =
      subject.type === 'member'
        ? (membersByConv[conversationKey] || []).find((m) => m.senderId === subject.senderId)
        : undefined
    const scope = { accountKey: state.accountKey, conversationKey, subject }
    if (
      enabled &&
      (demo || subject.senderId === 'wxid_member_1') &&
      !profiles.has(subject.senderId || '__group__')
    )
      await organize(profileStore, mockModel, scope, nowMs, () => true)
    const profile = profilePlan(
      entries,
      scope,
      nowMs,
      profiles.get(subject.senderId || '__group__')
    ).profile
    const impression = profile.impression
      ? { summary: profile.impression, sourceEntryIds: profile.sources, updatedAtMs: nowMs }
      : null
    return {
      accountKey: state.accountKey,
      conversationKey,
      subject,
      ...(member
        ? {
            member: {
              ...member,
              statsFreshness: 'fresh',
              entryCount: entries.length,
              pendingCount: entries.filter((e) => e.review === 'pending' || e.review === 'conflict')
                .length,
              tags,
              isFormerMember: false,
              excludeFromAnalysis: false,
              forbidReplyReference: false
            }
          }
        : {}),
      impression,
      profile,
      entries: reassess(entries),
      tags,
      settings: buildSettingsSnapshot(
        conversationKey,
        subject.type === 'member' ? subject.senderId : undefined
      )
    }
  })

  handle('group-memory:resolveEvidence', ({ conversationKey, entryId }) => {
    const entry = state.entries.find((e) => e.id === entryId)
    if (!entry) return []
    const list = fixture.messages[conversationKey] || []
    return entry.evidence.map((ev) => {
      const msg = list.find((m) => m.id === ev.anchorMessageId)
      if (!msg) return { evidence: ev, status: 'unavailable', reason: '原消息未找到' }
      return {
        evidence: ev,
        status: 'verified',
        senderName: msg.name,
        text: msg.content,
        messageRef: `${conversationKey}:${ev.anchorMessageId}`
      }
    })
  })

  handle('group-memory:saveSettings', ({ conversationKey, patch }) => {
    if (typeof patch?.enabled === 'boolean') {
      state.enabledByConv[conversationKey] = patch.enabled
    }
    state.settingsVersion += 1
    persist()
    return buildSettingsSnapshot(conversationKey)
  })

  handle('group-memory:confirmEntry', ({ entryId }) => {
    const entry = state.entries.find((e) => e.id === entryId)
    if (entry) {
      entry.review = 'confirmed'
      entry.revision += 1
      persist()
    }
    return entry
  })

  handle('group-memory:confirmEntriesBatch', ({ entryIds = [] }) => {
    const confirmed = []
    for (const id of entryIds) {
      const entry = state.entries.find((e) => e.id === id)
      if (entry && (entry.review === 'pending' || entry.review === 'conflict')) {
        entry.review = 'confirmed'
        entry.revision += 1
        confirmed.push(entry)
      }
    }
    persist()
    return confirmed
  })

  handle('group-memory:repairZeroOutputHistory', () => ({
    resetMessageCount: 0,
    clearedRunCount: 0
  }))

  handle('group-memory:setAllowReply', ({ entryId, allowReply }) => {
    const entry = state.entries.find((e) => e.id === entryId)
    if (entry) {
      entry.allowReply = Boolean(allowReply)
      entry.revision += 1
      persist()
    }
    return entry
  })

  handle(
    'group-memory:inspectReplyContext',
    ({ conversationKey, senderId, ignoredEntryIds = [] }) => {
      const ignored = new Set(ignoredEntryIds)
      const eligible = state.entries.filter(
        (e) =>
          e.scope.conversationKey === conversationKey &&
          e.review === 'confirmed' &&
          e.allowReply &&
          !ignored.has(e.id) &&
          (e.scope.subject.type === 'group' || e.scope.subject.senderId === senderId)
      )
      const facts = eligible
        .filter((e) => e.scope.subject.type === 'group')
        .slice(0, 1)
        .map((e, idx) => ({
          refKey: `g${idx + 1}`,
          entryId: e.id,
          subjectType: 'group',
          kind: e.kind,
          summary: e.summary,
          anchorMessageId: e.evidence[0]?.anchorMessageId,
          sentAtMs: e.evidence[0]?.sentAtMs,
          score: 8
        }))
      const preferences = eligible
        .filter((e) => e.scope.subject.type === 'member')
        .slice(0, 1)
        .map((e, idx) => ({
          refKey: `p${idx + 1}`,
          entryId: e.id,
          subjectType: 'member',
          kind: e.kind,
          summary: e.summary,
          anchorMessageId: e.evidence[0]?.anchorMessageId,
          sentAtMs: e.evidence[0]?.sentAtMs,
          score: 7
        }))
      return {
        accountKey: state.accountKey,
        conversationKey,
        senderId,
        settingsVersion: state.settingsVersion,
        facts,
        preferences,
        totalChars: [...facts, ...preferences].reduce((sum, item) => sum + item.summary.length, 0),
        excludedReasons: {}
      }
    }
  )

  handle('group-memory:generateReplyPreview', (request) => {
    const ignored = new Set(request.ignoredEntryIds || [])
    const eligible = state.entries.filter(
      (e) =>
        e.scope.conversationKey === request.conversationKey &&
        e.review === 'confirmed' &&
        e.allowReply &&
        !ignored.has(e.id) &&
        (e.scope.subject.type === 'group' || e.scope.subject.senderId === request.senderId)
    )
    const facts = eligible
      .filter((e) => e.scope.subject.type === 'group')
      .slice(0, 1)
      .map((e, idx) => ({
        refKey: `g${idx + 1}`,
        entryId: e.id,
        subjectType: 'group',
        kind: e.kind,
        summary: e.summary,
        anchorMessageId: e.evidence[0]?.anchorMessageId,
        sentAtMs: e.evidence[0]?.sentAtMs,
        score: 8
      }))
    const preferences = eligible
      .filter((e) => e.scope.subject.type === 'member')
      .slice(0, 1)
      .map((e, idx) => ({
        refKey: `p${idx + 1}`,
        entryId: e.id,
        subjectType: 'member',
        kind: e.kind,
        summary: e.summary,
        anchorMessageId: e.evidence[0]?.anchorMessageId,
        sentAtMs: e.evidence[0]?.sentAtMs,
        score: 7
      }))
    const baselineDraft = '具体时间还需要跟群里再确认一下，可以先看一下测试清单。'
    const parts = []
    if (facts.length) parts.push('周五 17:00 群里发测试包。')
    if (preferences.length) parts.push('先看复现步骤就行，日志需要时再补。')
    const memoryDraft = parts.length ? parts.join('') : baselineDraft
    return {
      status: 'completed',
      context: {
        accountKey: state.accountKey,
        conversationKey: request.conversationKey,
        senderId: request.senderId,
        settingsVersion: state.settingsVersion,
        facts,
        preferences,
        totalChars: [...facts, ...preferences].reduce((sum, item) => sum + item.summary.length, 0),
        excludedReasons: {}
      },
      destination: {
        configured: true,
        isLocal: true,
        providerId: 'mock-local',
        providerName: '本机模拟模型',
        modelId: 'mock-chat',
        modelName: 'Mock Chat',
        willSendExternal: false
      },
      identicalInput: parts.length === 0,
      modelCallCount: parts.length === 0 ? 1 : request.reuseBaselineDraft ? 1 : 2,
      baselineDraft: request.reuseBaselineDraft || baselineDraft,
      memoryDraft,
      baselineReused: Boolean(request.reuseBaselineDraft)
    }
  })

  const buildPreflightResult = (request, fromCache) => {
    const excluded = new Set(request?.excludedCandidateIds || [])
    const allCandidates = [
      {
        unitId: 'u-1',
        anchorMessageIds: ['gm-103'],
        sentAtMs: (baseSec - 480) * 1000,
        atLabel: '2026-12-24 09:52',
        authorAlias: 'p1',
        text: '我用的是 M1 Pro，Mac 包可以发我测。',
        score: 82,
        bucketLabel: '12月第4周',
        topicHint: '设备环境',
        mentionCount: 2,
        hasSemanticShift: false,
        estimatedTokens: 46
      },
      {
        unitId: 'u-2',
        anchorMessageIds: ['gm-104', 'gm-105'],
        sentAtMs: (baseSec - 360) * 1000,
        atLabel: '2026-12-24 09:54',
        authorAlias: 'p1',
        text: '先给我复现步骤，日志有需要我再找你要，如果有录屏也可以一起带上，半分钟以内就行。',
        score: 91,
        bucketLabel: '12月第4周',
        topicHint: '沟通习惯',
        mentionCount: 3,
        hasSemanticShift: false,
        estimatedTokens: 78
      },
      {
        unitId: 'u-3',
        anchorMessageIds: ['gm-107'],
        sentAtMs: (baseSec - 120) * 1000,
        atLabel: '2026-12-24 09:58',
        authorAlias: 'p1',
        text: '我平时只喝冰美式，周末常去周边徒步拍照。',
        score: 87,
        bucketLabel: '12月第4周',
        topicHint: '饮食与户外',
        mentionCount: 2,
        hasSemanticShift: false,
        estimatedTokens: 52
      }
    ].filter((c) => !excluded.has(c.unitId))

    const targetSenderId =
      request.subject?.type === 'member' ? request.subject.senderId : 'wxid_member_1'
    const resolvedTargetName =
      request.scopeMode === 'comprehensive'
        ? '产品测试群 · 全群综合（3 位达标成员 + 本群公共）'
        : request.subject?.type === 'group'
          ? '产品测试群 · 本群公共记忆'
          : targetSenderId === 'wxid_member_2'
            ? '李四'
            : '张三'

    return {
      accountKey: state.accountKey,
      conversationKey: request.conversationKey,
      groupName: '产品测试群',
      targetDisplayName: resolvedTargetName,
      subject: request.subject,
      scopeMode: request.scopeMode || 'member',
      strategy: request?.override?.strategy || 'full',
      depth: request?.override?.depth || 'standard',
      rangePreset: request?.override?.rangePreset || '30d',
      startMs: nowMs - 30 * 86_400_000,
      endMs: nowMs,
      allowedKinds: ['communication', 'skill', 'interest', 'commitment'],
      refineTopics: request?.override?.refineTopics || ['hobbies', 'skills', 'communication'],
      customPrompt: request?.override?.customPrompt || '',
      limit: 6,
      groupTotalMessages: 100000,
      memberTotalMessages: 3117,
      alreadyAnalyzedCount: 0,
      filteredOutCount: 1669,
      validCandidateCount: 1448,
      selectedForAiCount: Math.max(0, 1448 - excluded.size),
      remainingUnanalyzedCount: 0,
      scannedMessages: 100000,
      eligibleTextCount: 3117,
      cappedAt: 1448,
      truncated: false,
      participantCount: 1,
      estimatedBatches: 18,
      estimatedInputTokens: 48600,
      estimatedOutputTokens: 8100,
      estimatedCalls: 18,
      maxAiCallsPerRun: 25,
      dynamicBatchTokenBudget: 3072,
      estimatedCostLabel: '费用未知',
      estimatedDurationSec: 45,
      fromCache,
      sourcePath: 'stream_fallback',
      coverageGaps: [],
      statsFreshness: 'fresh',
      destination: {
        configured: true,
        isLocal: true,
        providerId: 'mock-local',
        providerName: '本机模拟模型',
        modelId: 'mock-chat',
        modelName: 'Mock Chat',
        willSendExternal: false,
        contextWindowTokens: 65536
      },
      samplePayloads: allCandidates.map((c) => ({
        authorAlias: c.authorAlias,
        at: c.atLabel,
        text: c.text
      })),
      previewCandidates: allCandidates,
      resumableTask: null
    }
  }

  handle('group-memory:preflightExtract', (request) => buildPreflightResult(request, false))

  // 真实主进程级异步后台任务与进度流模拟（测试关闭弹窗附着、缓存命中、连续执行、全局任务中心、实时落库）
  handle('group-memory:listBackgroundTasks', (conversationKey) => {
    if (!conversationKey) return state.tasks
    return state.tasks.filter((t) => t.conversationKey === conversationKey)
  })

  handle('group-memory:getBackgroundTask', (taskId) => {
    return state.tasks.find((t) => t.taskId === taskId) || null
  })

  handle('group-memory:startPreflightTask', (request) => {
    const scopeMode = request.scopeMode || 'member'
    const cacheKey = `${request.conversationKey}:${scopeMode}:${request.subject?.senderId || '__group__'}`
    const existingPrecheck = state.tasks.find(
      (t) => t.conversationKey === request.conversationKey && t.status === 'prechecking'
    )
    if (existingPrecheck && !request.forceRefreshPreflight) {
      return existingPrecheck
    }

    const fromCache = Boolean(state.preflightCacheKeys[cacheKey]) && !request.forceRefreshPreflight
    const taskId = `gm-bg-task-${Date.now()}`
    const preflightData = buildPreflightResult(request, fromCache)

    const targetSenderId =
      request.subject?.type === 'member' ? request.subject.senderId : 'wxid_member_1'
    const resolvedTargetName =
      scopeMode === 'comprehensive'
        ? '产品测试群 · 全群综合'
        : request.subject?.type === 'group'
          ? '产品测试群 · 本群公共记忆'
          : targetSenderId === 'wxid_member_2'
            ? '李四'
            : '张三'

    if (fromCache) {
      const readyTask = {
        taskId,
        accountKey: state.accountKey,
        conversationKey: request.conversationKey,
        groupName: '产品测试群',
        scopeMode,
        subject: request.subject,
        targetDisplayName: resolvedTargetName,
        strategy: request?.override?.strategy || 'full',
        depth: request?.override?.depth || 'standard',
        rangePreset: request?.override?.rangePreset || '30d',
        startMs: nowMs - 30 * 86_400_000,
        endMs: nowMs,
        status: 'ready',
        currentPhaseLabel: '已恢复本地预检缓存，确认后即可连续提炼',
        percent: 100,
        processedBatches: 0,
        totalBatches: 18,
        analyzedMessages: 0,
        plannedMessages: 1448,
        remainingMessages: 1448,
        unselectedHistoryMessages: 0,
        createdCount: 0,
        updatedCount: 0,
        evolvedCount: 0,
        duplicateCount: 0,
        conflictCount: 0,
        pendingReviewCount: 0,
        newTagCount: 0,
        callsUsed: 0,
        maxCalls: 25,
        tokensUsed: 0,
        maxTokens: null,
        failedBatchCount: 0,
        startedAtMs: nowMs,
        updatedAtMs: nowMs,
        elapsedMs: 12,
        estimatedRemainingMs: 0,
        preflight: preflightData,
        diagnostics: {
          rawScannedCount: 100000,
          preliminaryFilteredCount: 3117,
          submittedToAiCount: 1448,
          aiActualCalls: 0,
          aiRawReturnCount: 0,
          jsonParseSuccessCount: 0,
          jsonParseFailCount: 0,
          schemaValidCount: 0,
          evidenceValidCount: 0,
          filteredItemCount: 0,
          filterReasons: {},
          duplicateCount: 0,
          dbWrittenCount: 0,
          frontendVisibleCount: 2
        },
        canResume: false,
        canRetryFailed: false
      }
      state.tasks = [readyTask, ...state.tasks.filter((t) => t.taskId !== taskId)]
      persist()
      return readyTask
    }

    const preflightProgress = {
      taskId,
      conversationKey: request.conversationKey,
      scopeMode,
      subject: request.subject,
      stage: 'scoring_value',
      stageIndex: 7,
      totalStages: 10,
      stageLabel: '消息价值评分与去重',
      percent: 63,
      scannedMessages: 63280,
      totalMessages: 100000,
      memberMessages: 1980,
      filteredMessages: 1120,
      validCandidates: 860,
      elapsedMs: 8600,
      estimatedRemainingMs: 5000,
      fromCache: false
    }

    const task = {
      taskId,
      accountKey: state.accountKey,
      conversationKey: request.conversationKey,
      groupName: '产品测试群',
      scopeMode,
      subject: request.subject,
      targetDisplayName: resolvedTargetName,
      strategy: request?.override?.strategy || 'full',
      depth: request?.override?.depth || 'standard',
      rangePreset: request?.override?.rangePreset || '30d',
      startMs: nowMs - 30 * 86_400_000,
      endMs: nowMs,
      status: 'prechecking',
      currentPhaseLabel: '消息价值评分与去重',
      percent: 63,
      processedBatches: 0,
      totalBatches: 18,
      analyzedMessages: 0,
      plannedMessages: 1448,
      remainingMessages: 1448,
      unselectedHistoryMessages: 0,
      createdCount: 0,
      updatedCount: 0,
      evolvedCount: 0,
      duplicateCount: 0,
      conflictCount: 0,
      pendingReviewCount: 0,
      newTagCount: 0,
      callsUsed: 0,
      maxCalls: 25,
      tokensUsed: 0,
      maxTokens: null,
      failedBatchCount: 0,
      startedAtMs: nowMs,
      updatedAtMs: nowMs,
      elapsedMs: 8600,
      estimatedRemainingMs: 5000,
      preflightProgress,
      preflight: null,
      diagnostics: {
        rawScannedCount: 63280,
        preliminaryFilteredCount: 1980,
        submittedToAiCount: 0,
        aiActualCalls: 0,
        aiRawReturnCount: 0,
        jsonParseSuccessCount: 0,
        jsonParseFailCount: 0,
        schemaValidCount: 0,
        evidenceValidCount: 0,
        filteredItemCount: 0,
        filterReasons: {},
        duplicateCount: 0,
        dbWrittenCount: 0,
        frontendVisibleCount: 2
      },
      canResume: false,
      canRetryFailed: false
    }

    state.tasks = [task, ...state.tasks]
    broadcast('group-memory:preflightProgress', preflightProgress)
    broadcast('group-memory:taskUpdated', task)

    setTimeout(() => {
      state.preflightCacheKeys[cacheKey] = true
      task.status = 'ready'
      task.percent = 100
      task.currentPhaseLabel = '本地预检已完成，确认后即可连续提炼'
      task.preflight = preflightData
      task.diagnostics.rawScannedCount = 100000
      task.diagnostics.preliminaryFilteredCount = 3117
      task.diagnostics.submittedToAiCount = 1448
      persist()
      broadcast('group-memory:taskUpdated', task)
    }, 1800)

    return task
  })

  let pendingRuns
  handle('e2e:holdGroupMemoryRuns', () => {
    pendingRuns = []
  })
  handle('e2e:finishGroupMemoryRuns', () => {
    const runs = pendingRuns
    pendingRuns = undefined
    for (const finish of runs) finish()
    return runs.length
  })
  handle('group-memory:startBackgroundExtractTask', ({ request, preflightTaskId }) => {
    const targetSenderId =
      request.subject?.type === 'member' ? request.subject.senderId : 'wxid_member_1'
    const resolvedTargetName =
      request.scopeMode === 'comprehensive'
        ? '产品测试群 · 全群综合'
        : request.subject?.type === 'group'
          ? '产品测试群 · 本群公共记忆'
          : targetSenderId === 'wxid_member_2'
            ? '李四'
            : '张三'
    let task = state.tasks.find((t) => t.taskId === preflightTaskId)
    if (!task) {
      task = {
        taskId: `gm-bg-run-${Date.now()}`,
        accountKey: state.accountKey,
        conversationKey: request.conversationKey,
        groupName: '产品测试群',
        scopeMode: request.scopeMode || 'member',
        subject: request.subject,
        targetDisplayName: resolvedTargetName,
        strategy: 'full',
        depth: 'standard',
        rangePreset: '30d',
        startMs: nowMs - 30 * 86_400_000,
        endMs: nowMs
      }
      state.tasks.unshift(task)
    }

    // 第 7 批中间进度快照（供连续提炼进度条与后台任务中心真实截图）
    Object.assign(task, {
      status: 'running',
      currentPhaseLabel: '正在提炼第 8 / 18 批消息…',
      percent: 38.9,
      processedBatches: 7,
      totalBatches: 18,
      analyzedMessages: 563,
      plannedMessages: 1448,
      remainingMessages: 885,
      unselectedHistoryMessages: 0,
      createdCount: 2,
      updatedCount: 1,
      evolvedCount: 1,
      duplicateCount: 6,
      conflictCount: 0,
      pendingReviewCount: 3,
      newTagCount: 2,
      callsUsed: 7,
      maxCalls: 25,
      tokensUsed: 19420,
      maxTokens: null,
      failedBatchCount: 0,
      elapsedMs: 14200,
      estimatedRemainingMs: 22300,
      diagnostics: {
        rawScannedCount: 100000,
        preliminaryFilteredCount: 3117,
        submittedToAiCount: 1448,
        aiActualCalls: 7,
        aiRawReturnCount: 10,
        jsonParseSuccessCount: 7,
        jsonParseFailCount: 0,
        schemaValidCount: 10,
        evidenceValidCount: 10,
        filteredItemCount: 0,
        filterReasons: {},
        duplicateCount: 6,
        dbWrittenCount: 4,
        frontendVisibleCount: 4
      },
      canResume: false,
      canRetryFailed: false
    })
    persist()
    broadcast('group-memory:taskUpdated', task)

    // 模拟后台连续多批次自动完成并真实写入对应目标成员的待确认记忆
    const finish = () => {
      if (task.status === 'cancelled' || task.status === 'paused') return
      const entrySubject =
        request.subject?.type === 'group'
          ? { type: 'group' }
          : { type: 'member', senderId: targetSenderId }
      const newEntries = [
        {
          id: `gm-entry-coffee-pending-${targetSenderId}`,
          scope: {
            accountKey: state.accountKey,
            conversationKey: request.conversationKey,
            subject: entrySubject
          },
          kind: 'interest',
          summary: '日常习惯只喝冰美式，周末常去周边徒步摄影。',
          suggestedTag: '冰美式徒步',
          origin: 'extract',
          review: 'pending',
          allowReply: false,
          locked: false,
          pinned: false,
          evidence: [
            {
              anchorMessageId: 'gm-107',
              sentAtMs: (baseSec - 120) * 1000,
              senderId: targetSenderId,
              sourceFingerprint: 'fp-107'
            }
          ],
          lastEvidenceAtMs: (baseSec - 120) * 1000,
          revision: 1,
          createdAtMs: nowMs,
          updatedAtMs: nowMs
        },
        {
          id: `gm-entry-record-pending-${targetSenderId}`,
          scope: {
            accountKey: state.accountKey,
            conversationKey: request.conversationKey,
            subject: entrySubject
          },
          kind: 'communication',
          summary: '反馈问题可附带 30 秒以内的复现录屏。',
          suggestedTag: '短录屏反馈',
          origin: 'extract',
          review: 'pending',
          allowReply: false,
          locked: false,
          pinned: false,
          evidence: [
            {
              anchorMessageId: 'gm-105',
              sentAtMs: (baseSec - 360) * 1000,
              senderId: targetSenderId,
              sourceFingerprint: 'fp-105'
            }
          ],
          lastEvidenceAtMs: (baseSec - 360) * 1000,
          revision: 1,
          createdAtMs: nowMs,
          updatedAtMs: nowMs
        }
      ]
      for (const ne of newEntries) {
        if (!state.entries.some((e) => e.id === ne.id)) {
          state.entries.unshift(ne)
        }
      }

      Object.assign(task, {
        status: 'completed',
        currentPhaseLabel: '提炼完成，共生成 5 条候选记忆',
        percent: 100,
        processedBatches: 18,
        totalBatches: 18,
        analyzedMessages: 1448,
        plannedMessages: 1448,
        remainingMessages: 0,
        createdCount: 4,
        updatedCount: 2,
        evolvedCount: 1,
        duplicateCount: 14,
        conflictCount: 0,
        pendingReviewCount: 5,
        newTagCount: 3,
        callsUsed: 18,
        tokensUsed: 49280,
        elapsedMs: 36400,
        estimatedRemainingMs: 0,
        diagnostics: {
          rawScannedCount: 100000,
          preliminaryFilteredCount: 3117,
          submittedToAiCount: 1448,
          aiActualCalls: 18,
          aiRawReturnCount: 21,
          jsonParseSuccessCount: 18,
          jsonParseFailCount: 0,
          schemaValidCount: 21,
          evidenceValidCount: 21,
          filteredItemCount: 0,
          filterReasons: {},
          duplicateCount: 14,
          dbWrittenCount: 7,
          frontendVisibleCount: 4
        }
      })
      persist()
      broadcast('group-memory:dataChanged', {
        accountKey: state.accountKey,
        conversationKey: request.conversationKey,
        subjectType: request.subject?.type === 'group' ? 'group' : 'member',
        subjectId: targetSenderId,
        taskId: task.taskId,
        reason: 'task_finished'
      })
      broadcast('group-memory:taskUpdated', task)
      broadcast('group-memory:taskNotification', {
        id: `notif-${Date.now()}`,
        taskId: task.taskId,
        conversationKey: request.conversationKey,
        groupName: '产品测试群',
        scopeMode: request.scopeMode || 'member',
        subject: request.subject,
        targetDisplayName: resolvedTargetName,
        status: 'completed',
        title: `群记忆提炼完成 · ${resolvedTargetName}`,
        message: '新增 5 条候选记忆，点击查看并确认。',
        createdCount: 5,
        timestampMs: nowMs
      })
    }
    if (pendingRuns) pendingRuns.push(finish)
    else setTimeout(finish, 2800)

    return task
  })

  handle('group-memory:pauseBackgroundTask', (taskId) => {
    const task = state.tasks.find((t) => t.taskId === taskId)
    if (task) {
      task.status = 'paused'
      task.currentPhaseLabel = '任务已暂停，可随时继续'
      task.canResume = true
      persist()
      broadcast('group-memory:taskUpdated', task)
    }
    return task || null
  })

  handle('group-memory:resumeBackgroundTask', ({ taskId }) => {
    const task = state.tasks.find((t) => t.taskId === taskId)
    if (task) {
      task.status = 'running'
      task.currentPhaseLabel = '已从断点恢复连续提炼…'
      task.canResume = false
      persist()
      broadcast('group-memory:taskUpdated', task)
    }
    return task || null
  })

  handle('group-memory:cancelBackgroundTask', (taskId) => {
    const task = state.tasks.find((t) => t.taskId === taskId)
    if (task) {
      task.status = 'cancelled'
      task.currentPhaseLabel = '任务已取消，已保留已成功生成的记忆'
      task.canResume = false
      persist()
      broadcast('group-memory:taskUpdated', task)
    }
    return task || null
  })
}

module.exports = {
  applyGroupMemoryFixtureData,
  registerGroupMemoryFixtureHandlers
}
