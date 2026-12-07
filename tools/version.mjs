#!/usr/bin/env node
/**
 * Writes a content hash of the app files into sw.js, so installed copies learn
 * about a change. Run after editing any app file (not needed for questions).
 *
 *   node tools/version.mjs          update sw.js
 *   node tools/version.mjs --check  fail if sw.js is out of date
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const worker = new URL('sw.js', root);
const source = readFileSync(worker, 'utf8');

const files = [...source.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
const hash = createHash('sha256');
hash.update(source.replace(/const VERSION = '[^']*';/, ''));
// A folder entry like 'admin/' is the same file as its index.html.
for (const file of files.filter((f) => !f.endsWith('/'))) hash.update(file).update(readFileSync(new URL(file, root)));
const version = hash.digest('hex').slice(0, 10);

const next = source.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`);
if (process.argv.includes('--check')) {
  if (next !== source) {
    console.error('sw.js version is out of date. Run: node tools/version.mjs');
    process.exitCode = 1;
  }
} else {
  writeFileSync(worker, next);
  console.log(`sw.js version ${version}`);
}
