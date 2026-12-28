import { randomUUID } from 'node:crypto'
import {
  GROUP_MEMORY_GROUP_SUBJECT_ID,
  buildSubjectKey,
  createEmptyTaskDiagnostics,
  resolveRangeWindowMs,
  type GroupMemoryBackgroundTask,
  type GroupMemoryBackgroundTaskStatus,
  type GroupMemoryExtractPreflight,
  type GroupMemoryExtractProgress,
  type GroupMemoryExtractRequest,
  type GroupMemoryExtractResult,
  type GroupMemoryPreflightProgress,
  type GroupMemoryRefineScopeMode,
  type GroupMemorySubject,
  type GroupMemoryTaskNotification
} from '../../shared/group-memory'
import type {
  CompiledExtractionPlan,
  GroupMemoryExtractor,
  PlannedTargetBatch
} from './extractor'
import type { GroupMemoryIdentityGuard } from './identity'
import type { GroupMemoryStore } from './store'

export interface GroupMemoryTaskManagerDeps {
  store: GroupMemoryStore
  identity: GroupMemoryIdentityGuard
  extractor: GroupMemoryExtractor
  now?: () => number
  onTaskUpdated?: (task: GroupMemoryBackgroundTask) => void
  onNotification?: (notification: GroupMemoryTaskNotification) => void
}

interface InMemoryTaskRuntime {
  task: GroupMemoryBackgroundTask
  request: GroupMemoryExtractRequest
  compiledPlan?: CompiledExtractionPlan
  pendingBatches: PlannedTargetBatch[]
  failedBatches: PlannedTargetBatch[]
  preflightController?: AbortController
  preflightPromise?: Promise<GroupMemoryExtractPreflight>
  runPromise?: Promise<GroupMemoryExtractResult>
  lastEmitAtMs: number
}

export class GroupMemoryTaskManager {
  private readonly runtimes = new Map<string, InMemoryTaskRuntime>()
  private readonly executionQueue: string[] = []
  private queueRunning = false

  constructor(private readonly deps: GroupMemoryTaskManagerDeps) {
    // 启动时把上次意外退出遗留的运行中任务标记为 interrupted，等待用户确认继续，绝不擅自扣费。
    try {
      this.deps.store.markRunningTasksInterrupted(this.nowMs())
    } catch {
      // 忽略首次空库或只读异常
    }
  }

  private nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private buildDedupeScopeKey(
    accountKey: string,
    conversationKey: string,
    scopeMode: GroupMemoryRefineScopeMode,
    subject: GroupMemorySubject
  ): string {
    const subId =
      scopeMode === 'comprehensive'
        ? '__comprehensive__'
        : subject.type === 'group'
          ? GROUP_MEMORY_GROUP_SUBJECT_ID
          : subject.senderId
    return `${accountKey}::${conversationKey}::${scopeMode}::${subId}`
  }

  private findActiveRuntimeByScope(
    accountKey: string,
    conversationKey: string,
    scopeMode: GroupMemoryRefineScopeMode,
    subject: GroupMemorySubject,
    statuses: readonly GroupMemoryBackgroundTaskStatus[]
  ): InMemoryTaskRuntime | undefined {
    const targetKey = this.buildDedupeScopeKey(accountKey, conversationKey, scopeMode, subject)
    for (const rt of this.runtimes.values()) {
      if (!statuses.includes(rt.task.status)) continue
      const k = this.buildDedupeScopeKey(
        rt.task.accountKey,
        rt.task.conversationKey,
        rt.task.scopeMode,
        rt.task.subject
      )
      if (k === targetKey) return rt
    }
    return undefined
  }

  private emitTaskUpdate(rt: InMemoryTaskRuntime, force = false): void {
    const now = this.nowMs()
    if (!force && now - rt.lastEmitAtMs < 220) return
    rt.lastEmitAtMs = now
    rt.task.updatedAtMs = now
    rt.task.elapsedMs = Math.max(0, now - rt.task.startedAtMs)
    this.persistRuntime(rt)
    this.deps.onTaskUpdated?.({ ...rt.task })
  }

  private persistRuntime(rt: InMemoryTaskRuntime): void {
    try {
      this.deps.store.saveBackgroundTask({
        task: rt.task,
        request: rt.request,
        pendingBatchesJson: JSON.stringify(rt.pendingBatches),
        failedBatchesJson: JSON.stringify(rt.failedBatches)
      })
    } catch {
      // 数据库已关闭时不抛未捕获异常
    }
  }

