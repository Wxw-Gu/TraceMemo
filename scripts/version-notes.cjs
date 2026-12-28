const { readFileSync } = require('node:fs')
const path = require('node:path')

function selectVersionNotes(markdown, version) {
  const target = version.replace(/^v/, '')
  const lines = []
  let active = false
  for (const line of markdown.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      if (active) break
      active = heading[1].replace(/^v/, '') === target
    } else if (active) {
      lines.push(line)
    }
  }
  return lines.join('\n').trim()
}

function applyVersionNotes(
  packager,
  markdown = readFileSync(path.join(__dirname, '..', 'version.md'), 'utf8')
) {
  const version = packager.appInfo.version
  const notes = selectVersionNotes(markdown, version)
  if (!notes) return
  const platform = packager.platformSpecificBuildOptions
  platform.releaseInfo = {
    ...(platform.releaseInfo || packager.config.releaseInfo),
    releaseNotes: '## v' + version + '\n' + notes
  }
}

module.exports = { selectVersionNotes, applyVersionNotes }
