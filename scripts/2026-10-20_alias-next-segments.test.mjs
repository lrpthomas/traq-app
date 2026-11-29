import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { test } from 'node:test';
import { applyNextAliases } from './2026-10-20_alias-next-segments.mjs';

const owned = new Set();
function ownedTemp(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix)); owned.add(root); return root;
}
function removeOwned(root) {
  assert.ok(owned.has(root), 'only this test owns the cleanup root');
  assert.equal(realpathSync(dirname(root)).toLowerCase(), realpathSync(tmpdir()).toLowerCase());
  assert.ok(!lstatSync(root).isSymbolicLink(), 'cleanup root must not be a link');
  rmSync(root, { recursive: true, force: true }); owned.delete(root);
}

// Synthetic fixture mirroring the observed Next 16 export layout.
function makeExport(t) {
  const root = ownedTemp('2026-10-20-traq-next-alias-');
  t.after(() => removeOwned(root));
  const route = join(root, 'assessment', 'new');
  mkdirSync(join(route, '__next.assessment', 'new'), { recursive: true });
  writeFileSync(join(route, '__next.assessment', 'new', '__PAGE__.txt'), 'page-segment');
  writeFileSync(join(route, '__next.assessment', 'layout.txt'), 'layout-segment');
  writeFileSync(join(route, '__next.assessment', 'ordinary.bin'), 'untouched');
  writeFileSync(join(route, 'index.html'), '<html>route</html>');
  writeFileSync(join(root, 'index.html'), '<html>root</html>');
  writeFileSync(join(root, '__next.__PAGE__.txt'), 'root-flat');
  return { root, route };
}

function listing(dir) {
  return readdirSync(dir, { recursive: true }).map(String).sort();
}

test('creates flat dot-joined aliases beside nested __next files and keeps originals', (t) => {
  const { root, route } = makeExport(t);
  const before = listing(root);
  assert.deepEqual(applyNextAliases(root), { nextDirs: 1, nestedFiles: 2, created: 2, alreadyPresent: 0 });
  assert.equal(readFileSync(join(route, '__next.assessment.new.__PAGE__.txt'), 'utf8'), 'page-segment');
  assert.equal(readFileSync(join(route, '__next.assessment.layout.txt'), 'utf8'), 'layout-segment');
  const after = listing(root);
  for (const entry of before) assert.ok(after.includes(entry), `original kept: ${entry}`);
  assert.equal(after.length, before.length + 2);
  assert.equal(readFileSync(join(route, 'index.html'), 'utf8'), '<html>route</html>');
  assert.equal(readFileSync(join(root, '__next.__PAGE__.txt'), 'utf8'), 'root-flat');
});

test('is idempotent', (t) => {
  const { root } = makeExport(t);
  applyNextAliases(root);
  const once = listing(root);
  assert.deepEqual(applyNextAliases(root), { nextDirs: 1, nestedFiles: 2, created: 0, alreadyPresent: 2 });
  assert.deepEqual(listing(root), once);
});

test('refuses a differing collision before writing anything', (t) => {
  const { root, route } = makeExport(t);
  const conflicting = join(route, '__next.assessment.new.__PAGE__.txt');
  writeFileSync(conflicting, 'stale-different-bytes');
  assert.throws(() => applyNextAliases(root), /Refusing collision/);
  assert.equal(readFileSync(conflicting, 'utf8'), 'stale-different-bytes');
  assert.ok(!listing(route).includes('__next.assessment.layout.txt'), 'no partial aliases');
});

test('refuses symlinks inside the export', (t) => {
  const { root, route } = makeExport(t);
  const outside = ownedTemp('2026-10-20-traq-next-alias-outside-');
  t.after(() => removeOwned(outside));
  try {
    symlinkSync(outside, join(route, '__next.assessment', 'linked'), 'junction');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') {
      t.skip('symlink creation not permitted here');
      return;
    }
    throw error;
  }
  assert.throws(() => applyNextAliases(root), /Refusing symlink/);
  assert.ok(!listing(route).some((name) => name.startsWith('__next.assessment.')), 'nothing written');
});
