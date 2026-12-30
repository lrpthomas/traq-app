import Dexie, { type EntityTable } from 'dexie';
import type { Assessment, MediaAttachment, FieldMemory, AppSettings } from '@/types/traq';
import type { FormTemplate } from '@/lib/2026-12-28_traq-form-template';
import type { CanopyConfig, CanopyLink, CanopyChange, CanopyHistory, CanopyMeta } from '@/services/2026-10-27_canopy-contract';

// Database instance
export type TraqDatabase = Dexie & {
  assessments: EntityTable<Assessment, 'id'>;
  media: EntityTable<MediaAttachment, 'id'>;
  memory: EntityTable<FieldMemory, 'id'>;
  settings: EntityTable<AppSettings, 'id'>;
  canopyConfig: EntityTable<CanopyConfig, 'id'>;
  canopyLinks: EntityTable<CanopyLink, 'key'>;
  canopyChanges: EntityTable<CanopyChange, 'key'>;
  canopyHistory: EntityTable<CanopyHistory, 'key'>;
  canopyMeta: EntityTable<CanopyMeta, 'id'>;
  formTemplates: EntityTable<FormTemplate, 'id'>;
};

export function createTraqDatabase(name: string): TraqDatabase {
const db = new Dexie(name) as TraqDatabase;
// Schema definition
db.version(1).stores({
  assessments: 'id, status, createdAt, updatedAt, [header.client], [header.addressTreeLocation]',
  media: 'id, assessmentId, type, createdAt',
  memory: 'id, fieldPath, enabled, lastUsed',
  settings: 'id',
});
db.version(2).stores({
  canopyConfig: 'id',
  canopyLinks: 'key, scope, localId',
  canopyChanges: 'key, scope',
  canopyHistory: 'key, scope, tupleKey',
  canopyMeta: 'id',
});
// User-imported official form PDFs (never bundled with the app).
db.version(3).stores({
  formTemplates: 'id',
});
return db;
}
const db = createTraqDatabase('TRAQDatabase');

export { db };

// Default settings
export const DEFAULT_SETTINGS: AppSettings = {
  id: 'default',
  defaultTimeFrame: '1 year',
  defaultUnits: {
    diameter: 'in',
    height: 'ft',
    distance: 'ft',
  },
  autoSaveInterval: 30000, // 30 seconds
  enableMemory: true,
  theme: 'system',
  assessorName: '',
};

// Initialize settings if not exist
export async function initializeSettings(): Promise<AppSettings> {
  return db.transaction('rw', db.settings, async () => {
  const existing = await db.settings.get('default');
  if (!existing) {
    await db.settings.add(DEFAULT_SETTINGS);
    return DEFAULT_SETTINGS;
  }
  return existing;
  });
}
