export const styles = ['轻松观察', '冷静纪实', '损友视角', '抽象整活', '无滤镜观察'] as const
export const blockKinds = ['story', 'quote', 'highlight', 'timeline', 'signature'] as const
export type AtlasOptions = {
  style: (typeof styles)[number]
  density: '简洁' | '标准' | '深度' | '精简' | '丰富'
  instructions: string
  length: number
  slang: boolean
  useLabels: boolean
}
export const defaults: AtlasOptions = {
  style: '轻松观察',
  density: '标准',
  instructions: '',
  length: 35,
  slang: false,
  useLabels: false
}
export const slangPattern =
  /bdsm|调狗|驯狗|成人话题|性癖|性偏好|性暗示|暧昧|黄腔|开黄车|擦边|性玩笑|性行为|成人黑话|性取向|色情|脏话|粗口|床伴|主奴|约炮|调教|裸聊|SM玩法/i
export const inappropriate =
  /真实性生活|性取向|主奴关系|性器官|露骨|性交|口交|性虐待|未成年.*(?:性|成人)|废物|贱人|傻逼|畜生|人格障碍|有病|荡妇|变态/
export type AtlasBlock = {
  kind: (typeof blockKinds)[number]
  title: string
  text: string
  ids: string[]
  labelIds?: string[]
  local?: boolean
  private?: boolean
}
export interface AtlasDocument {
  version: 1
  title: string
  titleIds: string[]
  labelIds: string[]
  blocks: AtlasBlock[]
  from: number
  to: number
  style: string
  density?: AtlasOptions['density']
  generatedAt: number
  private: boolean
}
export const shareRestricted = (s: string) =>
  slangPattern.test(s) ||
  inappropriate.test(s) ||
  /收入|薪资|工资|生病|病史|抑郁|官司|离婚|住址|地址|电话|邮箱|微信号|密码|身份证|负债|诊断|病历|性别|私密|备注|@|wxid_|\d{7}/i.test(
    s
  )

export const themes = ['清爽人物图鉴', '趣味游戏角色卡', '抽象社群名片'] as const
export interface FriendCardData {
  theme: number
  name: string
  avatar?: string
  title: string
  impression: string
  tags: string[]
  blocks: { title: string; text: string }[]
  range: string
}
