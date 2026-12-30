/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import asar from '@electron/asar'
import electron from 'electron'
import ts from 'typescript'

test(
  'Electron extracts and removes app.asar as a regular file',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    fs.mkdirSync('dist', { recursive: true })
    const root = fs.mkdtempSync(path.join(fs.realpathSync('dist'), 'mac-extract-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const resources = path.join(root, 'TraceMemo.app/Contents/Resources')
    const work = path.join(root, 'work')
    fs.mkdirSync(resources, { recursive: true })
    fs.mkdirSync(work, { mode: 0o700 })
    const fixture = path.join(root, 'source')
    fs.mkdirSync(fixture)
    fs.writeFileSync(path.join(fixture, 'index.js'), 'fixture')
    await asar.createPackage(fixture, path.join(resources, 'app.asar'))
    execFileSync('/usr/bin/zip', ['-qr', 'fixture.zip', 'TraceMemo.app'], { cwd: root })
    const source = fs.readFileSync('src/main/services/mac-update/archive.ts', 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    })
    const entry = path.join(root, 'extract.cjs')
    fs.writeFileSync(
      entry,
      outputText +
        `
const { app } = require('electron')
app.setPath('userData', __dirname)
app.whenReady().then(async () => {
  const work = __dirname + '/work'
  const raw = require('original-fs').promises
  const identity = await raw.lstat(work)
  const bundlePath = await extractApp(__dirname + '/fixture.zip', work)
  const file = bundlePath + '/Contents/Resources/app.asar'
  const expected = await raw.readFile(__dirname + '/TraceMemo.app/Contents/Resources/app.asar')
  require('node:assert/strict').deepEqual(await raw.readFile(file), expected)
  await removeStaging(work, identity)
})
  .then(() => app.exit(0), error => { console.error(error); app.exit(1) })
`
    )
    execFileSync(electron, ['--use-mock-keychain', entry], {
      cwd: root,
      timeout: 30000,
      env: { HOME: root, CFFIXED_USER_HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin' }
    })
    assert.equal(fs.existsSync(work), false)
  }
)

const fixture = String.raw`
import AppKit

var args = CommandLine.arguments
if args.count == 11 {
    args[1] = String(getpid())
    let task = Process()
    task.executableURL = URL(fileURLWithPath: args[2] + "/Contents/Resources/tm-update")
    task.arguments = Array(args.dropFirst())
    try task.run()
    fputs("HELPER \(task.processIdentifier)\n", stderr)
    task.waitUntilExit()
    exit(task.terminationStatus)
}

let env = ProcessInfo.processInfo.environment
let root = env["WXE_USER_DATA"]!
let version = Bundle.main.infoDictionary!["CFBundleShortVersionString"] as! String
let file = FileManager.default
if version == "1.0.1" && file.fileExists(atPath: root + "/early-exit") { exit(1) }
if args.contains("--fixture-child") {
    sleep(4)
    file.createFile(atPath: root + "/child-ended", contents: Data())
    exit(0)
}
let fault = file.fileExists(atPath: root + "/bad-receipt")
let refuse = file.fileExists(atPath: root + "/refuse-quit")
final class RefuseQuit: NSObject, NSApplicationDelegate {
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        file.createFile(atPath: root + "/refused", contents: Data())
        return .terminateCancel
    }
}
let delegate = RefuseQuit()
let app = NSApplication.shared
if refuse { app.delegate = delegate }
app.setActivationPolicy(.prohibited)
DispatchQueue.main.async {
    file.createFile(atPath: root + "/" + version, contents: Data())
    if let challenge = env["TRACEMEMO_UPDATE_CHALLENGE"], let work = env["TRACEMEMO_UPDATE_WORK"] {
        if file.fileExists(atPath: root + "/linger") {
            let task = Process()
            task.executableURL = Bundle.main.executableURL!
            task.arguments = ["--fixture-child"]
            try! task.run()
        }
        let content = "\(challenge)\n\(fault ? -1 : getpid())\n\(version)\n"
        file.createFile(atPath: work + "/healthy", contents: Data(content.utf8), attributes: [.posixPermissions: 0o600])
    }
    if refuse {
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
            if file.fileExists(atPath: root + "/release") { exit(0) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { exit(0) }
    } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + (fault || version == "1.0.0" ? 1 : 8)) { app.terminate(nil) }
    }
}
app.run()
`

async function waitFor(check, diagnostics) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await delay(100)
  }
  assert.fail(diagnostics())
}

function sign(target) {
  execFileSync('/usr/bin/codesign', ['-s', '-', '-f', target], { stdio: 'pipe' })
  const result = spawnSync('/usr/bin/codesign', ['-dvvv', target], { encoding: 'utf8' })
  return result.stderr.match(/^CDHash=([a-f0-9]+)$/m)[1]
}

