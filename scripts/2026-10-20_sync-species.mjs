#!/usr/bin/env node
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'src', 'data', 'tree-species.csv');
const destination = join(root, 'public', 'data', 'tree-species.csv');
mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
console.log('Synced tree species data.');
