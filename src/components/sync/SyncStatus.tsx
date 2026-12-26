'use client'

/**
 * Sync Status Component
 * =============================================================================
 * Displays current sync status and pending count
 * Can be placed in header or as a floating indicator
 */

import { useMemo, useState, useEffect } from 'react'
import { useSync } from '@/hooks/useSync'
import { useAuth } from '@/hooks/useAuth'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  Cloud,
  CloudOff,
  RefreshCw,
  Check,
  AlertCircle,
  Loader2,
  UserX,
} from 'lucide-react'
import { cn } from '@/lib/utils'

interface SyncStatusProps {
  variant?: 'compact' | 'full'
  className?: string
}

export function SyncStatus({ variant = 'compact', className }: SyncStatusProps) {
  const { isAuthenticated } = useAuth()
  const {
    status,
    pendingCount,
    waitingCount,
    lastSyncedAt,
    isOnline,
    isSyncing,
    error,
    triggerSync,
    recoveryNotice,
  } = useSync()

  // Use state for current time to avoid impure Date.now() during render
  const [currentTime, setCurrentTime] = useState(() => Date.now())

  // Update time every minute for relative time display
  useEffect(() => {
    const interval = setInterval(() => setCurrentTime(Date.now()), 60000)
    return () => clearInterval(interval)
  }, [])

  const lastSyncText = useMemo(() => {
    if (!lastSyncedAt) return 'No completed upload recorded'
    const diff = currentTime - lastSyncedAt.getTime()
    const minutes = Math.floor(diff / 60000)
    if (minutes < 1) return 'Just now'
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h ago`
    return lastSyncedAt.toLocaleDateString()
  }, [lastSyncedAt, currentTime])

  if (!isAuthenticated) return null

  const getStatusIcon = () => {
    if (!isOnline) {
      return <CloudOff className="h-4 w-4 text-gray-400" />
    }
    if (isSyncing) {
      return <Loader2 className="h-4 w-4 text-blue-500 animate-spin" />
    }
    if (status === 'error') {
      return <AlertCircle className="h-4 w-4 text-red-500" />
    }
    if (pendingCount > 0) {
      return <RefreshCw className="h-4 w-4 text-amber-500" />
    }
    if (waitingCount > 0) {
      return <UserX className="h-4 w-4 text-amber-500" />
    }
    return lastSyncedAt
      ? <Check className="h-4 w-4 text-green-500" />
      : <Cloud className="h-4 w-4 text-gray-400" />
  }

  const getStatusText = () => {
    if (!isOnline) return 'Offline'
    if (isSyncing) return 'Uploading assessments...'
    if (status === 'error') return 'Assessment upload failed'
    if (pendingCount > 0) return 'Waiting to upload'
    if (waitingCount > 0) return 'Waiting for another account'
    return 'Assessment uploads idle'
  }
  const pendingText = `${pendingCount} uploads pending`
  const waitingText = waitingCount > 0
    ? `${waitingCount} ${waitingCount === 1 ? 'change' : 'changes'} saved on this device can't be uploaded by this account. Sign in with the account that owns the assessment to upload.`
    : null

  if (variant === 'compact') {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => isOnline && !isSyncing && triggerSync()}
              disabled={!isOnline || isSyncing}
              aria-label={[getStatusText(), pendingText, waitingText].filter(Boolean).join('; ')}
              className={cn('gap-1.5 px-2', className)}
            >
              {getStatusIcon()}
              {pendingCount > 0 && (
                <span className="text-xs font-medium text-amber-600">
                  {pendingCount}
                </span>
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <div className="text-sm">
              <p className="font-medium">{getStatusText()}</p>
              <p className="text-gray-500">{lastSyncText}</p>
              <p>{pendingText}</p>
              {waitingText && <p>{waitingText}</p>}
              <p>{recoveryNotice} Photo uploads are also unavailable.</p>
              {error && <p className="text-red-500 text-xs mt-1">{error}</p>}
            </div>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )
  }

  // Full variant
  return (
    <div className={cn('flex items-center gap-3 p-3 bg-gray-50 dark:bg-gray-800 rounded-lg', className)}>
      <div className="flex items-center gap-2">
        {getStatusIcon()}
        <div>
          <p className="text-sm font-medium">{getStatusText()}</p>
          <p className="text-xs text-gray-500">{lastSyncText}</p>
          <p className="text-xs text-gray-500">{pendingText}</p>
          {waitingText && <p className="text-xs text-amber-700 dark:text-amber-400">{waitingText}</p>}
          <p className="text-xs text-gray-500">{recoveryNotice} Photo uploads are also unavailable.</p>
        </div>
      </div>

      {isOnline && !isSyncing && pendingCount > 0 && (
        <Button
          size="sm"
          variant="outline"
          onClick={triggerSync}
          className="ml-auto"
        >
          <RefreshCw className="h-4 w-4 mr-1" />
          Upload Now
        </Button>
      )}

      {error && (
        <p className="text-xs text-red-500 mt-1">{error}</p>
      )}
    </div>
  )
}

/**
 * Floating sync indicator for mobile
 */
export function SyncFloatingIndicator() {
  const { isAuthenticated } = useAuth()
  const { pendingCount, waitingCount, isSyncing, isOnline, status } = useSync()

  if (!isAuthenticated) return null

  // Only show when there's something to indicate
  if (isOnline && !isSyncing && pendingCount === 0 && waitingCount === 0 && status !== 'error') {
    return null
  }

  return (
    <div className="fixed bottom-20 right-4 z-50">
      <div className={cn(
        'flex items-center gap-2 px-3 py-2 rounded-full shadow-lg',
        !isOnline && 'bg-gray-100 text-gray-600',
        isSyncing && 'bg-blue-100 text-blue-700',
        status === 'error' && 'bg-red-100 text-red-700',
        (pendingCount > 0 || waitingCount > 0) && status !== 'error' && !isSyncing && 'bg-amber-100 text-amber-700'
      )}>
        {!isOnline && <CloudOff className="h-4 w-4" />}
        {isSyncing && <Loader2 className="h-4 w-4 animate-spin" />}
        {status === 'error' && <AlertCircle className="h-4 w-4" />}
        {(pendingCount > 0 || waitingCount > 0) && status !== 'error' && !isSyncing && (
          <Cloud className="h-4 w-4" />
        )}
        <span className="text-sm font-medium">
          {[
            !isOnline ? 'Offline' : null,
            isSyncing ? 'Uploading...' : null,
            status === 'error' ? 'Upload failed' : null,
            pendingCount > 0 ? `${pendingCount} uploads pending` : null,
            waitingCount > 0 ? `${waitingCount} waiting for another account` : null,
          ].filter(Boolean).join(' · ')}
        </span>
      </div>
    </div>
  )
}
