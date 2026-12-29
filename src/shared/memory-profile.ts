import type { GroupMemorySubject } from './group-memory'

export const memoryPermissions = [
  'memory.group.read',
  'memory.member.read',
  'memory.context.read'
] as const
export type MemoryPermission = (typeof memoryPermissions)[number]
export type MemoryRead = {
  allowed?: string[]
  method:
    | 'getGroupProfile'
    | 'getMemberProfile'
    | 'getGroupMemories'
    | 'getMemberMemories'
    | 'getRelevantContext'
  conversationId: string
  senderId?: string
  text?: string
}
export function readPermission(method: MemoryRead['method']): MemoryPermission {
  switch (method) {
    case 'getMemberProfile':
    case 'getMemberMemories':
      return 'memory.member.read'
    case 'getGroupProfile':
    case 'getGroupMemories':
      return 'memory.group.read'
    case 'getRelevantContext':
      return 'memory.context.read'
    default:
      throw new Error('不支持的记忆接口')
  }
}
export interface ProfileCard {
  section: string
  title: string
  text: string
  ids: string[]
  ai?: boolean
}
export interface MemoryProfile {
  atlas?: import('./memory-atlas').AtlasDocument
  impression: string
  sources: string[]
  tags: string[]
  localTags?: string[]
  cards: ProfileCard[]
  manual?: string
  favorite?: boolean
  updatedAt: number
  digest?: string
}
export interface ProfileAction {
  conversationKey: string
  subject: GroupMemorySubject
  action: 'estimate' | 'organize' | 'manual' | 'favorite' | 'grant' | 'grants' | 'search'
  text?: string
  enabled?: boolean
  extensionId?: string
  permission?: MemoryPermission
  digest?: string
}
export interface ProfileResult {
  grants?: string[]
  matches?: string[]
  tokens?: number
  calls?: number
  count?: number
  clusters?: number
  labels?: number
  cost?: string
  destination?: string
  digest?: string
}
export function profileTagKey(tag: string): string {
  const key = tag.toLowerCase().replace(/\s+/g, '')
  return /^(?:拍照|摄影|人像摄影)$/.test(key) ? '摄影' : key
}

export function cleanAliases(
  value: string,
  self?: string,
  others?: Map<string, string>,
  references?: Set<string>
): string {
  return value
    .replace(/(?<![a-zA-Z0-9_])p[1-9]\d*(?![a-zA-Z0-9_])/g, (alias, index) => {
      if (/优先级\s*$|故障等级\s*$|接口参数\s*$/.test(value.slice(0, index)))
        return alias.toUpperCase()
      if (alias === self || (!others && self && index === 0 && !/^p\d+[、，和与]/.test(value)))
        return ''
      const id = others?.get(alias)
      if (id) references?.add(id)
      return '群友'
    })
    .replace(/群友(?:[、和与，]群友)+/g, '几位群友')
    .replace(/^[，、：: ]+/, '')
    .trim()
}