  private emitNotification(
    task: GroupMemoryBackgroundTask,
    title: string,
    message: string
  ): void {
    this.deps.onNotification?.({
      id: randomUUID(),
      taskId: task.taskId,
      conversationKey: task.conversationKey,
      groupName: task.groupName,
      scopeMode: task.scopeMode,
      subject: task.subject,
      targetDisplayName: task.targetDisplayName,
      status: task.status,
      title,
      message,
      createdCount: task.createdCount + task.evolvedCount + task.conflictCount,
      timestampMs: this.nowMs()
    })
  }

  /** 切换账号时立即暂停旧账号在途任务并保存断点，严格隔离不同账号的任务与缓存。 */
  onAccountChanged(prevAccountKey?: string | null): void {
    this.executionQueue.length = 0
    for (const rt of this.runtimes.values()) {
      if (prevAccountKey && rt.task.accountKey !== prevAccountKey) continue
      if (rt.preflightController) {
        rt.preflightController.abort()
      }
      if (
        rt.task.status === 'prechecking' ||
        rt.task.status === 'queued' ||
        rt.task.status === 'running' ||
        rt.task.status === 'merging'
      ) {
        this.deps.extractor.pauseTask(rt.task.taskId)
        this.deps.extractor.cancelTask(rt.task.taskId)
        rt.task.status = 'paused'
        rt.task.currentPhaseLabel = '已切换微信账号，原账号任务已暂停并保存断点'
        rt.task.canResume = rt.pendingBatches.length > 0 || rt.failedBatches.length > 0
        this.persistRuntime(rt)
      }
    }
    this.runtimes.clear()
  }

  shutdown(): void {
    const now = this.nowMs()
    this.executionQueue.length = 0
    for (const rt of this.runtimes.values()) {
      rt.preflightController?.abort()
      if (
        rt.task.status === 'prechecking' ||
        rt.task.status === 'queued' ||
        rt.task.status === 'running' ||
        rt.task.status === 'merging'
      ) {
        this.deps.extractor.cancelTask(rt.task.taskId)
        rt.task.status = 'interrupted'
        rt.task.currentPhaseLabel = '应用退出时已保存断点，重启后可继续'
        rt.task.updatedAtMs = now
        rt.task.canResume = rt.pendingBatches.length > 0 || rt.failedBatches.length > 0
        this.persistRuntime(rt)
      }
    }
  }

