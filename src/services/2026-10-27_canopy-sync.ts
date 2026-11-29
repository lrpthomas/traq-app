import Dexie from 'dexie';
import type { TraqDatabase } from '@/lib/db';
import {
  canonical, serializeAssessment, deserializeAssessment, validatePayload, scopeKey, tupleKey, linkKey,
  type CanopyScope, type CanopyTransport, type CanopyLink, type CanopyPayload, type CanopyChange,
  type HubRow, type SourceTuple, type SyncMode, type Approval,
} from './2026-10-27_canopy-contract';

const message = (error: unknown) => error instanceof Error ? error.message : 'Canopy exchange failed.';

/** Durable, account/project scoped exchange. It never calls TRAQ's legacy cloud pull/mirror. */
export class CanopySyncEngine {
  readonly scope: string;
  private active = true;
  private running: Promise<void> | null = null;
  constructor(readonly db: TraqDatabase, readonly account: CanopyScope, readonly transport: CanopyTransport, readonly namespace: string) {
    this.scope = scopeKey(account);
  }
  invalidate() { this.active = false; }
  private assertActive() { if (!this.active) throw new Error('Connection changed. This account’s pending work is paused.'); }
  private async payload(localId: string, baseline?: CanopyPayload): Promise<CanopyPayload | null> {
    return this.db.transaction('r', this.db.assessments, this.db.media, async () => {
      const assessment = await this.db.assessments.get(localId);
      if (!assessment) return null;
      const media = await this.db.media.where('assessmentId').equals(localId).toArray();
      const extra = { ...baseline };
      delete extra.assessment;
      delete extra.media;
      return Dexie.waitFor(serializeAssessment(assessment, media, extra));
    });
  }
  async include(localIds: string[]) {
    this.assertActive();
    await this.db.transaction('rw', this.db.assessments, this.db.canopyLinks, this.db.canopyMeta, async () => {
      for (const localId of localIds) {
        this.assertActive();
        if (!await this.db.assessments.get(localId)) throw new Error('Assessment no longer exists.');
        const links = await this.db.canopyLinks.where('localId').equals(localId).toArray();
        if (links.some(link => link.scope !== this.scope)) throw new Error('This assessment is already connected to another account or project. Its existing connection was preserved.');
        if (links.length) continue;
        const tuple: SourceTuple = { source_app: 'traq', source_namespace: this.namespace, source_record_id: localId };
        await this.db.canopyLinks.add({ ...tuple, key: linkKey(this.scope, tuple), scope: this.scope, localId, remoteRevision: 0 });
      }
    });
  }

  /** All pages succeed before any plan/baseline changes. Missing rows never mean deletion. */
  private async list(): Promise<HubRow[]> {
    const rows: HubRow[] = [];
    let after: string | null = null;
    const ids = new Set<string>();
    for (let page = 0; page < 1000; page++) {
      this.assertActive();
      const result = await this.transport.list(this.account.projectId, after);
      this.assertActive();
      if (!result || Array.isArray(result) || !Array.isArray(result.records) || typeof result.hasMore !== 'boolean'
        || !(result.nextAfterId === null || typeof result.nextAfterId === 'string')) throw new Error('Canopy returned an invalid document page.');
      const batch = result.records;
      for (const row of batch) {
        if (!row || row.project_id !== this.account.projectId || typeof row.id !== 'string' || ids.has(row.id)
          || !Number.isInteger(row.revision) || row.revision < 1 || typeof row.deleted !== 'boolean'
          || !['traq', 'fieldforms', 'canopygis'].includes(row.source_app)
          || typeof row.source_namespace !== 'string' || typeof row.source_record_id !== 'string') throw new Error('Canopy returned an invalid or repeated document.');
        ids.add(row.id);
        rows.push(row);
      }
      if (!result.hasMore) {
        if (result.nextAfterId !== null) throw new Error('Canopy returned a cursor after the final page.');
        return rows;
      }
      if (!batch.length || !result.nextAfterId || result.nextAfterId !== batch[batch.length - 1].id || result.nextAfterId === after) {
        throw new Error('Canopy pagination did not make progress. Nothing was applied.');
      }
      after = result.nextAfterId;
    }
    throw new Error('Canopy document list is too large for one pass; nothing was applied.');
  }

