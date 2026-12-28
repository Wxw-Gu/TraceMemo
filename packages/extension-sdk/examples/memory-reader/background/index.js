module.exports = function activate(tm) {
  for (const method of [
    'getGroupProfile',
    'getMemberProfile',
    'getGroupMemories',
    'getMemberMemories',
    'getRelevantContext'
  ]) {
    tm.page.onRequest(method, (request) => tm.memory[method](request))
  }
}
