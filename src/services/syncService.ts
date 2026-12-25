/**
 * Sync Service
 * =============================================================================
 * Manages synchronization between IndexedDB (Dexie) and Supabase
 * Handles offline queue, conflict detection, and real-time updates
 */

import { getSupabaseClient } from '@/lib/supabase/client'
import { mirrorAssessment } from './mirrorService'
import type { Assessment, MediaAttachment } from '@/types/traq'
import type {
  Assessment as DbAssessment,
  AssessmentTarget,
  AssessmentRiskRow,
  AssessmentMitigation,
} from '@/types/supabase'

// =============================================================================
// TYPES
// =============================================================================

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'offline'
export type SyncOperation = 'create' | 'update' | 'delete'

export interface SyncQueueItem {
  id: string
  operation: SyncOperation
  entityType: 'assessment' | 'media'
  entityId: string
  entityData?: Assessment | MediaAttachment
  createdAt: Date
  retryCount: number
  /** Set just before the first upload attempt: the cloud may hold some of it. */
  attempted?: boolean
  error?: string
}

export interface SyncState {
  status: SyncStatus
  lastSyncedAt: Date | null
  pendingCount: number
  error: string | null
  isOnline: boolean
}

export interface ConflictInfo {
  localVersion: Assessment
  remoteVersion: Partial<DbAssessment>
  lastLocalUpdate: Date
  lastRemoteUpdate: Date
}

// =============================================================================
// LOCAL SYNC QUEUE (stored in localStorage for simplicity)
// =============================================================================

const SYNC_QUEUE_KEY = 'traq-sync-queue'
const LAST_SYNC_KEY = 'traq-last-sync'
const RECORD_OWNERS_KEY = 'traq-record-owners'

/**
 * Release boundary (offline-first v1): cloud photo/file sync is gated by
 * NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED (defaults to false until Midway Gate
 * migration approval). When false, media stays in IndexedDB and moves via
 * Backup & Restore, queueMediaSync enqueues nothing, and processQueue skips
 * (but keeps) any media entries persisted by earlier builds.
 */
export const CLOUD_MEDIA_SYNC_ENABLED =
  process.env.NEXT_PUBLIC_CLOUD_MEDIA_SYNC_ENABLED === 'true'
export const CLOUD_RECOVERY_UNAVAILABLE =
  'Cloud recovery is not available in this version. Use Backup & Restore to transfer saved assessments and attachments.'

/** Queue items processQueue may run and pendingCount reports in this release. */
function isRunnableQueueItem(item: Pick<SyncQueueItem, 'entityType'>): boolean {
  return CLOUD_MEDIA_SYNC_ENABLED || item.entityType !== 'media'
}

export function getSyncQueue(): SyncQueueItem[] {
  if (typeof window === 'undefined') return []
  const data = localStorage.getItem(SYNC_QUEUE_KEY)
  if (!data) return []
  try {
    return JSON.parse(data, (key, value) => {
      if (key === 'createdAt') return new Date(value)
      return value
    })
  } catch {
    return []
  }
}

/**
 * Read the stored queue without reviving dates, for read-modify-write paths.
 * Entries a write does not target retain their persisted values, including
 * original date strings. JSON whitespace may be normalized on a mixed-queue write.
 */
function readStoredQueue(): SyncQueueItem[] {
  if (typeof window === 'undefined') return []
  const data = localStorage.getItem(SYNC_QUEUE_KEY)
  if (!data) return []
  try {
    const parsed: unknown = JSON.parse(data)
    return Array.isArray(parsed) ? (parsed as SyncQueueItem[]) : []
  } catch {
    return []
  }
}

function saveSyncQueue(queue: SyncQueueItem[]): void {
  if (typeof window === 'undefined') return
  localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(queue))
}

function addToQueue(item: Omit<SyncQueueItem, 'id' | 'createdAt' | 'retryCount'>): void {
  const queue = readStoredQueue()

  // Check if there's already an operation for this entity
  const existingIndex = queue.findIndex(
    q => q.entityType === item.entityType && q.entityId === item.entityId
  )

  const newItem: SyncQueueItem = {
    ...item,
    id: crypto.randomUUID(),
    createdAt: new Date(),
    retryCount: 0,
  }

  if (existingIndex >= 0) {
    // Merge operations intelligently
    const existing = queue[existingIndex]
    if (existing.operation === 'create' && item.operation === 'update') {
      // Keep as create with updated data. The new id matters: an upload of the
      // older copy may be running, and it removes its own id when it finishes.
      queue[existingIndex] = { ...existing, id: newItem.id, entityData: item.entityData }
    } else if (existing.operation === 'create' && item.operation === 'delete' && !wasAttempted(existing)) {
      // Remove from queue entirely (never synced)
      queue.splice(existingIndex, 1)
    } else if (item.operation === 'delete') {
      // Replace with delete
      queue[existingIndex] = newItem
    } else {
      // Replace with new operation
      queue[existingIndex] = newItem
    }
  } else {
    queue.push(newItem)
  }

  saveSyncQueue(queue)
}

