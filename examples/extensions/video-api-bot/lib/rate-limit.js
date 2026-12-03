'use strict'

/**
 * 限流状态：群/发送者冷却、每小时发送上限、每日下载流量。
 *
 * 冷却表只增不删会随群数量无限增长，因此超过上限时按到期时间清理一轮。
 */

const HOUR_MS = 60 * 60 * 1000
const MAX_COOLDOWN_ENTRIES = 1_000

function createCooldownTracker(options = {}) {
  const groupUntil = new Map()
  const senderUntil = new Map()
  const maxEntries = Number(options.maxEntries) || MAX_COOLDOWN_ENTRIES

  function prune(map, now) {
    if (map.size <= maxEntries) return
    for (const [key, until] of map) {
      if (until <= now) map.delete(key)
    }
    while (map.size > maxEntries) {
      const oldest = map.keys().next()
      if (oldest.done) break
      map.delete(oldest.value)
    }
  }

  function check({ conversationId, senderId }, now) {
    const group = conversationId ? Number(groupUntil.get(conversationId) || 0) : 0
    if (group > now) {
      return { ok: false, reason: 'GROUP_COOLDOWN', waitMs: group - now }
    }
    const sender = senderId ? Number(senderUntil.get(senderId) || 0) : 0
    if (sender > now) {
      return { ok: false, reason: 'SENDER_COOLDOWN', waitMs: sender - now }
    }
    return { ok: true, waitMs: 0 }
  }

  function mark({ conversationId, senderId }, limits, now) {
    const groupSeconds = Math.max(0, Math.trunc(Number(limits && limits.groupCooldownSec) || 0))
    const senderSeconds = Math.max(0, Math.trunc(Number(limits && limits.senderCooldownSec) || 0))
    if (conversationId && groupSeconds > 0) groupUntil.set(conversationId, now + groupSeconds * 1000)
    if (senderId && senderSeconds > 0) senderUntil.set(senderId, now + senderSeconds * 1000)
    prune(groupUntil, now)
    prune(senderUntil, now)
  }

  function reset() {
    groupUntil.clear()
    senderUntil.clear()
  }

  return { check, mark, reset, size: () => groupUntil.size + senderUntil.size }
}

function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10)
}

function normalizeRateState(raw, now) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const hourStart = Number(input.hourStart)
  const hourCount = Math.max(0, Math.trunc(Number(input.hourCount) || 0))
  const windowValid = Number.isFinite(hourStart) && now - hourStart < HOUR_MS && now >= hourStart
  const key = dayKey(now)
  return {
    hourStart: windowValid ? hourStart : now,
    hourCount: windowValid ? hourCount : 0,
    dayKey: typeof input.dayKey === 'string' && input.dayKey ? input.dayKey : key,
    dayBytes: Math.max(0, Math.trunc(Number(input.dayBytes) || 0))
  }
}

function rollWindow(state, now) {
  if (now - state.hourStart >= HOUR_MS) {
    return { ...state, hourStart: now, hourCount: 0 }
  }
  return state
}

function rollDay(state, now) {
  const key = dayKey(now)
  if (state.dayKey !== key) return { ...state, dayKey: key, dayBytes: 0 }
  return state
}

function checkSendAllowance(state, limits, now) {
  const current = rollDay(rollWindow(state, now), now)
  const limit = Math.max(1, Math.trunc(Number(limits && limits.sendsPerHour) || 1))
  if (current.hourCount >= limit) {
    return { ok: false, reason: 'HOURLY_LIMIT', state: current, limit }
  }
  return { ok: true, reason: '', state: current, limit }
}

function consumeSend(state, now) {
  const current = rollDay(rollWindow(state, now), now)
  return { ...current, hourCount: current.hourCount + 1 }
}

function checkTrafficAllowance(state, bytes, limits, now) {
  const current = rollDay(state, now)
  const limitBytes = Math.max(
    1,
    Math.trunc(Number(limits && limits.dailyTrafficMB) || 1)
  ) * 1024 * 1024
  const next = Math.max(0, Math.trunc(Number(bytes) || 0))
  if (current.dayBytes + next > limitBytes) {
    return { ok: false, reason: 'DAILY_TRAFFIC_LIMIT', state: current, limitBytes }
  }
  return { ok: true, reason: '', state: current, limitBytes }
}

function addTraffic(state, bytes, now) {
  const current = rollDay(state, now)
  const next = Math.max(0, Math.trunc(Number(bytes) || 0))
  return { ...current, dayBytes: current.dayBytes + next }
}

module.exports = {
  HOUR_MS,
  MAX_COOLDOWN_ENTRIES,
  createCooldownTracker,
  dayKey,
  normalizeRateState,
  checkSendAllowance,
  consumeSend,
  checkTrafficAllowance,
  addTraffic
}
