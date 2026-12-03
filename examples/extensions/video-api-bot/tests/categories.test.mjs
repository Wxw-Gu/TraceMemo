import test from 'node:test'
import assert from 'node:assert/strict'

import { require } from './helpers/fixture.mjs'

const categories = require('../lib/categories.js')
const {
  BUILTIN_CATEGORIES,
  cloneBuiltins,
  normalizeCategories,
  normalizeCategory,
  sanitizeTriggers,
  validateCategoryInput,
  upsertCategory,
  removeCategory,
  matchCategory,
  findTriggerConflict
} = categories

function category(overrides = {}) {
  return {
    id: 'cat-fixture',
    name: '测试分类',
    apiParam: '汉服系列',
    triggers: ['测试指令'],
    reviewed: true,
    enabled: true,
    createdAt: 1,
    ...overrides
  }
}

test('内置分类全部已审核且启用', () => {
  assert.equal(BUILTIN_CATEGORIES.length, 4)
  for (const item of BUILTIN_CATEGORIES) {
    assert.equal(item.reviewed, true)
    assert.equal(item.enabled, true)
    assert.ok(item.apiParam.endsWith('系列'))
    assert.ok(item.triggers.length >= 1)
  }
})

test('内置分类每次返回独立副本', () => {
  const left = cloneBuiltins()
  left[0].triggers.push('污染')
  assert.equal(cloneBuiltins()[0].triggers.includes('污染'), false)
})

test('触发词去空白、去重并保留顺序', () => {
  assert.deepEqual(sanitizeTriggers([' 汉服 ', '汉服', '', '穿搭']), ['汉服', '穿搭'])
})

test('触发词超过长度上限被丢弃', () => {
  const long = 'x'.repeat(21)
  assert.deepEqual(sanitizeTriggers([long, '有效']), ['有效'])
})

test('触发词最多十个', () => {
  const input = Array.from({ length: 12 }, (_, index) => `指令${index}`)
  assert.equal(sanitizeTriggers(input).length, 10)
})

test('校验拒绝空名称与空触发词', () => {
  const result = validateCategoryInput({ name: ' ', apiParam: '汉服系列', triggers: [] })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('名称')))
  assert.ok(result.errors.some((error) => error.includes('触发词')))
})

test('接口参数拒绝 URL 结构字符', () => {
  for (const apiParam of ['汉服?x=1', 'a/b', 'a&b', 'a b', 'https:x']) {
    const result = validateCategoryInput({ name: '测试', apiParam, triggers: ['测试'] })
    assert.equal(result.ok, false, apiParam)
  }
})

test('接口参数接受中文、字母、数字与连字符', () => {
  for (const apiParam of ['汉服系列', 'cos-2', 'outfit_1']) {
    assert.equal(validateCategoryInput({ name: '测试', apiParam, triggers: ['测试'] }).ok, true)
  }
})

test('normalizeCategory 丢弃非法条目', () => {
  assert.equal(normalizeCategory({ id: '', name: 'x', apiParam: 'y', triggers: ['t'] }), null)
  assert.equal(normalizeCategory({ id: 'a', name: '', apiParam: 'y', triggers: ['t'] }), null)
  assert.equal(normalizeCategory({ id: 'a', name: 'x', apiParam: '', triggers: ['t'] }), null)
  assert.equal(normalizeCategory({ id: 'a', name: 'x', apiParam: 'y', triggers: [] }), null)
})

test('normalizeCategory 收敛非法布尔值', () => {
  const result = normalizeCategory({
    id: 'a',
    name: 'x',
    apiParam: 'y',
    triggers: ['t'],
    reviewed: 'yes',
    enabled: 'yes'
  })
  assert.equal(result.reviewed, false)
  assert.equal(result.enabled, true)
})

test('空列表回落到内置分类', () => {
  const result = normalizeCategories([])
  assert.equal(result.length, BUILTIN_CATEGORIES.length)
})

test('关闭内置回落时可得到空列表', () => {
  assert.deepEqual(normalizeCategories([], { withBuiltins: false }), [])
})

test('重复 id 只保留第一条', () => {
  const result = normalizeCategories(
    [category({ id: 'same', triggers: ['甲'] }), category({ id: 'same', triggers: ['乙'] })],
    { withBuiltins: false }
  )
  assert.equal(result.length, 1)
  assert.deepEqual(result[0].triggers, ['甲'])
})

test('不同分类共用触发词时后者被丢弃', () => {
  const result = normalizeCategories(
    [category({ id: 'a', triggers: ['同一句'] }), category({ id: 'b', triggers: ['同一句', '独立句'] })],
    { withBuiltins: false }
  )
  assert.deepEqual(result.find((item) => item.id === 'b').triggers, ['独立句'])
})

test('新增分类默认待审核并按时间生成 id', () => {
  const result = upsertCategory([], {
    name: '新分类',
    apiParam: '新系列',
    triggers: ['新指令']
  }, { now: 1_700_000_000_000 })
  assert.equal(result.ok, true)
  assert.equal(result.category.reviewed, false)
  assert.match(result.category.id, /^cat-/)
})

test('更新分类保留创建时间；未显式给 reviewed 时沿用原审核位', () => {
  const existing = category({ id: 'keep', reviewed: true, createdAt: 123 })
  const result = upsertCategory([existing], {
    id: 'keep',
    name: '改名',
    apiParam: '汉服系列',
    triggers: ['新触发词']
  }, { now: 999 })
  assert.equal(result.ok, true)
  assert.equal(result.category.reviewed, true)
  assert.equal(result.category.createdAt, 123)
  assert.equal(result.category.name, '改名')
})

test('显式传入 reviewed 时允许改审核位', () => {
  const result = upsertCategory([category({ id: 'keep', reviewed: false })], {
    id: 'keep',
    name: '测试分类',
    apiParam: '汉服系列',
    triggers: ['测试指令'],
    reviewed: true
  })
  assert.equal(result.category.reviewed, true)
})

test('触发词冲突时拒绝保存', () => {
  const existing = category({ id: 'a', triggers: ['汉服'] })
  const result = upsertCategory([existing], {
    name: '新分类',
    apiParam: '其他系列',
    triggers: ['汉服']
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors[0].includes('汉服'))
})

test('停用分类不参与触发词冲突', () => {
  const existing = category({ id: 'a', triggers: ['汉服'], enabled: false })
  const result = upsertCategory([existing], {
    name: '新分类',
    apiParam: '其他系列',
    triggers: ['汉服']
  })
  assert.equal(result.ok, true)
})

test('删除分类只删指定 id', () => {
  const list = [category({ id: 'a' }), category({ id: 'b' })]
  assert.equal(removeCategory(list, 'missing'), null)
  assert.deepEqual(removeCategory(list, 'a').map((item) => item.id), ['b'])
})

test('整句完全相等才命中，包含不算命中', () => {
  const list = [category({ triggers: ['汉服'] })]
  assert.equal(matchCategory('汉服', list).id, 'cat-fixture')
  assert.equal(matchCategory(' 汉服 ', list).id, 'cat-fixture')
  assert.equal(matchCategory('我想看汉服', list), null)
  assert.equal(matchCategory('汉服 视频', list), null)
  assert.equal(matchCategory('', list), null)
})

test('停用分类不参与匹配', () => {
  assert.equal(matchCategory('汉服', [category({ enabled: false, triggers: ['汉服'] })]), null)
})

test('findTriggerConflict 跳过自身', () => {
  const list = [category({ id: 'a', triggers: ['汉服'] })]
  assert.equal(findTriggerConflict(list, { id: 'a', enabled: true, triggers: ['汉服'] }), null)
})