// =============================================================================
// RECORD OWNERS
// =============================================================================
// Accounts on one device share its records and this queue. Each record belongs
// to the account that first queued it, or, if it was made while signed out, to
// the first account that uploads. Only that account may send it, whoever edits
// it later. Kept apart from the queue so it outlives a finished upload.

type RecordOwners = Record<string, string>

function readOwners(): RecordOwners {
  if (typeof window === 'undefined') return {}
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECORD_OWNERS_KEY) ?? '{}')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as RecordOwners)
      : {}
  } catch {
    return {}
  }
}

function saveOwners(owners: RecordOwners): void {
  if (typeof window === 'undefined') return
  localStorage.setItem(RECORD_OWNERS_KEY, JSON.stringify(owners))
}

function claimRecord(entityId: string, userId: string | null): void {
  if (!userId) return
  const owners = readOwners()
  if (owners[entityId]) return
  saveOwners({ ...owners, [entityId]: userId })
}

function forgetOwner(entityId: string): void {
  const owners = readOwners()
  if (!owners[entityId]) return
  delete owners[entityId]
  saveOwners(owners)
}

/** The account's own queued items, after claiming those made while signed out. */
function claimQueue(userId: string): SyncQueueItem[] {
  const queue = getSyncQueue().filter(isRunnableQueueItem)
  const owners = readOwners()
  const unowned = queue.filter(item => !owners[item.entityId])
  if (unowned.length > 0) {
    for (const item of unowned) owners[item.entityId] = userId
    try {
      saveOwners(owners)
    } catch {
      // Full device storage must not stop the upload that would free it.
    }
  }
  return queue.filter(item => owners[item.entityId] === userId)
}

/**
 * Drop a deleted account's queued work and its hold on local records. Work
 * waiting for other accounts on this device is kept.
 */
export function discardAccountQueue(userId: string): void {
  const owners = readOwners()
  const kept = readStoredQueue().filter(item => {
    const owner = owners[item.entityId]
    return owner !== undefined && owner !== userId
  })
  if (kept.length > 0) saveSyncQueue(kept)
  else localStorage.removeItem(SYNC_QUEUE_KEY)
  saveOwners(Object.fromEntries(Object.entries(owners).filter(([, owner]) => owner !== userId)))
}

function wasAttempted(item: SyncQueueItem): boolean {
  return item.attempted === true || item.retryCount > 0
}

/** Best effort: full device storage must not stop the upload itself. */
function markAttempted(item: SyncQueueItem): void {
  if (item.attempted) return
  try {
    updateQueueItem(item.id, { attempted: true })
  } catch {
    // The upload still runs; removing it from the queue frees the space.
  }
}

/** The entry now queued for the same record, which may be newer than the one given. */
function findQueuedItem(item: Pick<SyncQueueItem, 'entityType' | 'entityId'>): SyncQueueItem | undefined {
  return getSyncQueue().find(
    q => q.entityType === item.entityType && q.entityId === item.entityId
  )
}

function removeFromQueue(itemId: string): void {
  const queue = readStoredQueue().filter(q => q.id !== itemId)
  saveSyncQueue(queue)
}

function updateQueueItem(itemId: string, updates: Partial<SyncQueueItem>): void {
  const queue = readStoredQueue().map(q =>
    q.id === itemId ? { ...q, ...updates } : q
  )
  saveSyncQueue(queue)
}

// =============================================================================
// DATA TRANSFORMERS
// =============================================================================

/**
 * Normalize a Date that may have round-tripped through the JSON sync
 * queue into an ISO string (TRAQ-BRIDGE-001: queue items are
 * JSON.parsed from localStorage, so Date fields arrive as strings —
 * calling .toISOString() on them threw, which made every queued
 * assessment fail sync forever).
 */
function toIso(value: Date | string | null | undefined): string | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return isNaN(date.getTime()) ? null : date.toISOString()
}

/**
 * Convert local Assessment to Supabase format (flattened)
 */
