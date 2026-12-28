const output = document.querySelector('pre')
let pending
document.querySelector('form').onsubmit = (event) => {
  event.preventDefault()
  const { method, ...params } = Object.fromEntries(new FormData(event.target))
  pending = crypto.randomUUID()
  output.textContent = '读取中…'
  window.parent.postMessage({
    source: 'tracememo-extension-page',
    extensionId: 'com.example.memory-reader',
    method: 'extension.request',
    requestId: pending,
    params: { method, params }
  }, '*')
}
window.addEventListener('message', ({source, data}) => {
  if (source !== window.parent || data?.source !== 'tracememo-extension-host' || !pending || data.requestId !== pending) return
  pending = undefined
  output.textContent = data.ok ? JSON.stringify(data.result, null, 2) : data.error?.message || '读取失败'
})
