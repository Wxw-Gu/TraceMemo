'use strict'

/** 定时计算：按规则时区推算下次执行时刻与幂等槽位；只做纯计算，不含任何常驻计时器。 */

const { isValidTime } = require('./config')
const { describeWeekdays } = require('./config')

const LOOKAHEAD_DAYS = 8

function zoneOffsetMs(timeZone, date) {
  if (!timeZone || timeZone === 'system') return -date.getTimezoneOffset() * 60_000
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).formatToParts(date)
    const map = {}
    for (const part of parts) map[part.type] = part.value
    const hour = map.hour === '24' ? 0 : Number(map.hour)
    const asUtc = Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day), hour, Number(map.minute), Number(map.second))
    return asUtc - Math.floor(date.getTime() / 1000) * 1000
  } catch {
    return -date.getTimezoneOffset() * 60_000
  }
}

function zonedParts(timestamp, timeZone) {
  const wall = new Date(timestamp + zoneOffsetMs(timeZone, new Date(timestamp)))
  const weekday = wall.getUTCDay() === 0 ? 7 : wall.getUTCDay()
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth(),
    day: wall.getUTCDate(),
    weekday
  }
}

function slotKey(timestamp, timeZone) {
  const parts = zonedParts(timestamp, timeZone)
  return `${parts.year}-${String(parts.month + 1).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

function instantFor(wallDate, time, timeZone) {
  const [hour, minute] = time.split(':').map(Number)
  const naiveUtc = Date.UTC(wallDate.year, wallDate.month, wallDate.day, hour, minute, 0)
  let instant = naiveUtc - zoneOffsetMs(timeZone, new Date(naiveUtc))
  instant = naiveUtc - zoneOffsetMs(timeZone, new Date(instant))
  return instant
}

/** 下次执行时刻（epoch ms）；时间非法时返回 null。每周只在选定星期执行，空数组表示每天。 */
function computeNextRunAt(schedule, now = Date.now()) {
  if (!isValidTime(schedule && schedule.time)) return null
  const timeZone = schedule.timezone || 'system'
  const weekdays = Array.isArray(schedule.weekdays) ? schedule.weekdays : []
  const today = zonedParts(now, timeZone)
  for (let offset = 0; offset < LOOKAHEAD_DAYS; offset += 1) {
    const day = new Date(Date.UTC(today.year, today.month, today.day + offset))
    const candidate = { year: day.getUTCFullYear(), month: day.getUTCMonth(), day: day.getUTCDate() }
    const weekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay()
    if (weekdays.length > 0 && !weekdays.includes(weekday)) continue
    const instant = instantFor(candidate, schedule.time, timeZone)
    if (instant > now) return instant
  }
  return null
}

function describeSchedule(schedule) {
  if (!schedule || !schedule.enabled) return '未启用定时'
  const next = computeNextRunAt(schedule)
  return `${describeWeekdays(schedule.weekdays)} ${schedule.time}${schedule.timezone !== 'system' ? `（${schedule.timezone}）` : ''}`
}

module.exports = {
  LOOKAHEAD_DAYS,
  zoneOffsetMs,
  zonedParts,
  slotKey,
  computeNextRunAt,
  describeSchedule
}
