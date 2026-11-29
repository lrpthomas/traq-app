import type { Assessment, MediaAttachment } from '@/types/traq';
import { parseAssessmentBackup } from '@/lib/2026-10-17_assessment-backup';

export type SyncMode = 'manual' | 'auto' | 'reviewed';
export type JsonObject = Record<string, unknown>;
export interface CanopyPayload extends JsonObject { assessment: JsonObject; media?: JsonObject[] }
export interface SourceTuple { source_app: 'traq' | 'fieldforms' | 'canopygis'; source_namespace: string; source_record_id: string }
export interface HubRow extends SourceTuple {
  id: string; project_id: string; kind: string; revision: number;
  payload: CanopyPayload; deleted: boolean; updated_at: string; updated_by: string;
}
export interface HubPage { records: HubRow[]; hasMore: boolean; nextAfterId: string | null }
export interface CanopyScope { userId: string; projectId: string; endpoint: string }
export interface CanopyConfig {
  id: string; url: string; publicKey: string; mode: SyncMode; namespace: string;
  userId?: string; email?: string; projectId?: string; projectName?: string;
}
export interface CanopyLink extends SourceTuple {
  key: string; scope: string; localId: string; remoteRevision: number;
  baseline?: CanopyPayload; archived?: boolean;
}
export interface CanopyChange {
  key: string; scope: string; tuple: SourceTuple; localId: string;
  direction: 'outgoing' | 'incoming' | 'conflict' | 'archive' | 'blocked';
  local: CanopyPayload | null; remote?: HubRow; expectedRevision: number;
  fingerprint: string; reason?: string; error?: string;
}
export interface CanopyHistory { key: string; scope: string; tupleKey: string; revision: number; payload: CanopyPayload; deleted: boolean }
export interface CanopyMeta { id: string; value: string }
export interface CanopyTransport {
  list(projectId: string, afterId: string | null): Promise<HubPage>;
  put(projectId: string, tuple: SourceTuple, revision: number, payload: CanopyPayload, deleted: boolean): Promise<{ status: 'applied' | 'unchanged' | 'conflict'; record: HubRow }>;
}
export interface Approval { key: string; fingerprint: string; choice?: 'local' | 'remote' | 'archive' }
export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
export const scopeKey = (scope: CanopyScope) => JSON.stringify([scope.endpoint, scope.userId, scope.projectId]);
export const tupleKey = (tuple: SourceTuple) => JSON.stringify([tuple.source_app, tuple.source_namespace, tuple.source_record_id]);
export const linkKey = (scope: string, tuple: SourceTuple) => JSON.stringify([scope, tupleKey(tuple)]);

/** Object order is immaterial; array order and all source fields are significant. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as JsonObject)[key])).join(',') + '}';
}

export async function serializeAssessment(assessment: Assessment, attachments: MediaAttachment[], extra: JsonObject = {}): Promise<CanopyPayload> {
  // mirror is a local delivery receipt, not assessment content. No other source keys are discarded.
  const source = JSON.parse(JSON.stringify(assessment)) as JsonObject;
  delete source.mirror;
  const media = await Promise.all([...attachments].sort((a, b) => a.id.localeCompare(b.id)).map(async ({ blob, ...attachment }) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return JSON.parse(JSON.stringify({ ...attachment, data: btoa(binary) })) as JsonObject;
  }));
  return { ...extra, assessment: source, media };
}

export function validatePayload(payload: CanopyPayload): void {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !payload.assessment) throw new Error('Invalid TRAQ document.');
  if (new TextEncoder().encode(JSON.stringify(payload)).length > MAX_DOCUMENT_BYTES) throw new Error('Document exceeds 8 MiB. All content remains on this device; nothing was truncated.');
  parseAssessmentBackup(JSON.stringify({ format: 'traq-assessment-backup', version: 1, assessments: [payload.assessment], media: payload.media || [] }));
}

/** Validate with the existing recovery schema, then retain the ORIGINAL unknown/nested fields. */
export function deserializeAssessment(payload: CanopyPayload): { assessment: Assessment; media: MediaAttachment[] } {
  validatePayload(payload);
  const assessment = JSON.parse(JSON.stringify(payload.assessment)) as JsonObject;
  for (const key of ['createdAt', 'updatedAt']) assessment[key] = new Date(assessment[key] as string);
  if (assessment.gpsLocation) {
    const gps = assessment.gpsLocation as JsonObject;
    gps.timestamp = new Date(gps.timestamp as string);
  }
  const media = (payload.media || []).map(item => {
    const { data, ...rest } = item;
    const bytes = Uint8Array.from(atob(data as string), char => char.charCodeAt(0));
    return { ...rest, createdAt: new Date(rest.createdAt as string), blob: new Blob([bytes], { type: rest.mimeType as string }) } as MediaAttachment;
  });
  return { assessment: assessment as unknown as Assessment, media };
}

export function changedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (canonical(before) === canonical(after)) return [];
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object' || Array.isArray(before) || Array.isArray(after)) return [prefix || 'document'];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key => changedPaths((before as JsonObject)[key], (after as JsonObject)[key], prefix ? `${prefix}.${key}` : key));
}
