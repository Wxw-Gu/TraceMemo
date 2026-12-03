import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  normalizeTask,
  normalizeTaskStore,
  resolveTimeRange,
  normalizeTemplate,
  normalizeSchedule,
  DEFAULT_PROMPT
} = require('../lib/config.js')
const { computeNextRunAt, slotKey, describeSchedule } = require('../lib/scheduler.js')

test('normalizeTask 收敛数值边界并默认关闭 AI 图片理解', () => {
  const task = normalizeTask({
    name: '产品测试群晨报',
    groupId: ' fixture-group@chatroom ',
    range: { preset: 'custom', customHours: 9999 },
    analysis: { imageOcr: false, imageVision: true, maxImages: 9999, maxVoices: -3 },
    template: { width: 10, fontScale: 9, id: 'nope', palette: { primary: 'red' } }
  })
  assert.equal(task.groupId, 'fixture-group@chatroom')
  assert.equal(task.range.customHours, 35 * 24)
  assert.equal(task.analysis.imageOcr, false)
  assert.equal(task.analysis.imageVision, true)
  assert.equal(task.analysis.maxImages, 200)
  assert.equal(task.analysis.maxVoices, 0)
  assert.equal(task.analysis.voiceTranscribe, true)
  assert.equal(task.template.width, 360)
  assert.equal(task.template.fontScale, 1.3)
  assert.equal(task.template.id, 'business')
  assert.equal(task.template.palette.primary[0], '#')
  assert.equal(task.schedule.enabled, false)
  assert.equal(task.sendTarget.type, 'none')
})

test('normalizeTaskStore 去重并修正无效 activeTaskId', () => {
  const state = normalizeTaskStore({
    activeTaskId: 'missing',
    tasks: [{ id: 'task_a' }, { id: 'task_a' }]
  })
  assert.equal(state.tasks.length, 1)
  assert.equal(state.activeTaskId, null)
})

test('相对预设按 now 向前推，自定义时长封顶 35 天', () => {
  const now = Date.parse('2026-12-01T08:00:00+08:00')
  const range = resolveTimeRange({ preset: 'last6h' }, now)
  assert.equal(range.endTime, now)
  assert.equal(range.endTime - range.startTime, 6 * 3600_000)
  const custom = resolveTimeRange({ preset: 'custom', customHours: 35 * 24 + 10 }, now)
  assert.equal(custom.endTime - custom.startTime, 35 * 24 * 3600_000)
})

test('昨天自然日按本地日历日切分', () => {
  const now = new Date(2026, 11, 1, 9, 30, 0).getTime()
  const range = resolveTimeRange({ preset: 'yesterday' }, now)
  const start = new Date(range.startTime)
  const end = new Date(range.endTime)
  assert.deepEqual([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours()], [2026, 10, 30, 0])
  assert.deepEqual([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours()], [2026, 11, 1, 0])
})

test('computeNextRunAt 跳过未选定的星期并返回严格未来的时刻', () => {
  const now = new Date(2026, 11, 1, 9, 0, 0).getTime()
  const schedule = normalizeSchedule({ enabled: true, time: '08:00', weekdays: [] })
  const next = computeNextRunAt(schedule, now)
  const nextDate = new Date(next)
  assert.equal(nextDate.getDate(), 2)
  assert.equal(nextDate.getHours(), 8)
  const weekdayOnly = normalizeSchedule({ enabled: true, time: '08:00', weekdays: [1] })
  const weekdayNext = new Date(computeNextRunAt(weekdayOnly, now))
  assert.equal(weekdayNext.getDay(), 1)
  assert.ok(weekdayNext.getTime() > now)
  assert.equal(computeNextRunAt({ time: '25:00' }, now), null)
})

test('slotKey 与 describeSchedule 输出可读文案', () => {
  const key = slotKey(new Date(2026, 11, 1, 23, 59, 0).getTime(), 'system')
  assert.match(key, /^2026-12-01$/)
  assert.equal(describeSchedule(normalizeSchedule({ enabled: true, time: '08:00', weekdays: [1, 3, 5] })), '每周一、三、五 08:00')
  assert.equal(describeSchedule(normalizeSchedule({})), '未启用定时')
  assert.ok(DEFAULT_PROMPT.length > 0)
})
