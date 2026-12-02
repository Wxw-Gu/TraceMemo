/**
 * 页面运行在沙箱 iframe 里，没有 Node 也没有 window.api，与宿主之间只有 postMessage；
 * 这里只封装白名单方法，业务请求经 `extension.request` 转给同扩展的后台处理器。
 */

(function () {
  'use strict'

  const EXTENSION_ID = 'com.example.smart-monitor'
  const PAGE_SOURCE = 'tracememo-extension-page'
  const HOST_SOURCE = 'tracememo-extension-host'
  const DEFAULT_TIMEOUT_MS = 95_000

  const pending = new Map()
  let sequence = 0

  function callHost(method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      const requestId = `page-${++sequence}`
      const timer = setTimeout(() => {
        pending.delete(requestId)
        reject(Object.assign(new Error('操作太久没有响应'), { code: 'ACTION_TIMEOUT' }))
      }, timeoutMs || DEFAULT_TIMEOUT_MS)
      pending.set(requestId, { resolve, reject, timer })
      window.parent.postMessage(
        {
          source: PAGE_SOURCE,
          extensionId: EXTENSION_ID,
          requestId,
          method,
          params: params || {}
        },
        '*'
      )
    })
  }

  function callBackground(method, params) {
    return callHost('extension.request', { method, params: params || {} })
  }

  window.addEventListener('message', (event) => {
    const data = event.data
    if (!data || data.source !== HOST_SOURCE) return
    const entry = pending.get(data.requestId)
    if (!entry) return
    pending.delete(data.requestId)
    clearTimeout(entry.timer)
    if (data.ok) {
      entry.resolve(data.result)
      return
    }
    const error = data.error || {}
    entry.reject(Object.assign(new Error(error.message || '操作失败'), { code: error.code || 'ACTION_FAILED' }))
  })

  window.createSmartMonitorBridge = function createSmartMonitorBridge() {
    const listGroups = async () => {
      const result = await callHost('contacts.listGroups', {}, 20_000)
      return Array.isArray(result && result.groups) ? result.groups : []
    }
    const getCapabilities = () => callHost('capabilities.get', {}, 20_000)
    const storageGet = (key) => callHost('storage.get', { key }, 20_000)
    const storageSet = (key, value) => callHost('storage.set', { key, value }, 20_000)
    const extensionInfo = () => callHost('extension.info', {}, 20_000)
    return { callHost, callBackground, extensionInfo, getCapabilities, listGroups, storageGet, storageSet }
  }
})()