export function localToCloud(
  local: Assessment,
  userId: string,
  teamId: string | null
): {
  assessment: Partial<DbAssessment>
  targets: Partial<AssessmentTarget>[]
  riskRows: Partial<AssessmentRiskRow>[]
  mitigations: Partial<AssessmentMitigation>[]
} {
  const assessment: Partial<DbAssessment> = {
    id: local.id,
    user_id: userId,
    team_id: teamId,
    status: local.status,
    data_status: local.dataStatus,

    // GPS
    gps_latitude: local.gpsLocation?.latitude ?? null,
    gps_longitude: local.gpsLocation?.longitude ?? null,
    gps_address: local.gpsLocation?.address ?? null,
    gps_accuracy: local.gpsLocation?.accuracy ?? null,
    gps_timestamp: toIso(local.gpsLocation?.timestamp),

    // Header
    header_client: local.header.client,
    header_date: local.header.date,
    header_time: local.header.time || null,
    header_address: local.header.addressTreeLocation,
    header_tree_no: local.header.treeNo || null,
    header_sheet_number: local.header.sheetNumber,
    header_sheet_total: local.header.sheetTotal,
    header_tree_species: local.header.treeSpecies || null,
    header_dbh: local.header.dbh || null,
    header_height: local.header.height || null,
    header_crown_spread: local.header.crownSpreadDia || null,
    header_assessors: local.header.assessors,
    header_tools_used: local.header.toolsUsed || null,
    header_time_frame: local.header.timeFrame,

    // Site Factors
    site_history_of_failures: local.siteFactors.historyOfFailures || null,
    site_topography_flat: local.siteFactors.topography.flat,
    site_topography_slope_percent: local.siteFactors.topography.slopePercent,
    site_topography_aspect: local.siteFactors.topography.aspect || null,
    site_changes_none: local.siteFactors.siteChanges.none,
    site_changes_grade_change: local.siteFactors.siteChanges.gradeChange,
    site_changes_clearing: local.siteFactors.siteChanges.siteClearing,
    site_changes_soil_hydrology: local.siteFactors.siteChanges.changedSoilHydrology,
    site_changes_root_cuts: local.siteFactors.siteChanges.rootCuts,
    site_changes_describe: local.siteFactors.siteChanges.describe || null,
    site_soil_limited_volume: local.siteFactors.soilConditions.limitedVolume,
    site_soil_saturated: local.siteFactors.soilConditions.saturated,
    site_soil_shallow: local.siteFactors.soilConditions.shallow,
    site_soil_compacted: local.siteFactors.soilConditions.compacted,
    site_soil_pavement_percent: local.siteFactors.soilConditions.pavementOverRootsPercent,
    site_soil_describe: local.siteFactors.soilConditions.describe || null,
    site_prevailing_wind: local.siteFactors.prevailingWindDirection || null,
    site_weather_strong_winds: local.siteFactors.commonWeather.strongWinds,
    site_weather_ice: local.siteFactors.commonWeather.ice,
    site_weather_snow: local.siteFactors.commonWeather.snow,
    site_weather_heavy_rain: local.siteFactors.commonWeather.heavyRain,
    site_weather_describe: local.siteFactors.commonWeather.describe || null,

    // Health
    health_vigor: local.treeHealth.vigor,
    health_foliage_none_seasonal: local.treeHealth.foliage.noneSeasonal,
    health_foliage_none_dead: local.treeHealth.foliage.noneDead,
    health_foliage_normal_percent: local.treeHealth.foliage.normalPercent,
    health_foliage_chlorotic_percent: local.treeHealth.foliage.chloroticPercent,
    health_foliage_necrotic_percent: local.treeHealth.foliage.necroticPercent,
    health_pests_biotic: local.treeHealth.pestsBiotic || null,
    health_abiotic: local.treeHealth.abiotic || null,
    health_species_failure_branches: local.treeHealth.speciesFailureProfile.branches,
    health_species_failure_trunk: local.treeHealth.speciesFailureProfile.trunk,
    health_species_failure_roots: local.treeHealth.speciesFailureProfile.roots,
    health_species_failure_describe: local.treeHealth.speciesFailureProfile.describe || null,

    // Load
    load_wind_exposure: local.loadFactors.windExposure,
    load_wind_funneling: local.loadFactors.windFunneling || null,
    load_relative_crown_size: local.loadFactors.relativeCrownSize,
    load_crown_density: local.loadFactors.crownDensity,
    load_interior_branches: local.loadFactors.interiorBranches,
    load_vines_mistletoe_moss: local.loadFactors.vinesMistletoeMoss || null,
    load_recent_change: local.loadFactors.recentOrExpectedChangeInLoadFactors || null,

    // Crown/Branches (selected fields)
    crown_unbalanced: local.crownAndBranches.unbalancedCrown,
    crown_lcr_percent: local.crownAndBranches.lcrPercent,

    // Trunk (selected fields)
    trunk_dead_missing_bark: local.trunk.deadMissingBark,

    // Roots (selected fields)
    roots_collar_buried: local.rootsAndRootCollar.collarBuriedNotVisible,

    // Overall
    overall_tree_risk_rating: local.overallTreeRiskRating,
    overall_residual_risk: local.overallResidualRisk,
    recommended_inspection_interval: local.recommendedInspectionInterval || null,
    advanced_assessment_needed: local.advancedAssessmentNeeded,
    advanced_assessment_reason: local.advancedAssessmentTypeReason || null,

    // Limits
    limits_none: local.inspectionLimitations.none,
    limits_visibility: local.inspectionLimitations.visibility,
    limits_access: local.inspectionLimitations.access,
    limits_vines: local.inspectionLimitations.vines,
    limits_root_collar_buried: local.inspectionLimitations.rootCollarBuried,
    limits_describe: local.inspectionLimitations.describe || null,

    // Notes
    notes: local.notes || null,

    // Timestamps
    local_updated_at: toIso(local.updatedAt) ?? new Date().toISOString(),
  }

  // Targets
  const targets: Partial<AssessmentTarget>[] = local.targets.map((t, i) => ({
    id: t.id,
    assessment_id: local.id,
    target_number: i + 1,
    target_description: t.targetDescription || null,
    target_protection: t.targetProtection || null,
    within_drip_line: t.targetZone.withinDripLine,
    within_1x_height: t.targetZone.within1xHt,
    within_1_5x_height: t.targetZone.within1_5xHt,
    occupancy_rate: t.occupancyRate?.toString() as '1' | '2' | '3' | '4' | null,
    practical_to_move: t.practicalToMoveTarget,
    restriction_practical: t.restrictionPractical,
  }))

  // Risk Rows
  const riskRows: Partial<AssessmentRiskRow>[] = local.riskRows.map((r, i) => ({
    id: r.id,
    assessment_id: local.id,
    target: r.target,
    tree_part: r.treePart,
    conditions_of_concern: r.conditionsOfConcern || null,
    likelihood_failure: r.likelihoodOfFailure,
    likelihood_impact: r.likelihoodOfImpact,
    failure_and_impact: r.failureAndImpact,
    consequences: r.consequences,
    risk_rating: r.riskRating,
    sort_order: i,
  }))

  // Mitigations
  const mitigations: Partial<AssessmentMitigation>[] = local.mitigationOptions.map((m, i) => ({
    id: m.id,
    assessment_id: local.id,
    option_number: i + 1,
    description: m.description || null,
    residual_risk: m.residualRisk,
  }))

  return { assessment, targets, riskRows, mitigations }
}

