# TRAQ / CanopyGIS exchange

Prepared 2026-10-27. This is a tested local client implementation; the hosted exchange backend and physical iPhone have not been activated or accepted.

## What is implemented

Settings → CanopyGIS connection uses a **separate Canopy login**, then an explicitly selected accessible project. It never uses TRAQ's access token for Canopy RPCs. Connection sessions remain in memory for this app run; reconnect after restarting. Passwords/session tokens are absent from connection metadata and exports. Only the public project URL/client key and display settings are retained in IndexedDB.

Modes are **manual** (default, Sync now only), **automatic when online**, and **reviewed** (fetch/plan, then approve exact selected snapshots). All use the same versioned `app_sync_list` / `app_sync_put` contract and compare-and-set revisions. `app_sync_list` returns `{records,hasMore,nextAfterId}`. Requests ask for up to 50 rows, but the server caps cumulative payload near 12 MiB (at least one available document); a short page may still have more records. TRAQ follows `hasMore`, validates forward cursor progress, and requires a null cursor on the final page. Any failed/malformed page aborts the entire plan without applying a partial list. Project/account/server changes invalidate the old engine and timers; existing pending data is preserved under its original scope.

Select existing saved assessments to connect. New records do not silently join an account/project. The source tuple uses opaque original IDs plus a persisted installation namespace; local scope additionally includes normalized backend origin, Canopy account and project. Incoming TRAQ documents preserve the original tuple. Another source reusing a local assessment ID is held for attention rather than adopted.

The full assessment object, unknown nested keys, sketch, field IDs, all media bytes and media metadata travel in JSON. Only the local `assessment.mirror` delivery receipt is omitted. Dates are restored as Date objects; arrays preserve their meaningful order. Every accepted remote revision gets an immutable local history entry. Regular assessment/media edits commit an owned outbox intent in the same Dexie transaction as the local edit. Planned outgoing snapshots and incoming review items are persisted before effects are applied.

Incoming/outgoing conflicts are visible. Approval expires when the local snapshot or remote revision changes. Incoming versions are fetched again at the point of receipt. Lower-revision acknowledgments cannot rewind a newer baseline from another window. An upload acknowledges only the exact snapshot sent, leaving later local edits dirty.

The open editor compares its saved baseline before committing. If another revision arrived while editing, it leaves the newer saved record untouched, keeps the unsaved editor text open, and saves an exportable recovery copy in Settings. Recovery exports include the complete payload/media. They are comparison artifacts; they do not silently replace the current record.

## Deliberate limits

- Incoming changes to an existing **complete** assessment remain durable review items; they cannot overwrite it. A later amendment/new-draft workflow is still needed to accept those corrections directly in the UI.
- Archived remote documents require review. Approval archives their connection and keeps the assessment/media on this device. Missing remote rows never mean deletion. Locally missing linked records require restoration/review rather than automatic remote deletion.
- The backend contract caps each document at **8 MiB**. Bigger assessments stay pending with an explicit reason; no field/photo is removed to make them fit. Chunked attachment transport is a later extension.
- Incoming removal of saved attachments is held for review. A foreign media ID cannot overwrite an attachment belonging to another assessment.
- Current TRAQ cloud upload/mirror remains a separate legacy path. Its cloud recovery is still unavailable and its media sync is still disabled. This Canopy exchange does not label that path as recovered or complete.
- Canopy's full-document hub and any map projections must be installed separately. This client does not create tables, migrate a server, deploy functions, change credentials, or bypass RLS.

## Configuration and activation

Public configuration names: `NEXT_PUBLIC_CANOPY_SUPABASE_URL` and `NEXT_PUBLIC_CANOPY_SUPABASE_ANON_KEY`. Settings also accepts the public URL and publishable/anon key. Server/service-role keys are rejected. Production uses HTTPS; loopback HTTP is allowed only for a local backend. Existing TRAQ variables are unchanged.

1. Review/install the matching Canopy exchange migration and client on an approved isolated environment. Confirm project view/edit RLS, immutable history and CAS under concurrent writes. No server migration was run by this TRAQ task.
2. Use synthetic Canopy accounts/projects to verify sign-in, both sync directions, disconnect/restart, denied project access, all three modes, conflicts and a >8 MiB document. Do not treat intercepted-browser or fake-transport results as hosted acceptance.
3. Rebuild the native assets, run the existing Mac preflight and complete the physical-device storage, file, auth and privacy journey described in `docs/2026-10-27_ios-preparation.md`.

## Local verification commands

```powershell
npm run test:run
npm run lint -- --max-warnings=0
npm run build
npm run cap:copy:ios
npm run test:ios:assets
npx playwright test -c 2026-10-27_playwright-canopy.config.ts
npx playwright test -c 2026-10-20_playwright-offline-export.config.ts
npm run project:status
npm run project:roadmap
```

At preparation: the complete unit/component suite passed 262 tests in 16 files. New cases use fake IndexedDB and synthetic transports, including two devices, unknown fields, both photos, reply loss, edits during upload, stale previews, post-plan remote changes, lower-revision replies, ownership changes, oversize retention, completed/tombstone protection, editor recovery, concurrent settings initialization, exact RPC arguments, payload-bounded short pages, later-page failure without partial apply, invalid cursors, and mode/reconnect lifecycle. The connection browser test intercepts all non-loopback traffic and fulfills only a synthetic Canopy host. The separate offline browser journey exercises actual local editing, PDF generation, photo storage and backup/restore. Final command results are reported with the task handoff.
