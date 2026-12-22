#!/usr/bin/env node
/**
 * 2026-10-20 bounded workaround for Next 16 static-export segment prefetch
 * paths (vercel/next.js#85374, #92339). The export writes
 *   assessment/new/__next.assessment/new/__PAGE__.txt
 * but the client requests the flat, dot-joined name
 *   assessment/new/__next.assessment.new.__PAGE__.txt
 * For every .txt segment nested in a __next* directory this adds a byte-identical
 * flat alias in that directory's parent (the route directory).
 * Safety: walks only the given export root, refuses symlinks, never deletes
 * or overwrites, refuses differing collisions before writing anything, and
 * is idempotent. Prints a JSON count receipt.
 * Usage: node scripts/2026-10-20_alias-next-segments.mjs [exportDir=out]
 */
import { constants, copyFileSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function entries(dir, root) {
  return readdirSync(dir).sort().map((name) => {
    const full = join(dir, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`Refusing symlink in export: ${relative(root, full)}`);
    return { name, full, stat };
  });
}

function nestedFiles(dir, root) {
  const files = [];
  for (const entry of entries(dir, root)) {
    if (entry.stat.isDirectory()) files.push(...nestedFiles(entry.full, root));
    else if (entry.stat.isFile() && entry.full.endsWith('.txt')) files.push(entry.full);
  }
  return files;
}

export function planNextAliases(root) {
  const plans = [];
  let nextDirs = 0;
  const walk = (dir) => {
    for (const entry of entries(dir, root)) {
      if (!entry.stat.isDirectory()) continue;
      if (!entry.name.startsWith('__next')) {
        walk(entry.full);
        continue;
      }
      nextDirs += 1;
      for (const file of nestedFiles(entry.full, root)) {
        const flat = [entry.name, ...relative(entry.full, file).split(sep)].join('.');
        plans.push({ source: file, alias: join(dir, flat) });
      }
    }
  };
  walk(root);
  return { nextDirs, plans };
}

function existingStat(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function applyNextAliases(exportDir) {
  const root = resolve(exportDir);
  const rootStat = existingStat(root);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Export root must be a real directory: ${root}`);
  }
  const { nextDirs, plans } = planNextAliases(root);
  const planned = new Map();
  const toCreate = [];
  let alreadyPresent = 0;
  for (const { source, alias } of plans) {
    const bytes = readFileSync(source);
    const label = relative(root, alias);
    if (planned.has(alias)) {
      if (!planned.get(alias).equals(bytes)) throw new Error(`Refusing collision between sources for ${label}`);
      continue;
    }
    planned.set(alias, bytes);
    const stat = existingStat(alias);
    if (!stat) {
      toCreate.push({ source, alias });
      continue;
    }
    if (!stat.isFile() || !readFileSync(alias).equals(bytes)) {
      throw new Error(`Refusing collision: ${label} already exists with different content`);
    }
    alreadyPresent += 1;
  }
  for (const { source, alias } of toCreate) copyFileSync(source, alias, constants.COPYFILE_EXCL);
  return { nextDirs, nestedFiles: plans.length, created: toCreate.length, alreadyPresent };
}

const self = fileURLToPath(import.meta.url);
const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (process.platform === 'win32' ? invoked.toLowerCase() === self.toLowerCase() : invoked === self) {
  const allowed = resolve(dirname(self), '..', 'out');
  const target = resolve(process.argv[2] ?? allowed);
  const matches = process.platform === 'win32' ? target.toLowerCase() === allowed.toLowerCase() : target === allowed;
  if (!matches) {
    throw new Error('CLI is restricted to this project out directory');
  }
  try {
    const receipt = applyNextAliases(target);
    console.log(JSON.stringify({ receipt: '2026-10-20_alias-next-segments', root: target, ...receipt }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
