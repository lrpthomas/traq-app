'use client'

/**
 * Sync Context Provider
 * =============================================================================
 * Manages sync state across the app, handles background sync,
 * and provides sync status to components
 */

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from 'react'
import { useAuth } from '@/hooks/useAuth'
import { useTeam } from '@/hooks/useTeam'
import {
  getSyncState,
  processQueue,
  fullSync,
  queueAssessmentSync,
  cancelAssessmentSync,
  CLOUD_RECOVERY_UNAVAILABLE,
  type SyncState,
  type SyncOperation,
} from '@/services/syncService'
import type { Assessment } from '@/types/traq'
import { getSupabaseClient } from '@/lib/supabase/client'
import type { RealtimeChannel } from '@supabase/supabase-js'

interface SyncContextType extends SyncState {
  // Manual sync triggers
  triggerSync: () => Promise<void>
  triggerFullSync: () => Promise<void>

  // Queue operations
  queueAssessment: (assessment: Assessment, operation: SyncOperation) => void
  /** Stop the upload of an assessment that was deleted on this device. */
  cancelAssessment: (assessmentId: string) => void

  // Sync progress
  syncProgress: string | null
  isSyncing: boolean
  recoveryNotice: string
}

const SyncContext = createContext<SyncContextType | undefined>(undefined)