  listTasks(conversationKey?: string): GroupMemoryBackgroundTask[] {
    const ctx = this.deps.identity.getCurrentContext()
    if (!ctx) return []
    const persisted = this.deps.store.listBackgroundTasks(ctx.accountKey, conversationKey)
    const merged = new Map<string, GroupMemoryBackgroundTask>()
    for (const item of persisted) {
      merged.set(item.taskId, item)
    }
    for (const rt of this.runtimes.values()) {
      if (rt.task.accountKey !== ctx.accountKey) continue
      if (conversationKey && rt.task.conversationKey !== conversationKey) continue
      merged.set(rt.task.taskId, {
        ...rt.task,
        elapsedMs:
          rt.task.status === 'running' || rt.task.status === 'prechecking'
            ? Math.max(0, this.nowMs() - rt.task.startedAtMs)
            : rt.task.elapsedMs
      })
    }
    return Array.from(merged.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  }

  getTask(taskId: string): GroupMemoryBackgroundTask | null {
    const ctx = this.deps.identity.getCurrentContext()
    if (!ctx) return null
    const live = this.runtimes.get(taskId)
    if (live && live.task.accountKey === ctx.accountKey) {
      return { ...live.task }
    }
    const persisted = this.deps.store.getBackgroundTask(taskId)
    if (persisted && persisted.task.accountKey === ctx.accountKey) {
      return persisted.task
    }
    return null
  }

  /**
   * 后台化启动或附着本地预检：
   * - 若同一目标预检正在后台进行，直接附着返回同一 taskId 与实时进度（关弹窗不丢进度）；
   * - 若存在有效缓存且未要求强制重扫，毫秒级直接命中返回 ready。
   */
  async startOrAttachPreflight(
    request: GroupMemoryExtractRequest
  ): Promise<GroupMemoryBackgroundTask> {
    const ctx = this.deps.identity.getCurrentContext()
    if (!ctx) throw new Error('尚未连接微信账号，无法预检群记忆')
    this.deps.identity.assertStandardGroupConversation(request.conversationKey)

    const scopeMode: GroupMemoryRefineScopeMode =
      request.scopeMode ?? (request.subject.type === 'group' ? 'group' : 'member')

    if (!request.forceRefreshPreflight) {
      const existingPrecheck = this.findActiveRuntimeByScope(
        ctx.accountKey,
        request.conversationKey,
        scopeMode,
        request.subject,
        ['prechecking']
      )
      if (existingPrecheck) {
        return { ...existingPrecheck.task }
      }

      // 若已有正在运行/排队的 AI 提炼任务，也直接返回其状态供前端接管展示，防止重复启动
      const existingRunning = this.findActiveRuntimeByScope(
        ctx.accountKey,
        request.conversationKey,
        scopeMode,
        request.subject,
        ['queued', 'running', 'merging']
      )
      if (existingRunning) {
        return { ...existingRunning.task }
      }
    }

    const now = this.nowMs()
    const senderId =
      scopeMode === 'member' && request.subject.type === 'member'
        ? request.subject.senderId
        : undefined
    const effective = this.deps.store.getEffectiveSettings(
      ctx.accountKey,
      request.conversationKey,
      senderId,
      request.override
    )
    const { startMs, endMs } = resolveRangeWindowMs(
      effective.rangePreset,
      now,
      effective.customStartMs,
      effective.customEndMs
    )
    const groupName = this.deps.identity.getGroupDisplayName(request.conversationKey)
    const taskId = `gm-task-${randomUUID()}`
    const controller = new AbortController()

    const initialTask: GroupMemoryBackgroundTask = {
      taskId,
      accountKey: ctx.accountKey,
      conversationKey: request.conversationKey,
      groupName,
      scopeMode,
      subject: request.subject,
      targetDisplayName:
        scopeMode === 'comprehensive'
          ? `${groupName} · 全群综合`
          : request.subject.type === 'group'
            ? `${groupName} · 本群公共记忆`
            : request.targetDisplayNameHint && request.targetDisplayNameHint !== '群成员'
              ? request.targetDisplayNameHint
              : '群成员',
      strategy: effective.strategy,
      depth: effective.depth,
      rangePreset: effective.rangePreset,
      startMs,
      endMs,
      status: 'prechecking',
      currentPhaseLabel: '正在启动本地预检…',
      percent: 0,
      processedBatches: 0,
      totalBatches: 0,
      analyzedMessages: 0,
      plannedMessages: 0,
      remainingMessages: 0,
      unselectedHistoryMessages: 0,
      createdCount: 0,
      updatedCount: 0,
      evolvedCount: 0,
      duplicateCount: 0,
      conflictCount: 0,
      pendingReviewCount: 0,
      newTagCount: 0,
      callsUsed: 0,
      maxCalls: null,
      tokensUsed: 0,
      maxTokens: effective.taskBudget.maxTotalTokens ?? null,
      failedBatchCount: 0,
      startedAtMs: now,
      updatedAtMs: now,
      elapsedMs: 0,
      estimatedRemainingMs: null,
      preflightProgress: null,
      preflight: null,
      diagnostics: createEmptyTaskDiagnostics(),
      canResume: false,
      canRetryFailed: false
    }

    const rt: InMemoryTaskRuntime = {
      task: initialTask,
      request,
      pendingBatches: [],
      failedBatches: [],
      preflightController: controller,
      lastEmitAtMs: 0
    }
    this.runtimes.set(taskId, rt)
    this.emitTaskUpdate(rt, true)

    // 异步在后台推进预检，不阻塞 IPC 返回，即使弹窗立刻关闭也会在后台完成并缓存！
    rt.preflightPromise = this.deps.extractor
      .compilePlan(request, {
        taskId,
        signal: controller.signal,
        onPreflightProgress: (prog: GroupMemoryPreflightProgress) => {
          rt.task.preflightProgress = prog
          rt.task.currentPhaseLabel = prog.stageLabel
          rt.task.percent = prog.percent
          rt.task.estimatedRemainingMs = prog.estimatedRemainingMs
          this.emitTaskUpdate(rt, prog.stageIndex === 10)
        }
      })
      .then((plan) => {
        if (controller.signal.aborted) {
          rt.task.status = 'cancelled'
          rt.task.currentPhaseLabel = '本地预检已取消'
          this.emitTaskUpdate(rt, true)
          return plan.preflight
        }
        rt.compiledPlan = plan
        rt.pendingBatches = [...plan.targetBatches]
        rt.task.preflight = plan.preflight
        rt.task.targetDisplayName = plan.preflight.targetDisplayName
        rt.task.status = 'ready'
        rt.task.currentPhaseLabel = plan.preflight.fromCache
          ? '已恢复本地预检缓存，确认后即可连续提炼'
          : '本地预检已完成，确认后即可连续提炼'
        rt.task.percent = 100
        rt.task.totalBatches = plan.preflight.estimatedBatches
        rt.task.plannedMessages = plan.preflight.selectedForAiCount
        rt.task.remainingMessages = plan.preflight.selectedForAiCount
        rt.task.unselectedHistoryMessages = plan.preflight.remainingUnanalyzedCount
        rt.task.maxCalls = plan.preflight.maxAiCallsPerRun
        rt.task.diagnostics.rawScannedCount = plan.preflight.scannedMessages
        rt.task.diagnostics.preliminaryFilteredCount = plan.preflight.memberTotalMessages
        rt.task.diagnostics.submittedToAiCount = plan.preflight.selectedForAiCount
        this.emitTaskUpdate(rt, true)
        return plan.preflight
      })
      .catch((err) => {
        if (controller.signal.aborted) {
          rt.task.status = 'cancelled'
          rt.task.currentPhaseLabel = '本地预检已取消'
        } else {
          rt.task.status = 'failed'
          rt.task.error = err instanceof Error ? err.message : '本地预检失败'
          rt.task.currentPhaseLabel = rt.task.error
        }
        this.emitTaskUpdate(rt, true)
        throw err
      })

    // 弹窗关闭后可能没有调用方等待预检，失败状态仍由任务中心展示。
    void rt.preflightPromise.catch(() => undefined)
    return { ...rt.task }
  }

  /**
   * 启动后台连续 AI 提炼任务（立即入队返回任务快照，关闭弹窗/抽屉/切换页面完全不影响后台执行）。
   */
  async startBackgroundExtract(input: {
    request: GroupMemoryExtractRequest
    preflightTaskId?: string
  }): Promise<GroupMemoryBackgroundTask> {
    const ctx = this.deps.identity.getCurrentContext()
    if (!ctx) throw new Error('尚未连接微信账号，无法启动提炼任务')
    this.deps.identity.assertStandardGroupConversation(input.request.conversationKey)

    const scopeMode: GroupMemoryRefineScopeMode =
      input.request.scopeMode ?? (input.request.subject.type === 'group' ? 'group' : 'member')

    // 任务去重：同一目标已有排队或运行中的任务时直接返回，禁止重复启动扣费
    const existingActive = this.findActiveRuntimeByScope(
      ctx.accountKey,
      input.request.conversationKey,
      scopeMode,
      input.request.subject,
      ['queued', 'running', 'merging']
    )
    if (existingActive) {
      return { ...existingActive.task }
    }

    const taskId = input.preflightTaskId
    let rt = taskId ? this.runtimes.get(taskId) : undefined
    const saved = taskId && !rt ? this.deps.store.getBackgroundTask(taskId) : null
    const target = rt?.task ?? saved?.task
    if (
      taskId &&
      (!target ||
        target.accountKey !== ctx.accountKey ||
        target.conversationKey !== input.request.conversationKey ||
        target.scopeMode !== scopeMode ||
        target.subject.type !== input.request.subject.type ||
        buildSubjectKey(target.subject).subjectId !== buildSubjectKey(input.request.subject).subjectId)
    ) {
      throw new Error('预检目标与当前档案不一致，请重新预检')
    }

    if (!rt) {
      if (saved && saved.task.status !== 'ready') throw new Error('该计划已失效，请重新预检')
      // 重启后仍按原预检的范围、排除项和预算执行，避免弹窗默认值覆盖用户选择。
      const request = saved ? { ...saved.request, forceRefreshPreflight: false } : input.request
      const created = await this.startOrAttachPreflight(request)
      rt = this.runtimes.get(created.taskId)
    }
    if (!rt) throw new Error('未找到预检任务，请重新预检')
    if (rt.task.status === 'prechecking') await rt.preflightPromise
    if (this.runtimes.get(rt.task.taskId) !== rt) throw new Error('账号已切换，请重新预检')
    const active = this.findActiveRuntimeByScope(
      ctx.accountKey,
      input.request.conversationKey,
      scopeMode,
      input.request.subject,
      ['queued', 'running', 'merging']
    )
    if (active) return { ...active.task }
    if (rt.task.status !== 'ready' || !rt.compiledPlan) {
      throw new Error('该计划已失效，请重新预检')
    }

    const now = this.nowMs()
    rt.task.status = 'queued'
    rt.task.startedAtMs = now
    rt.task.currentPhaseLabel = '已加入后台提炼队列，即将开始…'
    rt.task.percent = 0
    rt.task.error = undefined
    this.emitTaskUpdate(rt, true)

    if (!this.executionQueue.includes(rt.task.taskId)) {
      this.executionQueue.push(rt.task.taskId)
    }
    void this.pumpQueue()
    return { ...rt.task }
  }

  /** 从断点（paused / budget_exhausted / interrupted / partial / failed）恢复或仅重试失败批次。 */
  async resumeBackgroundTask(input: {
    taskId: string
    retryFailedOnly?: boolean
    additionalAiCalls?: number
    additionalTokens?: number
  }): Promise<GroupMemoryBackgroundTask> {
    const ctx = this.deps.identity.getCurrentContext()
    if (!ctx) throw new Error('尚未连接微信账号')

    let rt = this.runtimes.get(input.taskId)
    if (!rt) {
      const persisted = this.deps.store.getBackgroundTask(input.taskId)
      if (!persisted || persisted.task.accountKey !== ctx.accountKey) {
        throw new Error('找不到可恢复的提炼任务')
      }
      const safeParseBatches = (raw: string): PlannedTargetBatch[] => {
        try {
          return JSON.parse(raw) as PlannedTargetBatch[]
        } catch {
          return []
        }
      }
      rt = {
        task: persisted.task,
        request: persisted.request,
        pendingBatches: safeParseBatches(persisted.pendingBatchesJson),
        failedBatches: safeParseBatches(persisted.failedBatchesJson),
        lastEmitAtMs: 0
      }
      this.runtimes.set(input.taskId, rt)
    }

    if (
      rt.task.status === 'running' ||
      rt.task.status === 'queued' ||
      rt.task.status === 'merging'
    ) {
      return { ...rt.task }
    }

    const batchesToRun = input.retryFailedOnly
      ? [...rt.failedBatches]
      : [...rt.failedBatches, ...rt.pendingBatches]

    if (batchesToRun.length === 0) {
      // 若持久化断点中没有保存批次对象，则自动走增量重编计划（已成功批次有 gm_runs 与 gm_scoped_message_states 保护，绝不重复扣费）
      rt.compiledPlan = await this.deps.extractor.compilePlan(rt.request, {
        taskId: rt.task.taskId
      })
      rt.pendingBatches = [...rt.compiledPlan.targetBatches]
      rt.failedBatches = []
    } else {
      rt.pendingBatches = batchesToRun
      rt.failedBatches = []
    }

    if (input.additionalAiCalls && input.additionalAiCalls > 0) {
      const baseMax = rt.task.maxCalls ?? rt.task.callsUsed
      const nextMax = baseMax + input.additionalAiCalls
      rt.task.maxCalls = nextMax
      rt.request = {
        ...rt.request,
        override: {
          ...rt.request.override,
          maxAiCallsPerRun: nextMax
        }
      }
    }
    if (input.additionalTokens && input.additionalTokens > 0) {
      const baseTok = rt.task.maxTokens ?? rt.task.tokensUsed
      const nextTok = baseTok + input.additionalTokens
      rt.task.maxTokens = nextTok
      rt.request = {
        ...rt.request,
        override: {
          ...rt.request.override,
          taskBudget: {
            executeAllPlanned: true,
            concurrency: 1,
            requestIntervalMs: 150,
            maxRetriesPerBatch: 2,
            ...rt.request.override?.taskBudget,
            maxTotalTokens: nextTok
          }
        }
      }
    }

    rt.task.status = 'queued'
    rt.task.error = undefined
    rt.task.failedBatchCount = 0
    rt.task.currentPhaseLabel = input.retryFailedOnly
      ? '正在排队重试失败批次…'
      : '正在从上次断点恢复提炼…'
    this.emitTaskUpdate(rt, true)

    if (!this.executionQueue.includes(rt.task.taskId)) {
      this.executionQueue.push(rt.task.taskId)
    }
    void this.pumpQueue()
    return { ...rt.task }
  }

  pauseTask(taskId: string): GroupMemoryBackgroundTask | null {
    const rt = this.runtimes.get(taskId)
    if (!rt) return this.getTask(taskId)

    const qIdx = this.executionQueue.indexOf(taskId)
    if (qIdx >= 0) {
      this.executionQueue.splice(qIdx, 1)
      rt.task.status = 'paused'
      rt.task.currentPhaseLabel = '任务已暂停，可随时继续'
      rt.task.canResume = true
      this.emitTaskUpdate(rt, true)
      return { ...rt.task }
    }

    if (rt.task.status === 'prechecking' && rt.preflightController) {
      rt.preflightController.abort()
      rt.task.status = 'paused'
      rt.task.currentPhaseLabel = '本地预检已暂停'
      this.emitTaskUpdate(rt, true)
      return { ...rt.task }
    }

    this.deps.extractor.pauseTask(taskId)
    rt.task.currentPhaseLabel = '正在完成当前批次并暂停保存断点…'
    this.emitTaskUpdate(rt, true)
    return { ...rt.task }
  }

  cancelTask(taskId: string): GroupMemoryBackgroundTask | null {
    const rt = this.runtimes.get(taskId)
    const qIdx = this.executionQueue.indexOf(taskId)
    if (qIdx >= 0) this.executionQueue.splice(qIdx, 1)

    if (!rt) {
      const persisted = this.deps.store.getBackgroundTask(taskId)
      if (!persisted) return null
      persisted.task.status = 'cancelled'
      persisted.task.currentPhaseLabel = '任务已取消，已保留已成功生成的记忆'
      persisted.task.canResume = false
      persisted.task.updatedAtMs = this.nowMs()
      this.deps.store.saveBackgroundTask(persisted)
      this.deps.onTaskUpdated?.(persisted.task)
      return persisted.task
    }

    rt.preflightController?.abort()
    this.deps.extractor.cancelTask(taskId)
    rt.task.status = 'cancelled'
    rt.task.currentPhaseLabel = '任务已取消，已保留已成功生成的记忆'
    rt.task.canResume = false
    this.emitTaskUpdate(rt, true)
    return { ...rt.task }
  }

  /** 接收底层 extractor 的细粒度进度事件并同步到当前活跃后台任务。 */
  handleExtractorProgress(progress: GroupMemoryExtractProgress): void {
    const rt = this.runtimes.get(progress.taskId)
    if (!rt) return
    rt.task.currentPhaseLabel = progress.phaseLabel
    rt.task.processedBatches = progress.processedBatches
    rt.task.totalBatches = Math.max(rt.task.totalBatches, progress.totalBatches)
    if (progress.analyzedMessages !== undefined) {
      rt.task.analyzedMessages = progress.analyzedMessages
    }
    if (progress.plannedMessages !== undefined && progress.plannedMessages > 0) {
      rt.task.plannedMessages = progress.plannedMessages
    }
    if (progress.remainingMessages !== undefined) {
      rt.task.remainingMessages = progress.remainingMessages
    }
    rt.task.callsUsed = progress.callsUsed
    rt.task.tokensUsed = progress.tokensUsed
    rt.task.createdCount = progress.createdCount
    rt.task.updatedCount = progress.updatedCount
    rt.task.evolvedCount = progress.evolvedCount
    rt.task.duplicateCount = progress.duplicateCount
    rt.task.conflictCount = progress.conflictCount
    rt.task.pendingReviewCount =
      progress.createdCount + progress.evolvedCount + progress.conflictCount
    if (progress.diagnostics) {
      rt.task.diagnostics = progress.diagnostics
    }
    if (progress.estimatedRemainingMs !== undefined) {
      rt.task.estimatedRemainingMs = progress.estimatedRemainingMs
    }
    if (rt.task.plannedMessages > 0) {
      rt.task.percent = Math.min(
        99,
        Math.round((rt.task.analyzedMessages / rt.task.plannedMessages) * 1000) / 10
      )
    } else if (rt.task.totalBatches > 0) {
      rt.task.percent = Math.min(
        99,
        Math.round((rt.task.processedBatches / rt.task.totalBatches) * 1000) / 10
      )
    }
    if (progress.phase === 'merging_memory' || progress.phase === 'ai_reducing') {
      rt.task.status = 'merging'
    }
    this.emitTaskUpdate(rt, false)
  }

  private async pumpQueue(): Promise<void> {
    if (this.queueRunning) return
    this.queueRunning = true
    try {
      while (this.executionQueue.length > 0) {
        const nextTaskId = this.executionQueue.shift()!
        const rt = this.runtimes.get(nextTaskId)
        if (!rt || rt.task.status !== 'queued') continue
        await this.executeRuntimeTask(rt)
      }
    } finally {
      this.queueRunning = false
    }
  }

  private async executeRuntimeTask(rt: InMemoryTaskRuntime): Promise<void> {
    rt.task.status = 'running'
    rt.task.currentPhaseLabel = '正在启动 AI 分批提炼…'
    this.emitTaskUpdate(rt, true)

    const prevAnalyzedBase = rt.task.analyzedMessages
    const prevCreatedBase = rt.task.createdCount
    const prevUpdatedBase = rt.task.updatedCount
    const prevEvolvedBase = rt.task.evolvedCount
    const prevDupBase = rt.task.duplicateCount
    const prevConflictBase = rt.task.conflictCount
    const prevTagBase = rt.task.newTagCount
    const prevCallsBase = rt.task.callsUsed
    const prevTokensBase = rt.task.tokensUsed

    try {
      const res = await this.deps.extractor.run(rt.request, rt.task.taskId, {
        precompiledPlan: rt.compiledPlan,
        initialPendingBatches: rt.pendingBatches.length > 0 ? rt.pendingBatches : undefined,
        onBatchCommitted: (snap) => {
          rt.pendingBatches = snap.remainingBatches
          rt.failedBatches = snap.failedBatches
          rt.task.failedBatchCount = snap.failedBatches.length
          rt.task.processedBatches = snap.processedBatches
          rt.task.totalBatches = Math.max(rt.task.totalBatches, snap.totalBatches)
          rt.task.analyzedMessages = prevAnalyzedBase + snap.analyzedMessages
          rt.task.plannedMessages = Math.max(
            rt.task.plannedMessages,
            prevAnalyzedBase + snap.plannedMessages
          )
          rt.task.remainingMessages = snap.remainingMessages
          rt.task.createdCount = prevCreatedBase + snap.createdCount
          rt.task.updatedCount = prevUpdatedBase + snap.updatedCount
          rt.task.evolvedCount = prevEvolvedBase + snap.evolvedCount
          rt.task.duplicateCount = prevDupBase + snap.duplicateCount
          rt.task.conflictCount = prevConflictBase + snap.conflictCount
          rt.task.pendingReviewCount =
            rt.task.createdCount + rt.task.evolvedCount + rt.task.conflictCount
          rt.task.newTagCount = prevTagBase + snap.newTagCount
          rt.task.callsUsed = prevCallsBase + snap.callsUsed
          rt.task.tokensUsed = prevTokensBase + snap.tokensUsed
          rt.task.diagnostics = snap.diagnostics
          if (rt.task.plannedMessages > 0) {
            rt.task.percent =
              Math.round((rt.task.analyzedMessages / rt.task.plannedMessages) * 1000) / 10
          }
          const elapsed = Math.max(1, this.nowMs() - rt.task.startedAtMs)
          rt.task.estimatedRemainingMs =
            snap.analyzedMessages > 0 && snap.remainingMessages > 0
              ? Math.round((elapsed / snap.analyzedMessages) * snap.remainingMessages)
              : 0
          this.emitTaskUpdate(rt, true)
        }
      })

      if (res.diagnostics) {
        rt.task.diagnostics = res.diagnostics
      }
      rt.task.callsUsed = Math.max(rt.task.callsUsed, prevCallsBase + res.aiCallsUsed)
      rt.task.tokensUsed = Math.max(rt.task.tokensUsed, prevTokensBase + res.tokensUsed)
      rt.task.createdCount = Math.max(rt.task.createdCount, prevCreatedBase + res.createdCount)
      rt.task.updatedCount = Math.max(rt.task.updatedCount, prevUpdatedBase + res.updatedCount)
      rt.task.evolvedCount = Math.max(rt.task.evolvedCount, prevEvolvedBase + res.evolvedCount)
      rt.task.duplicateCount = Math.max(rt.task.duplicateCount, prevDupBase + res.duplicateCount)
      rt.task.conflictCount = Math.max(rt.task.conflictCount, prevConflictBase + res.conflictCount)
      rt.task.newTagCount = Math.max(rt.task.newTagCount, prevTagBase + res.newTagCount)
      rt.task.pendingReviewCount =
        rt.task.createdCount + rt.task.evolvedCount + rt.task.conflictCount
      rt.task.error = res.error
      rt.task.failedBatchCount = rt.failedBatches.length

      const totalProduced =
        rt.task.createdCount +
        rt.task.updatedCount +
        rt.task.evolvedCount +
        rt.task.conflictCount +
        rt.task.duplicateCount

      if (res.status === 'cancelled') {
        rt.task.status = 'cancelled'
        rt.task.currentPhaseLabel = '提炼已取消，已保留已生成的记忆'
      } else if (res.status === 'paused_budget') {
        rt.task.status = 'budget_exhausted'
        rt.task.currentPhaseLabel = '已达设定的预算上限，可追加预算后继续'
      } else if (res.status === 'paused') {
        rt.task.status = 'paused'
        rt.task.currentPhaseLabel = res.error || '任务已暂停，可从断点继续'
      } else if (res.status === 'partial') {
        rt.task.status = 'partial'
        rt.task.currentPhaseLabel = res.error || '部分批次已完成，存在失败批次可重试'
      } else if (res.status === 'error' || res.status === 'blocked') {
        rt.task.status = 'failed'
        rt.task.currentPhaseLabel = res.error || '提炼失败'
      } else if (totalProduced === 0) {
        rt.pendingBatches = []
        rt.task.remainingMessages = 0
        rt.task.percent = 100
        rt.task.status = 'completed_empty'
        rt.task.currentPhaseLabel = `已分析 ${rt.task.analyzedMessages} 条有效消息，未发现符合当前分类要求的长期记忆`
      } else {
        rt.pendingBatches = []
        rt.task.remainingMessages = 0
        rt.task.percent = 100
        rt.task.status = 'completed'
        rt.task.currentPhaseLabel = res.error || `提炼完成，共生成 ${rt.task.pendingReviewCount} 条候选记忆`
      }

      rt.task.estimatedRemainingMs = 0
      rt.task.canResume =
        (rt.task.status === 'paused' ||
          rt.task.status === 'budget_exhausted' ||
          rt.task.status === 'partial' ||
          rt.task.status === 'failed') &&
        (rt.pendingBatches.length > 0 || rt.failedBatches.length > 0 || res.canResume)
      rt.task.canRetryFailed = rt.failedBatches.length > 0

      this.emitTaskUpdate(rt, true)

      if (rt.task.status === 'completed') {
        this.emitNotification(
          rt.task,
          `群记忆提炼完成 · ${rt.task.targetDisplayName}`,
          `新增 ${rt.task.createdCount + rt.task.evolvedCount + rt.task.conflictCount} 条候选记忆，点击查看并确认。`
        )
      } else if (rt.task.status === 'completed_empty') {
        this.emitNotification(
          rt.task,
          `群记忆分析结束 · ${rt.task.targetDisplayName}`,
          `已分析 ${rt.task.analyzedMessages} 条消息，暂未发现符合当前分类的新记忆。`
        )
      } else if (
        rt.task.status === 'failed' ||
        rt.task.status === 'partial' ||
        rt.task.status === 'budget_exhausted'
      ) {
        this.emitNotification(
          rt.task,
          `群记忆任务暂停/需关注 · ${rt.task.targetDisplayName}`,
          rt.task.error || rt.task.currentPhaseLabel
        )
      }
    } catch (err) {
      rt.task.status = 'failed'
      rt.task.error = err instanceof Error ? err.message : '后台提炼异常'
      rt.task.currentPhaseLabel = rt.task.error
      rt.task.canResume = rt.pendingBatches.length > 0 || rt.failedBatches.length > 0
      rt.task.canRetryFailed = rt.failedBatches.length > 0
      this.emitTaskUpdate(rt, true)
    }
  }
}