// =============================================================================
// SYNC OPERATIONS
// =============================================================================

/**
 * Queue an assessment for sync. userId is the signed-in account, or null when
 * signed out; it does not change the owner of a record that already has one.
 */
export function queueAssessmentSync(
  assessment: Assessment,
  operation: SyncOperation,
  userId: string | null = null
): void {
  claimRecord(assessment.id, userId)
  addToQueue({
    operation,
    entityType: 'assessment',
    entityId: assessment.id,
    entityData: operation !== 'delete' ? assessment : undefined,
  })
}

/**
 * Stop the upload of an assessment that was deleted on this device. A first
 * upload that has already been attempted may have reached the cloud, so it is
 * replaced by a cloud delete. A copy that finished uploading earlier is left
 * as it is: this does not turn a local delete into a cloud delete.
 */
export function cancelAssessmentSync(assessmentId: string): void {
  const existing = findQueuedItem({ entityType: 'assessment', entityId: assessmentId })
  if (existing?.operation === 'delete') return
  if (existing?.operation === 'create') {
    addToQueue({ operation: 'delete', entityType: 'assessment', entityId: assessmentId })
  } else if (existing) {
    removeFromQueue(existing.id)
  }
  // A cloud delete, if one was queued, still has to run as the owner.
  if (!findQueuedItem({ entityType: 'assessment', entityId: assessmentId })) forgetOwner(assessmentId)
}

