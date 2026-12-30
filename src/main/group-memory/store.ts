import { preferenceKey } from './fact-key'
import {
  cleanAliases,
  type MemoryProfile,
  type MemoryPermission
} from '../../shared/memory-profile'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  GROUP_MEMORY_GROUP_SUBJECT_ID,
  buildSubjectKey,
  createEmptyTaskDiagnostics,
  isEntryExpired,
  isEntryReviewStale,
  normalizeMemoryText,
  resolveEffectiveGroupMemorySettings,
  type GroupMemoryBackgroundTask,
  type GroupMemoryBackgroundTaskStatus,
  type GroupMemoryConflictResolution,
  type GroupMemoryDepth,
  type GroupMemoryEffectiveSettings,
  type GroupMemoryEntry,
  type GroupMemoryEvidence,
  type GroupMemoryExtractPreflight,
  type GroupMemoryExtractRequest,
  type GroupMemoryExtractStrategy,
  type GroupMemoryExtractTaskSnapshot,
  type GroupMemoryKind,
  type GroupMemoryMessageProcessStatus,
  type GroupMemoryOrigin,
  type GroupMemoryRangePreset,
  type GroupMemoryRefineScopeMode,
  type GroupMemoryReviewState,
  type GroupMemoryScope,
  type GroupMemorySettingsPatch,
  type GroupMemorySettingsSnapshot,
  type GroupMemorySubject,
  type GroupMemoryTag,
  type GroupMemoryTaskDiagnostics
} from '../../shared/group-memory'

const SCHEMA_VERSION = 5

export class GroupMemoryRevisionError extends Error {
  constructor(message = '该记忆已被其他操作修改，请刷新后重试') {
    super(message)
    this.name = 'GroupMemoryRevisionError'
  }
}

export class GroupMemoryStorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GroupMemoryStorageError'
  }
}

export interface UpsertExtractedEntryInput {
  references?: string[]
  localOnly?: boolean
  scope: GroupMemoryScope
  kind: GroupMemoryKind
  summary: string
  evidence: GroupMemoryEvidence[]
  suggestedTag?: string
  expiresAtMs?: number
  isProposal?: boolean
  needsExpiryDate?: boolean
  nowMs: number
}

export interface UpsertExtractedEntryOutcome {
  action:
    | 'created'
    | 'merged_evidence'
    | 'duplicate'
    | 'evolved'
    | 'conflict'
    | 'suppressed'
    | 'skipped_locked'
  entry?: GroupMemoryEntry
}

export interface MessageProcessStateRecord {
  accountKey: string
  conversationKey: string
  /** 隔离提炼目标：成员提炼为成员 senderId，本群公共提炼为 '__group__'。 */
  targetSubject?: string
  senderId: string
  messageId: string
  contentHash: string
  sentAtMs: number
  strategy: GroupMemoryExtractStrategy
  promptVersion: string
  modelKey: string
  status: GroupMemoryMessageProcessStatus
  lastRunId: string
  updatedAtMs: number
}

export interface PersistedPreflightCacheRecord {
  cacheKey: string
  accountKey: string
  conversationKey: string
  scopeMode: GroupMemoryRefineScopeMode
  subjectId: string
  rangePreset: GroupMemoryRangePreset
  startMs: number
  endMs: number
  sourceHighWaterMs: number
  lastCursorJson: string | null
  scannedCount: number
  groupTotalCount: number
  memberTotalCount: number
  filteredCount: number
  validCandidateCount: number
  stage: string
  unitsJson: string
  completedAtMs: number | null
  updatedAtMs: number
}

export interface PersistedBackgroundTaskRow {
  task: GroupMemoryBackgroundTask
  request: GroupMemoryExtractRequest
  /** 待处理批次（每批保存单元 JSON 或消息引用，供断点续跑与失败重试）。 */
  pendingBatchesJson: string
  failedBatchesJson: string
}

export interface PersistedExtractTaskRecord {
  taskId: string
  accountKey: string
  conversationKey: string
  subjectType: 'group' | 'member'
  subjectId: string
  strategy: GroupMemoryExtractStrategy
  rangePreset: GroupMemoryRangePreset
  startMs: number
  endMs: number
  modelKey: string
  promptVersion: string
  status: 'running' | 'paused' | 'completed' | 'cancelled' | 'error'
  callsUsed: number
  maxCalls: number
  tokensUsed: number
  processedBatches: number
  totalBatches: number
  pendingMessageIds: string[]
  failedBatches: string[][]
  summary?: Record<string, unknown>
  errorMessage?: string
  createdAtMs: number
  updatedAtMs: number
}

export interface CreateManualEntryInput {
  scope: GroupMemoryScope
  kind: GroupMemoryKind
  summary: string
  expiresAtMs?: number
  pinned?: boolean
  nowMs: number
}

export interface UpdateEntryInput {
  accountKey: string
  conversationKey: string
  entryId: string
  expectedRevision: number
  summary?: string
  kind?: GroupMemoryKind
  locked?: boolean
  pinned?: boolean
  expiresAtMs?: number | null
  needsExpiryDate?: boolean
  nowMs: number
}

export interface RunBatchRecord {
  accountKey: string
  conversationKey: string
  subjectType: 'group' | 'member'
  subjectId: string
  settingsVersion: number
  batchFingerprint: string
  lastAnchorMessageId: string
  lastSentAtMs: number
  createdCount: number
  updatedCount: number
  updatedAtMs: number
}

export function computeEvidenceSignature(
  subject: GroupMemorySubject,
  evidence: GroupMemoryEvidence[]
): string {
  const { subjectType, subjectId } = buildSubjectKey(subject)
  const parts = evidence
    .map((item) => `${item.anchorMessageId}:${item.senderId}:${item.sourceFingerprint}`)
    .sort()
  return createHash('sha256')
    .update(`${subjectType}|${subjectId}|${parts.join('|')}`)
    .digest('hex')
    .slice(0, 32)
}

export function computeBatchFingerprint(input: {
  accountKey: string
  conversationKey: string
  subject: GroupMemorySubject
  settingsVersion: number
  allowedKinds: GroupMemoryKind[]
  limit: number
  messageKeys: string[]
}): string {
  const { subjectType, subjectId } = buildSubjectKey(input.subject)
  return createHash('sha256')
    .update(
      JSON.stringify({
        a: input.accountKey,
        c: input.conversationKey,
        st: subjectType,
        si: subjectId,
        sv: input.settingsVersion,
        k: [...input.allowedKinds].sort(),
        l: input.limit,
        m: input.messageKeys
      })
    )
    .digest('hex')
}

export class GroupMemoryStore {
  private readonly db: DatabaseSync
  private closed = false