function buildApp(root, binaryDir, version, id = 'com.tracememo.app', blocked = false) {
  const bundle = path.join(root, 'TraceMemo.app')
  const contents = path.join(bundle, 'Contents')
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true })
  fs.mkdirSync(path.join(contents, 'Resources'))
  fs.copyFileSync(path.join(binaryDir, 'TraceMemo'), path.join(contents, 'MacOS/TraceMemo'))
  fs.copyFileSync(path.join(binaryDir, 'tm-update'), path.join(contents, 'Resources/tm-update'))
  fs.writeFileSync(
    path.join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundleExecutable</key><string>TraceMemo</string>
<key>LSUIElement</key><true/>
${blocked ? '<key>LSMinimumSystemVersion</key><string>99.0</string>' : ''}
</dict></plist>`
  )
  sign(path.join(contents, 'Resources/tm-update'))
  return sign(bundle)
}

test('macOS update helper handoff', { skip: process.platform !== 'darwin' }, async (t) => {
  fs.mkdirSync('dist', { recursive: true })
  const root = fs.mkdtempSync(path.join(fs.realpathSync('dist'), 'mac-helper-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, 'fixture.swift')
  fs.writeFileSync(source, fixture)
  for (const [file, exe] of [
    [source, 'TraceMemo'],
    ['native/mac-update/main.swift', 'tm-update']
  ]) {
    execFileSync('/usr/bin/swiftc', ['-O', file, '-o', path.join(root, exe)])
  }

  function prepare(t, id, blocked) {
    const home = fs.mkdtempSync(path.join(root, 'fixture-'))
    const work = fs.mkdtempSync(path.join(home, '.tracememo-update-'))
    const cache = path.join(home, 'mac-update-cache')
    fs.mkdirSync(cache, { mode: 0o700 })
    const target = path.join(home, 'TraceMemo.app')
    const oldHash = buildApp(home, root, '1.0.0')
    const newHash = buildApp(work, root, '1.0.1', id, blocked)
    const archive = Buffer.from('fixture')
    const sha = createHash('sha256').update(archive).digest('hex')
    const zip = path.join(cache, sha + '.zip')
    fs.writeFileSync(zip, archive, { mode: 0o600 })
    const events = path.join(cache, 'installation.log')
    const args = [
      '0',
      target,
      work,
      '1.0.0',
      '1.0.1',
      newHash,
      zip,
      sha,
      String(archive.length),
      oldHash
    ]
    const log = () => (fs.existsSync(events) ? fs.readFileSync(events, 'utf8') : '')
    const start = () => {
      const child = spawn(path.join(target, 'Contents/MacOS/TraceMemo'), args, {
        env: { HOME: home, CFFIXED_USER_HOME: home, WXE_USER_DATA: home, TMPDIR: home }
      })
      t.after(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (data) => {
        out += data
      })
      child.stderr.on('data', (data) => {
        err += data
      })
      const debug = () => out + err + log()
      return {
        child,
        debug,
        helper: () => Number(err.match(/HELPER (\d+)/)?.[1]),
        ready: () => waitFor(() => out === 'READY\n', debug),
        go: () => {
          child.stdin.end('GO\n')
          child.kill()
        }
      }
    }
    const restarted = () => fs.existsSync(path.join(home, '1.0.0'))
    return { home, work, zip, start, log, restarted }
  }

  await t.test('refuses a signed bundle for a different application', async (t) => {
    const { start } = prepare(t, 'com.example.fixture')
    const { debug } = start()
    await waitFor(() => debug().includes('ERROR identity'), debug)
  })

  await t.test('excludes a second updater and cancels without GO', async (t) => {
    const { start, log } = prepare(t)
    const a = start()
    await a.ready()
    const b = start()
    await waitFor(() => b.debug().includes('ERROR busy'), b.debug)
    a.child.stdin.end()
    await waitFor(() => a.debug().includes('ERROR handshake'), a.debug)
    assert.doesNotMatch(log(), /exchanged/)
  })

  await t.test(
    'rechecks before swapping and restarts original on archive corruption',
    async (t) => {
      const { start, zip, restarted, log } = prepare(t)
      const a = start()
      await a.ready()
      fs.writeFileSync(zip, 'corrupt')
      a.go()
      await waitFor(restarted, a.debug)
      assert.match(log(), /archive/)
      assert.doesNotMatch(log(), /exchanged/)
    }
  )

  await t.test(
    'rejects a symlink introduced between checks and leaves its target intact',
    async (t) => {
      const { start, home, work, restarted, log } = prepare(t)
      const a = start()
      await a.ready()
      const sentinel = path.join(home, 'sentinel')
      fs.writeFileSync(sentinel, 'keep')
      fs.symlinkSync(sentinel, path.join(work, 'TraceMemo.app/Contents/Resources/fixture-link'))
      a.go()
      await waitFor(restarted, a.debug)
      assert.match(log(), /path/)
      assert.doesNotMatch(log(), /exchanged/)
      assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep')
    }
  )

  await t.test('keeps the original when its process has not exited', async (t) => {
    const { start, log } = prepare(t)
    const a = start()
    await a.ready()
    a.child.stdin.end('GO\n')
    await waitFor(() => a.debug().includes('ERROR stillRunning'), a.debug)
    assert.doesNotMatch(log(), /exchanged/)
  })

  await t.test('accepts the matching receipt and cleans the previous version', async (t) => {
    const { start, home, work, zip, log } = prepare(t)
    const a = start()
    await a.ready()
    a.go()
    await waitFor(() => log().includes('installed') && !fs.existsSync(zip), a.debug)
    assert.equal(fs.existsSync(work), false)
    assert.equal(fs.existsSync(path.join(home, '1.0.1')), true)
  })

  await t.test('rejects a receipt for the wrong pid and restores the original', async (t) => {
    const { start, home, restarted, log } = prepare(t)
    fs.writeFileSync(path.join(home, 'bad-receipt'), '')
    const a = start()
    await a.ready()
    a.go()
    await waitFor(restarted, a.debug)
    assert.match(log(), /unhealthy[\s\S]*rolledBack/)
  })

  function interrupt(a) {
    const command = execFileSync('/bin/ps', ['-ww', '-p', String(a.helper()), '-o', 'command='], {
      encoding: 'utf8'
    })
    assert.ok(command.includes(root) && command.includes('/Contents/Resources/tm-update'))
    process.kill(a.helper(), 'SIGKILL')
  }

  await t.test('restores after LaunchServices denies a newer system requirement', async (t) => {
    const { start, log, restarted } = prepare(t, undefined, true)
    const a = start()
    await a.ready()
    a.go()
    await waitFor(restarted, a.debug)
    assert.match(log(), /launch[\s\S]*rolledBack/)
  })

  await t.test('restores if the new process exits before initialization', async (t) => {
    const { start, log, restarted, home } = prepare(t)
    fs.writeFileSync(path.join(home, 'early-exit'), '')
    const a = start()
    await a.ready()
    a.go()
    await waitFor(restarted, a.debug)
    assert.match(log(), /rolledBack/)
  })

  await t.test('waits for the last app child before swapping back', async (t) => {
    const { start, log, home, restarted } = prepare(t)
    fs.writeFileSync(path.join(home, 'bad-receipt'), '')
    fs.writeFileSync(path.join(home, 'linger'), '')
    const a = start()
    await a.ready()
    a.go()
    await waitFor(() => log().includes('uncommitted'), a.debug)
    await delay(800)
    assert.doesNotMatch(log(), /rolledBack/)
    await waitFor(restarted, a.debug)
    assert.ok(fs.existsSync(path.join(home, 'child-ended')))
    assert.match(log(), /rolledBack/)
  })

  await t.test('preserves the backup while the new app refuses to quit', async (t) => {
    const { start, log, home, work, restarted } = prepare(t)
    fs.writeFileSync(path.join(home, 'refuse-quit'), '')
    const a = start()
    await a.ready()
    a.go()
    await waitFor(
      () => log().includes('waitingForHealth') && fs.existsSync(path.join(work, 'healthy')),
      a.debug
    )
    interrupt(a)
    await waitFor(() => log().includes('stillRunning_backupRetained'), a.debug)
    assert.ok(fs.existsSync(path.join(home, 'refused')))
    assert.equal(restarted(), false)
    assert.doesNotMatch(log(), /rolledBack/)
    const backup = path.join(work, 'TraceMemo.app')
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', backup])
    assert.match(
      fs.readFileSync(path.join(backup, 'Contents/Info.plist'), 'utf8'),
      /<string>1\.0\.0<\/string>/
    )
    fs.writeFileSync(path.join(home, 'release'), '')
  })

  await t.test('recovers if the helper dies during startup', async (t) => {
    const { start, restarted, log } = prepare(t)
    const a = start()
    await a.ready()
    a.go()
    await waitFor(() => log().includes('waitingForHealth'), a.debug)
    interrupt(a)
    await waitFor(restarted, a.debug)
    assert.match(log(), /uncommitted[\s\S]*rolledBack/)
  })
})