/**
 * Queue media for sync. Returns false (nothing queued) while
 * CLOUD_MEDIA_SYNC_ENABLED is false; media stays local in v1.
 */
export function queueMediaSync(
  media: MediaAttachment,
  operation: SyncOperation,
  userId: string | null = null
): boolean {
  if (!CLOUD_MEDIA_SYNC_ENABLED) return false
  claimRecord(media.id, userId)
  addToQueue({
    operation,
    entityType: 'media',
    entityId: media.id,
    entityData: operation !== 'delete' ? media : undefined,
  })
  return true
}

/**
 * Process the sync queue
 */
export async function processQueue(
  userId: string,
  teamId: string | null,
  onProgress?: (processed: number, total: number) => void
): Promise<{ success: number; failed: number; errors: string[] }> {
  // Filter before touching the client: deferred media never reaches Supabase
  // and stays queued untouched (no removal, retry count, or error change).
  // The same goes for work that belongs to another account on this device.
  const queue = claimQueue(userId)
  if (queue.length === 0) return { success: 0, failed: 0, errors: [] }
  const supabase = getSupabaseClient()

  let success = 0
  let failed = 0
  const errors: string[] = []

  for (let i = 0; i < queue.length; i++) {
    // Re-read: this record may have been edited or removed from the queue
    // while an earlier item was uploading.
    const item = findQueuedItem(queue[i])
    if (!item) {
      onProgress?.(i + 1, queue.length)
      continue
    }

    markAttempted(item)

    try {
      if (item.entityType === 'assessment') {
        await syncAssessment(supabase, item, userId, teamId)

        // Mirror-on-sync (TRAQ-BRIDGE-004): after the TRAQ cloud write
        // succeeds, best-effort mirror to the CanopyGIS map. The mirror
        // NEVER fails the primary sync — every outcome is recorded on
        // the assessment as `mirror` and replays are idempotent
        // server-side, so the next sync retries naturally.
        // An assessment deleted during its own upload is not mirrored.
        const current = findQueuedItem(item)
        if (item.operation !== 'delete' && current && current.operation !== 'delete') {
          await mirrorAssessment(item.entityData as Assessment, userId).catch(() => undefined)
        }
      } else if (item.entityType === 'media') {
        // Dormant: unreachable until CLOUD_MEDIA_SYNC_ENABLED is true.
        await syncMedia(supabase, item, userId)
      }

      removeFromQueue(item.id)
      if (item.operation === 'delete' && !findQueuedItem(item)) forgetOwner(item.entityId)
      success++
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string'
          ? error.message
          : 'Unknown error'
      errors.push(`${item.entityType} ${item.entityId}: ${message}`)

      // Update retry count
      updateQueueItem(item.id, {
        retryCount: item.retryCount + 1,
        error: message,
      })

      failed++
    }

    onProgress?.(i + 1, queue.length)
  }

  // Update last sync time
  if (success > 0) {
    localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString())
  }

  return { success, failed, errors }
}

async function syncAssessment(
  supabase: ReturnType<typeof getSupabaseClient>,
  item: SyncQueueItem,
  userId: string,
  teamId: string | null
): Promise<void> {
  if (item.operation === 'delete') {
    // Delete assessment (cascades to related tables)
    const { error } = await supabase
      .from('assessments')
      .delete()
      .eq('id', item.entityId)

    if (error) throw error
    return
  }

  const assessment = item.entityData as Assessment
  const { assessment: cloudData, targets, riskRows, mitigations } = localToCloud(
    assessment, userId, teamId
  )

  // One idempotent write path for create AND update (TRAQ-BRIDGE-001):
  // - upsert(onConflict:'id') makes replays converge — a retried partial
  //   create no longer dies on duplicate-key, and an update that arrives
  //   before its create materializes the row instead of silently
  //   updating 0 rows.
  // - children are delete-then-reinsert on both paths, with errors
  //   checked (the old update path swallowed them — a partial write
  //   could be reported as synced).
  const { error: assessmentError } = await supabase
    .from('assessments')
    .upsert(cloudData as never, { onConflict: 'id' })

  if (assessmentError) throw assessmentError

  const childTables = [
    { table: 'assessment_targets', rows: targets },
    { table: 'assessment_risk_rows', rows: riskRows },
    { table: 'assessment_mitigations', rows: mitigations },
  ] as const

  for (const { table, rows } of childTables) {
    const { error: deleteError } = await supabase
      .from(table)
      .delete()
      .eq('assessment_id', item.entityId)

    if (deleteError) throw deleteError

    if (rows.length > 0) {
      const { error: insertError } = await supabase
        .from(table)
        .insert(rows as never[])

      if (insertError) throw insertError
    }
  }

  // Update synced_at on the assessment
  await supabase
    .from('assessments')
    .update({ synced_at: new Date().toISOString() } as never)
    .eq('id', item.entityId)
}

