import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  DEFAULT_AUTO_DOWNLOAD_ORIGINAL_IMAGE_SCOPE,
  normalizeAutoDownloadOriginalImageScope,
  type AutoDownloadOriginalImageScope,
  type AutoDownloadOriginalImageStatus
} from '../../../../../shared/image-message-xml'
import { ConversationMultiSelect } from '../../../components/search/ConversationMultiSelect'
import { useConversationOptions } from '../../../components/search/hooks/useConversationOptions'
import { Button, Skeleton, Switch } from '../../../components/ui'

const REPOSITORY_URL = 'https://github.com/Wxw-Gu/TraceMemo'
const GROUP_README_URL = `${REPOSITORY_URL}#-交流与反馈`

const capabilityStatusLabel: Record<AutoDownloadOriginalImageStatus['capabilityStatus'], string> = {
  unsupported: '暂不支持',
  unconfigured: '尚未配置',
  needs_binding: '需要绑定',
  initializing: '初始化中',
  ready: '已就绪',
  error: '异常'
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const set = new Set(left)
  return right.every((id) => set.has(id))
}

function sameScope(
  left: AutoDownloadOriginalImageScope,
  right: AutoDownloadOriginalImageScope
): boolean {
  return left.mode === right.mode && sameIds(left.conversationIds, right.conversationIds)
}

