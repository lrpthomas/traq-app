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
  /**
   * Accounts that saved changes now waiting in this entry. The first one started
   * it; null there means that nobody knows who did, because they were signed out
   * or an older version queued it. On a delete, who asked for it.
   */
  editors?: (string | null)[]
  /**
   * Accounts whose unfinished first upload may have left a copy in the cloud,
   * set just before it is sent. Unset (unknown) on entries from older versions.
   */
  copyHolders?: string[]
  /** Accounts that tried and could not upload this entry; it waits for another. */
  heldFrom?: string[]
  error?: string
}

export interface SyncState {
  status: SyncStatus
  lastSyncedAt: Date | null
  pendingCount: number
  /** Changes kept on this device that this account may not upload. */
  waitingCount: number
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

function editorsOf(item: SyncQueueItem): (string | null)[] {
  return item.editors ?? [null]
}

function addToQueue(
  item: Pick<SyncQueueItem, 'operation' | 'entityType' | 'entityId' | 'entityData'>,
  userId: string | null = null
): void {
  const queue = readStoredQueue()

  // Check if there's already an operation for this entity
  const existingIndex = queue.findIndex(
    q => q.entityType === item.entityType && q.entityId === item.entityId
  )
  const existing = existingIndex >= 0 ? queue[existingIndex] : undefined
  // A delete ends the changes before it, and saving a deleted record starts anew.
  const continues = existing && existing.operation !== 'delete' && item.operation !== 'delete'

  const newItem: SyncQueueItem = {
    ...item,
    id: crypto.randomUUID(),
    createdAt: new Date(),
    retryCount: 0,
    editors: continues
      ? [...new Set([...editorsOf(existing), ...(userId ? [userId] : [])])]
      : [userId],
    copyHolders: existing ? existing.copyHolders : [],
    // A new edit is worth another try by the account that made it.
    heldFrom: existing?.heldFrom?.filter(account => account !== userId),
  }

  if (item.operation === 'delete') {
    if (existing?.operation === 'create' && !mayHaveCloudCopy(existing)) {
      // Remove from queue entirely (never synced)
      queue.splice(existingIndex, 1)
      saveSyncQueue(queue)
      return
    }
    // Which account holds the copy is looked up when it is not known here.
    if (newItem.copyHolders?.length) {
      newItem.heldFrom = undefined
    } else {
      newItem.copyHolders = undefined
      // Keep refusals: they prove that the copy is another account's.
      newItem.heldFrom = existing?.heldFrom
    }
  }

  if (!existing) {
    queue.push(newItem)
  } else if (existing.operation === 'create' && item.operation === 'update') {
    // Keep as create with updated data. The new id matters: an upload of the
    // older copy may be running, and it removes its own id when it finishes.
    queue[existingIndex] = {
      ...existing,
      id: newItem.id,
      entityData: item.entityData,
      editors: newItem.editors,
      heldFrom: newItem.heldFrom,
    }
  } else {
    // Replace with new operation
    queue[existingIndex] = newItem
  }

  saveSyncQueue(queue)
}

// =============================================================================
// RECORD OWNERS
// =============================================================================
// Accounts on one device share its records and this queue. This map remembers
// the account each record's cloud row belonged to when the cloud last said so.
// It is a hint, not a lock: that account may have been deleted elsewhere since.
// It saves a lookup, and keeps an account from sending edits that are not its
// own. An account's own edit to a remembered record is always tried, and the
// cloud refuses it if the record is still someone else's. Queueing an edit, or an upload the cloud
// refuses, never makes an account the owner. Kept apart from the queue so it
// outlives a finished upload.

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

/** Best effort: without it, the owner is looked up again on the next upload. */
function recordOwner(entityId: string, userId: string): void {
  const owners = readOwners()
  if (owners[entityId] === userId) return
  try {
    saveOwners({ ...owners, [entityId]: userId })
  } catch {
    // Full device storage must not stop the upload that would free it.
  }
}

function forgetOwner(entityId: string): void {
  const owners = readOwners()
  if (!owners[entityId]) return
  delete owners[entityId]
  saveOwners(owners)
}

/**
 * True when nothing in the entry is for this account to send, as far as this
 * device knows. Anything uncertain is false: the cloud decides at upload.
 */
function belongsToAnother(item: SyncQueueItem, owners: RecordOwners, userId: string): boolean {
  const owner: string | undefined = owners[item.entityId]
  const editors = editorsOf(item)
  if (item.entityType === 'media') {
    const maker = owner ?? editors[0]
    return maker !== null && maker !== userId
  }
  if (item.operation === 'delete') {
    const holders = item.copyHolders ?? (owner ? [owner] : undefined)
    return holders !== undefined && !holders.includes(userId)
  }
  if (editors.includes(userId) || editors.includes(null)) return false
  // An 'update' does not prove who made the record, so only 'create' counts.
  return owner !== userId && (owner !== undefined || item.operation === 'create')
}

/**
 * Drop a deleted account's queued work and what is remembered about it. Work
 * that is, or may be, another account's is kept.
 *
 * Entries from the released version, and work made signed out, do not say whose
 * they are. They are kept: dropping one could leave another account's edit out
 * of the cloud with nothing to show for it. The price is that the next account
 * to sign in may upload an edit the deleted account made and never sent.
 */
export function discardAccountQueue(userId: string): void {
  const owners = readOwners()
  const kept = readStoredQueue().flatMap(item => {
    if (!item.entityId) return [] // Names no record, so nothing can be uploaded.
    if (item.operation === 'delete' && item.copyHolders) {
      // The account's cloud copies went with it.
      const copyHolders = item.copyHolders.filter(account => account !== userId)
      return copyHolders.length > 0 ? [{ ...item, copyHolders }] : []
    }
    const owner: string | undefined = owners[item.entityId]
    const editors = editorsOf(item).filter(account => account !== userId)
    const isKept = editors.some(Boolean) ||
      (owner ? owner !== userId : editors.length > 0 || item.heldFrom?.includes(userId))
    if (!isKept) return []
    const copyHolders = item.copyHolders?.filter(account => account !== userId)
    // The others no longer have to wait for the deleted account.
    const wasWaitedFor = owner === userId || editors.length < editorsOf(item).length
    return [editors.length > 0 && wasWaitedFor
      ? { ...item, copyHolders, editors, heldFrom: undefined }
      : { ...item, copyHolders }]
  })
  if (kept.length > 0) saveSyncQueue(kept)
  else localStorage.removeItem(SYNC_QUEUE_KEY)
  saveOwners(Object.fromEntries(Object.entries(owners).filter(([, owner]) => owner !== userId)))
}

function mayHaveCloudCopy(item: SyncQueueItem): boolean {
  if (item.copyHolders) return item.copyHolders.length > 0
  // Older versions recorded only that an upload had failed. A failed 'create'
  // never finished, so any copy is a partial one. A failed 'update' looks the
  // same whether it was a first upload or an edit to a finished record: its copy
  // is left in the cloud, because a leftover is better than a lost record.
  return item.operation === 'create' && item.retryCount > 0
}

/**
 * Change what is recorded about a queued record, whichever entry now holds it.
 * Best effort: full device storage must not stop the upload itself.
 */
function noteOnRecord(
  item: Pick<SyncQueueItem, 'entityType' | 'entityId'>,
  change: (current: SyncQueueItem) => Partial<SyncQueueItem>
): void {
  const current = findQueuedItem(item)
  if (!current) return
  try {
    updateQueueItem(current.id, change(current))
  } catch {
    // The upload still runs; removing it from the queue frees the space.
  }
}

/** Keep the entry for another account, and say so in this account's status. */
function holdFor(item: SyncQueueItem, userId: string): void {
  noteOnRecord(item, current => ({
    heldFrom: [...new Set([...(current.heldFrom ?? []), userId])],
  }))
}

/**
 * The cloud refused an upload, so it left no copy: put back what was known
 * before that upload was marked. If the record was deleted on this device while
 * the upload ran, the result is the same as deleting it before the upload.
 */
function undoUploadMark(item: SyncQueueItem): void {
  const current = findQueuedItem(item)
  if (current?.operation === 'delete' && !mayHaveCloudCopy(item)) {
    // Any copy in the cloud finished uploading earlier, and those are kept.
    removeFromQueue(current.id)
    forgetOwner(item.entityId)
    return
  }
  noteOnRecord(item, () => ({ copyHolders: item.copyHolders }))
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
 * signed out; it never becomes the record's owner until an upload succeeds.
 */
export function queueAssessmentSync(
  assessment: Assessment,
  operation: SyncOperation,
  userId: string | null = null
): void {
  addToQueue({
    operation,
    entityType: 'assessment',
    entityId: assessment.id,
    entityData: operation !== 'delete' ? assessment : undefined,
  }, userId)
}

/**
 * Stop the upload of an assessment that was deleted on this device. A first
 * upload that has already been attempted may have reached the cloud, whether it
 * was queued as a create or an update, so it is replaced by a cloud delete. A
 * copy that finished uploading earlier is left as it is, even if a newer edit is
 * waiting: this does not turn a local delete into a cloud delete. userId is the
 * signed-in account, if any.
 */
export function cancelAssessmentSync(assessmentId: string, userId: string | null = null): void {
  const existing = findQueuedItem({ entityType: 'assessment', entityId: assessmentId })
  if (existing?.operation === 'delete') return
  if (existing && mayHaveCloudCopy(existing)) {
    addToQueue({ operation: 'delete', entityType: 'assessment', entityId: assessmentId }, userId)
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
  addToQueue({
    operation,
    entityType: 'media',
    entityId: media.id,
    entityData: operation !== 'delete' ? media : undefined,
  }, userId)
  return true
}

/** The signed-in account is no longer the one this upload is for. */
class AccountChangedError extends Error {
  constructor() {
    super('The signed-in account changed, so uploading stopped. Everything not yet uploaded is still queued.')
  }
}

type SupabaseClient = ReturnType<typeof getSupabaseClient>
type CloudError = { message: string; code?: string }

/**
 * The client sends whoever is signed in at that moment, and row-level security
 * turns another account's delete into a success that removes nothing. So the
 * account is checked before each entry and again after every request.
 */
async function assertSignedInAs(supabase: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  if (data.session?.user?.id !== userId) throw new AccountChangedError()
}

function isRefusal(error: CloudError): boolean {
  return error.code === '42501' || /row-level security/i.test(error.message)
}

function errorMessage(error: unknown): string {
  return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string'
    ? error.message
    : 'Unknown error'
}

/**
 * Process the sync queue. Work this account may not upload stays queued and is
 * reported by getSyncState as waitingCount, not here as a failure.
 */
export async function processQueue(
  userId: string,
  teamId: string | null,
  onProgress?: (processed: number, total: number) => void
): Promise<{ success: number; failed: number; errors: string[] }> {
  // Filter before touching the client: deferred media never reaches Supabase
  // and stays queued untouched (no removal, retry count, or error change).
  // The same goes for work known to belong to another account on this device.
  const owners = readOwners()
  const queue = getSyncQueue().filter(
    item => isRunnableQueueItem(item) && !belongsToAnother(item, owners, userId)
  )
  if (queue.length === 0) return { success: 0, failed: 0, errors: [] }
  const supabase = getSupabaseClient()

  let success = 0
  let failed = 0
  const errors: string[] = []

  for (let i = 0; i < queue.length; i++) {
    let item: SyncQueueItem | undefined
    try {
      await assertSignedInAs(supabase, userId)
      item = findQueuedItem(queue[i])
      const row = item && await findCloudRow(supabase, item, userId)

      // Re-read: this record may have been edited or removed from the queue
      // while an earlier item was uploading. Nothing may be awaited between
      // here and the upload marking the entry, or a delete could be missed.
      item = findQueuedItem(queue[i])
      if (item) {
        const outcome = item.entityType === 'media'
          ? await syncMediaItem(supabase, item, userId)
          : item.operation === 'delete'
            ? await deleteFromCloud(supabase, item, userId, row)
            : await syncAssessment(supabase, item, userId, teamId, row)

        if (outcome === 'held') {
          holdFor(item, userId)
        } else {
          // Mirror-on-sync (TRAQ-BRIDGE-004): after the TRAQ cloud write
          // succeeds, best-effort mirror to the CanopyGIS map. The mirror
          // NEVER fails the primary sync — every outcome is recorded on
          // the assessment as `mirror` and replays are idempotent
          // server-side, so the next sync retries naturally.
          // An assessment deleted during its own upload is not mirrored, nor is
          // a teammate's edit: the map ties a record to the first account that
          // sends it, which would shut its owner out.
          const current = findQueuedItem(item)
          if (outcome === 'uploaded' && item.entityType === 'assessment' &&
              current && current.operation !== 'delete') {
            await mirrorAssessment(item.entityData as Assessment, userId).catch(() => undefined)
          }

          if (outcome !== 'partly-deleted') removeFromQueue(item.id)
          if (item.operation === 'delete' && !findQueuedItem(item)) forgetOwner(item.entityId)
          success++
        }
      }
    } catch (error) {
      // A request sent as the wrong account can fail in any way. Do not hold
      // that against the entry.
      const changed = error instanceof AccountChangedError ||
        await assertSignedInAs(supabase, userId).then(() => false, e => e instanceof AccountChangedError)
      if (changed) {
        errors.push(new AccountChangedError().message)
        break
      }

      const message = errorMessage(error)
      const failedItem = item ?? queue[i]
      errors.push(`${failedItem.entityType} ${failedItem.entityId}: ${message}`)

      // Update retry count
      updateQueueItem(failedItem.id, {
        retryCount: failedItem.retryCount + 1,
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

/**
 * 'uploaded': written as this account's record. 'edited': a teammate's change
 * to another account's record. 'held': nothing sent, waits for another account.
 */
type SyncOutcome = 'uploaded' | 'edited' | 'deleted' | 'partly-deleted' | 'held'
/** Undefined when it was not looked up; null when this account cannot see one. */
type CloudRow = { user_id: string } | null | undefined

/** Ask the cloud whose record this is, unless it is known to be this account's. */
async function findCloudRow(
  supabase: SupabaseClient,
  item: SyncQueueItem,
  userId: string
): Promise<CloudRow> {
  if (item.entityType !== 'assessment') return undefined
  if (readOwners()[item.entityId] === userId) return undefined
  if (item.operation === 'delete' && item.copyHolders) return undefined

  const { data, error } = await supabase
    .from('assessments')
    .select('user_id')
    .eq('id', item.entityId)
    .maybeSingle()
  await assertSignedInAs(supabase, userId)
  if (error) throw error

  const row = data as { user_id: string } | null
  if (row) recordOwner(item.entityId, row.user_id)
  return row
}

async function deleteFromCloud(
  supabase: SupabaseClient,
  item: SyncQueueItem,
  userId: string,
  row: CloudRow
): Promise<SyncOutcome> {
  const owner: string | undefined = readOwners()[item.entityId]
  const holders = item.copyHolders ?? (owner ? [owner] : undefined)
  if (!holders) {
    // Only for a failed 'create' from the released version. Nobody knows whose
    // copy this is, and this account cannot see one. It is finished, unless
    // another account asked for the delete or the cloud refused this account's
    // upload: then a copy may be there to remove. If neither is known, another
    // account's partial copy can stay behind. Waiting instead would never end
    // for someone whose upload did not reach the cloud, which looks the same.
    const askedBy = editorsOf(item)[0]
    const mayFinish = (!askedBy || askedBy === userId) && !item.heldFrom?.includes(userId)
    return row === null && mayFinish ? 'deleted' : 'held'
  }
  if (!holders.includes(userId)) return 'held'

  // Delete assessment (cascades to related tables)
  const { error } = await supabase
    .from('assessments')
    .delete()
    .eq('id', item.entityId)
  await assertSignedInAs(supabase, userId)
  if (error) throw error

  const remaining = holders.filter(account => account !== userId)
  if (remaining.length === 0) return 'deleted'
  updateQueueItem(item.id, { copyHolders: remaining })
  return 'partly-deleted'
}

async function syncAssessment(
  supabase: SupabaseClient,
  item: SyncQueueItem,
  userId: string,
  teamId: string | null,
  row: CloudRow
): Promise<SyncOutcome> {
  const owner: string | undefined = row?.user_id ?? readOwners()[item.entityId]
  // The cloud lets this account see another's record, so it is a team record.
  const asTeammate = Boolean(row) && owner !== userId
  if (owner !== userId) {
    const editors = editorsOf(item)
    const [maker] = editors
    if (!editors.includes(userId)) {
      // Not this account's edit. Send it only if nobody is known to have made
      // it, and the record is new or one the cloud shows to this account.
      if (editors.some(Boolean) || (owner && !row)) return 'held'
    } else if (maker && maker !== userId && !owner && !item.heldFrom?.includes(maker)) {
      // Another account's new work, which it has yet to send. The cloud knows
      // nothing of it, so it could not refuse. Once it has been in the cloud
      // (it had an owner, or was refused to its maker), the cloud decides.
      return 'held'
    }
  }

  const assessment = item.entityData as Assessment
  const { assessment: cloudData, targets, riskRows, mitigations } = localToCloud(
    assessment, userId, teamId
  )

  if (asTeammate) {
    // An upsert would hand the record to this account and to its selected team.
    const changes = { ...cloudData }
    delete changes.user_id
    delete changes.team_id
    const { data, error } = await supabase
      .from('assessments')
      .update(changes as never)
      .eq('id', item.entityId)
      .select('id')
    await assertSignedInAs(supabase, userId)
    if (error && !isRefusal(error)) throw error
    // Row-level security hides a row the account may only view: no error, no rows.
    if (error || !data?.length) return 'held'
  } else {
    // One idempotent write path for create AND update (TRAQ-BRIDGE-001):
    // - upsert(onConflict:'id') makes replays converge — a retried partial
    //   create no longer dies on duplicate-key, and an update that arrives
    //   before its create materializes the row instead of silently
    //   updating 0 rows.
    // - children are delete-then-reinsert on both paths, with errors
    //   checked (the old update path swallowed them — a partial write
    //   could be reported as synced).
    const isFirstUpload = item.operation === 'create' || row === null
    if (isFirstUpload) {
      noteOnRecord(item, current => ({
        copyHolders: [...new Set([...(current.copyHolders ?? []), userId])],
      }))
    }

    const { error } = await supabase
      .from('assessments')
      .upsert(cloudData as never, { onConflict: 'id' })
    await assertSignedInAs(supabase, userId)

    if (error) {
      if (!isRefusal(error)) throw error
      if (isFirstUpload) undoUploadMark(item)
      // Look the owner up again next time, in case the record changed hands.
      if (owner === userId) forgetOwner(item.entityId)
      // This account's own work has no other account to wait for, so say that
      // it failed, unless it was deleted meanwhile and nothing is left to send.
      const isOwnWork = owner === userId || (item.operation === 'create' && editorsOf(item)[0] === userId)
      if (isOwnWork && findQueuedItem(item)) throw error
      return 'held'
    }
    recordOwner(item.entityId, userId)
    // Any earlier account's attempt did not arrive, or this would be refused.
    if (isFirstUpload) noteOnRecord(item, () => ({ copyHolders: [userId] }))
  }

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
    await assertSignedInAs(supabase, userId)

    if (deleteError) throw deleteError

    if (rows.length > 0) {
      const { error: insertError } = await supabase
        .from(table)
        .insert(rows as never[])
      await assertSignedInAs(supabase, userId)

      if (insertError) throw insertError
    }
  }

  // Update synced_at on the assessment
  await supabase
    .from('assessments')
    .update({ synced_at: new Date().toISOString() } as never)
    .eq('id', item.entityId)

  // The cloud copy is finished. An edit made meanwhile is now an edit to it, so
  // deleting the record on this device no longer removes that copy.
  noteOnRecord(item, current => current.operation === 'delete'
    ? {}
    : { operation: 'update', copyHolders: [] })

  return asTeammate ? 'edited' : 'uploaded'
}

async function syncMediaItem(
  supabase: SupabaseClient,
  item: SyncQueueItem,
  userId: string
): Promise<SyncOutcome> {
  // Dormant: unreachable until CLOUD_MEDIA_SYNC_ENABLED is true.
  if (item.operation === 'create') noteOnRecord(item, () => ({ copyHolders: [userId] }))
  await syncMedia(supabase, item, userId)
  await assertSignedInAs(supabase, userId)
  if (item.operation === 'delete') return 'deleted'
  recordOwner(item.entityId, userId)
  return 'uploaded'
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

/**
 * pendingCount covers one account's uploads, or the whole device without one.
 * waitingCount covers the rest: work kept here for another account to upload.
 */
export function getSyncState(userId: string | null = null): SyncState {
  const owners = readOwners()
  const queue = getSyncQueue().filter(isRunnableQueueItem)
  const waiting = userId
    ? queue.filter(item => item.heldFrom?.includes(userId) || belongsToAnother(item, owners, userId))
    : []
  const lastSynced = localStorage.getItem(LAST_SYNC_KEY)

  return {
    status: 'idle',
    lastSyncedAt: lastSynced ? new Date(lastSynced) : null,
    pendingCount: queue.length - waiting.length,
    waitingCount: waiting.length,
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
