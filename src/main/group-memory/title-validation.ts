import { inappropriate } from '../../shared/memory-atlas'

const privateOrAbusive =
  /性取向|性癖|性生活|同性恋|双性恋|异性恋|出柜|出轨|情人|小三|伴侣|床伴|单身|离婚|抑郁|心理疾病|精神病|智障|蠢货|垃圾|白痴|傻[子瓜]|人渣|低能|脑残|舔狗|肥猪/
const nonLiteral = /玩梗|玩笑|调侃|自嘲|打趣|戏称|假装|假如|据说|如果|计划|想成为|梦想/
const negative = /不爱|不喜欢|讨厌|反感|不想|不再|从不|并非|不是|并未|没做过/
const occupations =
  /工程师|程序员|产品经理|建筑师|设计师|医生|医师|律师|教师|教授|记者|警察|军人|公务员|创始人|总裁|博士|硕士|院士/g
const literalClaims =
  /新手|冠军|获奖|退役|创业|破产|失业|辞职|移民|定居|常住|登月|北京|上海|广州|深圳|苏州|杭州|南京|成都/g

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

function topic(value: string): string {
  return normalize(value)
    .replace(/拍照|拍片|拍摄|镜头/g, '摄影')
    .replace(/股票|a股/g, '股市')
    .replace(/gpu/g, '显卡')
    .replace(/调狗/g, '驯狗')
    .replace(/行情|报价/g, '价格')
    .replace(
      /群里|群内|群友|群聊|喜欢|经常|热爱|讨论|分享|最近|常用|正在|研究|周末|观察员|巡逻员|爱好者|选手|达人|大王|专家|人形|工程(?!师)/g,
      ' '
    )
}

function confirmsRole(fact: string, role: string): boolean {
  const at = fact.indexOf(role)
  if (at < 0 || nonLiteral.test(fact)) return false
  const before = fact.slice(0, at)
  if (/向|咨询|请教|找|提及|朋友|同学|同事|讨论/.test(before)) return false
  return at === 0 || /(?:自称|担任|从事|就职|做|任职|职业为|作为|是)[^，。！？]{0,6}$/.test(before)
}

export function isTitleGrounded(
  title: string,
  facts: readonly string[],
  labels: readonly string[] = []
): boolean {
  const name = normalize(title)
  if (!name || inappropriate.test(name) || privateOrAbusive.test(name)) return false
  const sources = facts.map(normalize).filter((s) => !negative.test(s))
  // 备注和玩笑可以支持比喻，但不能证明现实身份或经历。
  for (const [role] of name.matchAll(occupations)) {
    if (!sources.some((s) => confirmsRole(s, role))) return false
  }
  for (const [claim] of name.matchAll(literalClaims)) {
    if (!sources.some((s) => s.includes(claim) && !nonLiteral.test(s))) return false
  }
  if (name.includes('发起人') && !sources.some((s) => /发起|组织|牵头/.test(s))) return false
  const context = [...sources, ...labels]
    .map(topic)
    .join(' ')
    .replace(/羽毛球|乒乓球|篮球|足球|排球|网球/g, '$& 球场')
    .replace(/音乐剧|话剧|歌剧/g, '$& 剧场')
    .replace(/星轨|星空|星夜/g, '$& 夜空')
    .replace(/抱石|攀岩/g, '$& 岩壁')
    .replace(/细嗦|细说/g, '$& 细节')
  const subject = topic(name)
  const identifiers = new Set(context.match(/[a-z0-9]+/g))
  for (const [word] of subject.matchAll(/[a-z0-9]+/g)) {
    if (!identifiers.has(word)) return false
  }

  const covered = new Set<number>()
  for (let i = 0; i + 1 < subject.length; i++) {
    const pair = subject.slice(i, i + 2)
    if (/^[\p{Script=Han}a-z0-9]{2}$/u.test(pair) && context.includes(pair)) {
      covered.add(i)
      covered.add(i + 1)
    }
  }
  return covered.size >= Math.max(2, subject.replace(/\s/g, '').length / 3)
}
