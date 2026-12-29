import { useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Button,
  Input
} from '../../components/ui'
import { shareRestricted, themes } from '../../../../shared/memory-atlas'
import type {
  GroupMemorySubjectDetail as Detail,
  GroupMemoryMemberSummary as Member
} from '../../../../shared/group-memory'

export function FriendCard({ detail, member }: { detail: Detail; member: Member }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="gp-link" data-testid="gm-card" onClick={() => setOpen(true)}>
        ✦ 生成群友名片
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>群友名片</DialogTitle>
          </DialogHeader>
          {open && <Editor detail={detail} member={member} />}
        </DialogContent>
      </Dialog>
    </>
  )
}
function Editor({ detail, member }: { detail: Detail; member: Member }) {
  const p = detail.profile,
    a = p?.atlas
  const [theme, setTheme] = useState(0)
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState('')
  const [show, setShow] = useState(false)

  const [preview, setPreview] = useState({ key: '', url: '' })
  const [error, setError] = useState('')
  const safe = (ids: string[]) =>
    ids.length > 0 &&
    ids.every((id) =>
      detail.entries.some(
        (e) =>
          e.id === id &&
          e.origin === 'extract' &&
          e.kind !== 'private_note' &&
          !e.localOnly &&
          !shareRestricted(e.summary)
      )
    )
  const blocks = (a?.blocks ?? p?.cards ?? []).filter(
    (b) => safe(b.ids) && !('private' in b && b.private) && !shareRestricted(b.title + b.text)
  )
  const [hidden, setHidden] = useState(() => blocks.map((_, i) => String(i)).slice(8))
  const title = a && !a.private && safe(a.titleIds) && !shareRestricted(a.title) ? a.title : ''
  const impression =
    p && !a?.private && safe(p.sources) && !shareRestricted(p.impression) ? p.impression : ''
  const tags = (p?.tags ?? []).filter(
    (t) =>
      !a?.private &&
      !shareRestricted(t) &&
      !detail.tags.some((l) => l.name === t && l.source === 'manual') &&
      detail.entries.some((e) => safe([e.id]) && e.summary.includes(t))
  )
  const date = (ms: number) => new Date(ms).toLocaleDateString('zh-CN')
  const key = JSON.stringify({
    name,
    avatar: show ? avatar : '',
    theme,
    title: hidden.includes('title') ? '' : title,
    impression: hidden.includes('lead') ? '' : impression,
    tags: hidden.includes('tags') ? [] : tags,
    blocks: blocks
      .filter((_, i) => !hidden.includes(String(i)))
      .map((b) => ({ title: b.title, text: b.text })),
    range: a?.to ? date(a.from) + ' — ' + date(a.to) : ''
  })
  useEffect(() => {
    if (!show) return
    let live = true
    void window.api
      .getContactAvatars([member.senderId])
      .then((r) => {
        if (!live) return
        const url = r[member.senderId] || member.avatar || ''
        if (/^data:image\/(png|jpeg|webp);/i.test(url)) {
          setAvatar(url)
          return
        }
        const img = new Image()
        img.crossOrigin = 'anonymous'
        img.onload = () => {
          if (!live) return
          const c = document.createElement('canvas')
          c.width = c.height = 180
          c.getContext('2d')?.drawImage(img, 0, 0, 180, 180)
          setAvatar(c.toDataURL())
        }
        if (url) img.src = url
      })
      .catch(() => setAvatar(''))
    return () => {
      live = false
    }
  }, [member.senderId, member.avatar, show])
  useEffect(() => {
    let live = true
    setError('')
    const timer = setTimeout(() => {
      void window.api
        .groupMemoryCard(JSON.parse(key))
        .then((url) => {
          if (live) setPreview({ key, url })
        })
        .catch(() => {
          if (live) setError('预览失败，请调整内容重试')
        })
    }, 220)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key])
  const item = (id: string, label: string) => (
    <label key={id} className="block">
      <input
        type="checkbox"
        disabled={
          /^\d+$/.test(id) &&
          hidden.includes(id) &&
          blocks.filter((_, i) => !hidden.includes(String(i))).length >= 8
        }
        checked={!hidden.includes(id)}
        onChange={(e) =>
          setHidden(e.target.checked ? hidden.filter((h) => h !== id) : [...hidden, id])
        }
      />{' '}
      {label}
    </label>
  )
  return (
    <div className="grid max-h-[72vh] grid-cols-2 gap-5 overflow-y-auto text-sm">
      <div className="space-y-3">
        {themes.map((t, i) => (
          <Button
            key={t}
            className="w-full"
            variant={theme === i ? 'default' : 'outline'}
            onClick={() => setTheme(i)}
          >
            {t}
          </Button>
        ))}
        <Input
          aria-label="名片昵称"
          placeholder="匿名群友，可填写替代昵称"
          maxLength={20}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="gp-link"
          onClick={() => setName(name ? '' : member.groupNickname || member.displayName)}
        >
          {name ? '隐藏昵称' : '使用群昵称'}
        </button>
        <label className="block">
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />{' '}
          显示头像{show && !avatar ? '（未获取到本地头像）' : ''}
        </label>
        {title && item('title', '趣味称号')}
        {impression && item('lead', '一句话印象')}
        {!!tags.length && item('tags', '趣味标签')}
        {blocks.length > 8 && <small>名片最多展示 8 条，取消已选内容可更换。</small>}
        {blocks.map((b, i) =>
          item(String(i), (b.title ? b.title + ' · ' : '') + b.text.slice(0, 14))
        )}
        <p className="gm-muted-text">
          已过滤私人备注和识别出的敏感内容。保存前请核对预览，图片仅保存到本机。
        </p>
        {preview.key === key && (
          <Button
            onClick={() => {
              const link = document.createElement('a')
              link.download = 'TraceMemo-群友图鉴.png'
              link.href = preview.url
              link.click()
            }}
          >
            保存图片
          </Button>
        )}
      </div>
      <div>
        {preview.key === key ? (
          <img className="w-full rounded-lg" alt="名片预览" src={preview.url} />
        ) : (
          error || '正在生成预览…'
        )}
      </div>
    </div>
  )
}