  constructor(databasePath: string) {
    try {
      mkdirSync(dirname(databasePath), { recursive: true })
      this.db = new DatabaseSync(databasePath)
      this.db.exec('PRAGMA journal_mode = WAL;')
      this.db.exec('PRAGMA foreign_keys = ON;')
      this.migrate()
    } catch (error) {
      throw new GroupMemoryStorageError(
        `群记忆数据库初始化失败或已损坏：${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  private assertOpen(): void {
    if (this.closed) throw new GroupMemoryStorageError('群记忆数据库已关闭')
  }

  private withTransaction<T>(fn: () => T): T {
    this.assertOpen()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时不掩盖原始异常。
      }
      throw error
    }
  }

  private migrate(): void {
    const versionRow = this.db.prepare('PRAGMA user_version').get() as
      | Record<string, unknown>
      | undefined
    const currentVersion = Number(versionRow?.user_version ?? 0)
    if (currentVersion >= SCHEMA_VERSION) return

    this.withTransaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS gm_profiles (
          account_key TEXT NOT NULL, conversation_key TEXT NOT NULL, subject_id TEXT NOT NULL,
          data TEXT NOT NULL, PRIMARY KEY(account_key,conversation_key,subject_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS gm_access (
          account_key TEXT NOT NULL, conversation_key TEXT NOT NULL, extension_id TEXT NOT NULL,
          permission TEXT NOT NULL, PRIMARY KEY(account_key,conversation_key,extension_id,permission)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS gm_entries (
          id TEXT PRIMARY KEY,
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          subject_type TEXT NOT NULL CHECK (subject_type IN ('group', 'member')),
          subject_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          summary TEXT NOT NULL,
          normalized_summary TEXT NOT NULL,
          origin TEXT NOT NULL CHECK (origin IN ('manual', 'extract')),
          review TEXT NOT NULL CHECK (review IN ('pending', 'confirmed', 'conflict', 'expired', 'unavailable')),
          allow_reply INTEGER NOT NULL DEFAULT 0,
          locked INTEGER NOT NULL DEFAULT 0,
          pinned INTEGER NOT NULL DEFAULT 0,
          is_proposal INTEGER NOT NULL DEFAULT 0,
          needs_expiry_date INTEGER NOT NULL DEFAULT 0,
          last_evidence_at_ms INTEGER,
          expires_at_ms INTEGER,
          conflict_with_id TEXT,
          suggested_tag TEXT,
          reviewed_at_ms INTEGER,
          revision INTEGER NOT NULL DEFAULT 1,
          created_at_ms INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL
        ) STRICT;

        CREATE INDEX IF NOT EXISTS idx_gm_entries_scope
          ON gm_entries (account_key, conversation_key, subject_type, subject_id);

        CREATE TABLE IF NOT EXISTS gm_evidence (
          entry_id TEXT NOT NULL,
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          anchor_message_id TEXT NOT NULL,
          sent_at_ms INTEGER NOT NULL,
          sender_id TEXT NOT NULL,
          source_fingerprint TEXT NOT NULL,
          PRIMARY KEY (entry_id, anchor_message_id),
          FOREIGN KEY (entry_id) REFERENCES gm_entries(id) ON DELETE CASCADE
        ) STRICT;

        CREATE INDEX IF NOT EXISTS idx_gm_evidence_anchor
          ON gm_evidence (account_key, conversation_key, anchor_message_id);

        CREATE TABLE IF NOT EXISTS gm_tags (
          id TEXT PRIMARY KEY,
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          subject_type TEXT NOT NULL CHECK (subject_type IN ('group', 'member')),
          subject_id TEXT NOT NULL,
          name TEXT NOT NULL,
          normalized_name TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('manual', 'auto')),
          locked INTEGER NOT NULL DEFAULT 0,
          created_at_ms INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL,
          UNIQUE (account_key, conversation_key, subject_type, subject_id, normalized_name)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS gm_entry_tags (
          entry_id TEXT NOT NULL,
          tag_id TEXT NOT NULL,
          PRIMARY KEY (entry_id, tag_id),
          FOREIGN KEY (entry_id) REFERENCES gm_entries(id) ON DELETE CASCADE,
          FOREIGN KEY (tag_id) REFERENCES gm_tags(id) ON DELETE CASCADE
        ) STRICT;

        CREATE TABLE IF NOT EXISTS gm_settings (
          account_key TEXT NOT NULL,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('account', 'group', 'member')),
          conversation_key TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          updated_at_ms INTEGER NOT NULL,
          PRIMARY KEY (account_key, scope_type, conversation_key, subject_id)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS gm_runs (
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          subject_type TEXT NOT NULL CHECK (subject_type IN ('group', 'member')),
          subject_id TEXT NOT NULL,
          settings_version INTEGER NOT NULL,
          batch_fingerprint TEXT NOT NULL,
          last_anchor_message_id TEXT NOT NULL,
          last_sent_at_ms INTEGER NOT NULL,
          created_count INTEGER NOT NULL DEFAULT 0,
          updated_count INTEGER NOT NULL DEFAULT 0,
          updated_at_ms INTEGER NOT NULL,
          PRIMARY KEY (account_key, conversation_key, subject_type, subject_id, batch_fingerprint)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS gm_suppressions (
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          subject_type TEXT NOT NULL CHECK (subject_type IN ('group', 'member')),
          subject_id TEXT NOT NULL,
          evidence_signature TEXT NOT NULL,
          reason TEXT NOT NULL CHECK (reason IN ('forgotten', 'ignored')),
          created_at_ms INTEGER NOT NULL,
          PRIMARY KEY (account_key, conversation_key, subject_type, subject_id, evidence_signature)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS gm_last_member (
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          updated_at_ms INTEGER NOT NULL,
          PRIMARY KEY (account_key, conversation_key)
        ) STRICT;

        CREATE TABLE IF NOT EXISTS gm_message_states (
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          sent_at_ms INTEGER NOT NULL,
          strategy TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          model_key TEXT NOT NULL,
          status TEXT NOT NULL CHECK (
            status IN (
              'scanned',
              'filtered',
              'selected',
              'pending_ai',
              'analyzed',
              'candidate_created',
              'confirmed',
              'ignored_or_forgotten'
            )
          ),
          last_run_id TEXT NOT NULL,
          updated_at_ms INTEGER NOT NULL,
          PRIMARY KEY (account_key, conversation_key, sender_id, message_id)
        ) STRICT;

        CREATE INDEX IF NOT EXISTS idx_gm_message_states_lookup
          ON gm_message_states (account_key, conversation_key, sender_id, status);

        CREATE TABLE IF NOT EXISTS gm_extract_tasks (
          task_id TEXT PRIMARY KEY,
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          subject_type TEXT NOT NULL CHECK (subject_type IN ('group', 'member')),
          subject_id TEXT NOT NULL,
          strategy TEXT NOT NULL,
          range_preset TEXT NOT NULL,
          start_ms INTEGER NOT NULL,
          end_ms INTEGER NOT NULL,
          model_key TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('running', 'paused', 'completed', 'cancelled', 'error')),
          calls_used INTEGER NOT NULL DEFAULT 0,
          max_calls INTEGER NOT NULL DEFAULT 2,
          tokens_used INTEGER NOT NULL DEFAULT 0,
          processed_batches INTEGER NOT NULL DEFAULT 0,
          total_batches INTEGER NOT NULL DEFAULT 0,
          pending_message_ids_json TEXT NOT NULL DEFAULT '[]',
          failed_batches_json TEXT NOT NULL DEFAULT '[]',
          summary_json TEXT,
          error_message TEXT,
          created_at_ms INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL
        ) STRICT;

        CREATE INDEX IF NOT EXISTS idx_gm_extract_tasks_scope
          ON gm_extract_tasks (account_key, conversation_key, subject_type, subject_id, updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS gm_scoped_message_states (
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          target_subject TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          sent_at_ms INTEGER NOT NULL,
          strategy TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          model_key TEXT NOT NULL,
          status TEXT NOT NULL CHECK (
            status IN (
              'scanned',
              'filtered',
              'selected',
              'pending_ai',
              'analyzed',
              'candidate_created',
              'confirmed',
              'ignored_or_forgotten'
            )
          ),
          last_run_id TEXT NOT NULL,
          updated_at_ms INTEGER NOT NULL,
          PRIMARY KEY (account_key, conversation_key, target_subject, sender_id, message_id)
        ) STRICT;

        CREATE INDEX IF NOT EXISTS idx_gm_scoped_states_lookup
          ON gm_scoped_message_states (account_key, conversation_key, target_subject, status);

        CREATE TABLE IF NOT EXISTS gm_preflight_caches (
          cache_key TEXT PRIMARY KEY,
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          scope_mode TEXT NOT NULL CHECK (scope_mode IN ('member', 'group', 'comprehensive')),
          subject_id TEXT NOT NULL,
          range_preset TEXT NOT NULL,
          start_ms INTEGER NOT NULL,
          end_ms INTEGER NOT NULL,
          source_high_water_ms INTEGER NOT NULL DEFAULT 0,
          last_cursor_json TEXT,
          scanned_count INTEGER NOT NULL DEFAULT 0,
          group_total_count INTEGER NOT NULL DEFAULT 0,
          member_total_count INTEGER NOT NULL DEFAULT 0,
          filtered_count INTEGER NOT NULL DEFAULT 0,
          valid_candidate_count INTEGER NOT NULL DEFAULT 0,
          stage TEXT NOT NULL DEFAULT 'ready',
          units_json TEXT NOT NULL DEFAULT '[]',
          completed_at_ms INTEGER,
          updated_at_ms INTEGER NOT NULL
        ) STRICT;

        CREATE INDEX IF NOT EXISTS idx_gm_preflight_caches_conv
          ON gm_preflight_caches (account_key, conversation_key, scope_mode, subject_id, updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS gm_background_tasks (
          task_id TEXT PRIMARY KEY,
          account_key TEXT NOT NULL,
          conversation_key TEXT NOT NULL,
          group_name TEXT NOT NULL,
          scope_mode TEXT NOT NULL CHECK (scope_mode IN ('member', 'group', 'comprehensive')),
          subject_type TEXT NOT NULL CHECK (subject_type IN ('group', 'member')),
          subject_id TEXT NOT NULL,
          target_display_name TEXT NOT NULL,
          strategy TEXT NOT NULL,
          depth TEXT NOT NULL,
          range_preset TEXT NOT NULL,
          start_ms INTEGER NOT NULL,
          end_ms INTEGER NOT NULL,
          status TEXT NOT NULL,
          phase_label TEXT NOT NULL,
          percent REAL,
          processed_batches INTEGER NOT NULL DEFAULT 0,
          total_batches INTEGER NOT NULL DEFAULT 0,
          analyzed_messages INTEGER NOT NULL DEFAULT 0,
          planned_messages INTEGER NOT NULL DEFAULT 0,
          remaining_messages INTEGER NOT NULL DEFAULT 0,
          unselected_messages INTEGER NOT NULL DEFAULT 0,
          created_count INTEGER NOT NULL DEFAULT 0,
          updated_count INTEGER NOT NULL DEFAULT 0,
          evolved_count INTEGER NOT NULL DEFAULT 0,
          duplicate_count INTEGER NOT NULL DEFAULT 0,
          conflict_count INTEGER NOT NULL DEFAULT 0,
          new_tag_count INTEGER NOT NULL DEFAULT 0,
          calls_used INTEGER NOT NULL DEFAULT 0,
          max_calls INTEGER,
          tokens_used INTEGER NOT NULL DEFAULT 0,
          max_tokens INTEGER,
          failed_batch_count INTEGER NOT NULL DEFAULT 0,
          request_json TEXT NOT NULL,
          pending_batches_json TEXT NOT NULL DEFAULT '[]',
          failed_batches_json TEXT NOT NULL DEFAULT '[]',
          diagnostics_json TEXT NOT NULL DEFAULT '{}',
          preflight_json TEXT,
          error_message TEXT,
          started_at_ms INTEGER NOT NULL,
          updated_at_ms INTEGER NOT NULL
        ) STRICT;

        CREATE INDEX IF NOT EXISTS idx_gm_background_tasks_acct
          ON gm_background_tasks (account_key, updated_at_ms DESC);
      `)
      // 升级到 v3 时自动修复 v2 期间因旧版协议缺失导致的 0 产出误标批次，防止历史消息被永久跳过。
      if (currentVersion === 2) {
        this.db.exec(`
          UPDATE gm_runs SET batch_fingerprint='legacy-v2:' || batch_fingerprint WHERE created_count = 0 AND updated_count = 0;
          INSERT OR IGNORE INTO gm_scoped_message_states (
            account_key, conversation_key, target_subject, sender_id, message_id,
            content_hash, sent_at_ms, strategy, prompt_version, model_key,
            status, last_run_id, updated_at_ms
          )
          SELECT
            account_key, conversation_key, sender_id, sender_id, message_id,
            content_hash, sent_at_ms, strategy, prompt_version, model_key,
            CASE
              WHEN prompt_version = 'gm-refine-v2' AND status = 'analyzed' THEN 'pending_ai'
              ELSE status
            END,
            last_run_id, updated_at_ms
          FROM gm_message_states;
        `)
      }
      if (
        !this.db
          .prepare('PRAGMA table_info(gm_entries)')
          .all()
          .some((c) => c.name === 'people_json')
      ) {
        this.db.exec("ALTER TABLE gm_entries ADD COLUMN people_json TEXT NOT NULL DEFAULT '[]'")
      }
      for (const event of ['DELETE', 'UPDATE']) {
        this.db.exec(`CREATE TRIGGER IF NOT EXISTS gm_tag_profile_${event} AFTER ${event} ON gm_tags
          WHEN OLD.source='manual'
          BEGIN UPDATE gm_profiles SET data=json_remove(data,'$.digest','$.cards','$.tags','$.sources','$.impression','$.atlas')
          WHERE account_key=OLD.account_key AND conversation_key=OLD.conversation_key AND subject_id=OLD.subject_id; END`)
        this.db
          .exec(`DROP TRIGGER IF EXISTS gm_profile_${event}; CREATE TRIGGER gm_profile_${event} AFTER ${event} ON gm_entries
          BEGIN UPDATE gm_profiles SET data=json_remove(data,'$.digest','$.cards','$.tags','$.sources','$.impression','$.atlas')
          WHERE account_key=OLD.account_key AND conversation_key=OLD.conversation_key AND subject_id=OLD.subject_id; END`)
      }
      if (
        !this.db
          .prepare('PRAGMA table_info(gm_entries)')
          .all()
          .some((c) => c.name === 'local_only')
      )
        this.db.exec('ALTER TABLE gm_entries ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0')
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`)
    })
  }

  profiles(account: string, group: string): Map<string, MemoryProfile> {
    const rows = this.db
      .prepare('SELECT subject_id,data FROM gm_profiles WHERE account_key=? AND conversation_key=?')
      .all(account, group)
    return new Map(
      rows.map((r) => [String(r.subject_id), JSON.parse(String(r.data)) as MemoryProfile])
    )
  }

  saveProfile(scope: GroupMemoryScope, data: MemoryProfile): void {
    this.db
      .prepare('INSERT OR REPLACE INTO gm_profiles VALUES (?,?,?,?)')
      .run(
        scope.accountKey,
        scope.conversationKey,
        buildSubjectKey(scope.subject).subjectId,
        JSON.stringify(data)
      )
  }

  searchMembers(account: string, group: string, text: string): string[] {
    return this.db
      .prepare(
        "SELECT DISTINCT subject_id FROM gm_entries WHERE subject_type='member' AND account_key=? AND conversation_key=? AND instr(lower(summary),lower(?))>0"
      )
      .all(account, group, text)
      .map((r) => String(r.subject_id))
  }

  revokeExtension(id: string): void {
    this.db.prepare('DELETE FROM gm_access WHERE extension_id=?').run(id)
  }

  access(
    account: string,
    group: string,
    change?: { id: string; permission: MemoryPermission; enabled: boolean }
  ): string[] {
    if (change)
      this.db
        .prepare(
          change.enabled
            ? 'INSERT OR IGNORE INTO gm_access VALUES (?,?,?,?)'
            : 'DELETE FROM gm_access WHERE account_key=? AND conversation_key=? AND extension_id=? AND permission=?'
        )
        .run(account, group, change.id, change.permission)
    return this.db
      .prepare(
        'SELECT extension_id,permission FROM gm_access WHERE account_key=? AND conversation_key=?'
      )
      .all(account, group)
      .map((r) => String(r.extension_id) + '/' + String(r.permission))
  }

  getSettingsVersion(accountKey: string): number {
    this.assertOpen()
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(version), 1) AS version
         FROM gm_settings
         WHERE account_key = ?`
      )
      .get(accountKey) as Record<string, unknown> | undefined
    return Number(row?.version ?? 1)
  }

  private getSettingsPatch(
    accountKey: string,
    scopeType: 'account' | 'group' | 'member',
    conversationKey: string,
    subjectId: string
  ): GroupMemorySettingsPatch | undefined {
    this.assertOpen()
    const row = this.db
      .prepare(
        `SELECT payload_json
         FROM gm_settings
         WHERE account_key = ? AND scope_type = ? AND conversation_key = ? AND subject_id = ?`
      )
      .get(accountKey, scopeType, conversationKey, subjectId) as Record<string, unknown> | undefined
    if (!row?.payload_json) return undefined
    try {
      return JSON.parse(String(row.payload_json)) as GroupMemorySettingsPatch
    } catch {
      return undefined
    }
  }

  getSettingsSnapshot(
    accountKey: string,
    conversationKey: string,
    senderId?: string
  ): GroupMemorySettingsSnapshot {
    const account = this.getSettingsPatch(accountKey, 'account', '__account__', '__account__') ?? {}
    const group =
      this.getSettingsPatch(accountKey, 'group', conversationKey, GROUP_MEMORY_GROUP_SUBJECT_ID) ??
      {}
    const member = senderId
      ? (this.getSettingsPatch(accountKey, 'member', conversationKey, senderId) ?? {})
      : undefined
    const settingsVersion = this.getSettingsVersion(accountKey)
    const effective = resolveEffectiveGroupMemorySettings({
      settingsVersion,
      account,
      group,
      member
    })
    return {
      accountKey,
      conversationKey,
      ...(senderId ? { senderId } : {}),
      account,
      group,
      ...(member ? { member } : {}),
      effective
    }
  }

