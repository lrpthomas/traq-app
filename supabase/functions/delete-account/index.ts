export interface StorageEntry {
  name: string;
  id: string | null;
}

export interface DeleteAccountClient {
  auth: {
    getUser: (jwt?: string) => Promise<{
      data: { user: { id: string; email?: string } | null };
      error: { message: string } | null;
    }>;
  };
}

export interface DeleteAccountAdminClient {
  storage: {
    from: (bucket: string) => {
      list: (
        path?: string,
        options?: { limit?: number; offset?: number },
      ) => Promise<{
        data: StorageEntry[] | null;
        error: { message: string } | null;
      }>;
      remove: (paths: string[]) => Promise<{
        data: unknown;
        error: { message: string } | null;
      }>;
    };
  };
  auth: {
    admin: {
      deleteUser: (userId: string) => Promise<{
        data: unknown;
        error: { message: string } | null;
      }>;
    };
  };
}

export interface DeleteAccountDeps {
  createUserClient: (authHeader: string) => Promise<DeleteAccountClient>;
  createAdminClient: () => Promise<DeleteAccountAdminClient>;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const BUCKET_NAME = 'assessments';
const LIST_PAGE_SIZE = 100;
const REMOVE_BATCH_SIZE = 100;

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  });
}

async function createDefaultUserClient(authHeader: string): Promise<DeleteAccountClient> {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anonKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_ANON_KEY');
  }
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  return createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as DeleteAccountClient;
}

async function createDefaultAdminClient(): Promise<DeleteAccountAdminClient> {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceRoleKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as DeleteAccountAdminClient;
}

/**
 * Recursively collect every storage object path under `${userId}/...`
 * in the `assessments` bucket.
 */
export async function collectUserStoragePaths(
  adminClient: DeleteAccountAdminClient,
  userId: string,
): Promise<string[]> {
  const bucket = adminClient.storage.from(BUCKET_NAME);
  const paths: string[] = [];
  const queue: string[] = [userId];

  while (queue.length > 0) {
    const prefix = queue.shift()!;
    let offset = 0;

    while (true) {
      const { data, error } = await bucket.list(prefix, {
        limit: LIST_PAGE_SIZE,
        offset,
      });
      if (error) {
        throw new Error(`Failed to list storage objects: ${error.message}`);
      }

      const entries = data ?? [];
      for (const entry of entries) {
        if (!entry.name || entry.name === '.emptyFolderPlaceholder') {
          continue;
        }
        const fullPath = `${prefix}/${entry.name}`;
        // Supabase Storage returns id === null for virtual subdirectories.
        if (entry.id === null) {
          queue.push(fullPath);
        } else {
          paths.push(fullPath);
        }
      }

      if (entries.length < LIST_PAGE_SIZE) {
        break;
      }
      offset += LIST_PAGE_SIZE;
    }
  }

  return paths;
}

async function removeStoragePathsInBatches(
  adminClient: DeleteAccountAdminClient,
  paths: string[],
): Promise<void> {
  if (paths.length === 0) return;
  const bucket = adminClient.storage.from(BUCKET_NAME);

  for (let i = 0; i < paths.length; i += REMOVE_BATCH_SIZE) {
    const batch = paths.slice(i, i + REMOVE_BATCH_SIZE);
    const { error } = await bucket.remove(batch);
    if (error) {
      throw new Error(`Failed to remove storage objects: ${error.message}`);
    }
  }
}

export function createDeleteAccountHandler(
  deps: DeleteAccountDeps = {
    createUserClient: createDefaultUserClient,
    createAdminClient: createDefaultAdminClient,
  },
) {
  return async function handleDeleteAccount(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { status: 200, headers: CORS_HEADERS });
    }

    if (req.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed', step: 'method' }, 405);
    }

    // Step 1: auth
    const authHeader = req.headers.get('Authorization') ?? req.headers.get('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ') || authHeader.slice(7).trim() === '') {
      return jsonResponse({ error: 'Missing or invalid authorization token', step: 'auth' }, 401);
    }

    let userClient: DeleteAccountClient;
    try {
      userClient = await deps.createUserClient(authHeader);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to initialize auth client';
      return jsonResponse({ error: message, step: 'auth' }, 500);
    }

    const token = authHeader.slice(7).trim();
    const { data: userData, error: userError } = await userClient.auth.getUser(token);
    if (userError || !userData?.user?.id) {
      return jsonResponse(
        { error: userError?.message || 'Unauthorized', step: 'auth' },
        401,
      );
    }
    const userId = userData.user.id;

    // Step 2: confirm
    let body: { confirm?: unknown } | null = null;
    try {
      body = await req.json();
    } catch {
      body = null;
    }
    if (!body || body.confirm !== 'DELETE') {
      return jsonResponse(
        { error: 'Explicit confirmation required: send { "confirm": "DELETE" }', step: 'confirm' },
        400,
      );
    }

    // Step 3: storage (assessments bucket) — fail-closed before account deletion
    let adminClient: DeleteAccountAdminClient;
    try {
      adminClient = await deps.createAdminClient();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to initialize admin client';
      return jsonResponse({ error: message, step: 'storage' }, 503);
    }

    try {
      const objectPaths = await collectUserStoragePaths(adminClient, userId);
      await removeStoragePathsInBatches(adminClient, objectPaths);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to remove user storage objects';
      return jsonResponse({ error: message, step: 'storage' }, 503);
    }

    // Step 4: account
    try {
      const { error: deleteError } = await adminClient.auth.admin.deleteUser(userId);
      if (deleteError) {
        return jsonResponse(
          { error: deleteError.message || 'Failed to delete user account', step: 'account' },
          500,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete user account';
      return jsonResponse({ error: message, step: 'account' }, 500);
    }

    return jsonResponse({ deleted: true }, 200);
  };
}

if (import.meta.main) {
  Deno.serve(createDeleteAccountHandler());
}
