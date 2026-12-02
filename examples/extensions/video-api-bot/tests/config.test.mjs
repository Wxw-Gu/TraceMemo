import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const { defaultConfig, normalizeConfig, normalizeGroups, normalizeLimits, collectConfigIssues, HOST_MAX_FILE_MB } = require('../lib/config.js')

test('默认配置未启用且不监听群', () => {
  const config = defaultConfig()
  assert.equal(config.enabled, false)
  assert.equal(config.autoSendReviewed, true)
  assert.equal(config.autoSendUnknown, true)
  assert.equal(config.paramSuffix, '系列')
  assert.deepEqual(config.groups, [])
  assert.equal(config.customTemplate, '')
  assert.equal(config.categories.length, 0)
  assert.equal(config.triggerSuffix, '视频')
})

test('空配置读出默认值', () => {
  const config = normalizeConfig(null)
  assert.equal(config.version, 1)
  assert.equal(config.limits.groupCooldownSec, 30)
  assert.equal(config.limits.senderCooldownSec, 60)
})

test('限流值被夹到允许区间', () => {
  const limits = normalizeLimits({
    groupCooldownSec: -5,
    senderCooldownSec: 99_999,
    downloadConcurrency: 9,
    queueLimit: 0,
    sendsPerHour: 0,
    dailyTrafficMB: 1
  })
  assert.equal(limits.groupCooldownSec, 0)
  assert.equal(limits.senderCooldownSec, 3_600)
  assert.equal(limits.downloadConcurrency, 3)
  assert.equal(limits.queueLimit, 1)
  assert.equal(limits.sendsPerHour, 1)
  assert.equal(limits.dailyTrafficMB, 10)
})

test('单文件上限不能突破宿主 100MB 限制', () => {
  assert.equal(normalizeLimits({ maxFileMB: 999 }).maxFileMB, HOST_MAX_FILE_MB)
  assert.equal(HOST_MAX_FILE_MB, 100)
})

test('群列表去空白、去重并限制长度', () => {
  const groups = normalizeGroups([' a@chatroom ', 'a@chatroom', '', null, 'b@chatroom'])
  assert.deepEqual(groups, ['a@chatroom', 'b@chatroom'])
})

test('配置问题列出未启用、无群、无启用分类', () => {
  const config = normalizeConfig({ enabled: false, groups: [] })
  const issues = collectConfigIssues(config)
  assert.ok(issues.includes('扩展未启用'))
  assert.ok(issues.includes('还没有选择监听的群聊'))
})

test('自定义模板非法时列入配置问题', () => {
  const config = normalizeConfig({
    enabled: true,
    groups: ['a@chatroom'],
    customTemplate: 'http://example.com/?kw={msg}'
  })
  const issues = collectConfigIssues(config)
  assert.ok(issues.some((issue) => issue.includes('https')))
})

test('缺少地址模板时列入配置问题', () => {
  const config = normalizeConfig({ enabled: true, groups: ['a@chatroom'], customTemplate: '' })
  assert.ok(collectConfigIssues(config).some((issue) => issue.includes('地址模板')))
})

test('合法自定义模板不产生模板问题', () => {
  const config = normalizeConfig({
    enabled: true,
    groups: ['a@chatroom'],
    customTemplate: 'https://api.example.com/video?kw={msg}'
  })
  assert.equal(collectConfigIssues(config).some((issue) => issue.includes('模板')), false)
})

test('配置版本固定为 1', () => {
  assert.equal(normalizeConfig({ version: 99 }).version, 1)
})
