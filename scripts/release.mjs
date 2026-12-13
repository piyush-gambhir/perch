#!/usr/bin/env node
// One-command Chrome Web Store release helper for Perch.
// Usage: pnpm release <patch|minor|major|X.Y.Z> [-m "subject"] [--no-push] [--yes] [--skip-checks]

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(import.meta.url), '../..');
const pkgPath = path.join(root, 'package.json');

const die = (message) => {
  console.error(`\x1b[31mError: ${message}\x1b[0m`);
  process.exit(1);
};

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const run = (command, args) => {
  console.log(`\x1b[2m$ ${command} ${args.join(' ')}\x1b[0m`);
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
};

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const mIndex = argv.findIndex((a) => a === '-m' || a === '--message');
const message = mIndex !== -1 ? argv[mIndex + 1] : '';
const messageIndex = mIndex === -1 ? -1 : mIndex + 1;
const positional = argv.filter((a, i) => !a.startsWith('-') && i !== messageIndex);
const level = positional[0];

const noPush = flags.has('--no-push');
const assumeYes = flags.has('--yes');
const skipChecks = flags.has('--skip-checks');

if (!level || !/^(patch|minor|major|\d+\.\d+\.\d+)$/.test(level)) {
  die('Usage: pnpm release <patch|minor|major|X.Y.Z> [-m "subject"] [--no-push] [--yes] [--skip-checks]');
}

const pkgRaw = readFileSync(pkgPath, 'utf8');
const current = JSON.parse(pkgRaw).version;
const parsed = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
if (!parsed) die(`package.json version "${current}" is not X.Y.Z semver.`);
const [maj, min, pat] = parsed.slice(1).map(Number);

const next =
  level === 'major'
    ? `${maj + 1}.0.0`
    : level === 'minor'
      ? `${maj}.${min + 1}.0`
      : level === 'patch'
        ? `${maj}.${min}.${pat + 1}`
        : level;

if (next === current) die(`Next version ${next} matches current version.`);
const tag = `v${next}`;

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main') die(`On branch "${branch}". Cut releases from main.`);
if (git('status', '--porcelain')) die('Working tree is not clean. Commit or stash changes first.');
if (git('tag', '--list', tag)) die(`Tag ${tag} already exists.`);

console.log(`\x1b[1mReleasing Perch ${current} -> ${next}\x1b[0m (tag ${tag})\n`);

if (!skipChecks) {
  run('pnpm', ['test:security']);
  run('pnpm', ['test']);
}

const bumped = pkgRaw.replace(/("version":\s*")[^"]+(")/, `$1${next}$2`);
if (bumped === pkgRaw) die('Could not update version field in package.json.');
writeFileSync(pkgPath, bumped);

try {
  run('pnpm', ['zip']);
  const outDir = path.join(root, '.output');
  const chromeZips = existsSync(outDir)
    ? readdirSync(outDir).filter((f) => f.endsWith('-chrome.zip'))
    : [];
  if (chromeZips.length !== 1) die(`Expected 1 Chrome ZIP in .output/, found ${chromeZips.length}.`);
  run('node', ['scripts/verify-cws-zip.mjs', path.join('.output', chromeZips[0]), 'package.json']);
} catch (error) {
  writeFileSync(pkgPath, pkgRaw);
  die(`Release aborted and package.json restored: ${error instanceof Error ? error.message : String(error)}`);
}

const subject = message ? `${tag}: ${message}` : `Release ${tag}`;
run('git', ['add', 'package.json']);
run('git', ['commit', '-m', subject]);
run('git', ['tag', '-a', tag, '-m', subject]);

console.log(`\n\x1b[32mCommitted and tagged ${tag} locally.\x1b[0m`);
const undoHint = `  Undo with: git tag -d ${tag} && git reset --soft HEAD~1`;

if (noPush) {
  console.log('\nStopped before pushing (--no-push). Push when ready:');
  console.log('  git push origin main --follow-tags');
  console.log(undoHint);
  process.exit(0);
}

let confirmed = assumeYes;
if (!confirmed) {
  if (!process.stdin.isTTY) {
    console.log('\nNon-interactive terminal and --yes not set. Push when ready:');
    console.log('  git push origin main --follow-tags');
    console.log(undoHint);
    process.exit(0);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nPush origin main + ${tag} now to trigger Chrome Web Store publish? [y/N] `);
  rl.close();
  confirmed = /^y(es)?$/i.test(answer.trim());
}

if (!confirmed) {
  console.log('\nNot pushed. Push when ready:');
  console.log('  git push origin main --follow-tags');
  console.log(undoHint);
  process.exit(0);
}

run('git', ['push', 'origin', 'main', '--follow-tags']);
console.log(`\n\x1b[32mPushed ${tag}.\x1b[0m GitHub Actions (publish.yml) will validate and submit to the Chrome Web Store.`);
