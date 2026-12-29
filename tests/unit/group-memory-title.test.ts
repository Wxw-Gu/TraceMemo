import { describe, expect, it } from 'vitest'
import { isTitleGrounded } from '../../src/main/group-memory/title-validation'

describe('群友图鉴趣味称号', () => {
  it.each([
    ['登月工程总指挥', '正在比较 4K 显示器'],
    ['登月工程总指挥', '从事软件工程开发'],
    ['群聊摄影鉴定师', '经常在群聊里分享基金组合'],
    ['人形 npm 依赖库', '经常处理 Python 依赖冲突'],
    ['错题本建筑师', '最近正在备考建筑师资格考试。'],
    ['周末读书会发起人', '线下读书会已确定周末举办。'],
    ['摄影医生', '开玩笑说自己是医生，周末喜欢摄影'],
    ['摄影记者', '向摄影记者请教构图'],
    ['深圳摄影师', '喜欢人像摄影'],
    ['摄影爱好者', '不喜欢摄影'],
    ['摄影白痴', '常讨论摄影构图'],
    ['摄影单身汉', '常讨论摄影构图']
  ])('拒绝无依据或不适宜的称号 %s', (title, fact) => {
    expect(isTitleGrounded(title, [fact])).toBe(false)
  })

  it.each([
    ['周一再说事务所所长', '总说周五的事情留到周一再处理'],
    ['显卡价格巡逻员', '经常关注 GPU 行情'],
    ['A 股修罗场观察员', '最近常聊股票涨跌'],
    ['群聊摄影鉴定师', '群里常分享拍照构图的建议'],
    ['人形 npm 依赖库', '经常帮忙解决 NPM 包冲突'],
    ['球场约局人', '负责组织羽毛球双打'],
    ['剧场赶场人', '每月看音乐剧'],
    ['夜空追光者', '擅长拍摄星轨'],
    ['后端工程师', '在公司担任后端工程师']
  ])('保留具有主题依据的创意称号 %s', (title, fact) => {
    expect(isTitleGrounded(title, [fact])).toBe(true)
  })

  it('仅使用指定的备注支持比喻，不将备注当作身份依据', () => {
    expect(isTitleGrounded('群聊驯狗师', ['喜欢拍照'])).toBe(false)
    expect(isTitleGrounded('群聊驯狗师', [], ['调狗'])).toBe(true)
    expect(isTitleGrounded('摄影医生', ['喜欢拍照'], ['医生'])).toBe(false)
  })
})