  getEffectiveSettings(
    accountKey: string,
    conversationKey: string,
    senderId?: string,
    runOverride?: GroupMemorySettingsPatch
  ): GroupMemoryEffectiveSettings {
    const snapshot = this.getSettingsSnapshot(accountKey, conversationKey, senderId)
    if (!runOverride) return snapshot.effective
    return resolveEffectiveGroupMemorySettings({
      settingsVersion: snapshot.effective.settingsVersion,
      account: snapshot.account,
      group: snapshot.group,
      member: snapshot.member,
      run: runOverride
    })
  }

  saveSettingsPatch(input: {
    accountKey: string
    scopeType: 'account' | 'group' | 'member'
    conversationKey?: string
    senderId?: string
    patch: GroupMemorySettingsPatch
    replace?: boolean
    nowMs: number
  }): GroupMemorySettingsSnapshot {
    const conversationKey =
      input.scopeType === 'account' ? '__account__' : String(input.conversationKey || '').trim()
    const subjectId =
      input.scopeType === 'account'
        ? '__account__'
        : input.scopeType === 'group'
          ? GROUP_MEMORY_GROUP_SUBJECT_ID
          : String(input.senderId || '').trim()
    if (!conversationKey || !subjectId) {
      throw new GroupMemoryStorageError('配置作用域缺少 conversationKey 或 senderId')
    }

    return this.withTransaction(() => {
      const existing = input.replace
        ? {}
        : (this.getSettingsPatch(input.accountKey, input.scopeType, conversationKey, subjectId) ??
          {})
      const merged: GroupMemorySettingsPatch = { ...existing }
      for (const [key, value] of Object.entries(input.patch)) {
        if (value === undefined) {
          delete (merged as Record<string, unknown>)[key]
        } else {
          ;(merged as Record<string, unknown>)[key] = value
        }
      }
      const nextVersion = this.getSettingsVersion(input.accountKey) + 1
      this.db
        .prepare(
          `INSERT INTO gm_settings (
             account_key, scope_type, conversation_key, subject_id,
             payload_json, version, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (account_key, scope_type, conversation_key, subject_id) DO UPDATE SET
             payload_json = excluded.payload_json,
             version = excluded.version,
             updated_at_ms = excluded.updated_at_ms`
        )
        .run(
          input.accountKey,
          input.scopeType,
          conversationKey,
          subjectId,
          JSON.stringify(merged),
          nextVersion,
          input.nowMs
        )
      return this.getSettingsSnapshot(
        input.accountKey,
        input.conversationKey || '__account__',
        input.senderId
      )
    })
  }

  resetSettingsKey(input: {
    accountKey: string
    scopeType: 'group' | 'member'
    conversationKey: string
    senderId?: string
    keys: Array<keyof GroupMemorySettingsPatch>
    nowMs: number
  }): GroupMemorySettingsSnapshot {
    const subjectId =
      input.scopeType === 'group'
        ? GROUP_MEMORY_GROUP_SUBJECT_ID
        : String(input.senderId || '').trim()
    const existing =
      this.getSettingsPatch(input.accountKey, input.scopeType, input.conversationKey, subjectId) ??
      {}
    const next = { ...existing }
    for (const key of input.keys) {
      delete next[key]
    }
    return this.saveSettingsPatch({
      accountKey: input.accountKey,
      scopeType: input.scopeType,
      conversationKey: input.conversationKey,
      senderId: input.senderId,
      patch: next,
      replace: true,
      nowMs: input.nowMs
    })
  }

  listExcludedMemberIds(accountKey: string, conversationKey: string): Set<string> {
    this.assertOpen()
    const rows = this.db
      .prepare(
        `SELECT subject_id, payload_json
         FROM gm_settings
         WHERE account_key = ? AND scope_type = 'member' AND conversation_key = ?`
      )
      .all(accountKey, conversationKey) as Array<Record<string, unknown>>
    const excluded = new Set<string>()
    for (const row of rows) {
      try {
        const patch = JSON.parse(String(row.payload_json)) as GroupMemorySettingsPatch
        if (patch.excludeFromAnalysis === true || patch.enabled === false) {
          excluded.add(String(row.subject_id))
        }
      } catch {
        // 忽略格式异常的成员配置，不影响其他成员。
      }
    }
    return excluded
  }

  setLastViewedMember(
    accountKey: string,
    conversationKey: string,
    senderId: string,
    nowMs: number
  ): void {
    this.assertOpen()
    this.db
      .prepare(
        `INSERT INTO gm_last_member (account_key, conversation_key, sender_id, updated_at_ms)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (account_key, conversation_key) DO UPDATE SET
           sender_id = excluded.sender_id,
           updated_at_ms = excluded.updated_at_ms`
      )
      .run(accountKey, conversationKey, senderId, nowMs)
  }

  getLastViewedMember(accountKey: string, conversationKey: string): string | null {
    this.assertOpen()
    const row = this.db
      .prepare(
        `SELECT sender_id
         FROM gm_last_member
         WHERE account_key = ? AND conversation_key = ?`
      )
      .get(accountKey, conversationKey) as Record<string, unknown> | undefined
    return row?.sender_id ? String(row.sender_id) : null
  }

  private loadEvidenceMap(entryIds: string[]): Map<string, GroupMemoryEvidence[]> {
    const map = new Map<string, GroupMemoryEvidence[]>()
    if (entryIds.length === 0) return map
    if (entryIds.length > 800) {
      for (let i = 0; i < entryIds.length; i += 800) {
        for (const [id, items] of this.loadEvidenceMap(entryIds.slice(i, i + 800)))
          map.set(id, items)
      }
      return map
    }
    const placeholders = entryIds.map(() => '?').join(', ')
    const rows = this.db
      .prepare(
        `SELECT entry_id, anchor_message_id, sent_at_ms, sender_id, source_fingerprint
         FROM gm_evidence
         WHERE entry_id IN (${placeholders})
         ORDER BY sent_at_ms DESC`
      )
      .all(...entryIds) as Array<Record<string, unknown>>
    for (const row of rows) {
      const entryId = String(row.entry_id)
      const list = map.get(entryId) ?? []
      list.push({
        anchorMessageId: String(row.anchor_message_id),
        sentAtMs: Number(row.sent_at_ms),
        senderId: String(row.sender_id),
        sourceFingerprint: String(row.source_fingerprint)
      })
      map.set(entryId, list)
    }
    return map
  }

