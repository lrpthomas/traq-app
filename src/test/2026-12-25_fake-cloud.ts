/**
 * In-memory stand-in for the Supabase project, for upload tests. It applies the
 * assessment policies in .project/schemas/rls-policies.sql to whoever is signed
 * in when a request arrives, the way Postgres does: a write that a USING clause
 * hides touches no rows and reports no error; a row that fails WITH CHECK, or an
 * upsert over a row the account may not update, is an error. Synthetic data only.
 */

type Row = Record<string, unknown>;
type Role = 'owner' | 'admin' | 'editor' | 'viewer';
type Method = 'select' | 'upsert' | 'insert' | 'update' | 'delete';
export type CloudCall = { table: string; method: Method; as: string | null };
type Result = { data: unknown; error: { message: string; code?: string } | null };

const RLS_ERROR = { code: '42501', message: 'new row violates row-level security policy' };
const CHILD_TABLES = ['assessment_targets', 'assessment_risk_rows', 'assessment_mitigations'];

export class FakeCloud {
  /** The signed-in account, or null when signed out or expired. */
  session: string | null = null;
  members: Array<{ team: string; user: string; role: Role }> = [];
  tables: Record<string, Row[]> = {};
  calls: CloudCall[] = [];
  /** Runs while a request is in flight, before the cloud applies it. */
  before: ((call: CloudCall) => void | Promise<void>) | null = null;
  /** Runs after the cloud applied a request, before the app hears back. */
  after: ((call: CloudCall) => void | Promise<void>) | null = null;
  /** Return an error to fail a request without applying it. */
  fail: ((call: CloudCall) => { message: string } | null) | null = null;

  reset(): void {
    this.session = null;
    this.members = [];
    this.tables = Object.fromEntries(['assessments', ...CHILD_TABLES].map((name) => [name, []]));
    this.calls = [];
    this.before = this.after = this.fail = null;
  }

  row(id: string): Row | undefined {
    return this.tables.assessments.find((row) => row.id === id);
  }

  writes(): CloudCall[] {
    return this.calls.filter((call) => call.method !== 'select');
  }

  private inTeam(row: Row, roles: Role[]): boolean {
    return row.team_id != null &&
      this.members.some((m) => m.team === row.team_id && m.user === this.session && roles.includes(m.role));
  }
  private canSee(row: Row): boolean {
    return this.session !== null &&
      (row.user_id === this.session || this.inTeam(row, ['owner', 'admin', 'editor', 'viewer']));
  }
  private canUpdate(row: Row): boolean {
    return this.session !== null &&
      (row.user_id === this.session || this.inTeam(row, ['owner', 'admin', 'editor']));
  }
  private canManageChild(child: Row): boolean {
    const parent = this.row(child.assessment_id as string);
    return parent !== undefined && this.canUpdate(parent);
  }

  private apply(table: string, method: Method, data: Row | Row[] | null, match: [string, unknown] | null): Result {
    const rows = this.tables[table];
    const isParent = table === 'assessments';
    const matched = match ? rows.filter((row) => row[match[0]] === match[1]) : rows;
    const denied: Result = { data: null, error: RLS_ERROR };

    if (method === 'select') {
      return { data: matched.filter((row) => (isParent ? this.canSee(row) : this.canManageChild(row))), error: null };
    }
    if (method === 'upsert') {
      const next = data as Row;
      if (this.session === null || next.user_id !== this.session) return denied;
      const existing = rows.find((row) => row.id === next.id);
      if (!existing) rows.push({ ...next });
      else if (!this.canUpdate(existing) || !this.canUpdate({ ...existing, ...next })) return denied;
      else Object.assign(existing, next);
      return { data: null, error: null };
    }
    if (method === 'insert') {
      const added = data as Row[];
      if (!added.every((row) => this.canManageChild(row))) return denied;
      rows.push(...added.map((row) => ({ ...row })));
      return { data: null, error: null };
    }
    if (method === 'update') {
      const allowed = matched.filter((row) => this.canUpdate(row));
      if (!allowed.every((row) => this.canUpdate({ ...row, ...(data as Row) }))) return denied;
      allowed.forEach((row) => Object.assign(row, data));
      return { data: allowed, error: null };
    }
    const removed = matched.filter((row) => (isParent ? row.user_id === this.session && this.session !== null : this.canManageChild(row)));
    this.tables[table] = rows.filter((row) => !removed.includes(row));
    if (isParent) {
      for (const child of CHILD_TABLES) {
        this.tables[child] = this.tables[child].filter((row) => !removed.some((parent) => parent.id === row.assessment_id));
      }
    }
    return { data: removed, error: null };
  }

  private request(table: string, method: Method, data: Row | Row[] | null) {
    let match: [string, unknown] | null = null;
    let returning = method === 'select';
    const send = async (): Promise<Result> => {
      const call: CloudCall = { table, method, as: this.session };
      await this.before?.(call);
      call.as = this.session;
      this.calls.push(call);
      const failure = this.fail?.(call);
      if (failure) return { data: null, error: failure };
      const result = this.apply(table, method, data, match);
      await this.after?.(call);
      return returning ? result : { ...result, data: null };
    };
    const builder = {
      eq: (column: string, value: unknown) => { match = [column, value]; return builder; },
      select: () => { returning = true; return builder; },
      maybeSingle: async () => {
        const { data: found, error } = await send();
        return { data: (found as Row[] | null)?.[0] ?? null, error };
      },
      then: <T>(resolve: (value: Result) => T, reject?: (reason: unknown) => T) => send().then(resolve, reject),
    };
    return builder;
  }

  client() {
    const channel = { on: () => channel, subscribe: () => channel };
    return {
      auth: {
        getSession: async () => ({
          data: { session: this.session ? { access_token: 'synthetic', user: { id: this.session } } : null },
          error: null,
        }),
      },
      channel: () => channel,
      removeChannel: () => undefined,
      from: (table: string) => ({
        select: () => this.request(table, 'select', null),
        upsert: (row: Row) => this.request(table, 'upsert', row),
        insert: (rows: Row[]) => this.request(table, 'insert', rows),
        update: (row: Row) => this.request(table, 'update', row),
        delete: () => this.request(table, 'delete', null),
      }),
    };
  }
}
