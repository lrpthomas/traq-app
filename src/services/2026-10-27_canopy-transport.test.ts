import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canopyTransport, createCanopyClient } from './2026-10-27_canopy-transport';
import type { CanopyPayload } from './2026-10-27_canopy-contract';

describe('explicit Canopy RPC transport', () => {
  it('uses exact RPC parameters and checks the separate Canopy identity on every operation', async () => {
    const page = { records: [], hasMore: false, nextAfterId: null };
    const rpc = vi.fn().mockResolvedValueOnce({ data: page, error: null }).mockResolvedValueOnce({ data: { status: 'applied', record: { id: 'row' } }, error: null });
    const getUser = vi.fn().mockResolvedValue({ data: { user: { id: 'canopy-user' } }, error: null });
    const transport = canopyTransport({ rpc, auth: { getUser } } as unknown as SupabaseClient, 'canopy-user');
    const tuple = { source_app: 'traq' as const, source_namespace: 'installation', source_record_id: 'opaque-id' };
    const payload: CanopyPayload = { assessment: { id: 'synthetic' }, media: [] };
    expect(await transport.list('project', null)).toEqual(page); await transport.put('project', tuple, 7, payload, false);
    expect(getUser).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(1, 'app_sync_list', { p_project_id: 'project', p_after_id: null, p_limit: 50 });
    expect(rpc).toHaveBeenNthCalledWith(2, 'app_sync_put', { p_project_id: 'project', p_source_app: 'traq', p_source_namespace: 'installation', p_source_record_id: 'opaque-id', p_kind: 'traq-assessment', p_expected_revision: 7, p_payload: payload, p_deleted: false });
  });
  it('refuses a changed account before calling the backend and keeps denial details safe', async () => {
    const rpc = vi.fn(), getUser = vi.fn().mockResolvedValue({ data: { user: { id: 'other-user' } }, error: null });
    const transport = canopyTransport({ rpc, auth: { getUser } } as unknown as SupabaseClient, 'canopy-user');
    await expect(transport.list('project', null)).rejects.toThrow('expired or changed');
    expect(rpc).not.toHaveBeenCalled();
    getUser.mockResolvedValue({ data: { user: { id: 'canopy-user' } }, error: null });
    rpc.mockResolvedValue({ error: { message: 'Internal private details' } });
    await expect(transport.list('project', null)).rejects.toThrow('access was denied');
  });
  it('rejects server credentials and insecure remote endpoints before creating a client', () => {
    expect(() => createCanopyClient('https://example.supabase.co', 'sb_secret_synthetic')).toThrow('never a server key');
    expect(() => createCanopyClient('http://example.com', 'sb_publishable_synthetic')).toThrow('HTTPS');
    expect(() => createCanopyClient('https://user:pass@example.com', 'sb_publishable_synthetic')).toThrow('without a path or credentials');
  });
});