// Sync interval in milliseconds (5 minutes)
const SYNC_INTERVAL = 5 * 60 * 1000

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuth()
  const { currentTeam } = useTeam()

  const [state, setState] = useState<SyncState>({
    status: 'idle',
    lastSyncedAt: null,
    pendingCount: 0,
    waitingCount: 0,
    error: null,
    isOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
  })

  const [syncProgress, setSyncProgress] = useState<string | null>(null)
  const [isSyncing, setIsSyncing] = useState(false)

  const realtimeChannelRef = useRef<RealtimeChannel | null>(null)
  const inFlightRef = useRef(false)
  const rerunRef = useRef(false)
  const mountedRef = useRef(true)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scopeRef = useRef({
    isAuthenticated, userId: user?.id || null,
    teamId: currentTeam?.id || null, isOnline: state.isOnline,
  })

  useEffect(() => {
    scopeRef.current = {
      isAuthenticated, userId: user?.id || null,
      teamId: currentTeam?.id || null, isOnline: state.isOnline,
    }
  }, [isAuthenticated, user?.id, currentTeam?.id, state.isOnline])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [])

  // Update state from localStorage
  const refreshState = useCallback(() => {
    const newState = getSyncState(scopeRef.current.userId)
    setState(prev => ({
      ...prev,
      ...newState,
      status: prev.status, // Keep current status
      error: prev.error, // A storage refresh must not erase a reported sync failure.
    }))
  }, [])

  // Initialize state, and recount when the account changes
  useEffect(() => {
    refreshState()
  }, [refreshState, user?.id])

  // One synchronous guard covers manual, timer, reconnect and debounce requests.
  // Read current scope at admission, never from a callback captured by an effect.
  const runSync = useCallback(async (includeRecovery: boolean) => {
    const scope = scopeRef.current
    if (!scope.isAuthenticated || !scope.userId || !scope.isOnline || inFlightRef.current || !mountedRef.current) return
    inFlightRef.current = true
    setIsSyncing(true)
    setState(prev => ({ ...prev, status: 'syncing', error: null }))
    setSyncProgress('Uploading assessments...')

    try {
      let errors: string[]
      if (includeRecovery) {
        const result = await fullSync(scope.userId, scope.teamId, (progress) => {
          if (mountedRef.current) setSyncProgress(progress)
        })
        errors = result.errors.length ? result.errors : result.pushed.failed > 0
          ? [`${result.pushed.failed} assessment uploads failed`] : []
      } else {
        const result = await processQueue(scope.userId, scope.teamId, (processed, total) => {
          if (mountedRef.current) setSyncProgress(`Uploading assessments ${processed}/${total}...`)
        })
        errors = result.errors.length ? result.errors : result.failed > 0
          ? [`${result.failed} assessment uploads failed`] : []
      }
      if (mountedRef.current && scopeRef.current.userId === scope.userId && scopeRef.current.teamId === scope.teamId) {
        setState(prev => ({
          ...prev,
          status: errors.length ? 'error' : scopeRef.current.isOnline ? 'idle' : 'offline',
          error: errors.length ? errors.join(' ') : null,
        }))
        refreshState()
      }
    } catch (error) {
      if (mountedRef.current && scopeRef.current.userId === scope.userId && scopeRef.current.teamId === scope.teamId) {
        setState(prev => ({
          ...prev, status: 'error',
          error: error instanceof Error ? error.message : 'Assessment upload failed',
        }))
      }
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) {
        if (scopeRef.current.userId !== scope.userId || scopeRef.current.teamId !== scope.teamId) {
          setState(prev => ({ ...prev, status: scopeRef.current.isOnline ? 'idle' : 'offline', error: null }))
        }
        setIsSyncing(false)
        setSyncProgress(null)
      }
    }
  }, [refreshState])

  // A request refused because an upload is running is remembered, not dropped:
  // the work it was for (an edit, a different account) may have been queued too
  // late for that upload. It runs once, afterwards, if anything is still pending.
  const requestSync = useCallback(async (includeRecovery: boolean) => {
    if (inFlightRef.current) {
      rerunRef.current = true
      return
    }
    await runSync(includeRecovery)
    while (rerunRef.current) {
      rerunRef.current = false
      if (getSyncState(scopeRef.current.userId).pendingCount === 0) break
      await runSync(false)
    }
  }, [runSync])

  const triggerSync = useCallback(() => requestSync(false), [requestSync])
  const triggerFullSync = useCallback(() => requestSync(true), [requestSync])

  useEffect(() => {
    const handleOnline = () => {
      scopeRef.current = { ...scopeRef.current, isOnline: true }
      setState(prev => ({ ...prev, isOnline: true }))
      void triggerSync()
    }
    const handleOffline = () => {
      scopeRef.current = { ...scopeRef.current, isOnline: false }
      setState(prev => ({ ...prev, isOnline: false, status: 'offline' }))
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [triggerSync])

  const scheduleSync = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null
      void triggerSync()
    }, 2000)
  }, [triggerSync])

  // Queue assessment for sync
  const queueAssessment = useCallback((assessment: Assessment, operation: SyncOperation) => {
    queueAssessmentSync(assessment, operation, scopeRef.current.userId)
    refreshState()
    scheduleSync()
  }, [scheduleSync, refreshState])

  const cancelAssessment = useCallback((assessmentId: string) => {
    cancelAssessmentSync(assessmentId, scopeRef.current.userId)
    refreshState()
    // A partly uploaded assessment leaves a cloud delete to send.
    if (getSyncState(scopeRef.current.userId).pendingCount > 0) scheduleSync()
  }, [scheduleSync, refreshState])

  // Initial/account/team changes use the current scope. Connectivity events have
  // their own handler so reconnect does not schedule a second initial upload.
  useEffect(() => {
    if (isAuthenticated) void triggerSync()
  }, [isAuthenticated, user?.id, currentTeam?.id, triggerSync])

  useEffect(() => {
    const timer = setInterval(() => {
      if (getSyncState(scopeRef.current.userId).pendingCount > 0) {
        void triggerSync()
      }
    }, SYNC_INTERVAL)
    return () => clearInterval(timer)
  }, [triggerSync])

  // Real-time subscriptions
  useEffect(() => {
    if (!isAuthenticated || !user) return

    const supabase = getSupabaseClient()

    // Subscribe to assessment changes
    realtimeChannelRef.current = supabase
      .channel('assessment-changes')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'assessments',
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          // Realtime update received - refresh state to reflect changes
          if (process.env.NODE_ENV === 'development') {
            console.log('Realtime update:', payload.eventType)
          }
          refreshState()
        }
      )
      .subscribe()

    return () => {
      if (realtimeChannelRef.current) {
        supabase.removeChannel(realtimeChannelRef.current)
      }
    }
  }, [isAuthenticated, user, refreshState])

  const value: SyncContextType = {
    ...state,
    triggerSync,
    triggerFullSync,
    queueAssessment,
    cancelAssessment,
    syncProgress,
    isSyncing,
    recoveryNotice: CLOUD_RECOVERY_UNAVAILABLE,
  }

  return (
    <SyncContext.Provider value={value}>
      {children}
    </SyncContext.Provider>
  )
}

export function useSync() {
  const context = useContext(SyncContext)
  if (context === undefined) {
    throw new Error('useSync must be used within a SyncProvider')
  }
  return context
}
