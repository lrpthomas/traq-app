'use client';

import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db';
import { useCanopy } from '@/contexts/2026-10-27_CanopyContext';
import { changedPaths, type Approval, type CanopyChange, type CanopyMeta, type SyncMode } from '@/services/2026-10-27_canopy-contract';
import { exportFile } from '@/lib/2026-10-20_file-export';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

function reviewValue(value: unknown): string {
  if (typeof value === 'string' && (value.length > 400 || value.startsWith('data:'))) return `${value.slice(0, 120)}… (${value.length} characters; full value in review export)`;
  if (value && typeof value === 'object') return Array.isArray(value) ? `${value.length} item(s); full values in review export` : 'Structured content; full values in review export';
  return value === undefined ? '(absent)' : JSON.stringify(value);
}
function atPath(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => current && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined, value);
}

export function CanopyControls() {
  const canopy = useCanopy();
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [approved, setApproved] = useState<Record<string, Approval>>({});
  const [exportError, setExportError] = useState('');
  const saved = useLiveQuery(() => db.assessments.toArray(), [], []);
  const links = useLiveQuery(() => db.canopyLinks.toArray(), [], []);
  const recoveries = useLiveQuery(() => db.canopyHistory.where('scope').equals('editor-recovery').toArray(), [], []);
  const pending = useLiveQuery(async (): Promise<CanopyChange[]> => canopy.scope ? await db.canopyChanges.where('scope').equals(canopy.scope).toArray() : [], [canopy.scope], []);
  const last = useLiveQuery(async (): Promise<CanopyMeta | undefined> => canopy.scope ? await db.canopyMeta.get(canopy.scope + ':lastExchange') : undefined, [canopy.scope]);
  const connectedIds = new Set(links.map(link => link.localId));
  const available = saved.filter(assessment => !connectedIds.has(assessment.id));
  const selectedApprovals = pending.flatMap(change => {
    const selection = approved[change.key];
    return selection?.fingerprint === change.fingerprint ? [selection] : [];
  });
  const toggle = (change: CanopyChange, checked: boolean) => setApproved(previous => {
    const next = { ...previous };
    if (checked) next[change.key] = { key: change.key, fingerprint: change.fingerprint,
      choice: change.direction === 'archive' ? 'archive' : change.direction === 'outgoing' ? 'local' : change.direction === 'incoming' ? 'remote' : undefined };
    else delete next[change.key];
    return next;
  });
  return <Card>
    <CardHeader>
      <CardTitle>CanopyGIS connection</CardTitle>
      <CardDescription>Exchange complete assessments, field values, sketches, and attachments with a selected Canopy project. Your TRAQ sign-in is separate.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      <p role="status" className="text-sm">{canopy.connected ? `Signed in to Canopy as ${canopy.config?.email || 'selected account'}${canopy.config?.projectName ? ` · ${canopy.config.projectName}` : ' · Select a project'}` : 'Disconnected. Saved assessments and pending changes remain on this device.'}</p>
      {!canopy.connected && <form className="space-y-3" onSubmit={async event => {
        event.preventDefault(); setSigningIn(true);
        try { await canopy.connect(url || canopy.config?.url || '', key || canopy.config?.publicKey || '', email, password); }
        finally { setPassword(''); setSigningIn(false); }
      }}>
        <details>
          <summary className="cursor-pointer text-sm">Canopy backend setup</summary>
          <label className="block text-sm mt-2">Supabase project URL<Input value={url || canopy.config?.url || ''} onChange={event => setUrl(event.target.value)} placeholder="https://your-project.supabase.co" /></label>
          <label className="block text-sm mt-2">Public publishable or anon key<Input value={key || canopy.config?.publicKey || ''} onChange={event => setKey(event.target.value)} autoComplete="off" /></label>
          <p className="text-xs text-muted-foreground">The Canopy backend must have the app exchange installed. Never enter a server or service-role key.</p>
        </details>
        <label className="block text-sm">Canopy email<Input type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" required /></label>
        <label className="block text-sm">Canopy password<Input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" required /></label>
        <Button type="submit" disabled={signingIn || !canopy.config}>{signingIn ? 'Connecting…' : 'Connect Canopy account'}</Button>
        <p className="text-xs text-muted-foreground">Sign in again after restarting the app. Passwords and session tokens are not stored in the connection settings or exports.</p>
      </form>}
      {canopy.connected && <>
        <label className="block text-sm">Project
          <select className="w-full border rounded p-2 bg-background" aria-label="Canopy project" value={canopy.config?.projectId || ''} disabled={canopy.busy} onChange={event => { setApproved({}); setSelected([]); void canopy.selectProject(event.target.value); }}>
            <option value="">Choose an accessible project</option>
            {canopy.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        {!canopy.projects.length && <p className="text-sm">This account has no accessible projects.</p>}
        <Button variant="outline" onClick={() => { setApproved({}); void canopy.disconnect(); }}>Disconnect</Button>
      </>}
      <label className="block text-sm">Sync mode
        <select className="w-full border rounded p-2 bg-background" aria-label="Canopy sync mode" value={canopy.config?.mode || 'manual'} disabled={!canopy.config || canopy.busy} onChange={event => { setApproved({}); void canopy.setMode(event.target.value as SyncMode); }}>
          <option value="manual">Manual — Sync now</option>
          <option value="auto">Automatic when online</option>
          <option value="reviewed">Reviewed — select changes before applying</option>
        </select>
      </label>
      <p className="text-xs text-muted-foreground">Automatic exchanges only connected assessments. Conflicts, archived records and edits to completed assessments always need review. Manual mode never starts a transfer on reconnect.</p>
      {canopy.scope && <>
        <p className="text-sm">{links.filter(link => link.scope === canopy.scope && !link.archived).length} connected · {pending.length} pending in last preview · {pending.filter(change => change.direction === 'conflict').length} conflicts</p>
        <Button onClick={() => { setApproved({}); void canopy.run(); }} disabled={canopy.busy}>{canopy.busy ? 'Exchanging…' : canopy.config?.mode === 'reviewed' ? 'Preview changes' : 'Sync now'}</Button>
        {last && <p className="text-xs text-muted-foreground">Last successful exchange: {new Date(last.value).toLocaleString()}. Pending review items are listed below.</p>}
        <details>
          <summary className="cursor-pointer">Choose saved assessments to connect ({available.length})</summary>
          <p className="text-xs my-2">Only selected records join this account and project. Existing connections to other projects stay paused.</p>
          {available.map(assessment => <label key={assessment.id} className="flex gap-2 my-2 text-sm">
            <input type="checkbox" checked={selected.includes(assessment.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, assessment.id] : previous.filter(id => id !== assessment.id))} />
            {assessment.header.client || 'Untitled'} · {assessment.header.treeNo || assessment.id} · {assessment.status}
          </label>)}
          <Button variant="outline" disabled={!selected.length || canopy.busy} onClick={async () => { await canopy.include(selected); setSelected([]); }}>Connect selected assessments</Button>
        </details>
      </>}
      {!!pending.length && <div className="space-y-3">
        {pending.map(change => {
          const paths = changedPaths(change.local, change.remote?.payload);
          const selection = approved[change.key];
          const checked = selection?.fingerprint === change.fingerprint;
          const completeIncoming = change.local?.assessment.status === 'complete' && change.direction === 'incoming';
          return <section key={change.key} className="border rounded p-3 space-y-2">
            <label className="flex gap-2 text-sm font-medium">
              <input type="checkbox" aria-label={`Select ${change.tuple.source_record_id}`} checked={checked} disabled={change.direction === 'blocked' || completeIncoming || canopy.busy} onChange={event => toggle(change, event.target.checked)} />
              {change.direction} · {String(change.local?.assessment.id || change.remote?.payload?.assessment?.id || change.tuple.source_record_id)}
            </label>
            <p className="text-xs">Canopy revision {change.remote?.revision || 0} · {change.tuple.source_app}</p>
            {change.reason && <p className="text-sm">{change.reason}</p>}
            {change.error && <p className="text-sm text-red-600" role="alert">{change.error}</p>}
            {change.direction === 'conflict' && checked && <label className="block text-sm">Resolve selected conflict
              <select aria-label={`Resolve ${change.tuple.source_record_id}`} className="w-full border rounded p-2 bg-background" value={selection.choice || ''} onChange={event => setApproved(previous => ({ ...previous, [change.key]: { ...selection, choice: event.target.value as Approval['choice'] } }))}>
                <option value="">Choose after reviewing</option><option value="local">Send this local version</option>
                {change.local?.assessment.status !== 'complete' && <option value="remote">Receive this Canopy version</option>}
              </select>
            </label>}
            <details><summary className="text-sm cursor-pointer">Review {paths.length} changed field paths</summary>
              <dl className="text-xs space-y-2 my-2 break-words">{paths.map(path => <div key={path}><dt className="font-semibold">{path}</dt><dd>Local: {reviewValue(atPath(change.local, path))}</dd><dd>Canopy: {reviewValue(atPath(change.remote?.payload, path))}</dd></div>)}</dl>
            </details>
            <Button size="sm" variant="outline" onClick={async () => {
              try { await exportFile({ filename: `${new Date().toISOString().slice(0, 10)}_canopy-review.json`, mimeType: 'application/json', data: JSON.stringify({ source: change.tuple, local: change.local, canopy: change.remote, reason: change.reason }, null, 2) }); setExportError(''); }
              catch { setExportError('Review export could not be opened. Pending changes are still saved.'); }
            }}>Export complete review with attachments</Button>
          </section>;
        })}
        <Button disabled={canopy.busy || !selectedApprovals.length || selectedApprovals.some(item => !item.choice)} onClick={async () => { await canopy.run(selectedApprovals); setApproved({}); }}>Apply selected changes ({selectedApprovals.length})</Button>
      </div>}
      {(canopy.error || exportError) && <p role="alert" className="text-sm text-red-600">{canopy.error || exportError}</p>}
      {!!recoveries.length && <details>
        <summary className="cursor-pointer">Saved editor recovery copies ({recoveries.length})</summary>
        <p className="text-sm my-2">These preserve unsaved editor changes when a newer record arrived. Compare the full copy before changing the current assessment.</p>
        {recoveries.map(recovery => <div key={recovery.key} className="my-2 text-sm">
          <p>{String(recovery.payload.assessment.id)} · {String(recovery.payload.assessment.updatedAt)}</p>
          <Button size="sm" variant="outline" onClick={async () => {
            try { await exportFile({ filename: `${new Date().toISOString().slice(0, 10)}_editor-recovery.json`, mimeType: 'application/json', data: JSON.stringify(recovery.payload, null, 2) }); }
            catch { setExportError('Recovery copy could not be exported. It remains saved on this device.'); }
          }}>Export recovery copy</Button>
        </div>)}
      </details>}
    </CardContent>
  </Card>;
}
