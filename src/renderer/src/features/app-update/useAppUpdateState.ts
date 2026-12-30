import { useEffect, useState } from 'react'
import type { AppUpdateState } from '../../../../shared/app-update'

const INITIAL_UPDATE_STATE: AppUpdateState = {
  status: 'idle',
  currentVersion: '读取中...',
  delivery: 'automatic'
}

export function useAppUpdateState(): AppUpdateState {
  const [state, setState] = useState<AppUpdateState>(INITIAL_UPDATE_STATE)

  useEffect(() => {
    let active = true
    let receivedEvent = false
    const unsubscribe = window.api.onAppUpdateState((nextState) => {
      receivedEvent = true
      if (active) setState(nextState)
    })
    void window.api.getAppUpdateState().then((nextState) => {
      if (active && !receivedEvent) setState(nextState)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  return state
}
