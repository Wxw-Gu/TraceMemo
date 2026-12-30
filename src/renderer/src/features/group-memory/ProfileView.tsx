import { FriendCard } from './FriendCard'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type {
  GroupMemoryMemberSummary as Member,
  GroupMemorySubjectDetail as Detail,
  GroupMemoryTag
} from '../../../../shared/group-memory'
import {
  memoryPermissions,
  profileTagKey,
  type ProfileResult
} from '../../../../shared/memory-profile'
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Switch
} from '../../components/ui'

type Person = { displayName: string; avatar?: string }
export const People = createContext(new Map<string, Person>())
const waiting: Array<() => Promise<void>> = []
let running = 0
function pump() {
  while (running < 4 && waiting.length) {
    running++
    void waiting.shift()!().finally(() => {
      running--
      pump()
    })
  }
}
export function Face({ id, name, size = 38 }: { id: string; name?: string; size?: number }) {
  const person = useContext(People).get(id)
  const [src, setSrc] = useState(person?.avatar || '')
  const [retry, setRetry] = useState(false)
  const label = person?.displayName || name || '群友'
  useEffect(() => {
    setSrc(person?.avatar || '')
    setRetry(false)
  }, [id, person?.avatar])
  useEffect(() => {
    let stopped = false
    if (!id || !window.api.getContactAvatars) return
    const load = (refresh: boolean) => {
      waiting.push(async () => {
        if (stopped) return
        try {
          const result = await window.api.getContactAvatars([id], { refresh })
          if (!stopped && result[id]) setSrc(result[id])
        } catch {
          return
        }
      })
      pump()
    }
    load(retry)
    const update = () => load(true)
    window.addEventListener('focus', update)
    return () => {
      stopped = true
      window.removeEventListener('focus', update)
    }
  }, [id, retry, person?.avatar])
  return (
    <span className="gp-face" style={{ width: size, height: size }}>
      {src ? (
        <img
          alt={label}
          src={src}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => {
            setSrc('')
            setRetry(true)
          }}
        />
      ) : (
        label.slice(0, 1)
      )}
    </span>
  )
}
const empty = '暂时还不太了解这位群友。'
function rankedTags(tags: GroupMemoryTag[], core: string[] = []) {
  const manual = tags.filter((t) => t.source === 'manual').map((t) => t.name)
  const seen = new Set(manual.map(profileTagKey))
  const rest = [...core, ...tags.filter((t) => t.source === 'auto').map((t) => t.name)].filter(
    (name) => {
      const key = profileTagKey(name)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }
  )
  return [...manual, ...rest]
}
function labels(m: Member) {
  return rankedTags(m.tags, m.profile?.tags)
}
export function Directory({
  members,
  conversationKey,
  select,
  favorite
}: {
  members: Member[]
  conversationKey: string
  select: (id: string) => void
  favorite: (m: Member) => void
}) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('active')
  const [only, setOnly] = useState(false)
  const [found, setFound] = useState<string[]>([])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    setFound([])
    if (ref.current) ref.current.scrollTop = 0
    const timer = setTimeout(() => {
      if (query.trim())
        void window.api
          .groupMemoryProfile({
            action: 'search',
            conversationKey,
            subject: { type: 'group' },
            text: query.trim()
          })
          .then((r) => {
            if (live) setFound(r.matches ?? [])
          })
          .catch(() => undefined)
    }, 160)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, conversationKey, only, sort])
  const rows = useMemo(
    () =>
      members
        .filter(
          (m) =>
            (!only || m.entryCount || m.profile?.manual) &&
            (found.includes(m.senderId) ||
              [
                m.displayName,
                m.groupNickname,
                m.profile?.manual,
                m.profile?.impression,
                m.profile?.atlas?.title,
                ...labels(m)
              ]
                .join(' ')
                .toLowerCase()
                .includes(query.trim().toLowerCase()))
        )
        .sort(
          (a, b) =>
            Number(!!b.profile?.favorite) - Number(!!a.profile?.favorite) ||
            (sort === 'active'
              ? (b.messageCount ?? 0) - (a.messageCount ?? 0)
              : (b.profile?.updatedAt ?? 0) - (a.profile?.updatedAt ?? 0))
        ),
    [members, found, query, sort, only]
  )
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 100,
    overscan: 3,
    initialRect: { height: 600, width: 360 }
  })
  return (
    <div className="gp-directory" data-testid="gm-directory">
      <Input
        placeholder="搜昵称、标签或记忆"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="gp-tools">
        <strong>{rows.length} 位群友</strong>
        <label>
          <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />{' '}
          已有档案
        </label>
        <select aria-label="成员排序" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="active">最活跃</option>
          <option value="recent">最近更新</option>
        </select>
      </div>
      <div ref={ref} className="gp-scroll">
        <div style={{ height: list.getTotalSize(), position: 'relative' }}>
          {!rows.length && <p className="gm-muted-text">没有匹配的群友</p>}
          {(rows.length <= 12
            ? rows.map((_, index) => ({ index, start: index * 100 }))
            : list.getVirtualItems()
          ).map((v) => {
            const m = rows[v.index]
            return (
              <div
                key={m.senderId}
                className="gp-row"
                style={{ transform: 'translateY(' + v.start + 'px)' }}
              >
                <button className="gp-person" onClick={() => select(m.senderId)}>
                  <Face id={m.senderId} size={42} />
                  <span>
                    <strong>
                      {m.groupNickname || m.displayName} {m.profile?.atlas?.title}
                    </strong>
                    <span className="gp-line">
                      {m.profile?.manual || m.profile?.impression || empty}
                    </span>
                    <span className="gp-labels">
                      {labels(m)
                        .slice(0, 3)
                        .map((t) => (
                          <span key={t}>#{t}</span>
                        ))}
                    </span>
                  </span>
                </button>
                <button
                  className="gp-star"
                  aria-label={'置顶' + m.displayName}
                  aria-pressed={!!m.profile?.favorite}
                  onClick={() => favorite(m)}
                >
                  {m.profile?.favorite ? '★' : '☆'}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
export function ProfileView({
  detail,
  member,
  members = [],
  groupName,
  select,
  back,
  editTag,
  show,
  refresh
}: {
  detail: Detail
  members?: Member[]
  member?: Member | null
  groupName: string
  select: (id: string) => void
  back: () => void
  editTag: (t: GroupMemoryTag | null) => void
  show: (ids: string[]) => void
  refresh: () => Promise<void>
}) {
  const { profile: p, subject, conversationKey } = detail
  const group = subject.type === 'group'
  const [dialog, setDialog] = useState('')
  const [text, setText] = useState('')
  const [plan, setPlan] = useState<ProfileResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const people = useContext(People)
  const impression = p?.manual || detail.impression?.summary || p?.impression
  const cards = p?.cards ?? []
  const tags = rankedTags(detail.tags, p?.tags)
  const atlas = p?.atlas
  const featured = group
    ? members
        .filter(
          (m) => !m.excludeFromAnalysis && m.profile?.atlas?.title && !m.profile.atlas.private
        )
        .slice(0, 3)
    : []
  const columns = new Map<string, NonNullable<typeof atlas>['blocks']>()
  for (const block of atlas?.blocks ?? []) {
    const list = columns.get(block.title) ?? []
    list.push(block)
    columns.set(block.title, list)
  }
  const sections = Array.from(new Set(cards.map((c) => c.section)))
  const [allTags, moreTags] = useState(false)
  async function act(action: 'manual' | 'estimate' | 'organize') {
    setError('')
    setBusy(true)
    try {
      const result = await window.api.groupMemoryProfile({
        conversationKey,
        subject,
        action,
        text,
        digest: plan?.digest
      })
      if (action === 'estimate') setPlan(result)
      else {
        await refresh()
        setDialog('')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="gp-view">
      {!group && member && (
        <div className="gp-head">
          <Face id={member.senderId} size={52} />
          <div>
            <h3>{member.groupNickname || member.displayName}</h3>
            <small>
              {member.isFormerMember
                ? '已离群'
                : member.messageCount == null
                  ? '群成员'
                  : '最近 30 天发言 ' + member.messageCount.toLocaleString() + ' 条'}
            </small>
          </div>
          <button className="gp-link" data-testid="gm-switch-member-btn" onClick={back}>
            全部群友 ›
          </button>
        </div>
      )}
      <div className="gp-hero" data-testid="gm-impression-bar">
        <div className="gp-tools">
          <strong>{group ? groupName : '一句话印象'}</strong>
          <small>
            {p?.manual
              ? '我写的'
              : p?.digest
                ? 'AI 整理 · ' + (atlas?.style ?? '精选')
                : impression
                  ? '记忆摘选'
                  : ''}
          </small>
          <button
            onClick={() => {
              setError('')
              setText(impression || '')
              setDialog('edit')
            }}
          >
            编辑
          </button>
        </div>
        {atlas?.title && (
          <div>
            <button
              className="gp-link"
              onClick={() => atlas.titleIds.length && show(atlas.titleIds)}
            >
              <strong className="text-lg">{atlas.title}</strong> · {group ? '群聊印象' : '趣味称号'}
              {atlas.titleIds.length ? ' ›' : ''}
            </button>
            {detail.tags
              .filter((t) => atlas.labelIds.includes(t.id))
              .map((t) => (
                <small key={t.id}> #{t.name}</small>
              ))}
          </div>
        )}
        <p>{impression || (group ? '还没有足够的群聊线索。' : empty)}</p>
        {!!detail.impression?.sourceEntryIds.length && (
          <button className="gp-link" onClick={() => show(detail.impression!.sourceEntryIds)}>
            查看依据 ›
          </button>
        )}
        <div className="gp-labels">
          {tags.slice(0, allTags ? tags.length : 6).map((t) => {
            const original = detail.tags.find((tag) => tag.name === t)
            return original ? (
              <button onClick={() => editTag(original)} key={t}>
                #{t}
                {original.source !== 'manual' &&
                  (original.entryId &&
                  detail.entries.some((e) => e.id === original.entryId && e.evidence.length)
                    ? ' · 有原文'
                    : ' · AI 建议')}
              </button>
            ) : (
              <span key={t}>
                #{t} · {p?.digest && !p.localTags?.includes(t) ? 'AI 建议' : '记忆摘选'}
              </span>
            )
          })}
          {tags.length > 6 && (
            <button onClick={() => moreTags(!allTags)}>{allTags ? '收起' : '全部标签'}</button>
          )}
          {!group && (
            <button data-testid="gm-add-tag-btn" onClick={() => editTag(null)}>
              ＋ 标签
            </button>
          )}
        </div>
      </div>
      {!group && member && !!detail.entries.length && (
        <FriendCard key={member.senderId} detail={detail} member={member} />
      )}
      {[...columns].map(([heading, items], i) => (
        <section key={i} data-testid="gm-atlas-block">
          <h4>{heading}</h4>
          {items.map((b, n) => (
            <div key={n} className="gp-fact" data-testid="gm-atlas-fact">
              <button
                title={b.labelIds ? '编辑标签' : b.local ? '记忆摘选' : undefined}
                onClick={() =>
                  b.labelIds
                    ? editTag(detail.tags.find((t) => b.labelIds?.includes(t.id)) ?? null)
                    : show(b.ids)
                }
              >
                <span>
                  {b.kind === 'quote' ? (
                    <q className="italic">{b.text}</q>
                  ) : b.kind === 'highlight' ? (
                    <strong>{b.text}</strong>
                  ) : b.kind === 'timeline' ? (
                    '◷ ' + b.text
                  ) : b.kind === 'signature' ? (
                    '✦ ' + b.text
                  ) : (
                    b.text
                  )}
                </span>
                <small>›</small>
              </button>
              {group &&
                [
                  ...new Set(
                    detail.entries
                      .filter((e) => b.ids.includes(e.id))
                      .flatMap((e) => e.references ?? [])
                  )
                ].map((id) => (
                  <button className="gp-link" key={id} onClick={() => select(id)}>
                    {people.get(id)?.displayName || '查看群友'}
                  </button>
                ))}
            </div>
          ))}
        </section>
      ))}
      {!!featured.length && (
        <section>
          <h4>群友图鉴</h4>
          <div className="gp-fact">
            {featured.map((m) => (
              <button key={m.senderId} onClick={() => select(m.senderId)}>
                <Face id={m.senderId} size={26} />
                <span>
                  {m.groupNickname || m.displayName} · {m.profile?.atlas?.title}
                </span>
                <small>›</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {sections.map((section) => {
        const items = cards.filter((c) => c.section === section)
        return items.length ? (
          <section key={section}>
            <h4>{section}</h4>
            {items.map((c) => {
              const ids = new Set(c.ids)
              const refs = new Set(
                detail.entries.filter((e) => ids.has(e.id)).flatMap((e) => e.references ?? [])
              )
              const explanation =
                section === '经典梗' && c.title && c.text.startsWith('「' + c.title + '」是')
                  ? c.text.slice(c.title.length + 3)
                  : c.text
              return (
                <div className="gp-fact" key={c.ids.join(',')}>
                  <button onClick={() => show(c.ids)}>
                    <span>
                      {group && c.title && !c.text.startsWith(c.title) && <b>{c.title}</b>}
                      {explanation}
                    </span>
                    <small>›</small>
                  </button>
                  {[...refs].map((id) => (
                    <button className="gp-link" key={id} onClick={() => select(id)}>
                      <Face id={id} size={20} />
                      {people.get(id)?.displayName || '查看群友'}
                    </button>
                  ))}
                </div>
              )
            })}
          </section>
        ) : null
      })}
      {(!!detail.entries.length || !!detail.tags.length) && (
        <button
          className="gp-link"
          data-testid="gm-organize"
          onClick={() => {
            setPlan(undefined)
            setDialog('plan')
            void act('estimate')
          }}
        >
          重新整理记忆
        </button>
      )}
      <Dialog
        open={!!dialog}
        onOpenChange={(v) => {
          if (!v) setDialog('')
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{dialog === 'edit' ? '编辑一句话印象' : '重新整理记忆'}</DialogTitle>
          </DialogHeader>
          {dialog === 'edit' ? (
            <>
              {member && !group && (
                <div className="gp-head">
                  <Face id={member.senderId} />
                  {member.displayName}
                </div>
              )}
              <Input maxLength={50} value={text} onChange={(e) => setText(e.target.value)} />
              <small>手写内容优先保留。清空后恢复自动印象。</small>
              <Button disabled={busy} onClick={() => void act('manual')}>
                保存
              </Button>
            </>
          ) : (
            <>
              {plan && (
                <>
                  <p>
                    已有 {plan.count} 条记忆，归入 {plan.clusters}{' '}
                    组。保留手动修改与原文，不重新扫描聊天记录。
                  </p>
                  <p>
                    {plan.calls
                      ? plan.destination +
                        (plan.labels
                          ? ' · 发送 ' + plan.labels + ' 个手动标签和候选摘要'
                          : ' · 只提交候选摘要') +
                        '，预计调用 1 次，约 ' +
                        plan.tokens +
                        ' Token' +
                        (plan.cost ? ' · ' + plan.cost : '')
                      : '无需调用模型'}
                  </p>
                  <Button disabled={busy} onClick={() => void act('organize')}>
                    {busy ? '整理中…' : '开始整理'}
                  </Button>
                </>
              )}
              {!plan && busy && <p>正在本地归类…</p>}
            </>
          )}
          {error && <p className="gm-error-text">{error}</p>}
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function AccessSettings({ conversationKey }: { conversationKey: string }) {
  const [extensions, setExtensions] = useState<
    Awaited<ReturnType<typeof window.api.listExtensions>>
  >([])
  const [grants, setGrants] = useState<string[]>([])
  const [error, setError] = useState('')
  const subject = { type: 'group' as const }
  useEffect(() => {
    let live = true
    void Promise.all([
      window.api.listExtensions(),
      window.api.groupMemoryProfile({ action: 'grants', conversationKey, subject })
    ])
      .then(([list, data]) => {
        if (live) {
          setExtensions(
            list.filter((e) => memoryPermissions.some((p) => e.permissions.includes(p)))
          )
          setGrants(data.grants ?? [])
        }
      })
      .catch(() => setError('暂时无法读取授权'))
    return () => {
      live = false
    }
  }, [conversationKey])
  return (
    <div className="gp-access">
      <p>只对当前群生效。扩展只能读取已确认的非私密信息，变更立即生效。</p>
      {!extensions.length && !error && <p>没有扩展申请读取记忆。</p>}
      {extensions.map((ext) => (
        <section key={ext.id}>
          <h4>{ext.name}</h4>
          {memoryPermissions.map((perm, i) =>
            ext.permissions.includes(perm) ? (
              <div className="gm-setting-row" key={perm}>
                <div>
                  <strong>{['本群记忆', '成员档案', '按话题检索'][i]}</strong>
                  <small>
                    {!ext.grantedPermissions.includes(perm)
                      ? '请先在扩展管理中授权'
                      : i === 2
                        ? '仅检索上面已开放的内容'
                        : '允许读取已确认内容'}
                  </small>
                </div>
                <Switch
                  aria-label={ext.name + perm}
                  checked={grants.includes(ext.id + '/' + perm)}
                  disabled={
                    !ext.grantedPermissions.includes(perm) && !grants.includes(ext.id + '/' + perm)
                  }
                  onCheckedChange={async (enabled) => {
                    try {
                      const result = await window.api.groupMemoryProfile({
                        action: 'grant',
                        conversationKey,
                        subject,
                        extensionId: ext.id,
                        permission: perm,
                        enabled
                      })
                      setGrants(result.grants ?? [])
                    } catch {
                      setError('授权更新失败')
                    }
                  }}
                />
              </div>
            ) : null
          )}
        </section>
      ))}
      {error && <p>{error}</p>}
    </div>
  )
}