  private mapEntryRow(
    row: Record<string, unknown>,
    evidence: GroupMemoryEvidence[],
    nowMs?: number,
    staleReviewDays?: number
  ): GroupMemoryEntry {
    const subjectType = String(row.subject_type) as 'group' | 'member'
    const subjectId = String(row.subject_id)
    const entry: GroupMemoryEntry = {
      id: String(row.id),
      scope: {
        accountKey: String(row.account_key),
        conversationKey: String(row.conversation_key),
        subject:
          subjectType === 'group' ? { type: 'group' } : { type: 'member', senderId: subjectId }
      },
      kind: String(row.kind) as GroupMemoryKind,
      summary: cleanAliases(String(row.summary), subjectType === 'member' ? 'self' : undefined),
      // local_only 位掩码：bit0=本地敏感词条（localOnly），bit1=摘要被手动改过（edited），二者可叠加。
      localOnly: (Number(row.local_only) & 1) !== 0,
      edited: (Number(row.local_only) & 2) !== 0,
      references: JSON.parse(String(row.people_json ?? '[]')) as string[],
      origin: String(row.origin) as GroupMemoryOrigin,
      review: String(row.review) as GroupMemoryReviewState,
      allowReply: Number(row.allow_reply) === 1,
      locked: Number(row.locked) === 1,
      pinned: Number(row.pinned) === 1,
      isProposal: Number(row.is_proposal) === 1,
      needsExpiryDate: Number(row.needs_expiry_date) === 1,
      evidence,
      ...(row.last_evidence_at_ms != null
        ? { lastEvidenceAtMs: Number(row.last_evidence_at_ms) }
        : {}),
      ...(row.expires_at_ms != null ? { expiresAtMs: Number(row.expires_at_ms) } : {}),
      ...(row.conflict_with_id ? { conflictWithId: String(row.conflict_with_id) } : {}),
      ...(row.suggested_tag ? { suggestedTag: cleanAliases(String(row.suggested_tag)) } : {}),
      ...(row.reviewed_at_ms != null ? { reviewedAtMs: Number(row.reviewed_at_ms) } : {}),
      revision: Number(row.revision),
      createdAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms)
    }
    if (nowMs !== undefined) {
      if (entry.review === 'confirmed' && isEntryExpired(entry, nowMs)) {
        entry.review = 'expired'
        entry.allowReply = false
      } else if (
        entry.review === 'confirmed' &&
        isEntryReviewStale(entry, nowMs, staleReviewDays)
      ) {
        entry.review = 'pending'
        entry.allowReply = false
      }
    }
    return entry
  }

  listEntries(
    scope: GroupMemoryScope,
    options: { nowMs?: number; staleReviewDays?: number } = {}
  ): GroupMemoryEntry[] {
    this.assertOpen()
    const { subjectType, subjectId } = buildSubjectKey(scope.subject)
    const rows = this.db
      .prepare(
        `SELECT *
         FROM gm_entries
         WHERE account_key = ? AND conversation_key = ? AND subject_type = ? AND subject_id = ?
         ORDER BY pinned DESC, COALESCE(last_evidence_at_ms, updated_at_ms) DESC, updated_at_ms DESC`
      )
      .all(scope.accountKey, scope.conversationKey, subjectType, subjectId) as Array<
      Record<string, unknown>
    >
    const evidenceMap = this.loadEvidenceMap(rows.map((row) => String(row.id)))
    return rows.map((row) =>
      this.mapEntryRow(
        row,
        evidenceMap.get(String(row.id)) ?? [],
        options.nowMs,
        options.staleReviewDays
      )
    )
  }

  getEntry(
    accountKey: string,
    conversationKey: string,
    entryId: string,
    options: { nowMs?: number; staleReviewDays?: number } = {}
  ): GroupMemoryEntry | null {
    this.assertOpen()
    const row = this.db
      .prepare(
        `SELECT *
         FROM gm_entries
         WHERE id = ? AND account_key = ? AND conversation_key = ?`
      )
      .get(entryId, accountKey, conversationKey) as Record<string, unknown> | undefined
    if (!row) return null
    const evidenceMap = this.loadEvidenceMap([entryId])
    return this.mapEntryRow(
      row,
      evidenceMap.get(entryId) ?? [],
      options.nowMs,
      options.staleReviewDays
    )
  }

  listMemberEntryCounts(
    accountKey: string,
    conversationKey: string,
    nowMs: number,
    staleReviewDays?: number
  ): Map<string, { total: number; pending: number; entries: GroupMemoryEntry[] }> {
    this.assertOpen()
    const rows = this.db
      .prepare(
        `SELECT id, account_key, conversation_key, subject_type, subject_id, kind, summary,
                local_only, origin, review, allow_reply, locked, pinned, is_proposal, needs_expiry_date,
                last_evidence_at_ms, expires_at_ms, conflict_with_id, suggested_tag,
                reviewed_at_ms, revision, created_at_ms, updated_at_ms
         FROM gm_entries
         WHERE account_key = ? AND conversation_key = ? AND subject_type = 'member'`
      )
      .all(accountKey, conversationKey) as Array<Record<string, unknown>>
    const evidence = this.loadEvidenceMap(rows.map((row) => String(row.id)))
    const counts = new Map<
      string,
      { total: number; pending: number; entries: GroupMemoryEntry[] }
    >()
    for (const row of rows) {
      const entry = this.mapEntryRow(
        row,
        evidence.get(String(row.id)) ?? [],
        nowMs,
        staleReviewDays
      )
      const senderId = String(row.subject_id)
      const bucket = counts.get(senderId) ?? {
        total: 0,
        pending: 0,
        entries: [] as GroupMemoryEntry[]
      }
      bucket.entries.push(entry)
      bucket.total += 1
      if (entry.review === 'pending' || entry.review === 'conflict') {
        bucket.pending += 1
      }
      counts.set(senderId, bucket)
    }
    return counts
  }

  listKnownArchiveMemberIds(accountKey: string, conversationKey: string): string[] {
    this.assertOpen()
    const rows = this.db
      .prepare(
        `SELECT DISTINCT subject_id FROM (
           SELECT subject_id FROM gm_entries
           WHERE account_key = ? AND conversation_key = ? AND subject_type = 'member'
           UNION
           SELECT subject_id FROM gm_tags
           WHERE account_key = ? AND conversation_key = ? AND subject_type = 'member'
         )`
      )
      .all(accountKey, conversationKey, accountKey, conversationKey) as Array<
      Record<string, unknown>
    >
    return rows.map((row) => String(row.subject_id))
  }

  createManualEntry(input: CreateManualEntryInput): GroupMemoryEntry {
    const summary = input.summary.trim()
    if (!summary) throw new GroupMemoryStorageError('记忆内容不能为空')
    const { subjectType, subjectId } = buildSubjectKey(input.scope.subject)
    const id = randomUUID()
    const isPrivate = input.kind === 'private_note'

    return this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO gm_entries (
             id, account_key, conversation_key, subject_type, subject_id,
             kind, summary, normalized_summary, origin, review,
             allow_reply, locked, pinned, is_proposal, needs_expiry_date,
             last_evidence_at_ms, expires_at_ms, conflict_with_id, suggested_tag,
             reviewed_at_ms, revision, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', 'confirmed', 0, 1, ?, 0, 0, NULL, ?, NULL, NULL, ?, 1, ?, ?)`
        )
        .run(
          id,
          input.scope.accountKey,
          input.scope.conversationKey,
          subjectType,
          subjectId,
          isPrivate ? 'private_note' : input.kind,
          summary,
          normalizeMemoryText(summary),
          input.pinned ? 1 : 0,
          input.expiresAtMs ?? null,
          input.nowMs,
          input.nowMs,
          input.nowMs
        )
      return this.getEntry(input.scope.accountKey, input.scope.conversationKey, id)!
    })
  }

  upsertExtractedEntry(input: UpsertExtractedEntryInput): UpsertExtractedEntryOutcome {
    const summary = input.summary.trim()
    if (!summary || input.evidence.length === 0) {
      return { action: 'suppressed' }
    }
    const { subjectType, subjectId } = buildSubjectKey(input.scope.subject)
    const signature = computeEvidenceSignature(input.scope.subject, input.evidence)

    return this.withTransaction(() => {
      const suppressed = this.db
        .prepare(
          `SELECT 1 FROM gm_suppressions
           WHERE account_key = ? AND conversation_key = ?
             AND subject_type = ? AND subject_id = ? AND evidence_signature = ?`
        )
        .get(input.scope.accountKey, input.scope.conversationKey, subjectType, subjectId, signature)
      if (suppressed) return { action: 'suppressed' }

      // 单条证据指纹抑制检查：任意来源证据已被忘记也阻止复活。
      for (const ev of input.evidence) {
        const singleSig = computeEvidenceSignature(input.scope.subject, [ev])
        const hit = this.db
          .prepare(
            `SELECT 1 FROM gm_suppressions
             WHERE account_key = ? AND conversation_key = ?
               AND subject_type = ? AND subject_id = ? AND evidence_signature = ?`
          )
          .get(
            input.scope.accountKey,
            input.scope.conversationKey,
            subjectType,
            subjectId,
            singleSig
          )
        if (hit) return { action: 'suppressed' }
      }

      const normalizedSummary = normalizeMemoryText(summary)
      const key =
        input.scope.subject.type === 'member' && !input.expiresAtMs && !input.isProposal
          ? preferenceKey(summary)
          : ''
      const existingEntries = this.listEntries(input.scope)

      // 1) 等义或同证据命中：合并证据，绝不覆盖人工修改/锁定内容或更改授权状态。
      const duplicate = existingEntries.find(
        (item) =>
          item.kind === input.kind &&
          Boolean(item.localOnly) === Boolean(input.localOnly) &&
          (normalizeMemoryText(item.summary) === normalizedSummary ||
            (key &&
              !item.locked &&
              item.origin === 'extract' &&
              !item.expiresAtMs &&
              !item.isProposal &&
              ['pending', 'confirmed'].includes(item.review) &&
              preferenceKey(item.summary) === key) ||
            (item.locked &&
              item.evidence.some((ev) =>
                input.evidence.some((e) => e.anchorMessageId === ev.anchorMessageId)
              )))
      )
      if (duplicate) {
        if (duplicate.locked && normalizeMemoryText(duplicate.summary) !== normalizedSummary) {
          return { action: 'skipped_locked', entry: duplicate }
        }
        const existingAnchors = new Set(duplicate.evidence.map((ev) => ev.anchorMessageId))
        const hasNewEvidence = input.evidence.some((ev) => !existingAnchors.has(ev.anchorMessageId))
        if (!hasNewEvidence) {
          return { action: 'duplicate', entry: duplicate }
        }
        const latestEvidenceMs = Math.max(
          duplicate.lastEvidenceAtMs ?? 0,
          ...input.evidence.map((ev) => ev.sentAtMs)
        )
        for (const ev of input.evidence) {
          this.db
            .prepare(
              `INSERT OR IGNORE INTO gm_evidence (
                 entry_id, account_key, conversation_key,
                 anchor_message_id, sent_at_ms, sender_id, source_fingerprint
               ) VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              duplicate.id,
              input.scope.accountKey,
              input.scope.conversationKey,
              ev.anchorMessageId,
              ev.sentAtMs,
              ev.senderId,
              ev.sourceFingerprint
            )
        }
        this.db
          .prepare(
            `UPDATE gm_entries
             SET last_evidence_at_ms = ?, updated_at_ms = ?
             WHERE id = ?`
          )
          .run(latestEvidenceMs, input.nowMs, duplicate.id)
        return {
          action: 'merged_evidence',
          entry: this.getEntry(input.scope.accountKey, input.scope.conversationKey, duplicate.id)!
        }
      }

      const eligible = existingEntries.filter(
        (item) =>
          item.kind === input.kind &&
          !item.isProposal &&
          !input.isProposal &&
          ['pending', 'confirmed'].includes(item.review) &&
          !isEntryExpired(item, input.nowMs)
      )
      const evolving =
        input.scope.subject.type === 'member'
          ? eligible.find(
              (item) =>
                item.origin === 'extract' &&
                detectMemoryEvolution(item.summary, summary) &&
                (item.lastEvidenceAtMs ?? 0) <= Math.max(...input.evidence.map((e) => e.sentAtMs))
            )
          : undefined
      const conflicting = evolving
        ? undefined
        : eligible.find((item) => memoryConflict(item, { ...input, summary }))
      if (
        evolving &&
        !evolving.locked &&
        !evolving.edited &&
        Boolean(evolving.localOnly) === Boolean(input.localOnly)
      ) {
        this.db
          .prepare(
            "UPDATE gm_entries SET review='expired',allow_reply=0,revision=revision+1,updated_at_ms=? WHERE id=?"
          )
          .run(input.nowMs, evolving.id)
      }
      const id = randomUUID()
      const lastEvidenceAtMs = Math.max(...input.evidence.map((ev) => ev.sentAtMs))
      const peerConflict = conflicting
      const reviewState: GroupMemoryReviewState = peerConflict ? 'conflict' : 'pending'

      this.db
        .prepare(
          `INSERT INTO gm_entries (
             id, account_key, conversation_key, subject_type, subject_id,
             kind, summary, normalized_summary, origin, review,
             allow_reply, locked, pinned, is_proposal, needs_expiry_date,
             last_evidence_at_ms, expires_at_ms, conflict_with_id, suggested_tag,
             reviewed_at_ms, revision, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'extract', ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`
        )
        .run(
          id,
          input.scope.accountKey,
          input.scope.conversationKey,
          subjectType,
          subjectId,
          input.kind,
          summary,
          normalizedSummary,
          reviewState,
          input.isProposal ? 1 : 0,
          input.needsExpiryDate ? 1 : 0,
          lastEvidenceAtMs,
          input.expiresAtMs ?? null,
          peerConflict?.id ?? null,
          input.suggestedTag?.trim() || null,
          input.nowMs,
          input.nowMs
        )

      for (const ev of input.evidence) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO gm_evidence (
               entry_id, account_key, conversation_key,
               anchor_message_id, sent_at_ms, sender_id, source_fingerprint
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            input.scope.accountKey,
            input.scope.conversationKey,
            ev.anchorMessageId,
            ev.sentAtMs,
            ev.senderId,
            ev.sourceFingerprint
          )
      }

      if (input.localOnly) this.db.prepare('UPDATE gm_entries SET local_only=local_only|1 WHERE id=?').run(id)
      if (input.references?.length) {
        this.db
          .prepare('UPDATE gm_entries SET people_json=? WHERE id=?')
          .run(JSON.stringify(input.references), id)
      }
      if (peerConflict) {
        // 已锁定的旧记忆绝不静默改写，仅标记关联冲突待用户审核。
        if (!peerConflict.locked) {
          this.db
            .prepare(
              `UPDATE gm_entries
               SET review = 'conflict', allow_reply = 0, conflict_with_id = ?, revision = revision + 1, updated_at_ms = ?
               WHERE id = ?`
            )
            .run(id, input.nowMs, peerConflict.id)
        } else {
          this.db
            .prepare(
              `UPDATE gm_entries
               SET conflict_with_id = ?, updated_at_ms = ?
               WHERE id = ?`
            )
            .run(id, input.nowMs, peerConflict.id)
        }
      }

      return {
        action: evolving ? 'evolved' : conflicting ? 'conflict' : 'created',
        entry: this.getEntry(input.scope.accountKey, input.scope.conversationKey, id)!
      }
    })
  }

  confirmEntry(input: {
    accountKey: string
    conversationKey: string
    entryId: string
    expectedRevision: number
    nowMs: number
  }): GroupMemoryEntry {
    return this.withTransaction(() => {
      const current = this.getEntry(input.accountKey, input.conversationKey, input.entryId)
      if (!current) throw new GroupMemoryStorageError('找不到指定记忆条目')
      if (current.revision !== input.expectedRevision) throw new GroupMemoryRevisionError()

      const nextReview: GroupMemoryReviewState = isEntryExpired(current, input.nowMs)
        ? 'expired'
        : 'confirmed'
      this.db
        .prepare(
          `UPDATE gm_entries
           SET review = ?, is_proposal = 0, conflict_with_id = NULL,
               reviewed_at_ms = ?, revision = revision + 1, updated_at_ms = ?
           WHERE id = ? AND revision = ?`
        )
        .run(nextReview, input.nowMs, input.nowMs, current.id, current.revision)

      if (
        current.suggestedTag &&
        current.scope.subject.type === 'member' &&
        nextReview === 'confirmed'
      ) {
        this.ensureAutoTagForEntry(current.scope, current.id, current.suggestedTag, input.nowMs)
      }
      return this.getEntry(input.accountKey, input.conversationKey, current.id)!
    })
  }

  /** 批量确认多条待确认记忆，跳过不匹配的条目并返回实际确认成功的条目列表。 */
  confirmEntriesBatch(input: {
    accountKey: string
    conversationKey: string
    entryIds: string[]
    nowMs: number
  }): GroupMemoryEntry[] {
    if (input.entryIds.length === 0) return []
    return this.withTransaction(() => {
      const confirmed: GroupMemoryEntry[] = []
      for (const entryId of input.entryIds) {
        const current = this.getEntry(input.accountKey, input.conversationKey, entryId)
        if (!current) continue
        if (current.review !== 'pending' && current.review !== 'conflict') continue
        const nextReview: GroupMemoryReviewState = isEntryExpired(current, input.nowMs)
          ? 'expired'
          : 'confirmed'
        this.db
          .prepare(
            `UPDATE gm_entries
             SET review = ?, is_proposal = 0, conflict_with_id = NULL,
                 reviewed_at_ms = ?, revision = revision + 1, updated_at_ms = ?
             WHERE id = ?`
          )
          .run(nextReview, input.nowMs, input.nowMs, current.id)
        if (
          current.suggestedTag &&
          current.scope.subject.type === 'member' &&
          nextReview === 'confirmed'
        ) {
          this.ensureAutoTagForEntry(current.scope, current.id, current.suggestedTag, input.nowMs)
        }
        const refreshed = this.getEntry(input.accountKey, input.conversationKey, current.id)
        if (refreshed) confirmed.push(refreshed)
      }
      return confirmed
    })
  }

  updateEntry(input: UpdateEntryInput): GroupMemoryEntry {
    return this.withTransaction(() => {
      const current = this.getEntry(input.accountKey, input.conversationKey, input.entryId)
      if (!current) throw new GroupMemoryStorageError('找不到指定记忆条目')
      if (current.revision !== input.expectedRevision) throw new GroupMemoryRevisionError()

      const nextSummary = input.summary !== undefined ? input.summary.trim() : current.summary
      if (!nextSummary) throw new GroupMemoryStorageError('记忆内容不能为空')

      const summaryChanged = nextSummary !== current.summary
      const nextKind = input.kind ?? current.kind
      // 改写正文自动加锁并撤销旧的回复授权，要求重新核对授权。
      const nextLocked = summaryChanged ? true : (input.locked ?? current.locked)
      const nextAllowReply =
        summaryChanged || nextKind === 'private_note' ? false : current.allowReply
      const nextPinned = input.pinned ?? current.pinned
      const nextExpiresAtMs =
        input.expiresAtMs === undefined ? (current.expiresAtMs ?? null) : input.expiresAtMs
      const nextNeedsExpiryDate =
        nextExpiresAtMs != null
          ? false
          : (input.needsExpiryDate ?? Boolean(current.needsExpiryDate))
      const nextReview: GroupMemoryReviewState =
        nextExpiresAtMs != null && nextExpiresAtMs <= input.nowMs
          ? 'expired'
          : summaryChanged && current.review === 'pending'
            ? 'confirmed'
            : current.review === 'expired' &&
                input.expiresAtMs !== undefined &&
                (nextExpiresAtMs == null || nextExpiresAtMs > input.nowMs)
              ? 'confirmed'
              : current.review

      this.db
        .prepare(
          `UPDATE gm_entries
           SET local_only=CASE WHEN ? THEN local_only|2 ELSE local_only END,kind = ?, summary = ?, normalized_summary = ?,
               review = ?, allow_reply = ?, locked = ?, pinned = ?,
               expires_at_ms = ?, needs_expiry_date = ?,
               reviewed_at_ms = ?, revision = revision + 1, updated_at_ms = ?
           WHERE id = ? AND revision = ?`
        )
        .run(
          summaryChanged ? 1 : 0,
          nextKind,
          nextSummary,
          normalizeMemoryText(nextSummary),
          nextReview,
          nextAllowReply ? 1 : 0,
          nextLocked ? 1 : 0,
          nextPinned ? 1 : 0,
          nextExpiresAtMs,
          nextNeedsExpiryDate ? 1 : 0,
          summaryChanged ? input.nowMs : (current.reviewedAtMs ?? input.nowMs),
          input.nowMs,
          current.id,
          current.revision
        )
      return this.getEntry(input.accountKey, input.conversationKey, current.id)!
    })
  }

  setAllowReply(input: {
    accountKey: string
    conversationKey: string
    entryId: string
    allowReply: boolean
    expectedRevision: number
    nowMs: number
  }): GroupMemoryEntry {
    return this.withTransaction(() => {
      const current = this.getEntry(input.accountKey, input.conversationKey, input.entryId, {
        nowMs: input.nowMs
      })
      if (!current) throw new GroupMemoryStorageError('找不到指定记忆条目')
      if (current.revision !== input.expectedRevision) throw new GroupMemoryRevisionError()
      if (input.allowReply) {
        if (current.kind === 'private_note') {
          throw new GroupMemoryStorageError('私人备注仅限本机使用，不能授权用于回复')
        }
        if (current.origin === 'manual' && current.evidence.length === 0) {
          throw new GroupMemoryStorageError('无聊天原文的手动备注不能授权用于回复')
        }
        if (current.review !== 'confirmed') {
          throw new GroupMemoryStorageError('只有已确认且未冲突、未过期的记忆才能允许回复参考')
        }
        if (current.needsExpiryDate && !current.expiresAtMs) {
          throw new GroupMemoryStorageError('请先补充明确的截止日期后再允许回复参考')
        }
      }
      this.db
        .prepare(
          `UPDATE gm_entries
           SET allow_reply = ?, revision = revision + 1, updated_at_ms = ?
           WHERE id = ? AND revision = ?`
        )
        .run(input.allowReply ? 1 : 0, input.nowMs, current.id, current.revision)
      return this.getEntry(input.accountKey, input.conversationKey, current.id)!
    })
  }

  markEntryUnavailable(
    accountKey: string,
    conversationKey: string,
    entryId: string,
    nowMs: number
  ): GroupMemoryEntry | null {
    return this.withTransaction(() => {
      const current = this.getEntry(accountKey, conversationKey, entryId)
      if (!current) return null
      this.db
        .prepare(
          `UPDATE gm_entries
           SET review = 'unavailable', allow_reply = 0, revision = revision + 1, updated_at_ms = ?
           WHERE id = ?`
        )
        .run(nowMs, entryId)
      return this.getEntry(accountKey, conversationKey, entryId)
    })
  }

  resolveConflict(
    input: GroupMemoryConflictResolution & {
      accountKey: string
      conversationKey: string
      nowMs: number
    }
  ): { primary: GroupMemoryEntry | null; peer: GroupMemoryEntry | null } {
    return this.withTransaction(() => {
      const target = this.getEntry(input.accountKey, input.conversationKey, input.entryId)
      if (!target) throw new GroupMemoryStorageError('找不到冲突条目')
      if (target.revision !== input.expectedRevision) throw new GroupMemoryRevisionError()
      const peer = target.conflictWithId
        ? this.getEntry(input.accountKey, input.conversationKey, target.conflictWithId)
        : null

      if (input.action === 'replace_old') {
        this.db
          .prepare(
            `UPDATE gm_entries
             SET review = 'confirmed', conflict_with_id = NULL, reviewed_at_ms = ?,
                 revision = revision + 1, updated_at_ms = ?
             WHERE id = ?`
          )
          .run(input.nowMs, input.nowMs, target.id)
        if (peer) {
          this.db
            .prepare(
              `UPDATE gm_entries
               SET review = 'expired', allow_reply = 0, conflict_with_id = NULL,
                   expires_at_ms = ?, revision = revision + 1, updated_at_ms = ?
               WHERE id = ?`
            )
            .run(input.nowMs, input.nowMs, peer.id)
        }
      } else if (input.action === 'keep_old') {
        if (peer) {
          this.db
            .prepare(
              `UPDATE gm_entries
               SET review = 'confirmed', conflict_with_id = NULL, reviewed_at_ms = ?,
                   revision = revision + 1, updated_at_ms = ?
               WHERE id = ?`
            )
            .run(input.nowMs, input.nowMs, peer.id)
        }
        this.recordSuppression(target, 'ignored', input.nowMs)
        this.deleteEntryInternal(target.id)
        return {
          primary: null,
          peer: peer ? this.getEntry(input.accountKey, input.conversationKey, peer.id) : null
        }
      } else {
        if (!input.expiresAtMs || input.expiresAtMs <= input.nowMs) {
          throw new GroupMemoryStorageError('限定时间需要提供晚于当前时间的有效期')
        }
        this.db
          .prepare(
            `UPDATE gm_entries
             SET review = 'confirmed', conflict_with_id = NULL, expires_at_ms = ?,
                 needs_expiry_date = 0, reviewed_at_ms = ?, revision = revision + 1, updated_at_ms = ?
             WHERE id = ?`
          )
          .run(input.expiresAtMs, input.nowMs, input.nowMs, target.id)
        if (peer) {
          this.db
            .prepare(
              `UPDATE gm_entries
               SET review = 'confirmed', conflict_with_id = NULL, reviewed_at_ms = ?,
                   revision = revision + 1, updated_at_ms = ?
               WHERE id = ?`
            )
            .run(input.nowMs, input.nowMs, peer.id)
        }
      }

      return {
        primary: this.getEntry(input.accountKey, input.conversationKey, target.id),
        peer: peer ? this.getEntry(input.accountKey, input.conversationKey, peer.id) : null
      }
    })
  }

  forgetEntry(input: {
    accountKey: string
    conversationKey: string
    entryId: string
    expectedRevision?: number
    reason?: 'forgotten' | 'ignored'
    nowMs: number
  }): boolean {
    return this.withTransaction(() => {
      const current = this.getEntry(input.accountKey, input.conversationKey, input.entryId)
      if (!current) return false
      if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision) {
        throw new GroupMemoryRevisionError()
      }
      const reason = input.reason ?? (current.review === 'pending' ? 'ignored' : 'forgotten')
      this.recordSuppression(current, reason, input.nowMs)
      if (current.conflictWithId) {
        this.db
          .prepare(
            `UPDATE gm_entries
             SET conflict_with_id = NULL,
                 review = CASE WHEN review = 'conflict' THEN 'pending' ELSE review END,
                 updated_at_ms = ?
             WHERE id = ?`
          )
          .run(input.nowMs, current.conflictWithId)
      }
      this.deleteEntryInternal(current.id)
      return true
    })
  }

  private recordSuppression(
    entry: GroupMemoryEntry,
    reason: 'forgotten' | 'ignored',
    nowMs: number
  ): void {
    if (entry.evidence.length === 0) return
    const { subjectType, subjectId } = buildSubjectKey(entry.scope.subject)
    const signatures = new Set<string>([
      computeEvidenceSignature(entry.scope.subject, entry.evidence),
      ...entry.evidence.map((ev) => computeEvidenceSignature(entry.scope.subject, [ev]))
    ])
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO gm_suppressions (
         account_key, conversation_key, subject_type, subject_id,
         evidence_signature, reason, created_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    for (const signature of signatures) {
      stmt.run(
        entry.scope.accountKey,
        entry.scope.conversationKey,
        subjectType,
        subjectId,
        signature,
        reason,
        nowMs
      )
    }
  }

  private deleteEntryInternal(entryId: string): void {
    // 先查受影响的自动标签，删除条目后若再无其他支撑记忆则一并清理。
    const autoTags = this.db
      .prepare(
        `SELECT t.id
         FROM gm_entry_tags et
         JOIN gm_tags t ON t.id = et.tag_id
         WHERE et.entry_id = ? AND t.source = 'auto' AND t.locked = 0`
      )
      .all(entryId) as Array<Record<string, unknown>>

    this.db.prepare('DELETE FROM gm_entries WHERE id = ?').run(entryId)

    for (const row of autoTags) {
      const tagId = String(row.id)
      const remaining = this.db
        .prepare('SELECT COUNT(1) AS cnt FROM gm_entry_tags WHERE tag_id = ?')
        .get(tagId) as Record<string, unknown> | undefined
      if (Number(remaining?.cnt ?? 0) === 0) {
        this.db.prepare('DELETE FROM gm_tags WHERE id = ?').run(tagId)
      }
    }
  }

  private ensureAutoTagForEntry(
    scope: GroupMemoryScope,
    entryId: string,
    rawName: string,
    nowMs: number
  ): GroupMemoryTag | null {
    const name = rawName.trim().slice(0, 16)
    if (!name) return null
    const normalized = normalizeMemoryText(name)
    const { subjectType, subjectId } = buildSubjectKey(scope.subject)

    const existing = this.db
      .prepare(
        `SELECT *
         FROM gm_tags
         WHERE account_key = ? AND conversation_key = ?
           AND subject_type = ? AND subject_id = ? AND normalized_name = ?`
      )
      .get(scope.accountKey, scope.conversationKey, subjectType, subjectId, normalized) as
      | Record<string, unknown>
      | undefined

    let tagId: string
    if (existing) {
      tagId = String(existing.id)
    } else {
      tagId = randomUUID()
      this.db
        .prepare(
          `INSERT INTO gm_tags (
             id, account_key, conversation_key, subject_type, subject_id,
             name, normalized_name, source, locked, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'auto', 0, ?, ?)`
        )
        .run(
          tagId,
          scope.accountKey,
          scope.conversationKey,
          subjectType,
          subjectId,
          name,
          normalized,
          nowMs,
          nowMs
        )
    }
    this.db
      .prepare('INSERT OR IGNORE INTO gm_entry_tags (entry_id, tag_id) VALUES (?, ?)')
      .run(entryId, tagId)
    return this.listTags(scope).find((tag) => tag.id === tagId) ?? null
  }

  listTags(scope: GroupMemoryScope): GroupMemoryTag[] {
    this.assertOpen()
    const { subjectType, subjectId } = buildSubjectKey(scope.subject)
    const rows = this.db
      .prepare(
        `SELECT t.*, (SELECT et.entry_id FROM gm_entry_tags et WHERE et.tag_id = t.id LIMIT 1) AS entry_id
         FROM gm_tags t
         WHERE t.account_key = ? AND t.conversation_key = ?
           AND t.subject_type = ? AND t.subject_id = ?
         ORDER BY CASE WHEN t.source = 'manual' THEN 0 ELSE 1 END, t.created_at_ms ASC`
      )
      .all(scope.accountKey, scope.conversationKey, subjectType, subjectId) as Array<
      Record<string, unknown>
    >
    return rows.map((row) => ({
      id: String(row.id),
      scope,
      name: cleanAliases(String(row.name)),
      source: String(row.source) as 'manual' | 'auto',
      ...(row.entry_id ? { entryId: String(row.entry_id) } : {}),
      locked: Number(row.locked) === 1,
      createdAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms)
    }))
  }

  listAllMemberTags(accountKey: string, conversationKey: string): Map<string, GroupMemoryTag[]> {
    this.assertOpen()
    const rows = this.db
      .prepare(
        `SELECT t.*, (SELECT et.entry_id FROM gm_entry_tags et WHERE et.tag_id = t.id LIMIT 1) AS entry_id
         FROM gm_tags t
         WHERE t.account_key = ? AND t.conversation_key = ? AND t.subject_type = 'member'
         ORDER BY CASE WHEN t.source = 'manual' THEN 0 ELSE 1 END, t.created_at_ms ASC`
      )
      .all(accountKey, conversationKey) as Array<Record<string, unknown>>
    const map = new Map<string, GroupMemoryTag[]>()
    for (const row of rows) {
      const senderId = String(row.subject_id)
      const list = map.get(senderId) ?? []
      list.push({
        id: String(row.id),
        scope: { accountKey, conversationKey, subject: { type: 'member', senderId } },
        name: cleanAliases(String(row.name)),
        source: String(row.source) as 'manual' | 'auto',
        ...(row.entry_id ? { entryId: String(row.entry_id) } : {}),
        locked: Number(row.locked) === 1,
        createdAtMs: Number(row.created_at_ms),
        updatedAtMs: Number(row.updated_at_ms)
      })
      map.set(senderId, list)
    }
    return map
  }

  upsertManualTag(input: {
    scope: GroupMemoryScope
    tagId?: string
    name: string
    nowMs: number
  }): GroupMemoryTag {
    const name = input.name.trim().slice(0, 16)
    if (!name) throw new GroupMemoryStorageError('标签名不能为空')
    const normalized = normalizeMemoryText(name)
    const { subjectType, subjectId } = buildSubjectKey(input.scope.subject)

    return this.withTransaction(() => {
      const dup = this.db
        .prepare(
          `SELECT id FROM gm_tags
           WHERE account_key = ? AND conversation_key = ?
             AND subject_type = ? AND subject_id = ? AND normalized_name = ?`
        )
        .get(
          input.scope.accountKey,
          input.scope.conversationKey,
          subjectType,
          subjectId,
          normalized
        ) as Record<string, unknown> | undefined
      if (dup && String(dup.id) !== input.tagId) {
        throw new GroupMemoryStorageError('该成员已有同名标签')
      }

      if (input.tagId) {
        // 重命名自动标签时提升为手动锁定，保留人工优先级。
        this.db
          .prepare(
            `UPDATE gm_tags
             SET name = ?, normalized_name = ?, source = 'manual', locked = 1, updated_at_ms = ?
             WHERE id = ? AND account_key = ? AND conversation_key = ?`
          )
          .run(
            name,
            normalized,
            input.nowMs,
            input.tagId,
            input.scope.accountKey,
            input.scope.conversationKey
          )
        const updated = this.listTags(input.scope).find((tag) => tag.id === input.tagId)
        if (!updated) throw new GroupMemoryStorageError('标签不存在')
        return updated
      }

      const id = randomUUID()
      this.db
        .prepare(
          `INSERT INTO gm_tags (
             id, account_key, conversation_key, subject_type, subject_id,
             name, normalized_name, source, locked, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', 1, ?, ?)`
        )
        .run(
          id,
          input.scope.accountKey,
          input.scope.conversationKey,
          subjectType,
          subjectId,
          name,
          normalized,
          input.nowMs,
          input.nowMs
        )
      return this.listTags(input.scope).find((tag) => tag.id === id)!
    })
  }

  deleteTag(accountKey: string, conversationKey: string, tagId: string): boolean {
    return this.withTransaction(() => {
      const result = this.db
        .prepare(
          `DELETE FROM gm_tags
           WHERE id = ? AND account_key = ? AND conversation_key = ?`
        )
        .run(tagId, accountKey, conversationKey)
      return Number(result.changes ?? 0) > 0
    })
  }

  hasCompletedBatch(input: {
    accountKey: string
    conversationKey: string
    subject: GroupMemorySubject
    batchFingerprint: string
  }): boolean {
    this.assertOpen()
    const { subjectType, subjectId } = buildSubjectKey(input.subject)
    const row = this.db
      .prepare(
        `SELECT 1 FROM gm_runs
         WHERE account_key = ? AND conversation_key = ?
           AND subject_type = ? AND subject_id = ? AND batch_fingerprint = ?`
      )
      .get(input.accountKey, input.conversationKey, subjectType, subjectId, input.batchFingerprint)
    return Boolean(row)
  }

  recordCompletedBatch(record: RunBatchRecord): void {
    this.assertOpen()
    this.db
      .prepare(
        `INSERT OR REPLACE INTO gm_runs (
           account_key, conversation_key, subject_type, subject_id,
           settings_version, batch_fingerprint, last_anchor_message_id,
           last_sent_at_ms, created_count, updated_count, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.accountKey,
        record.conversationKey,
        record.subjectType,
        record.subjectId,
        record.settingsVersion,
        record.batchFingerprint,
        record.lastAnchorMessageId,
        record.lastSentAtMs,
        record.createdCount,
        record.updatedCount,
        record.updatedAtMs
      )
  }

  /** 读取指定目标作用域（成员或本群）的历史消息处理状态表，严格隔离成员与本群提炼状态。 */
  listMessageProcessStates(input: {
    accountKey: string
    conversationKey: string
    senderId?: string
    targetSubject?: string
  }): Map<string, MessageProcessStateRecord> {
    this.assertOpen()
    const resolvedTarget =
      input.targetSubject ?? (input.senderId ? input.senderId : GROUP_MEMORY_GROUP_SUBJECT_ID)
    const rows = (
      input.senderId
        ? this.db
            .prepare(
              `SELECT * FROM gm_scoped_message_states
               WHERE account_key = ? AND conversation_key = ?
                 AND target_subject = ? AND sender_id = ?`
            )
            .all(input.accountKey, input.conversationKey, resolvedTarget, input.senderId)
        : this.db
            .prepare(
              `SELECT * FROM gm_scoped_message_states
               WHERE account_key = ? AND conversation_key = ? AND target_subject = ?`
            )
            .all(input.accountKey, input.conversationKey, resolvedTarget)
    ) as Array<Record<string, unknown>>

    const map = new Map<string, MessageProcessStateRecord>()
    for (const row of rows) {
      const record: MessageProcessStateRecord = {
        accountKey: String(row.account_key),
        conversationKey: String(row.conversation_key),
        targetSubject: String(row.target_subject),
        senderId: String(row.sender_id),
        messageId: String(row.message_id),
        contentHash: String(row.content_hash),
        sentAtMs: Number(row.sent_at_ms),
        strategy: String(row.strategy) as GroupMemoryExtractStrategy,
        promptVersion: String(row.prompt_version),
        modelKey: String(row.model_key),
        status: String(row.status) as GroupMemoryMessageProcessStatus,
        lastRunId: String(row.last_run_id),
        updatedAtMs: Number(row.updated_at_ms)
      }
      map.set(`${record.senderId}::${record.messageId}`, record)
    }
    return map
  }

  /** 批量更新带目标作用域的消息处理状态，避免成员与本群提炼状态互相污染。 */
  upsertMessageProcessStates(records: MessageProcessStateRecord[]): void {
    if (records.length === 0) return
    this.withTransaction(() => {
      const stmt = this.db.prepare(
        `INSERT INTO gm_scoped_message_states (
           account_key, conversation_key, target_subject, sender_id, message_id,
           content_hash, sent_at_ms, strategy, prompt_version, model_key,
           status, last_run_id, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_key, conversation_key, target_subject, sender_id, message_id) DO UPDATE SET
           content_hash = excluded.content_hash,
           sent_at_ms = excluded.sent_at_ms,
           strategy = excluded.strategy,
           prompt_version = excluded.prompt_version,
           model_key = excluded.model_key,
           status = excluded.status,
           last_run_id = excluded.last_run_id,
           updated_at_ms = excluded.updated_at_ms`
      )
      for (const r of records) {
        const targetSubject = r.targetSubject || r.senderId || GROUP_MEMORY_GROUP_SUBJECT_ID
        stmt.run(
          r.accountKey,
          r.conversationKey,
          targetSubject,
          r.senderId,
          r.messageId,
          r.contentHash,
          r.sentAtMs,
          r.strategy,
          r.promptVersion,
          r.modelKey,
          r.status,
          r.lastRunId,
          r.updatedAtMs
        )
      }
    })
  }

  /** 修复此前因异常或协议问题被误标为 analyzed 却无记忆产出的历史消息，使其可重新提炼。 */
  repairHistoricalZeroOutputStates(input: {
    accountKey: string
    conversationKey: string
    subject?: GroupMemorySubject
    nowMs: number
  }): { resetMessageCount: number; clearedRunCount: number } {
    return this.withTransaction(() => {
      const targetSubject = input.subject
        ? input.subject.type === 'group'
          ? GROUP_MEMORY_GROUP_SUBJECT_ID
          : input.subject.senderId
        : null

      // 找出已经有真实记忆证据引用的 anchor_message_id，保护已产出的真实证据不被误清。
      const activeAnchors = new Set<string>(
        (
          this.db
            .prepare(
              `SELECT DISTINCT anchor_message_id FROM gm_evidence
               WHERE account_key = ? AND conversation_key = ?`
            )
            .all(input.accountKey, input.conversationKey) as Array<Record<string, unknown>>
        ).map((r) => String(r.anchor_message_id))
      )

      const stateRows = (
        targetSubject
          ? this.db
              .prepare(
                `SELECT target_subject, sender_id, message_id FROM gm_scoped_message_states
                 WHERE account_key = ? AND conversation_key = ?
                   AND target_subject = ? AND status = 'analyzed'`
              )
              .all(input.accountKey, input.conversationKey, targetSubject)
          : this.db
              .prepare(
                `SELECT target_subject, sender_id, message_id FROM gm_scoped_message_states
                 WHERE account_key = ? AND conversation_key = ? AND status = 'analyzed'`
              )
              .all(input.accountKey, input.conversationKey)
      ) as Array<Record<string, unknown>>

      const resetStmt = this.db.prepare(
        `UPDATE gm_scoped_message_states
         SET status = 'pending_ai', updated_at_ms = ?
         WHERE account_key = ? AND conversation_key = ?
           AND target_subject = ? AND sender_id = ? AND message_id = ?`
      )
      let resetMessageCount = 0
      for (const row of stateRows) {
        const msgId = String(row.message_id)
        if (activeAnchors.has(msgId)) continue
        resetStmt.run(
          input.nowMs,
          input.accountKey,
          input.conversationKey,
          String(row.target_subject),
          String(row.sender_id),
          msgId
        )
        resetMessageCount += 1
      }

      const runRes = targetSubject
        ? this.db
            .prepare(
              `DELETE FROM gm_runs
               WHERE account_key = ? AND conversation_key = ?
                 AND subject_id = ? AND created_count = 0 AND updated_count = 0`
            )
            .run(input.accountKey, input.conversationKey, targetSubject)
        : this.db
            .prepare(
              `DELETE FROM gm_runs
               WHERE account_key = ? AND conversation_key = ?
                 AND created_count = 0 AND updated_count = 0`
            )
            .run(input.accountKey, input.conversationKey)

      return {
        resetMessageCount,
        clearedRunCount: Number(runRes.changes ?? 0)
      }
    })
  }

  savePreflightCache(record: PersistedPreflightCacheRecord): void {
    this.assertOpen()
    this.db
      .prepare(
        `INSERT INTO gm_preflight_caches (
           cache_key, account_key, conversation_key, scope_mode, subject_id,
           range_preset, start_ms, end_ms, source_high_water_ms, last_cursor_json,
           scanned_count, group_total_count, member_total_count, filtered_count,
           valid_candidate_count, stage, units_json, completed_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (cache_key) DO UPDATE SET
           start_ms = excluded.start_ms,
           end_ms = excluded.end_ms,
           source_high_water_ms = excluded.source_high_water_ms,
           last_cursor_json = excluded.last_cursor_json,
           scanned_count = excluded.scanned_count,
           group_total_count = excluded.group_total_count,
           member_total_count = excluded.member_total_count,
           filtered_count = excluded.filtered_count,
           valid_candidate_count = excluded.valid_candidate_count,
           stage = excluded.stage,
           units_json = excluded.units_json,
           completed_at_ms = excluded.completed_at_ms,
           updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        record.cacheKey,
        record.accountKey,
        record.conversationKey,
        record.scopeMode,
        record.subjectId,
        record.rangePreset,
        record.startMs,
        record.endMs,
        record.sourceHighWaterMs,
        record.lastCursorJson,
        record.scannedCount,
        record.groupTotalCount,
        record.memberTotalCount,
        record.filteredCount,
        record.validCandidateCount,
        record.stage,
        record.unitsJson,
        record.completedAtMs,
        record.updatedAtMs
      )
  }

  getPreflightCache(cacheKey: string): PersistedPreflightCacheRecord | null {
    this.assertOpen()
    const row = this.db
      .prepare('SELECT * FROM gm_preflight_caches WHERE cache_key = ?')
      .get(cacheKey) as Record<string, unknown> | undefined
    return row ? this.mapPreflightCacheRow(row) : null
  }

  findReusablePreflightCaches(input: {
    accountKey: string
    conversationKey: string
    scopeMode?: GroupMemoryRefineScopeMode
    subjectId?: string
  }): PersistedPreflightCacheRecord[] {
    this.assertOpen()
    const rows = (
      input.scopeMode && input.subjectId
        ? this.db
            .prepare(
              `SELECT * FROM gm_preflight_caches
               WHERE account_key = ? AND conversation_key = ?
                 AND scope_mode = ? AND subject_id = ?
                 AND completed_at_ms IS NOT NULL
               ORDER BY updated_at_ms DESC LIMIT 8`
            )
            .all(input.accountKey, input.conversationKey, input.scopeMode, input.subjectId)
        : this.db
            .prepare(
              `SELECT * FROM gm_preflight_caches
               WHERE account_key = ? AND conversation_key = ?
                 AND completed_at_ms IS NOT NULL
               ORDER BY updated_at_ms DESC LIMIT 12`
            )
            .all(input.accountKey, input.conversationKey)
    ) as Array<Record<string, unknown>>
    return rows.map((r) => this.mapPreflightCacheRow(r))
  }

  invalidatePreflightCache(accountKey: string, conversationKey: string, subjectId?: string): void {
    this.assertOpen()
    if (subjectId) {
      this.db
        .prepare(
          `DELETE FROM gm_preflight_caches
           WHERE account_key = ? AND conversation_key = ? AND subject_id = ?`
        )
        .run(accountKey, conversationKey, subjectId)
    } else {
      this.db
        .prepare('DELETE FROM gm_preflight_caches WHERE account_key = ? AND conversation_key = ?')
        .run(accountKey, conversationKey)
    }
  }

  private mapPreflightCacheRow(row: Record<string, unknown>): PersistedPreflightCacheRecord {
    return {
      cacheKey: String(row.cache_key),
      accountKey: String(row.account_key),
      conversationKey: String(row.conversation_key),
      scopeMode: String(row.scope_mode) as GroupMemoryRefineScopeMode,
      subjectId: String(row.subject_id),
      rangePreset: String(row.range_preset) as GroupMemoryRangePreset,
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      sourceHighWaterMs: Number(row.source_high_water_ms) || 0,
      lastCursorJson: row.last_cursor_json != null ? String(row.last_cursor_json) : null,
      scannedCount: Number(row.scanned_count) || 0,
      groupTotalCount: Number(row.group_total_count) || 0,
      memberTotalCount: Number(row.member_total_count) || 0,
      filteredCount: Number(row.filtered_count) || 0,
      validCandidateCount: Number(row.valid_candidate_count) || 0,
      stage: String(row.stage),
      unitsJson: String(row.units_json || '[]'),
      completedAtMs: row.completed_at_ms != null ? Number(row.completed_at_ms) : null,
      updatedAtMs: Number(row.updated_at_ms)
    }
  }

  saveTaskUsage(task: GroupMemoryBackgroundTask): void {
    this.assertOpen()
    const row = this.db
      .prepare(
        'UPDATE gm_background_tasks SET calls_used=?,tokens_used=?,diagnostics_json=?,updated_at_ms=? WHERE task_id=? AND account_key=?'
      )
      .run(
        task.callsUsed,
        task.tokensUsed,
        JSON.stringify(task.diagnostics),
        task.updatedAtMs,
        task.taskId,
        task.accountKey
      )
    if (!row.changes) throw new GroupMemoryStorageError('无法保存任务用量，已停止调用模型')
  }

  saveBackgroundTask(record: PersistedBackgroundTaskRow): void {
    this.assertOpen()
    const t = record.task
    const { subjectType, subjectId } = buildSubjectKey(t.subject)
    this.db
      .prepare(
        `INSERT INTO gm_background_tasks (
           task_id, account_key, conversation_key, group_name, scope_mode,
           subject_type, subject_id, target_display_name, strategy, depth,
           range_preset, start_ms, end_ms, status, phase_label, percent,
           processed_batches, total_batches, analyzed_messages, planned_messages,
           remaining_messages, unselected_messages, created_count, updated_count,
           evolved_count, duplicate_count, conflict_count, new_tag_count,
           calls_used, max_calls, tokens_used, max_tokens, failed_batch_count,
           request_json, pending_batches_json, failed_batches_json,
           diagnostics_json, preflight_json, error_message, started_at_ms, updated_at_ms
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?, ?
         )
         ON CONFLICT (task_id) DO UPDATE SET
           status = excluded.status,
           phase_label = excluded.phase_label,
           percent = excluded.percent,
           processed_batches = excluded.processed_batches,
           total_batches = excluded.total_batches,
           analyzed_messages = excluded.analyzed_messages,
           planned_messages = excluded.planned_messages,
           remaining_messages = excluded.remaining_messages,
           unselected_messages = excluded.unselected_messages,
           created_count = excluded.created_count,
           updated_count = excluded.updated_count,
           evolved_count = excluded.evolved_count,
           duplicate_count = excluded.duplicate_count,
           conflict_count = excluded.conflict_count,
           new_tag_count = excluded.new_tag_count,
           calls_used = excluded.calls_used,
           max_calls = excluded.max_calls,
           tokens_used = excluded.tokens_used,
           max_tokens = excluded.max_tokens,
           failed_batch_count = excluded.failed_batch_count,
           request_json = excluded.request_json,
           pending_batches_json = excluded.pending_batches_json,
           failed_batches_json = excluded.failed_batches_json,
           diagnostics_json = excluded.diagnostics_json,
           preflight_json = excluded.preflight_json,
           error_message = excluded.error_message,
           updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        t.taskId,
        t.accountKey,
        t.conversationKey,
        t.groupName,
        t.scopeMode,
        subjectType,
        subjectId,
        t.targetDisplayName,
        t.strategy,
        t.depth,
        t.rangePreset,
        t.startMs,
        t.endMs,
        t.status,
        t.currentPhaseLabel,
        t.percent,
        t.processedBatches,
        t.totalBatches,
        t.analyzedMessages,
        t.plannedMessages,
        t.remainingMessages,
        t.unselectedHistoryMessages,
        t.createdCount,
        t.updatedCount,
        t.evolvedCount,
        t.duplicateCount,
        t.conflictCount,
        t.newTagCount,
        t.callsUsed,
        t.maxCalls,
        t.tokensUsed,
        t.maxTokens,
        t.failedBatchCount,
        JSON.stringify(record.request),
        record.pendingBatchesJson,
        record.failedBatchesJson,
        JSON.stringify(t.diagnostics),
        t.preflight ? JSON.stringify(t.preflight) : null,
        t.error ?? null,
        t.startedAtMs,
        t.updatedAtMs
      )
  }

  getBackgroundTask(taskId: string): PersistedBackgroundTaskRow | null {
    this.assertOpen()
    const row = this.db
      .prepare('SELECT * FROM gm_background_tasks WHERE task_id = ?')
      .get(taskId) as Record<string, unknown> | undefined
    return row ? this.mapBackgroundTaskRow(row) : null
  }

  listBackgroundTasks(accountKey: string, conversationKey?: string): GroupMemoryBackgroundTask[] {
    this.assertOpen()
    const rows = (
      conversationKey
        ? this.db
            .prepare(
              `SELECT * FROM gm_background_tasks
               WHERE account_key = ? AND conversation_key = ?
               ORDER BY updated_at_ms DESC LIMIT 50`
            )
            .all(accountKey, conversationKey)
        : this.db
            .prepare(
              `SELECT * FROM gm_background_tasks
               WHERE account_key = ?
               ORDER BY updated_at_ms DESC LIMIT 100`
            )
            .all(accountKey)
    ) as Array<Record<string, unknown>>
    return rows.map((r) => this.mapBackgroundTaskRow(r).task)
  }

  /** 应用启动或意外退出恢复时，把遗留活跃状态转为 interrupted（待用户授权继续，绝不自动发起付费请求）。 */
  markRunningTasksInterrupted(nowMs: number, accountKey?: string): number {
    this.assertOpen()
    const sql = accountKey
      ? `UPDATE gm_background_tasks
         SET status = 'interrupted',
             phase_label = '应用上次退出或切换中断，可从断点继续',
             updated_at_ms = ?
         WHERE account_key = ? AND status IN ('pending', 'prechecking', 'queued', 'running', 'merging')`
      : `UPDATE gm_background_tasks
         SET status = 'interrupted',
             phase_label = '应用上次退出中断，可从断点继续',
             updated_at_ms = ?
         WHERE status IN ('pending', 'prechecking', 'queued', 'running', 'merging')`
    const res = accountKey
      ? this.db.prepare(sql).run(nowMs, accountKey)
      : this.db.prepare(sql).run(nowMs)
    return Number(res.changes ?? 0)
  }

  private mapBackgroundTaskRow(row: Record<string, unknown>): PersistedBackgroundTaskRow {
    const safeParse = <T>(raw: unknown, fallback: T): T => {
      try {
        return raw ? (JSON.parse(String(raw)) as T) : fallback
      } catch {
        return fallback
      }
    }
    const subjectType = String(row.subject_type) as 'group' | 'member'
    const subjectId = String(row.subject_id)
    const subject: GroupMemorySubject =
      subjectType === 'group' ? { type: 'group' } : { type: 'member', senderId: subjectId }
    const status = String(row.status) as GroupMemoryBackgroundTaskStatus
    const remainingMessages = Number(row.remaining_messages) || 0
    const failedBatchCount = Number(row.failed_batch_count) || 0
    const startedAtMs = Number(row.started_at_ms)
    const updatedAtMs = Number(row.updated_at_ms)
    const pendingReviewCount =
      Number(row.created_count || 0) +
      Number(row.evolved_count || 0) +
      Number(row.conflict_count || 0)

    const diagnostics = safeParse<GroupMemoryTaskDiagnostics>(
      row.diagnostics_json,
      createEmptyTaskDiagnostics()
    )
    const task: GroupMemoryBackgroundTask = {
      taskId: String(row.task_id),
      accountKey: String(row.account_key),
      conversationKey: String(row.conversation_key),
      groupName: String(row.group_name),
      scopeMode: String(row.scope_mode) as GroupMemoryRefineScopeMode,
      subject,
      targetDisplayName: String(row.target_display_name),
      strategy: String(row.strategy) as GroupMemoryExtractStrategy,
      depth: String(row.depth) as GroupMemoryDepth,
      rangePreset: String(row.range_preset) as GroupMemoryRangePreset,
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      status,
      currentPhaseLabel: String(row.phase_label),
      percent: row.percent != null ? Number(row.percent) : null,
      processedBatches: Number(row.processed_batches) || 0,
      totalBatches: Number(row.total_batches) || 0,
      analyzedMessages: Number(row.analyzed_messages) || 0,
      plannedMessages: Number(row.planned_messages) || 0,
      remainingMessages,
      unselectedHistoryMessages: Number(row.unselected_messages) || 0,
      createdCount: Number(row.created_count) || 0,
      updatedCount: Number(row.updated_count) || 0,
      evolvedCount: Number(row.evolved_count) || 0,
      duplicateCount: Number(row.duplicate_count) || 0,
      conflictCount: Number(row.conflict_count) || 0,
      pendingReviewCount,
      newTagCount: Number(row.new_tag_count) || 0,
      callsUsed: Number(row.calls_used) || 0,
      maxCalls: row.max_calls != null ? Number(row.max_calls) : null,
      tokensUsed: Number(row.tokens_used) || 0,
      maxTokens: row.max_tokens != null ? Number(row.max_tokens) : null,
      failedBatchCount,
      startedAtMs,
      updatedAtMs,
      elapsedMs: Math.max(0, updatedAtMs - startedAtMs),
      estimatedRemainingMs: null,
      preflight: safeParse<GroupMemoryExtractPreflight | null>(row.preflight_json, null),
      diagnostics,
      ...(row.error_message ? { error: String(row.error_message) } : {}),
      canResume:
        (status === 'paused' ||
          status === 'budget_exhausted' ||
          status === 'interrupted' ||
          status === 'partial' ||
          status === 'failed') &&
        (remainingMessages > 0 || failedBatchCount > 0 || !!diagnostics.summaries?.length),
      canRetryFailed: failedBatchCount > 0
    }
    return {
      task,
      request: safeParse<GroupMemoryExtractRequest>(row.request_json, {
        conversationKey: task.conversationKey,
        subject: task.subject
      }),
      pendingBatchesJson: String(row.pending_batches_json || '[]'),
      failedBatchesJson: String(row.failed_batches_json || '[]')
    }
  }

  saveExtractTask(task: PersistedExtractTaskRecord): void {
    this.assertOpen()
    this.db
      .prepare(
        `INSERT INTO gm_extract_tasks (
           task_id, account_key, conversation_key, subject_type, subject_id,
           strategy, range_preset, start_ms, end_ms, model_key, prompt_version,
           status, calls_used, max_calls, tokens_used, processed_batches, total_batches,
           pending_message_ids_json, failed_batches_json, summary_json, error_message,
           created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (task_id) DO UPDATE SET
           status = excluded.status,
           calls_used = excluded.calls_used,
           max_calls = excluded.max_calls,
           tokens_used = excluded.tokens_used,
           processed_batches = excluded.processed_batches,
           total_batches = excluded.total_batches,
           pending_message_ids_json = excluded.pending_message_ids_json,
           failed_batches_json = excluded.failed_batches_json,
           summary_json = excluded.summary_json,
           error_message = excluded.error_message,
           updated_at_ms = excluded.updated_at_ms`
      )
      .run(
        task.taskId,
        task.accountKey,
        task.conversationKey,
        task.subjectType,
        task.subjectId,
        task.strategy,
        task.rangePreset,
        task.startMs,
        task.endMs,
        task.modelKey,
        task.promptVersion,
        task.status,
        task.callsUsed,
        task.maxCalls,
        task.tokensUsed,
        task.processedBatches,
        task.totalBatches,
        JSON.stringify(task.pendingMessageIds),
        JSON.stringify(task.failedBatches),
        task.summary ? JSON.stringify(task.summary) : null,
        task.errorMessage ?? null,
        task.createdAtMs,
        task.updatedAtMs
      )
  }

  getExtractTask(taskId: string): PersistedExtractTaskRecord | null {
    this.assertOpen()
    const row = this.db.prepare('SELECT * FROM gm_extract_tasks WHERE task_id = ?').get(taskId) as
      | Record<string, unknown>
      | undefined
    return row ? this.mapExtractTaskRow(row) : null
  }

  getLatestResumableTask(scope: GroupMemoryScope): GroupMemoryExtractTaskSnapshot | null {
    this.assertOpen()
    const { subjectType, subjectId } = buildSubjectKey(scope.subject)
    const row = this.db
      .prepare(
        `SELECT * FROM gm_extract_tasks
         WHERE account_key = ? AND conversation_key = ?
           AND subject_type = ? AND subject_id = ?
           AND status IN ('paused', 'error', 'cancelled')
         ORDER BY updated_at_ms DESC
         LIMIT 1`
      )
      .get(scope.accountKey, scope.conversationKey, subjectType, subjectId) as
      | Record<string, unknown>
      | undefined
    if (!row) return null
    const parsed = this.mapExtractTaskRow(row)
    if (parsed.pendingMessageIds.length === 0 && parsed.failedBatches.length === 0) return null
    return {
      taskId: parsed.taskId,
      accountKey: parsed.accountKey,
      conversationKey: parsed.conversationKey,
      subject:
        parsed.subjectType === 'group'
          ? { type: 'group' }
          : { type: 'member', senderId: parsed.subjectId },
      strategy: parsed.strategy,
      rangePreset: parsed.rangePreset,
      startMs: parsed.startMs,
      endMs: parsed.endMs,
      status: parsed.status,
      callsUsed: parsed.callsUsed,
      maxCalls: parsed.maxCalls,
      tokensUsed: parsed.tokensUsed,
      processedBatches: parsed.processedBatches,
      totalBatches: parsed.totalBatches,
      remainingCandidateCount: parsed.pendingMessageIds.length,
      failedBatchCount: parsed.failedBatches.length,
      createdAtMs: parsed.createdAtMs,
      updatedAtMs: parsed.updatedAtMs,
      ...(parsed.errorMessage ? { error: parsed.errorMessage } : {})
    }
  }

  private mapExtractTaskRow(row: Record<string, unknown>): PersistedExtractTaskRecord {
    const safeParse = <T>(raw: unknown, fallback: T): T => {
      try {
        return raw ? (JSON.parse(String(raw)) as T) : fallback
      } catch {
        return fallback
      }
    }
    return {
      taskId: String(row.task_id),
      accountKey: String(row.account_key),
      conversationKey: String(row.conversation_key),
      subjectType: String(row.subject_type) as 'group' | 'member',
      subjectId: String(row.subject_id),
      strategy: String(row.strategy) as GroupMemoryExtractStrategy,
      rangePreset: String(row.range_preset) as GroupMemoryRangePreset,
      startMs: Number(row.start_ms),
      endMs: Number(row.end_ms),
      modelKey: String(row.model_key),
      promptVersion: String(row.prompt_version),
      status: String(row.status) as PersistedExtractTaskRecord['status'],
      callsUsed: Number(row.calls_used) || 0,
      maxCalls: Number(row.max_calls) || 2,
      tokensUsed: Number(row.tokens_used) || 0,
      processedBatches: Number(row.processed_batches) || 0,
      totalBatches: Number(row.total_batches) || 0,
      pendingMessageIds: safeParse<string[]>(row.pending_message_ids_json, []),
      failedBatches: safeParse<string[][]>(row.failed_batches_json, []),
      summary: safeParse<Record<string, unknown> | undefined>(row.summary_json, undefined),
      errorMessage: row.error_message ? String(row.error_message) : undefined,
      createdAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms)
    }
  }

  clearScope(input: {
    accountKey: string
    conversationKey: string
    senderId?: string
    nowMs: number
  }): void {
    this.withTransaction(() => {
      if (!input.senderId) {
        this.db
          .prepare('DELETE FROM gm_access WHERE account_key=? AND conversation_key=?')
          .run(input.accountKey, input.conversationKey)
      }
      this.db
        .prepare(
          'DELETE FROM gm_profiles WHERE account_key=? AND conversation_key=? AND (? IS NULL OR subject_id=?)'
        )
        .run(
          input.accountKey,
          input.conversationKey,
          input.senderId ?? null,
          input.senderId ?? null
        )
      if (input.senderId) {
        this.db
          .prepare(
            `DELETE FROM gm_entries
             WHERE account_key = ? AND conversation_key = ?
               AND subject_type = 'member' AND subject_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_tags
             WHERE account_key = ? AND conversation_key = ?
               AND subject_type = 'member' AND subject_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_runs
             WHERE account_key = ? AND conversation_key = ?
               AND subject_type = 'member' AND subject_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_suppressions
             WHERE account_key = ? AND conversation_key = ?
               AND subject_type = 'member' AND subject_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_message_states
             WHERE account_key = ? AND conversation_key = ? AND sender_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_scoped_message_states
             WHERE account_key = ? AND conversation_key = ? AND target_subject = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_preflight_caches
             WHERE account_key = ? AND conversation_key = ? AND subject_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_background_tasks
             WHERE account_key = ? AND conversation_key = ?
               AND subject_type = 'member' AND subject_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        this.db
          .prepare(
            `DELETE FROM gm_extract_tasks
             WHERE account_key = ? AND conversation_key = ?
               AND subject_type = 'member' AND subject_id = ?`
          )
          .run(input.accountKey, input.conversationKey, input.senderId)
        const existingMember =
          this.getSettingsPatch(
            input.accountKey,
            'member',
            input.conversationKey,
            input.senderId
          ) ?? {}
        const nextVersion = this.getSettingsVersion(input.accountKey) + 1
        this.db
          .prepare(
            `INSERT INTO gm_settings (
               account_key, scope_type, conversation_key, subject_id,
               payload_json, version, updated_at_ms
             ) VALUES (?, 'member', ?, ?, ?, ?, ?)
             ON CONFLICT (account_key, scope_type, conversation_key, subject_id) DO UPDATE SET
               payload_json = excluded.payload_json,
               version = excluded.version,
               updated_at_ms = excluded.updated_at_ms`
          )
          .run(
            input.accountKey,
            input.conversationKey,
            input.senderId,
            JSON.stringify({ ...existingMember, excludeFromAnalysis: true }),
            nextVersion,
            input.nowMs
          )
        return
      }

      this.db
        .prepare('DELETE FROM gm_entries WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_tags WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_runs WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_suppressions WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_message_states WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare(
          'DELETE FROM gm_scoped_message_states WHERE account_key = ? AND conversation_key = ?'
        )
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_preflight_caches WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_background_tasks WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_extract_tasks WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare('DELETE FROM gm_last_member WHERE account_key = ? AND conversation_key = ?')
        .run(input.accountKey, input.conversationKey)
      this.db
        .prepare(
          `DELETE FROM gm_settings
           WHERE account_key = ? AND conversation_key = ? AND scope_type = 'member'`
        )
        .run(input.accountKey, input.conversationKey)

      const existingGroup =
        this.getSettingsPatch(
          input.accountKey,
          'group',
          input.conversationKey,
          GROUP_MEMORY_GROUP_SUBJECT_ID
        ) ?? {}
      const nextVersion = this.getSettingsVersion(input.accountKey) + 1
      this.db
        .prepare(
          `INSERT INTO gm_settings (
             account_key, scope_type, conversation_key, subject_id,
             payload_json, version, updated_at_ms
           ) VALUES (?, 'group', ?, ?, ?, ?, ?)
           ON CONFLICT (account_key, scope_type, conversation_key, subject_id) DO UPDATE SET
             payload_json = excluded.payload_json,
             version = excluded.version,
             updated_at_ms = excluded.updated_at_ms`
        )
        .run(
          input.accountKey,
          input.conversationKey,
          GROUP_MEMORY_GROUP_SUBJECT_ID,
          JSON.stringify({ ...existingGroup, enabled: false }),
          nextVersion,
          input.nowMs
        )
    })
  }
}

function detectMemoryEvolution(a: string, b: string): boolean {
  if (
    /^(以前|曾经|之前)在[\u4e00-\u9fa5]{2,4}[。！]?$/.test(a) &&
    /^(现在|目前)在[\u4e00-\u9fa5]{2,4}[。！]?$/.test(b)
  )
    return true
  if (
    !/(换成|换了|改用|戒了|戒掉|不再|不用.*了|以前.*现在|之前.*现在|已转向|改吃|不喝.*了|搬到|迁居|转行)/.test(
      b
    )
  )
    return false
  return [
    /咖啡/,
    /奶茶/,
    /常驻|搬到|住在|迁居/,
    /转行|职业/,
    /windows|macbook|mac\b|linux/i,
    /键盘/,
    /手机|iphone/i
  ].some((re) => re.test(a) && re.test(b))
}

export function memoryConflict(
  a: Pick<GroupMemoryEntry, 'summary' | 'kind' | 'expiresAtMs' | 'scope' | 'evidence'>,
  b: Pick<GroupMemoryEntry, 'summary' | 'kind' | 'expiresAtMs' | 'scope' | 'evidence'>
): boolean {
  if (
    a.kind !== b.kind ||
    a.kind === 'glossary' ||
    a.scope.accountKey !== b.scope.accountKey ||
    a.scope.conversationKey !== b.scope.conversationKey ||
    buildSubjectKey(a.scope.subject).subjectId !== buildSubjectKey(b.scope.subject).subjectId
  )
    return false
  if (
    (a.expiresAtMs ?? Infinity) < Math.min(...b.evidence.map((e) => e.sentAtMs)) ||
    (b.expiresAtMs ?? Infinity) < Math.min(...a.evidence.map((e) => e.sentAtMs))
  )
    return false
  const clean = (s: string) => s.replace(/[\s。！]/g, '')
  const left = clean(a.summary),
    right = clean(b.summary)
  if (a.scope.subject.type === 'member') {
    const city =
      /^(?:我|目前|现在|当前|本人)*(?:常驻|定居在?|住在)([\u4e00-\u9fa5]{2,6}?)市?(?:[，,]|$)/
    const x = left.match(city)?.[1],
      y = right.match(city)?.[1]
    if (x && y) return x !== y
    const neg = /不(?=喜欢|接受|允许|使用|支持)/
    if (neg.test(left) !== neg.test(right) && left.replace(neg, '') === right.replace(neg, ''))
      return true
  }
  if (a.kind !== 'group_rule' && a.kind !== 'commitment') return false
  const time = /\d{1,2}(?:[:：]\d{2}|点)/
  return (
    time.test(left) &&
    time.test(right) &&
    left !== right &&
    left.replace(time, '') === right.replace(time, '') &&
    (!a.expiresAtMs ||
      !b.expiresAtMs ||
      new Date(a.expiresAtMs).toDateString() === new Date(b.expiresAtMs).toDateString())
  )
}
