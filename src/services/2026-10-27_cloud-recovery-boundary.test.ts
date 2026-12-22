import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { fullSync, pullFromCloud } from './syncService'

const getSupabaseClient = vi.hoisted(() => vi.fn(() => {
  throw new Error('Cloud recovery must not access a server while unavailable')
}))
vi.mock('@/lib/supabase/client', () => ({ getSupabaseClient }))
vi.mock('./mirrorService', () => ({ mirrorAssessment: vi.fn() }))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

describe('offline release cloud recovery boundary', () => {
  it('reports unavailable instead of counting unapplied records and preserves local data', async () => {
    const queue = '[{"id":"legacy","entityType":"media","createdAt":"2026-01-01"}]'
    localStorage.setItem('traq-sync-queue', queue)
    const read = vi.spyOn(db.assessments, 'get')
    const write = vi.spyOn(db.assessments, 'put')
    const result = await pullFromCloud('synthetic-user', null)

    expect(result.added).toBe(0)
    expect(result.updated).toBe(0)
    expect(result.errors.join(' ')).toMatch(/cloud recovery is not available/i)
    expect(result.errors.join(' ')).toMatch(/backup/i)
    expect(getSupabaseClient).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(localStorage.getItem('traq-sync-queue')).toBe(queue)
    expect(localStorage.getItem('traq-last-sync')).toBeNull()
    vi.restoreAllMocks()
  })

  it('reports unavailable recovery separately from successful assessment uploads', async () => {
    const progress = vi.fn()
    const result = await fullSync('synthetic-user', null, progress)

    expect(result.pushed).toEqual({ success: 0, failed: 0 })
    expect(result.pulled).toEqual({ added: 0, updated: 0 })
    expect(result.errors).toEqual([])
    expect(result.recovery.available).toBe(false)
    expect(result.recovery.notice).toMatch(/cloud recovery is not available/i)
    expect(progress).not.toHaveBeenCalledWith('Sync complete')
    expect(getSupabaseClient).not.toHaveBeenCalled()
  })
})