  private change(link: CanopyLink, local: CanopyPayload | null, remote: HubRow | undefined, direction: CanopyChange['direction'], reason?: string): CanopyChange {
    const tuple: SourceTuple = { source_app: link.source_app, source_namespace: link.source_namespace, source_record_id: link.source_record_id };
    const change = { key: link.key, scope: this.scope, tuple, localId: link.localId, direction, local,
      ...(remote ? { remote } : {}), expectedRevision: remote?.revision ?? link.remoteRevision, ...(reason ? { reason } : {}) };
    // Exact content is compared on approval. This is deliberately not a weak timestamp/hash shortcut.
    return { ...change, fingerprint: canonical(change) };
  }

  private async remember(link: CanopyLink, remote: HubRow) {
    this.assertActive();
    const current = await this.db.canopyLinks.get(link.key);
    if (current && current.remoteRevision > remote.revision) throw new Error('A newer Canopy revision was already received in another window. Refresh the pending changes.');
    if (current?.remoteRevision === remote.revision && current.baseline && canonical(current.baseline) !== canonical(remote.payload)) throw new Error('Canopy returned inconsistent content for the same revision. Pending work was preserved.');
    const history = { key: JSON.stringify([link.key, remote.revision]), scope: this.scope, tupleKey: link.key,
      revision: remote.revision, payload: remote.payload, deleted: remote.deleted };
    if (!await this.db.canopyHistory.get(history.key)) await this.db.canopyHistory.add(history);
    this.assertActive();
    await this.db.canopyLinks.put({ ...link, baseline: remote.payload, remoteRevision: remote.revision, archived: remote.deleted });
  }

  private async plan(rows: HubRow[]): Promise<CanopyChange[]> {
    const remoteByKey = new Map(rows.filter(row => row.kind === 'traq-assessment').map(row => [linkKey(this.scope, row), row]));
    const links = await this.db.canopyLinks.where('scope').equals(this.scope).toArray();
    const known = new Set(links.map(link => link.key));
    for (const [key, row] of remoteByKey) {
      if (!known.has(key)) links.push({ ...row, key, scope: this.scope,
        localId: typeof row.payload?.assessment?.id === 'string' ? row.payload.assessment.id : '', remoteRevision: 0 });
    }
    const planned: CanopyChange[] = [];
    const converged: Array<{ link: CanopyLink; row: HubRow }> = [];
    for (const link of links) {
      this.assertActive();
      const remote = remoteByKey.get(link.key);
      const local = await this.payload(link.localId, link.baseline);
      try {
        if (local) validatePayload(local);
        if (remote) validatePayload(remote.payload);
        if (remote && remote.payload.assessment.id !== link.localId) throw new Error('Remote assessment identity changed; review on the source device.');
      } catch (error) { planned.push(this.change(link, local, remote, 'blocked', message(error))); continue; }
      if (remote?.deleted) {
        if (!link.archived || remote.revision !== link.remoteRevision) planned.push(this.change(link, local, remote, 'archive', 'Canopy archived this record. Approval archives only the connection; the saved assessment and media stay on this device.'));
        continue;
      }
      if (link.archived) continue;
      if (!known.has(link.key) && local) {
        planned.push(this.change(link, local, remote, 'blocked', 'This remote source uses an assessment ID already present on this device. No local record was adopted or overwritten.'));
        continue;
      }
      if (!local) {
        if (known.has(link.key)) planned.push(this.change(link, null, remote, 'blocked', 'The connected local assessment is missing. Restore its backup before continuing; remote records were not deleted.'));
        else if (remote) planned.push(this.change(link, null, remote, 'incoming'));
        continue;
      }
      if (remote && canonical(local) === canonical(remote.payload)) { converged.push({ link, row: remote }); continue; }
      if (!remote) {
        if (link.remoteRevision) planned.push(this.change(link, local, undefined, 'blocked', 'A previously connected document was not returned. Nothing was deleted or recreated.'));
        else planned.push(this.change(link, local, undefined, 'outgoing'));
        continue;
      }
      const base = link.baseline && canonical(link.baseline);
      const localChanged = !base || canonical(local) !== base;
      const remoteChanged = !base || canonical(remote.payload) !== base;
      if (localChanged && remoteChanged) planned.push(this.change(link, local, remote, 'conflict', 'Both versions changed. Review complete content and choose which version to send or receive.'));
      else if (localChanged) planned.push(this.change(link, local, remote, 'outgoing'));
      else if (remoteChanged) planned.push(this.change(link, local, remote, 'incoming', local.assessment.status === 'complete' ? 'Completed assessment preserved. Incoming edits remain in review; they cannot overwrite its history.' : undefined));
      else converged.push({ link, row: remote });
    }
    this.assertActive();
    await this.db.transaction('rw', this.db.canopyChanges, this.db.canopyLinks, this.db.canopyHistory, async () => {
      this.assertActive();
      await this.db.canopyChanges.where('scope').equals(this.scope).delete();
      await this.db.canopyChanges.bulkPut(planned);
      for (const { link, row } of converged) await this.remember(link, row);
    });
    return planned;
  }

