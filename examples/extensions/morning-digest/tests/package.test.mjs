import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const require = createRequire(import.meta.url)

function listScripts(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? listScripts(full) : full.endsWith('.js') ? [full] : []
  })
}

test('全部扩展脚本可被 V8 严格解析', () => {
  const files = listScripts(path.join(root, 'lib')).concat(listScripts(path.join(root, 'background')), listScripts(path.join(root, 'ui')))
  assert.ok(files.length >= 10)
  for (const file of files) new vm.Script(readFileSync(file, 'utf8'), { filename: path.relative(root, file) })
})

test('manifest 动作 id 与后台注册一致且符合宿主命名规则', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'))
  const declared = manifest.contributions.automationActions.map((item) => item.id).sort()
  for (const id of declared) assert.match(id, /^[a-z0-9][a-z0-9._-]{1,63}$/)
  const background = readFileSync(path.join(root, 'background', 'index.js'), 'utf8')
  for (const id of declared) assert.ok(background.includes(`id: '${id}'`), `后台未注册动作 ${id}`)
  assert.equal(manifest.entrypoints.page, manifest.contributions.pages[0].entry)
})

test('manifest 页面入口文件均存在', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'))
  for (const page of manifest.contributions.pages) {
    assert.ok(statSync(path.join(root, page.entry)).isFile(), `缺少页面入口 ${page.entry}`)
  }
})