async function syncMedia(
  supabase: ReturnType<typeof getSupabaseClient>,
  item: SyncQueueItem,
  userId: string
): Promise<void> {
  if (item.operation === 'delete') {
    // Get storage path first
    const { data: existing } = await supabase
      .from('media_attachments')
      .select('storage_path')
      .eq('id', item.entityId)
      .single()

    const mediaData = existing as { storage_path: string } | null
    if (mediaData) {
      // Delete from storage
      const { error: removeError } = await supabase.storage
        .from('assessments')
        .remove([mediaData.storage_path])
      if (removeError) throw removeError
    }

    // Delete record
    const { error: deleteError } = await supabase
      .from('media_attachments')
      .delete()
      .eq('id', item.entityId)
    if (deleteError) throw deleteError

    return
  }

  const media = item.entityData as MediaAttachment
  const storagePath = `${userId}/${media.assessmentId}/${media.id}-${media.filename}`

  // Upload blob to storage
  const { error: uploadError } = await supabase.storage
    .from('assessments')
    .upload(storagePath, media.blob, {
      contentType: media.mimeType,
      upsert: true,
    })

  if (uploadError) throw uploadError

  // Insert/update record
  const record = {
    id: media.id,
    user_id: userId,
    assessment_id: media.assessmentId,
    type: media.type,
    filename: media.filename,
    mime_type: media.mimeType,
    storage_path: storagePath,
    caption: media.caption || null,
    file_size_bytes: media.blob.size,
    gps_latitude: media.location?.latitude ?? null,
    gps_longitude: media.location?.longitude ?? null,
  }

  if (item.operation === 'create') {
    const { error } = await supabase
      .from('media_attachments')
      .insert(record as never)
    if (error) throw error
  } else {
    const { error } = await supabase
      .from('media_attachments')
      .update(record as never)
      .eq('id', media.id)
    if (error) throw error
  }
}

// =============================================================================
// SYNC STATE
// =============================================================================

/** pendingCount covers one account's uploads, or the whole device without one. */
export function getSyncState(userId: string | null = null): SyncState {
  const owners = readOwners()
  const queue = getSyncQueue().filter(item => {
    const owner = owners[item.entityId]
    return !userId || !owner || owner === userId
  })
  const lastSynced = localStorage.getItem(LAST_SYNC_KEY)

  return {
    status: 'idle',
    lastSyncedAt: lastSynced ? new Date(lastSynced) : null,
    pendingCount: queue.filter(isRunnableQueueItem).length,
    error: null,
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  }
}

/**
 * Recovery is not implemented in the offline release. The previous placeholder
 * counted remote rows without persisting them; never report those as recovered.
 * Keep the account-scoped signature for callers without reading or altering data.
 */
export const pullFromCloud: (
  userId: string,
  teamId: string | null
) => Promise<{ added: number; updated: number; errors: string[] }> = async () => {
  return { added: 0, updated: 0, errors: [CLOUD_RECOVERY_UNAVAILABLE] }
}

/**
 * Full sync - push local changes then pull remote
 */
export async function fullSync(
  userId: string,
  teamId: string | null,
  onProgress?: (status: string) => void
): Promise<{
  pushed: { success: number; failed: number }
  pulled: { added: number; updated: number }
  recovery: { available: false; notice: string }
  errors: string[]
}> {
  const allErrors: string[] = []

  // Push local changes
  onProgress?.('Pushing local changes...')
  const pushResult = await processQueue(userId, teamId)
  allErrors.push(...pushResult.errors)

  // Pull remote changes
  onProgress?.('Checking cloud recovery availability...')
  const pullResult = await pullFromCloud(userId, teamId)
  // An unsupported capability is not a failed upload. Keep its notice distinct
  // from operational errors so a successful upload does not turn the UI red.

  onProgress?.(allErrors.length ? 'Assessment upload incomplete' : 'Assessment uploads complete; cloud recovery unavailable')

  return {
    pushed: { success: pushResult.success, failed: pushResult.failed },
    pulled: { added: pullResult.added, updated: pullResult.updated },
    recovery: { available: false, notice: CLOUD_RECOVERY_UNAVAILABLE },
    errors: allErrors,
  }
}