  private async apply(change: CanopyChange, choice?: Approval['choice']) {
    this.assertActive();
    const link = await this.db.canopyLinks.get(change.key) || {
      ...change.tuple, key: change.key, scope: this.scope, localId: change.localId, remoteRevision: 0,
    };
    const current = await this.payload(change.localId, link.baseline);
    if (canonical(current) !== canonical(change.local)) throw new Error('Assessment changed after preview. Review the refreshed changes before approving.');
    const outgoing = change.direction === 'outgoing' || (change.direction === 'conflict' && choice === 'local');
    if (outgoing) {
      if (!current) throw new Error('Assessment no longer exists.');
      validatePayload(current);
      this.assertActive();
      const result = await this.transport.put(this.account.projectId, change.tuple, change.expectedRevision, current, false);
      this.assertActive();
      if (result.status === 'conflict') throw new Error('Canopy changed after preview. Run sync again to review the conflict.');
      if (!['applied', 'unchanged'].includes(result.status) || result.record.project_id !== this.account.projectId
        || result.record.kind !== 'traq-assessment' || !Number.isSafeInteger(result.record.revision) || result.record.revision < 1
        || tupleKey(result.record) !== tupleKey(change.tuple) || result.record.deleted || canonical(result.record.payload) !== canonical(current)) throw new Error('Canopy returned an invalid acknowledgement. Pending work was preserved.');
      // Acknowledge only the submitted snapshot. Any edit during the request remains a difference from this baseline.
      await this.db.transaction('rw', this.db.canopyLinks, this.db.canopyHistory, this.db.canopyChanges, async () => {
        await this.remember(link, result.record);
        await this.db.canopyChanges.delete(change.key);
      });
      const latest = await this.payload(change.localId, current);
      if (canonical(latest) !== canonical(current)) await this.db.canopyChanges.put(this.change(link, latest, result.record, 'outgoing', 'New local edits remain pending after the previous upload.'));
      return;
    }
    if (!change.remote) throw new Error('No incoming version to apply.');
    if (change.direction === 'blocked') throw new Error(change.reason || 'This document requires attention.');
    if (change.direction === 'conflict' && choice !== 'remote') throw new Error('Choose the local or Canopy version for this conflict.');
    // Revalidate at the point of receipt, not only at the beginning of a potentially long batch.
    // A read-only recipient must not need edit permission merely to verify an incoming version.
    const freshRemote = (await this.list()).find(row => tupleKey(row) === tupleKey(change.tuple));
    if (!freshRemote || freshRemote.revision !== change.remote.revision || freshRemote.deleted !== change.remote.deleted
      || canonical(freshRemote.payload) !== canonical(change.remote.payload)) throw new Error('Canopy changed after preview. Refresh before receiving or archiving this version.');
    this.assertActive();
    if (change.direction === 'archive') {
      if (choice !== 'archive') throw new Error('Archiving a connection requires review.');
      await this.db.transaction('rw', this.db.canopyLinks, this.db.canopyHistory, this.db.canopyChanges, async () => {
        await this.remember(link, change.remote!);
        await this.db.canopyChanges.delete(change.key);
      });
      return;
    }
    if (current?.assessment.status === 'complete') throw new Error('Completed assessment preserved. Incoming edits stay in review; no historical record was overwritten.');
    const decoded = deserializeAssessment(change.remote.payload);
    await this.db.transaction('rw', [this.db.assessments, this.db.media, this.db.canopyLinks, this.db.canopyHistory, this.db.canopyChanges], async () => {
      this.assertActive();
      const fresh = await this.payload(change.localId, link.baseline);
      if (canonical(fresh) !== canonical(change.local)) throw new Error('Assessment changed after preview. Nothing was overwritten.');
      // Every media id belongs exclusively to this assessment. Preserve all other saved attachments.
      for (const item of decoded.media) {
        const existing = await this.db.media.get(item.id);
        if (existing && existing.assessmentId !== decoded.assessment.id) throw new Error('Incoming media identity belongs to another assessment.');
      }
      const oldMedia = await this.db.media.where('assessmentId').equals(change.localId).toArray();
      const incomingIds = new Set(decoded.media.map(item => item.id));
      if (oldMedia.some(item => !incomingIds.has(item.id))) throw new Error('Incoming version removes saved attachments. Review on the source device; all local photos were preserved.');
      if (link.baseline && !await this.db.canopyHistory.get(JSON.stringify([link.key, link.remoteRevision]))) {
        await this.db.canopyHistory.add({ key: JSON.stringify([link.key, link.remoteRevision]), scope: this.scope, tupleKey: link.key, revision: link.remoteRevision, payload: link.baseline, deleted: false });
      }
      await this.db.assessments.put(decoded.assessment);
      await this.db.media.bulkPut(decoded.media);
      await this.remember(link, change.remote!);
      await this.db.canopyChanges.delete(change.key);
    });
  }

