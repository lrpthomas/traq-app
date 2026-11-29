'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { liveQuery } from 'dexie';
import type { SupabaseClient } from '@supabase/supabase-js';
import { db } from '@/lib/db';
import { CanopySyncEngine } from '@/services/2026-10-27_canopy-sync';
import { createCanopyClient, canopyTransport } from '@/services/2026-10-27_canopy-transport';
import { canonical, scopeKey, type CanopyConfig, type SyncMode, type Approval } from '@/services/2026-10-27_canopy-contract';

interface Project { id: string; name: string }
interface CanopyContextValue {
  config: CanopyConfig | null; connected: boolean; scope: string | null; busy: boolean; error: string;
  projects: Project[]; connect(url: string, key: string, email: string, password: string): Promise<void>;
  disconnect(): Promise<void>; selectProject(id: string): Promise<void>; setMode(mode: SyncMode): Promise<void>;
  include(ids: string[]): Promise<void>; run(approvals?: Approval[]): Promise<void>;
}
const CanopyContext = createContext<CanopyContextValue | null>(null);

export function CanopyProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<CanopyConfig | null>(null);
  const configRef = useRef<CanopyConfig | null>(null);
  const clientRef = useRef<SupabaseClient | null>(null);
  const engineRef = useRef<CanopySyncEngine | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);
  const [connected, setConnected] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const saveConfig = useCallback(async (value: CanopyConfig) => {
    await db.canopyConfig.put(value);
    configRef.current = value;
    setConfig(value);
  }, []);
  const pause = useCallback(() => {
    generation.current++;
    engineRef.current?.invalidate();
    engineRef.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setBusy(false);
  }, []);
  useEffect(() => {
    let mounted = true;
    void db.canopyConfig.get('connection').then(async existing => {
      const value: CanopyConfig = existing || { id: 'connection', namespace: crypto.randomUUID(), mode: 'manual',
        url: process.env.NEXT_PUBLIC_CANOPY_SUPABASE_URL || '', publicKey: process.env.NEXT_PUBLIC_CANOPY_SUPABASE_ANON_KEY || '' };
      if (!existing) await db.canopyConfig.put(value);
      if (mounted) { configRef.current = value; setConfig(value); }
    }).catch(() => { if (mounted) setError('Canopy setup could not be read from this device.'); });
    return () => { mounted = false; pause(); void clientRef.current?.auth.stopAutoRefresh(); };
  }, [pause]);

  const run = useCallback(async (approvals?: Approval[]) => {
    const engine = engineRef.current;
    if (!engine) { setError('Connect a Canopy account and select a project first.'); return; }
    if (!navigator.onLine) { setError('Offline. Saved changes stay pending on this device.'); return; }
    const ticket = generation.current;
    setBusy(true); setError('');
    try { await engine.run(configRef.current?.mode || 'manual', approvals); }
    catch (failure) {
      if (ticket === generation.current) {
        const notice = failure instanceof Error ? failure.message : 'Canopy exchange failed.';
        if (notice.includes('Canopy session expired or changed')) { pause(); setConnected(false); setProjects([]); }
        setError(notice);
      }
    }
    finally { if (ticket === generation.current) setBusy(false); }
  }, [pause]);

  const schedule = useCallback(() => {
    if (!engineRef.current || configRef.current?.mode === 'manual' || !navigator.onLine) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; void run(); }, 2000);
  }, [run]);
  useEffect(() => {
    // Observe committed local changes, including attachments and explicit inclusion. No polling of unsaved form state.
    let previous = '';
    const subscription = liveQuery(async () => {
      const assessments = await db.assessments.toArray();
      const media = await db.media.toArray();
      const links = await db.canopyLinks.toArray();
      const intents = await db.canopyMeta.where('id').startsWith('dirty:').toArray();
      return canonical({ assessments, media: media.map(({ blob, ...item }) => ({ ...item, size: blob.size })),
        links: links.map(link => [link.key, link.localId]), intents });
    }).subscribe({ next: value => { if (value !== previous) { previous = value; schedule(); } }, error: () => setError('Canopy cannot observe saved changes. Use Sync now after storage is available.') });
    window.addEventListener('online', schedule);
    const interval = setInterval(schedule, 60_000);
    return () => { subscription.unsubscribe(); window.removeEventListener('online', schedule); clearInterval(interval); };
  }, [schedule]);

  const connect = useCallback(async (url: string, key: string, email: string, password: string) => {
    pause(); setConnected(false); setProjects([]); setError('');
    const ticket = generation.current;
    const previous = clientRef.current;
    clientRef.current = null;
    if (previous) { await previous.auth.stopAutoRefresh(); await previous.auth.signOut({ scope: 'local' }); }
    try {
      const client = createCanopyClient(url.trim(), key.trim());
      const { data, error: authError } = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (ticket !== generation.current) { await client.auth.signOut({ scope: 'local' }); return; }
      if (authError || !data.user) throw new Error('Canopy sign-in failed. Check the account and credentials.');
      const { data: available, error: listError } = await client.from('projects').select('id,name').order('name');
      if (ticket !== generation.current) { await client.auth.signOut({ scope: 'local' }); return; }
      if (listError) { await client.auth.signOut({ scope: 'local' }); throw new Error('Signed in, but Canopy projects could not be loaded.'); }
      clientRef.current = client;
      const existing = configRef.current!;
      await saveConfig({ ...existing, url: new URL(url).origin, publicKey: key.trim(), userId: data.user.id, email: data.user.email,
        projectId: undefined, projectName: undefined });
      if (ticket !== generation.current) { await client.auth.signOut({ scope: 'local' }); return; }
      setProjects((available || []) as Project[]); setConnected(true);
      // Selection is explicit each login. A new identity never automatically adopts the prior project/queue.
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Canopy sign-in failed.'); }
  }, [pause, saveConfig]);

  const disconnect = useCallback(async () => {
    pause(); setConnected(false); setProjects([]);
    const client = clientRef.current; clientRef.current = null;
    if (client) { await client.auth.stopAutoRefresh(); await client.auth.signOut({ scope: 'local' }); }
    setError('');
  }, [pause]);
  const selectProject = useCallback(async (id: string) => {
    pause();
    const ticket = generation.current;
    const project = projects.find(item => item.id === id);
    const current = configRef.current;
    if (!project || !current?.userId || !clientRef.current) return;
    await saveConfig({ ...current, projectId: project.id, projectName: project.name });
    if (ticket !== generation.current || !clientRef.current) return;
    engineRef.current = new CanopySyncEngine(db, { endpoint: current.url, userId: current.userId, projectId: id }, canopyTransport(clientRef.current, current.userId), current.namespace);
    schedule();
  }, [pause, projects, saveConfig, schedule]);
  const setMode = useCallback(async (mode: SyncMode) => {
    if (!configRef.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await saveConfig({ ...configRef.current, mode });
    schedule();
  }, [saveConfig, schedule]);
  const include = useCallback(async (ids: string[]) => {
    try {
      if (!engineRef.current) throw new Error('Connect an account and select a project first.');
      await engineRef.current.include(ids); setError(''); schedule();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Assessments could not be connected.'); }
  }, [schedule]);
  const scope = connected && config?.userId && config.projectId ? scopeKey({ endpoint: config.url, userId: config.userId, projectId: config.projectId }) : null;
  return <CanopyContext.Provider value={{ config, connected, scope, busy, error, projects, connect, disconnect, selectProject, setMode, include, run }}>{children}</CanopyContext.Provider>;
}

export function useCanopy() {
  const context = useContext(CanopyContext);
  if (!context) throw new Error('CanopyProvider is required.');
  return context;
}
