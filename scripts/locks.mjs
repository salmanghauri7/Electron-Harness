// Locks the tests-first output by content hash.
// Usage: locks.mjs lock [--no-tests] | verify | relock <file>...
// Locked: test and support files changed since base, plus every existing support file
// (mocks, fixtures, snapshots, test setup and runner configs). Test and support files the run deleted before the lock
// are recorded as `deleted`: the user approved them with the rest of the tests.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, findRoot, readJson, writeJson, changedFiles, gitFiles, filesAtBase, matchesGlobs, now, runPaths, isMain } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState } from './state.mjs';

const hash = (root, f) => (existsSync(join(root, f)) ? createHash('sha256').update(readFileSync(join(root, f))).digest('hex') : null);
const testGlobs = (config) => [...config.tests.unit, ...(config.tests.support ?? [])];

export function lockSet(root, config, state) {
  const changed = changedFiles(root, state.base_commit).filter((f) => matchesGlobs(f, testGlobs(config)));
  const support = (config.tests.support ?? []).length ? gitFiles(root).filter((f) => matchesGlobs(f, config.tests.support)) : [];
  return [...new Set([...changed, ...support])].filter((f) => existsSync(join(root, f))).sort();
}

// Test and support files that exist at base_commit and are gone now.
export function deletedSinceBase(root, config, state) {
  return filesAtBase(root, state.base_commit).filter((f) => matchesGlobs(f, testGlobs(config)) && !existsSync(join(root, f))).sort();
}

export function readLocks(root, config, state) {
  const p = runPaths(root, config, state).locks;
  return existsSync(p) ? readJson(p) : null;
}

// noTests: every AC is manual, so there is legitimately no test to lock.
export function lock(root, config, state, { noTests = false } = {}) {
  const set = lockSet(root, config, state);
  if (!noTests && !set.some((f) => matchesGlobs(f, config.tests.unit))) {
    throw new Error(`no new or changed test file matches tests.unit (${config.tests.unit.join(', ')}). Either the test writer wrote no tests, or those globs don't match the repo's test files (check eh.config.json). If every AC is manual: locks.mjs lock --no-tests`);
  }
  const files = Object.fromEntries(set.map((f) => [f, hash(root, f)]));
  const deleted = deletedSinceBase(root, config, state);
  // Locking again (amended design, guard back on) is a re-lock: keep the first lock time and record which files changed.
  const prev = readLocks(root, config, state);
  const changed = prev ? [...new Set([...Object.keys(prev.files), ...Object.keys(files)])].filter((f) => prev.files[f] !== files[f]).sort() : [];
  writeJson(runPaths(root, config, state).locks, prev ? { ...prev, files, deleted, relocked: [...(prev.relocked ?? []), { at: now(), files: changed }] } : { at: now(), files, deleted });
  return Object.keys(files).length;
}

// Returns { changed, deleted, added } (empty arrays when intact). deleted: locked files that are gone, and test or support
// files that existed at base_commit and are gone, unless the lock recorded that deletion.
export function verify(root, config, state) {
  const locks = readLocks(root, config, state);
  if (!locks) return { missing: true, changed: [], deleted: [], added: [] };
  const changed = [];
  const deleted = [];
  for (const [f, h] of Object.entries(locks.files)) {
    const now = hash(root, f);
    if (now === null) deleted.push(f); else if (now !== h) changed.push(f);
  }
  const approved = new Set(locks.deleted ?? []);
  for (const f of deletedSinceBase(root, config, state)) if (!(f in locks.files) && !approved.has(f)) deleted.push(f);
  const added = changedFiles(root, state.base_commit).filter((f) => matchesGlobs(f, testGlobs(config)) && !(f in locks.files) && existsSync(join(root, f)));
  return { changed, deleted, added };
}

export function relock(root, config, state, files) {
  const p = runPaths(root, config, state).locks;
  const locks = readLocks(root, config, state);
  if (!locks) throw new Error('nothing is locked yet; run lock first');
  for (const f of files) {
    const norm = f.replace(/\\/g, '/');
    if (!(norm in locks.files) && !matchesGlobs(norm, testGlobs(config))) throw new Error(`${norm} is neither locked nor a test/support file`);
    const h = hash(root, norm);
    // A deletion the user ruled on is recorded, so it stops failing the gate.
    if (h === null) { delete locks.files[norm]; locks.deleted = [...new Set([...(locks.deleted ?? []), norm])].sort(); }
    else { locks.files[norm] = h; if (locks.deleted) locks.deleted = locks.deleted.filter((x) => x !== norm); }
  }
  locks.relocked = [...(locks.relocked ?? []), { at: now(), files }];
  writeJson(p, locks);
}

if (isMain(import.meta.url)) {
  const [cmd, ...files] = process.argv.slice(2);
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const state = loadState(root);
    if (cmd === 'lock') process.stdout.write(`locked ${lock(root, config, state, { noTests: files.includes('--no-tests') })} files\n`);
    else if (cmd === 'verify') {
      const v = verify(root, config, state);
      if (v.missing) fail('locks: nothing locked yet');
      const bad = [...v.changed.map((f) => `changed: ${f}`), ...v.deleted.map((f) => `deleted: ${f}`), ...v.added.map((f) => `new test/support file: ${f}`)];
      if (bad.length) fail(`locks: ${bad.length} violation(s)\n${bad.map((b) => `  - ${b}`).join('\n')}`);
      process.stdout.write('locks intact\n');
    } else if (cmd === 'relock' && files.length) { relock(root, config, state, files); process.stdout.write(`relocked ${files.length} file(s)\n`); }
    else fail('usage: locks.mjs lock | verify | relock <file>...');
  } catch (err) {
    fail(`locks: ${err.message}`);
  }
}