  run(mode: SyncMode, approvals?: Approval[]): Promise<void> {
    if (this.running) return this.running;
    const work = this.exchange(mode, approvals);
    this.running = work.finally(() => { this.running = null; });
    return this.running;
  }
  private async exchange(mode: SyncMode, approvals?: Approval[]) {
    this.assertActive();
    try {
      const rows = await this.list();
      const planned = await this.plan(rows);
      const chosen = approvals ? new Map(approvals.map(item => [item.key, item])) : null;
      if (chosen) {
        for (const approval of chosen.values()) {
          const current = planned.find(item => item.key === approval.key);
          if (!current || current.fingerprint !== approval.fingerprint) throw new Error('Preview expired because a local or Canopy revision changed. Review and select the refreshed changes.');
        }
      }
      for (const change of planned) {
        const approval = chosen?.get(change.key);
        if (chosen && !approval) continue;
        if (!chosen && (mode === 'reviewed' || change.reason || !['outgoing', 'incoming'].includes(change.direction))) continue;
        try { await this.apply(change, approval?.choice); }
        catch (error) {
          this.assertActive();
          await this.db.canopyChanges.update(change.key, { error: message(error) });
        }
      }
      this.assertActive();
      const remaining = await this.db.canopyChanges.where('scope').equals(this.scope).toArray();
      const errors = remaining.filter(item => item.error);
      if (errors.length) throw new Error(`${errors.length} document(s) still need attention. Open their pending details; saved data is unchanged.`);
      await this.db.canopyMeta.put({ id: this.scope + ':lastExchange', value: new Date().toISOString() });
      await this.db.canopyMeta.put({ id: this.scope + ':error', value: '' });
    } catch (error) {
      if (this.active) await this.db.canopyMeta.put({ id: this.scope + ':error', value: message(error) });
      throw error;
    }
  }
}
