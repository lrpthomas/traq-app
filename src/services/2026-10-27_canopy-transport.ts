import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { CanopyTransport, HubPage } from './2026-10-27_canopy-contract';

export function createCanopyClient(url: string, publicKey: string) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(endpoint.hostname))) throw new Error('Use HTTPS for the Canopy connection.');
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new Error('Enter the Supabase project URL without a path or credentials.');
  if (!publicKey || publicKey.startsWith('sb_secret_')) throw new Error('Use the public publishable or anon client key, never a server key.');
  if (publicKey.includes('.')) {
    try {
      const claims = JSON.parse(atob(publicKey.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (claims.role !== 'anon') throw new Error('wrong role');
    } catch { throw new Error('Use the public publishable or anon client key, never a server key.'); }
  } else if (!publicKey.startsWith('sb_publishable_')) throw new Error('A public Supabase client key is required.');
  // Independent client; never discovers a TRAQ callback or stores a password/session in our metadata.
  // Sessions deliberately last for this app run only. Restart requires an explicit Canopy login.
  return createClient(endpoint.origin, publicKey, { auth: { persistSession: false, autoRefreshToken: true,
    detectSessionInUrl: false, storageKey: 'traq-canopy-explicit-session' } });
}

export function canopyTransport(client: SupabaseClient, userId: string): CanopyTransport {
  const check = async () => {
    const { data, error } = await client.auth.getUser();
    if (error || data.user?.id !== userId) throw new Error('Canopy session expired or changed. Reconnect the selected account.');
  };
  const failure = () => new Error('Canopy exchange is unavailable or access was denied. Check the backend setup and project permissions; pending work is preserved.');
  return {
    async list(projectId, afterId) {
      await check();
      const { data, error } = await client.rpc('app_sync_list', { p_project_id: projectId, p_after_id: afterId, p_limit: 50 });
      if (error) throw failure();
      return data as HubPage;
    },
    async put(projectId, tuple, revision, payload, deleted) {
      await check();
      const { data, error } = await client.rpc('app_sync_put', {
        p_project_id: projectId, p_source_app: tuple.source_app, p_source_namespace: tuple.source_namespace,
        p_source_record_id: tuple.source_record_id, p_kind: 'traq-assessment', p_expected_revision: revision,
        p_payload: payload, p_deleted: deleted,
      });
      if (error || !data?.record) throw failure();
      return data;
    },
  };
}
