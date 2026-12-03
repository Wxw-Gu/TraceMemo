import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import rules from '../lib/rules.js'

const { createDefaultConfig, createDefaultRules, normalizeConfig, normalizeRule, normalizeSettings } =
  rules

test('默认配置不选择任何群聊，规则范围必须由用户显式选择', () => {
  const config = createDefaultConfig()
  assert.equal(config.enabled, true)
  assert.ok(config.rules.length >= 2)
  for (const rule of config.rules) {
    assert.deepEqual(rule.conversationIds, [])
  }
})

test('默认规则里没有对所有消息调用 AI 的规则', () => {
  const config = createDefaultConfig()
  const aiRules = config.rules.filter((rule) => rule.enabled && rule.mode === 'ai')
  assert.equal(aiRules.length, 1)
  assert.equal(aiRules[0].mentionOnly, true)
  const hybrid = config.rules.find((rule) => rule.mode === 'hybrid')
  assert.equal(hybrid.enabled, false)
  assert.equal(hybrid.hybridAiOnMiss, false)
})

test('normalizeConfig 丢弃非法字段并保留合法值', () => {
  const config = normalizeConfig({
    enabled: true,
    rules: [
      {
        id: 'rule-a',
        name: '测试规则',
        mode: 'unknown-mode',
        level: 'critical',
        conversationIds: 'fixture-room@chatroom, fixture-room-2@chatroom',
        keywords: ['紧急', '紧急', '', '故障'],
        messageTypes: ['text', 'hologram'],
        quietHours: { enabled: true, start: '25:00', end: '08:00' }
      }
    ],
    settings: { retentionDays: 45, aiDailyLimit: 999999, maxNotificationsPerMinute: 100 },
    groupNames: { 'fixture-room@chatroom': '产品测试群', bad: 123 }
  })
  const rule = config.rules[0]
  assert.equal(rule.mode, 'keyword')
  assert.equal(rule.level, 'important')
  assert.deepEqual(rule.conversationIds, ['fixture-room@chatroom', 'fixture-room-2@chatroom'])
  assert.deepEqual(rule.keywords, ['紧急', '故障'])
  assert.deepEqual(rule.messageTypes, ['text'])
  assert.equal(rule.quietHours.enabled, true)
  assert.equal(rule.quietHours.start, '22:00')
  assert.equal(config.settings.retentionDays, 30)
  assert.equal(config.settings.aiDailyLimit, 5000)
  assert.equal(config.settings.maxNotificationsPerMinute, 20)
  assert.deepEqual(config.groupNames, { 'fixture-room@chatroom': '产品测试群' })
})

test('规则 enabled 只有显式 false 才算停用', () => {
  assert.equal(normalizeRule({}, 0).enabled, true)
  assert.equal(normalizeRule({ enabled: false }, 0).enabled, false)
})

test('关键词支持按行与逗号混合输入并去重', () => {
  const rule = normalizeRule({ keywords: '紧急，故障\n紧急; 宕机' }, 0)
  assert.deepEqual(rule.keywords, ['紧急', '故障', '宕机'])
})

test('settings 默认值满足成本控制要求', () => {
  const settings = normalizeSettings({})
  assert.equal(settings.aiDailyLimit, 200)
  assert.equal(settings.aiConcurrency, 2)
  assert.equal(settings.aiVisionEnabled, false)
  assert.equal(settings.detailedNotification, false)
  assert.equal(settings.notify, true)
  assert.ok([7, 30, 90].includes(settings.retentionDays))
})

test('normalizeConfig 对空输入返回安全默认', () => {
  const config = normalizeConfig(null)
  assert.equal(config.rules.length, 0)
  assert.deepEqual(createDefaultRules().map((rule) => rule.id), [
    'rule-urgent',
    'rule-mention',
    'rule-hybrid-sample'
  ])
})

test('manifest 与默认规则都不申请发送权限', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))
  assert.equal(manifest.id, 'com.example.smart-monitor')
  assert.deepEqual(
    manifest.permissions.filter((permission) => permission.startsWith('wechat.send')),
    []
  )
  assert.deepEqual(manifest.subscriptions.conversationIds, [])
  assert.equal(manifest.subscriptions.includeSelf, true)
  assert.equal(manifest.contributions.navigation.icon, 'bell')
  assert.equal(manifest.contributions.navigation.pageId, 'inbox')
  for (const page of manifest.contributions.pages) {
    assert.ok(fs.existsSync(path.join(root, page.entry)), `${page.entry} 应存在`)
  }
  assert.ok(fs.existsSync(path.join(root, manifest.entrypoints.background)))
})
