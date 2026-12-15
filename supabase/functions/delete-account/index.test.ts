import {
  createDeleteAccountHandler,
  type DeleteAccountAdminClient,
  type DeleteAccountClient,
  type StorageEntry,
} from './index.ts';

function assertEquals<T>(actual: T, expected: T, msg?: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${msg ? msg + ': ' : ''}expected ${e}, got ${a}`);
  }
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

interface MockState {
  user: { id: string; email?: string } | null;
  authError: { message: string } | null;
  folders: Record<string, StorageEntry[]>;
  listErrorAtPrefix: string | null;
  removeError: { message: string } | null;
  deleteUserError: { message: string } | null;
  removedBatches: string[][];
  deletedUsers: string[];
}

function makeDeps(overrides: Partial<MockState> = {}) {
  const state: MockState = {
    user: { id: 'user-123', email: 'arborist@example.test' },
    authError: null,
    folders: {},
    listErrorAtPrefix: null,
    removeError: null,
    deleteUserError: null,
    removedBatches: [],
    deletedUsers: [],
    ...overrides,
  };

  const userClient: DeleteAccountClient = {
    auth: {
      getUser: async () => ({
        data: { user: state.user },
        error: state.authError,
      }),
    },
  };

  const adminClient: DeleteAccountAdminClient = {
    storage: {
      from: (_bucket: string) => ({
        list: async (path = '', options = { limit: 100, offset: 0 }) => {
          if (state.listErrorAtPrefix !== null && path === state.listErrorAtPrefix) {
            return { data: null, error: { message: 'storage list timeout' } };
          }
          const entries = state.folders[path] ?? [];
          const start = options.offset ?? 0;
          const end = start + (options.limit ?? 100);
          return { data: entries.slice(start, end), error: null };
        },
        remove: async (paths: string[]) => {
          if (state.removeError) {
            return { data: null, error: state.removeError };
          }
          state.removedBatches.push(paths);
          return { data: paths, error: null };
        },
      }),
    },
    auth: {
      admin: {
        deleteUser: async (userId: string) => {
          if (state.deleteUserError) {
            return { data: null, error: state.deleteUserError };
          }
          state.deletedUsers.push(userId);
          return { data: { user: { id: userId } }, error: null };
        },
      },
    },
  };

  const handler = createDeleteAccountHandler({
    createUserClient: async () => userClient,
    createAdminClient: async () => adminClient,
  });

  return { state, handler };
}

Deno.test('OPTIONS returns CORS preflight 200', async () => {
  const { handler } = makeDeps();
  const res = await handler(new Request('http://localhost/delete-account', { method: 'OPTIONS' }));
  assertEquals(res.status, 200);
});

Deno.test('rejects missing or invalid auth header with 401 step=auth', async () => {
  const { handler, state } = makeDeps();
  const res = await handler(
    new Request('http://localhost/delete-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE' }),
    }),
  );
  assertEquals(res.status, 401);
  assertEquals((await res.json()).step, 'auth');
  assertEquals(state.deletedUsers.length, 0);
});

Deno.test('rejects invalid token from getUser with 401 step=auth', async () => {
  const { handler, state } = makeDeps({
    user: null,
    authError: { message: 'JWT expired' },
  });
  const res = await handler(
    new Request('http://localhost/delete-account', {
      method: 'POST',
      headers: { Authorization: 'Bearer expired-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE' }),
    }),
  );
  assertEquals(res.status, 401);
  assertEquals((await res.json()).step, 'auth');
  assertEquals(state.deletedUsers.length, 0);
});

Deno.test('rejects missing confirm=DELETE with 400 step=confirm', async () => {
  const { handler, state } = makeDeps();
  const res = await handler(
    new Request('http://localhost/delete-account', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'delete' }),
    }),
  );
  assertEquals(res.status, 400);
  assertEquals((await res.json()).step, 'confirm');
  assertEquals(state.deletedUsers.length, 0);
});

Deno.test('fails closed with 503 step=storage when listing fails (never deletes auth user)', async () => {
  const { handler, state } = makeDeps({
    listErrorAtPrefix: 'user-123',
  });
  const res = await handler(
    new Request('http://localhost/delete-account', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE' }),
    }),
  );
  assertEquals(res.status, 503);
  assertEquals((await res.json()).step, 'storage');
  assertEquals(state.deletedUsers.length, 0);
});

Deno.test('fails closed with 503 step=storage when batch remove fails (never deletes auth user)', async () => {
  const { handler, state } = makeDeps({
    folders: {
      'user-123': [{ name: 'assess-1', id: null }],
      'user-123/assess-1': [{ name: 'photo.jpg', id: 'obj-1' }],
    },
    removeError: { message: 'storage service unavailable' },
  });
  const res = await handler(
    new Request('http://localhost/delete-account', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE' }),
    }),
  );
  assertEquals(res.status, 503);
  assertEquals((await res.json()).step, 'storage');
  assertEquals(state.deletedUsers.length, 0);
});

Deno.test('returns 500 step=account when auth.admin.deleteUser fails', async () => {
  const { handler, state } = makeDeps({
    folders: {
      'user-123': [{ name: 'assess-1', id: null }],
      'user-123/assess-1': [{ name: 'photo.jpg', id: 'obj-1' }],
    },
    deleteUserError: { message: 'FK constraint violation' },
  });
  const res = await handler(
    new Request('http://localhost/delete-account', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE' }),
    }),
  );
  assertEquals(res.status, 500);
  assertEquals((await res.json()).step, 'account');
  assertEquals(state.removedBatches, [['user-123/assess-1/photo.jpg']]);
});

Deno.test('recursively removes nested user storage objects in batches and deletes user on 200', async () => {
  const manyFiles: StorageEntry[] = Array.from({ length: 125 }, (_, i) => ({
    name: `img-${i}.jpg`,
    id: `obj-${i}`,
  }));
  const { handler, state } = makeDeps({
    folders: {
      'user-123': [
        { name: 'assess-1', id: null },
        { name: 'root-doc.pdf', id: 'obj-root' },
      ],
      'user-123/assess-1': manyFiles,
    },
  });

  const res = await handler(
    new Request('http://localhost/delete-account', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE' }),
    }),
  );

  assertEquals(res.status, 200);
  assertEquals(await res.json(), { deleted: true });
  assertEquals(state.removedBatches.length, 2);
  assertEquals(state.removedBatches[0].length, 100);
  assertEquals(state.removedBatches[1].length, 26);
  assert(
    state.removedBatches[0][0] === 'user-123/root-doc.pdf',
    'Expected root object to be collected',
  );
  assertEquals(state.deletedUsers, ['user-123']);
});