export function AutoDownloadOriginalImagePage({
  dbReady,
  onNotice,
  onOpenWechatSend
}: {
  dbReady: boolean
  onNotice: (message: string) => void
  onOpenWechatSend: () => void
}): ReactElement {
  const [status, setStatus] = useState<AutoDownloadOriginalImageStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savingScope, setSavingScope] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedScope, setSavedScope] = useState<AutoDownloadOriginalImageScope>(
    DEFAULT_AUTO_DOWNLOAD_ORIGINAL_IMAGE_SCOPE
  )
  const [draftScope, setDraftScope] = useState<AutoDownloadOriginalImageScope>(
    DEFAULT_AUTO_DOWNLOAD_ORIGINAL_IMAGE_SCOPE
  )
  const scopeDirtyRef = useRef(false)

  const { options, loading: loadingConversations } = useConversationOptions(dbReady)

  const scopeDirty = !sameScope(savedScope, draftScope)
  scopeDirtyRef.current = scopeDirty

  const loadStatus = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true)
    else setLoading(true)
    setError(null)
    try {
      const next = await window.api.getAutoDownloadOriginalImageStatus()
      setStatus(next)
      const normalizedScope = normalizeAutoDownloadOriginalImageScope(next.scope)
      setSavedScope(normalizedScope)
      if (!isRefresh || !scopeDirtyRef.current) {
        setDraftScope(normalizedScope)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取自动下载原图状态失败')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void loadStatus(false)
  }, [loadStatus])

  const handleToggle = async (checked: boolean): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const result = await window.api.setAutoDownloadOriginalImage(checked)
      setStatus(result.status)
      if (!result.success) {
        const message = result.error || '未检测到已授权的微信发送能力，无法开启自动下载原图'
        setError(message)
        onNotice(message)
        return
      }
      onNotice(checked ? '已开启自动下载原图' : '已关闭自动下载原图')
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '切换自动下载原图失败'
      setError(message)
      onNotice(message)
    } finally {
      setSaving(false)
    }
  }

  const handleToggleVideo = async (checked: boolean): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const result = await window.api.setAutoDownloadVideo(checked)
      setStatus(result.status)
      if (!result.success) {
        const message = result.error || '未检测到已授权的微信发送能力，无法开启自动下载视频'
        setError(message)
        onNotice(message)
        return
      }
      onNotice(checked ? '已开启自动下载视频' : '已关闭自动下载视频')
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '切换自动下载视频失败'
      setError(message)
      onNotice(message)
    } finally {
      setSaving(false)
    }
  }

  const handleToggleFile = async (checked: boolean): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const result = await window.api.setAutoDownloadFile(checked)
      setStatus(result.status)
      if (!result.success) {
        const message = result.error || '未检测到已授权的微信发送能力，无法开启自动下载文件'
        setError(message)
        onNotice(message)
        return
      }
      onNotice(checked ? '已开启自动下载文件' : '已关闭自动下载文件')
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '切换自动下载文件失败'
      setError(message)
      onNotice(message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveScope = async (): Promise<void> => {
    setSavingScope(true)
    setError(null)
    try {
      const result = await window.api.setAutoDownloadOriginalImageScope(draftScope)
      setStatus(result.status)
      const normalized = normalizeAutoDownloadOriginalImageScope(result.status.scope)
      setSavedScope(normalized)
      setDraftScope(normalized)
      onNotice('自动下载原图范围已保存')
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '保存下载范围失败'
      setError(message)
      onNotice(message)
    } finally {
      setSavingScope(false)
    }
  }

  const allConversationIds = useMemo(() => options.map((option) => option.conversationId), [options])
  const allGroupIds = useMemo(
    () => options.filter((option) => option.type === 'group').map((option) => option.conversationId),
    [options]
  )
  const allUserIds = useMemo(
    () => options.filter((option) => option.type === 'user').map((option) => option.conversationId),
    [options]
  )

  const selectionStats = useMemo(() => {
    const selectedSet = new Set(draftScope.conversationIds)
    let groups = 0
    let users = 0
    for (const option of options) {
      if (!selectedSet.has(option.conversationId)) continue
      if (option.type === 'group') groups += 1
      else users += 1
    }
    return {
      totalSelected: selectedSet.size,
      groups,
      users,
      totalGroups: allGroupIds.length,
      totalUsers: allUserIds.length,
      totalOptions: options.length
    }
  }, [allGroupIds.length, allUserIds.length, draftScope.conversationIds, options])

  const selectAllConversations = (): void => {
    setDraftScope({ mode: 'selected', conversationIds: allConversationIds })
  }

  const clearSelectedConversations = (): void => {
    setDraftScope({ mode: 'selected', conversationIds: [] })
  }

  const selectOnlyAllGroups = (): void => {
    setDraftScope({ mode: 'selected', conversationIds: allGroupIds })
  }

  const selectOnlyAllUsers = (): void => {
    setDraftScope({ mode: 'selected', conversationIds: allUserIds })
  }

  const invertSelectedConversations = (): void => {
    const selectedSet = new Set(draftScope.conversationIds)
    const inverted = allConversationIds.filter((id) => !selectedSet.has(id))
    setDraftScope({ mode: 'selected', conversationIds: inverted })
  }

  const canEnable = status?.canEnable === true
  const effectiveEnabled = status?.effectiveEnabled === true
  const effectiveVideoEnabled = status?.effectiveVideoEnabled === true
  const effectiveFileEnabled = status?.effectiveFileEnabled === true
  const anyEffectiveEnabled = effectiveEnabled || effectiveVideoEnabled || effectiveFileEnabled
  const badgeText = loading
    ? '检测中'
    : anyEffectiveEnabled
      ? '已开启'
      : canEnable
        ? '已关闭'
        : '需发送能力'
  const badgeClass = loading
    ? 'checking'
    : anyEffectiveEnabled
      ? ''
      : canEnable
        ? 'unavailable'
        : 'warning'

  return (
    <div className="settings-page">
      <header className="settings-page-header">
        <div>
          <h1>下载原图视频文件</h1>
          <p>
            收到新图片、视频或文件消息时自动请求微信下载到本地并缓存，打开会话即可直接查看原图、播放视频或打开文件。
          </p>
        </div>
        <span className={`settings-status-badge ${badgeClass}`}>{badgeText}</span>
      </header>

      <div className="settings-page-scroll">
        <div className="settings-page-content">
          {loading && !status ? (
            <Skeleton className="h-32 w-full" />
          ) : (
            <>
              <h2 className="settings-section-heading">下载原图视频文件</h2>
              <section className="settings-card grid gap-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="grid gap-1">
                    <span className="settings-card-kicker">原图缓存</span>
                    <strong className="text-base">收到新图片时自动下载原图</strong>
                    <p className="text-sm text-muted-foreground">
                      默认关闭。开启后，每当微信收到新图片消息，TraceMemo
                      会拉取原图并写入本地缓存，进入会话点开图片即可直接查看原图。
                    </p>
                  </div>
                  <Switch
                    checked={effectiveEnabled}
                    disabled={saving || (!effectiveEnabled && !canEnable)}
                    onCheckedChange={(checked) => void handleToggle(checked)}
                    aria-label="开启自动下载原图"
                  />
                </div>

                <div
                  className="flex items-start justify-between gap-4 border-t border-border-subtle pt-4"
                  style={{ borderTop: '1px solid var(--wxex-border)', paddingTop: 14 }}
                >
                  <div className="grid gap-1">
                    <span className="settings-card-kicker">视频缓存</span>
                    <strong className="text-base">收到新视频时自动下载视频</strong>
                    <p className="text-sm text-muted-foreground">
                      默认关闭。开启后，收到新视频消息时，TraceMemo 会下载视频并写入本地缓存，直接可播放；同样遵循下方群聊/联系人过滤范围。
                    </p>
                  </div>
                  <Switch
                    checked={effectiveVideoEnabled}
                    disabled={saving || (!effectiveVideoEnabled && !canEnable)}
                    onCheckedChange={(checked) => void handleToggleVideo(checked)}
                    aria-label="开启自动下载视频"
                  />
                </div>

                <div
                  className="flex items-start justify-between gap-4 border-t border-border-subtle pt-4"
                  style={{ borderTop: '1px solid var(--wxex-border)', paddingTop: 14 }}
                >
                  <div className="grid gap-1">
                    <span className="settings-card-kicker">文件缓存</span>
                    <strong className="text-base">收到新文件时自动下载文件</strong>
                    <p className="text-sm text-muted-foreground">
                      默认关闭。开启后，收到新文件消息时，TraceMemo 会下载文件并写入本地缓存，直接可打开；同样遵循下方群聊/联系人过滤范围。
                    </p>
                  </div>
                  <Switch
                    checked={effectiveFileEnabled}
                    disabled={saving || (!effectiveFileEnabled && !canEnable)}
                    onCheckedChange={(checked) => void handleToggleFile(checked)}
                    aria-label="开启自动下载文件"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-subtle px-3 py-2.5 text-sm">
                  <div className="grid gap-0.5">
                    <span className="text-xs text-muted-foreground">依赖能力：微信发送</span>
                    <strong>
                      {status
                        ? `${capabilityStatusLabel[status.capabilityStatus]} · ${status.capabilityMessage}`
                        : '正在检测微信发送能力…'}
                    </strong>
                    {!canEnable && status?.capabilityError ? (
                      <span className="text-xs text-destructive">{status.capabilityError}</span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={refreshing || saving}
                      onClick={() => void loadStatus(true)}
                    >
                      {refreshing ? '刷新中…' : '刷新状态'}
                    </Button>
                    {!canEnable ? (
                      <Button variant="default" size="sm" onClick={onOpenWechatSend}>
                        前往微信发送
                      </Button>
                    ) : null}
                  </div>
                </div>

                {status &&
                (status.downloadedCount > 0 ||
                  status.videoDownloadedCount > 0 ||
                  status.fileDownloadedCount > 0 ||
                  status.inFlightCount > 0 ||
                  status.failedCount > 0) ? (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    <div className="rounded-lg border border-border-subtle px-3 py-2">
                      <span className="block text-xs text-muted-foreground">已自动下载原图</span>
                      <strong className="mt-1 block text-sm">{status.downloadedCount} 张</strong>
                    </div>
                    <div className="rounded-lg border border-border-subtle px-3 py-2">
                      <span className="block text-xs text-muted-foreground">已自动下载视频</span>
                      <strong className="mt-1 block text-sm">{status.videoDownloadedCount} 个</strong>
                    </div>
                    <div className="rounded-lg border border-border-subtle px-3 py-2">
                      <span className="block text-xs text-muted-foreground">已自动下载文件</span>
                      <strong className="mt-1 block text-sm">{status.fileDownloadedCount} 个</strong>
                    </div>
                    <div className="rounded-lg border border-border-subtle px-3 py-2">
                      <span className="block text-xs text-muted-foreground">队列 / 下载中</span>
                      <strong className="mt-1 block text-sm">{status.inFlightCount} 项</strong>
                    </div>
                    <div className="rounded-lg border border-border-subtle px-3 py-2">
                      <span className="block text-xs text-muted-foreground">本次失败</span>
                      <strong className="mt-1 block text-sm">{status.failedCount} 次</strong>
                    </div>
                  </div>
                ) : null}

                {error || status?.lastError ? (
                  <p className="text-sm text-destructive" role="alert">
                    {error || status?.lastError}
                  </p>
                ) : null}
              </section>

              <h2 className="settings-section-heading">下载范围（群聊与联系人过滤）</h2>
              <section className="settings-card knowledge-scope-card" aria-label="下载范围">
                <div className="grid gap-1">
                  <span className="settings-card-kicker">会话过滤</span>
                  <strong className="text-base">选择需要自动下载原图的群聊和联系人</strong>
                  <p className="text-sm text-muted-foreground">
                    可按群聊和联系人筛选自动下载范围，过滤掉刷图频繁或不需要原图的群聊。
                  </p>
                </div>

                <div className="scope-mode-list">
                  <label
                    className="scope-mode-option"
                    data-active={draftScope.mode === 'all' ? 'true' : undefined}
                  >
                    <input
                      type="radio"
                      name="auto-download-scope-mode"
                      checked={draftScope.mode === 'all'}
                      disabled={savingScope}
                      onChange={() => setDraftScope({ mode: 'all', conversationIds: [] })}
                    />
                    <span className="scope-mode-text">
                      <span className="scope-mode-title">全部群聊和联系人</span>
                      <span className="scope-mode-hint">
                        所有群聊与单聊收到的新图片都会自动下载原图。
                      </span>
                    </span>
                  </label>

                  <label
                    className="scope-mode-option"
                    data-active={draftScope.mode === 'selected' ? 'true' : undefined}
                  >
                    <input
                      type="radio"
                      name="auto-download-scope-mode"
                      checked={draftScope.mode === 'selected'}
                      disabled={savingScope}
                      onChange={() =>
                        setDraftScope((prev) => ({
                          mode: 'selected',
                          conversationIds: prev.conversationIds
                        }))
                      }
                    />
                    <span className="scope-mode-text">
                      <span className="scope-mode-title">仅选中的群聊和联系人</span>
                      <span className="scope-mode-hint">
                        只为勾选的群聊或联系人自动下载原图。若想排除少数群聊，可先点「全选」再在下拉框中取消勾选。
                      </span>
                    </span>
                  </label>
                </div>

                {draftScope.mode === 'selected' ? (
                  <div className="scope-selection">
                    <div className="scope-quick-actions" role="group" aria-label="快捷选择">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingScope || !allConversationIds.length}
                        onClick={selectAllConversations}
                      >
                        全选（{selectionStats.totalOptions}）
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingScope || !draftScope.conversationIds.length}
                        onClick={clearSelectedConversations}
                      >
                        取消全选
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingScope || !allGroupIds.length}
                        onClick={selectOnlyAllGroups}
                      >
                        仅选群聊（{selectionStats.totalGroups}）
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingScope || !allUserIds.length}
                        onClick={selectOnlyAllUsers}
                      >
                        仅选联系人（{selectionStats.totalUsers}）
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingScope || !allConversationIds.length}
                        onClick={invertSelectedConversations}
                      >
                        反选
                      </Button>
                    </div>

                    <ConversationMultiSelect
                      options={options}
                      selectedIds={draftScope.conversationIds}
                      disabled={savingScope || !dbReady}
                      summaryMode="breakdown"
                      inlinePanel
                      triggerLabel="点击展开下拉框，选择群聊或联系人"
                      emptyHint={
                        !dbReady
                          ? '请先连接微信数据库'
                          : loadingConversations
                            ? '正在读取群聊和联系人列表…'
                            : '没有匹配的群聊或联系人'
                      }
                      onChange={(conversationIds) =>
                        setDraftScope({ mode: 'selected', conversationIds })
                      }
                    />

                    <p className="scope-selection-summary">
                      {selectionStats.totalSelected === 0
                        ? '当前未勾选任何群聊或联系人，开启后也不会自动下载任何图片；可点击「全选」后再在下拉框中取消不需要的群聊。'
                        : `已选 ${selectionStats.groups} 个群聊、${selectionStats.users} 个联系人（共 ${selectionStats.totalSelected} / ${selectionStats.totalOptions} 个会话）`}
                    </p>
                  </div>
                ) : null}

                {!dbReady ? (
                  <p className="text-xs text-muted-foreground">
                    当前尚未连接微信数据库，连接后即可加载群聊和联系人列表进行选择。
                  </p>
                ) : null}

                <div className="scope-actions">
                  <p className={scopeDirty ? 'scope-warning' : 'scope-selection-summary'}>
                    {scopeDirty
                      ? '范围已修改，点击「保存范围」后立即对新收到的图片生效。'
                      : savedScope.mode === 'all'
                        ? '当前生效范围：全部群聊和联系人。'
                        : `当前生效范围：仅已勾选的 ${savedScope.conversationIds.length} 个会话。`}
                  </p>
                  <div className="scope-actions-buttons">
                    {scopeDirty ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingScope}
                        onClick={() => setDraftScope(savedScope)}
                      >
                        撤销修改
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      disabled={!scopeDirty || savingScope}
                      onClick={() => void handleSaveScope()}
                    >
                      {savingScope ? '保存中…' : '保存范围'}
                    </Button>
                  </div>
                </div>
              </section>

              {!canEnable ? (
                <>
                  <h2 className="settings-section-heading">发送能力授权</h2>
                  <section className="settings-card grid gap-3">
                    <p>
                      自动下载原图依赖已授权并就绪的微信发送能力，没有发送能力时不可启用。请先加入交流群，然后在群内添加群主申请授权。
                    </p>
                    <p className="settings-footnote">
                      进群请点击{' '}
                      <a
                        className="text-primary hover:underline"
                        href={GROUP_README_URL}
                        target="_blank"
                        rel="noreferrer"
                      >
                        这里
                      </a>{' '}
                      跳转。
                    </p>
                  </section>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
