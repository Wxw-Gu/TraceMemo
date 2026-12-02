import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const PERMISSIONS = new Set([
  'messages.subscribe',
  'messages.query',
  'media.read',
  'media.ocr',
  'media.transcribe',
  'contacts.list',
  'wechat.send.text',
  'wechat.send.image',
  'wechat.send.video',
  'wechat.send.voice',
  'ai.chat',
  'ai.vision',
  'render.html',
  'notifications.create',
  'storage',
  'automation.action',
  'secrets'
])

const PAGE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/
const ACTION_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/
const EXTENSION_ID_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)+$/

function listScripts(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? listScripts(full) : full.endsWith('.js') ? [full] : []
  })
}

function manifest() {
  return JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'))
}

test('全部扩展脚本可被 V8 严格解析', () => {
  const files = [
    ...listScripts(path.join(root, 'lib')),
    ...listScripts(path.join(root, 'background')),
    ...listScripts(path.join(root, 'ui'))
  ]
  assert.ok(files.length >= 10)
  for (const file of files) {
    // node --check 会漏报嵌套括号错位，这里用 vm.Script 走完整解析。
    new vm.Script(readFileSync(file, 'utf8'), { filename: path.relative(root, file) })
  }
})

test('manifest 标识、版本与权限均合法', () => {
  const data = manifest()
  assert.equal(data.manifestVersion, 1)
  assert.equal(data.id, 'com.example.video-api-bot')
  assert.match(data.id, EXTENSION_ID_PATTERN)
  assert.equal(data.name, '趣味视频机器人')
  assert.match(data.version, /^\d+\.\d+\.\d+$/)
  assert.equal(data.apiVersion, '1')
  for (const permission of data.permissions) assert.ok(PERMISSIONS.has(permission), permission)
  assert.equal(new Set(data.permissions).size, data.permissions.length)
})

test('manifest 页面与动作 id 全小写且入口存在', () => {
  const data = manifest()
  const pages = data.contributions.pages
  assert.ok(pages.length >= 1)
  for (const page of pages) {
    assert.match(page.id, PAGE_ID_PATTERN)
    assert.ok(page.title)
    const entry = page.entry || data.entrypoints.page
    assert.ok(existsSync(path.join(root, entry)), `缺少页面入口 ${entry}`)
  }
  for (const action of data.contributions.automationActions || []) {
    assert.match(action.id, ACTION_ID_PATTERN)
  }
  assert.equal(data.entrypoints.page, pages[0].entry || data.entrypoints.page)
  assert.ok(existsSync(path.join(root, data.entrypoints.background)))
})

test('导航贡献指向存在的页面', () => {
  const data = manifest()
  const navigation = data.contributions.navigation
  if (!navigation) return
  assert.ok(navigation.label.length <= 24)
  if (navigation.pageId) {
    assert.ok(data.contributions.pages.some((page) => page.id === navigation.pageId))
  }
})

test('页面请求方法都有后台处理器', () => {
  const background = readFileSync(path.join(root, 'background', 'index.js'), 'utf8')
  const ui = readFileSync(path.join(root, 'ui', 'app.js'), 'utf8')
  const registered = new Set([...background.matchAll(/on(?:Request|Page)\('([^']+)'/g)].map((match) => match[1]))
  const used = new Set([...ui.matchAll(/request\('([^']+)'/g)].map((match) => match[1]))
  assert.ok(used.size >= 10)
  for (const method of used) {
    assert.ok(registered.has(method), `页面调用了未注册的方法 ${method}`)
    assert.match(method, /^[a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+){0,3}$/)
  }
  for (const method of registered) {
    assert.ok(used.has(method), `后台注册了页面未使用的方法 ${method}`)
  }
})

test('页面 HTML 引用的资源都存在', () => {
  const html = readFileSync(path.join(root, 'ui', 'index.html'), 'utf8')
  const references = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((match) => match[1])
  assert.ok(references.length >= 2)
  for (const reference of references) {
    assert.ok(existsSync(path.join(root, 'ui', reference)), reference)
  }
})
