#!/usr/bin/env node
// The pre-commit gate for agent work: type-check, lint, dead code, a ratchet
// over the files the change touches, and a size limit on them. The steps run at
// the same time. `--fast` skips dead code, for commits whose full checks run on
// CI before they land in main.
//
// The ratcheted rules (`oxlint.anti-slop.config.ts`) have a backlog older than
// the rules, so a blanket oxlint run is never clean. The ratchet compares the changed files with their versions at the
// base and fails when a rule reports more findings across them than it did
// there: a change may leave old findings alone, but it cannot add new ones.
// Totals are per rule over the whole change, so code moved between files
// (ten private copies of a check folded into one shared helper) is not new.
//
// A file the change renamed is compared with its old path, and a file it
// deleted counts at the base, so splitting or moving a file is not new either.
//
// The size limit: a source file over 800 lines cannot be added and cannot grow.
//
// The default base is where the branch left origin/main. Repeat --base for
// explicitly accepted integration histories; duplicate file/rule debt uses
// their maximum, after normalizing proven renames to the current path.
//
// Usage: bun run check:changed [--base <ref> ...] [--fast | --ratchet-only]
// `--ratchet-only` skips workspace type-check, lint and dead code. Server
// TypeScript lint and declaration pairs still fail outright in that mode.

import { execFile, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareHistory, listChangedFiles, readBaseBlobs, readBases } from './check-changed-history.mjs';
export { parseRenames } from './check-changed-history.mjs';
import { resolveBunExecutable } from './lib/bun-executable.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OXLINT_CONFIG = path.join(REPO_ROOT, 'oxlint.anti-slop.config.ts');
const SIZE_LIMIT = 800;
const SIZED_FILE = /^packages\/[^/]+\/.*\.(ts|tsx|js|jsx|mjs|cjs)$/;
const SIZE_EXEMPT = /(\.(test|spec|vitest|fixture|test-support|bench)\.|\/(__tests__|tests?)\/|\/i18n\/messages\/|\.i18n\.ts$|\.d\.ts$|\.generated\.)/;
// Checked-in SDK example bundles are build output of the `.ts` beside them; `scripts/examples.test.ts` keeps them in step.
const SIZE_EXEMPT_BUILT = /^packages\/sdk\/examples\/.*\.js$/;

const countLines = (content) => (content === '' ? 0 : content.replace(/\n$/, '').split('\n').length);

const SERVER_SOURCE = /^packages\/web\/(server|bin)\/.*\.ts$/;
const SERVER_JAVASCRIPT = /^packages\/web\/(server|bin)\/.*\.js$/;

/**
 * A server file that was already over the limit as JavaScript and is now the
 * same file in TypeScript: the types it gained make it longer, and it stays in
 * the backlog of files to split. The file may have moved to another server
 * folder on the way, keeping its name.
 */
const isTypedConversion = ({ file, basePath, baseLines }) => (
  SERVER_SOURCE.test(file) && SERVER_JAVASCRIPT.test(basePath)
    && path.basename(basePath, '.js') === path.basename(file, '.ts') && baseLines > SIZE_LIMIT
);

/**
 * Source files over the size limit that the change added or made longer.
 * Message catalogs, declarations, generated files and tests have no limit.
 */
export const findOversizedGrowth = (sizes) => sizes.filter((size) => {
  const { file, currentLines } = size;
  return SIZED_FILE.test(file) && !SIZE_EXEMPT.test(file) && !SIZE_EXEMPT_BUILT.test(file) && currentLines > SIZE_LIMIT
    && (size.predecessors ?? [size]).every((predecessor) => !isTypedConversion({ file, ...predecessor })
      && (predecessor.baseLines === null || currentLines > predecessor.baseLines));
});

const lineCountsAt = (base, paths, root) => {
  const counts = new Map();
  for (const [file, content] of readBaseBlobs(base, paths, root)) counts.set(file, countLines(content));
  return counts;
};

export const checkFileSizes = (histories, files, root = REPO_ROOT) => {
  const counted = histories.map(({ renames, base }) => ({
    renames,
    counts: lineCountsAt(base, [...new Set(files.map((file) => renames.get(file) ?? file))], root),
  }));
  return findOversizedGrowth(files.map((file) => {
    const predecessors = counted.map(({ renames, counts }) => {
      const basePath = renames.get(file) ?? file;
      return { basePath, baseLines: counts.has(basePath) ? counts.get(basePath) : null };
    });
    const sizes = predecessors.map(({ baseLines }) => baseLines).filter((lines) => lines !== null);
    return {
      file,
      predecessors,
      baseLines: sizes.length ? Math.max(...sizes) : null,
      currentLines: countLines(readFileSync(path.join(root, file), 'utf8')),
    };
  }));
};

/** Findings counted per file and rule, keyed `file\0rule`. */
const countFindings = (diagnostics, toRepoPath) => {
  const counts = new Map();
  for (const diagnostic of diagnostics) {
    const key = `${toRepoPath(diagnostic.filename)}\0${diagnostic.code}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};

const totalsByRule = (counts) => {
  const totals = new Map();
  for (const [key, count] of counts) {
    const rule = key.split('\0')[1];
    totals.set(rule, (totals.get(rule) ?? 0) + count);
  }
  return totals;
};

/**
 * Every rule that reports more findings across the change than at the base,
 * with the files where it grew to show where to look.
 */
export const findRatchetViolations = (baseCounts, currentCounts) => {
  const baseTotals = totalsByRule(baseCounts);
  const violations = [];
  for (const [rule, current] of totalsByRule(currentCounts)) {
    const base = baseTotals.get(rule) ?? 0;
    if (current <= base) continue;
    const files = [];
    for (const [key, count] of currentCounts) {
      const [file, keyRule] = key.split('\0');
      if (keyRule === rule && count > (baseCounts.get(key) ?? 0)) files.push(file);
    }
    violations.push({ rule, base, current, files: files.sort() });
  }
  return violations.sort((left, right) => left.rule.localeCompare(right.rule));
};

/**
 * Findings from oxlint's JSON report. A change that touches only paths the
 * config ignores, such as generated example bundles, leaves oxlint with
 * nothing to lint: it prints "No files found to lint." instead of a report,
 * and that means no findings rather than a broken gate.
 */
export const parseOxlintReport = (stdout) => {
  const start = stdout.indexOf('{');
  if (start === -1) {
    if (stdout.includes('No files found to lint')) return [];
    throw new Error(`oxlint produced no report: ${stdout}`);
  }
  return JSON.parse(stdout.slice(start)).diagnostics;
};

const runOxlint = async (bun, files, cwd) => {
  if (files.length === 0) return [];
  // Findings make oxlint exit with 1, so the report decides, not the status.
  const { error, stdout, stderr } = await new Promise((resolve) => {
    execFile(bun, ['x', 'oxlint', '-c', OXLINT_CONFIG, '-f', 'json', ...files], {
      cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
  });
  if (error && !Number.isInteger(error.code)) throw error;
  if (!stdout) throw new Error(`oxlint produced no report: ${stderr.trim() || `exit code ${error?.code ?? 0}`}`);
  return parseOxlintReport(stdout);
};

const readBaseFindings = async (bun, history, files, root) => {
  const { base, renames, deleted } = history;
  const currentPaths = new Map([...renames].map(([to, from]) => [from, to]));
  const baseDir = mkdtempSync(path.join(tmpdir(), 'oc-check-changed-'));
  try {
    const baseFiles = [];
    const paths = [...new Set([...files.map((changed) => renames.get(changed) ?? changed), ...deleted])];
    for (const [file, content] of readBaseBlobs(base, paths, root)) {
      const target = path.join(baseDir, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
      baseFiles.push(target);
    }
    return countFindings(await runOxlint(bun, baseFiles, baseDir), (file) => {
      const relative = path.relative(baseDir, path.resolve(baseDir, file));
      return currentPaths.get(relative) ?? relative;
    });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
};

export const checkRatchet = async (histories, files, root = REPO_ROOT, bun = resolveBunExecutable()) => {
  const [diagnostics, ...inherited] = await Promise.all([
    runOxlint(bun, files, root),
    ...histories.map((history) => readBaseFindings(bun, history, files, root)),
  ]);
  const current = countFindings(diagnostics, (file) => path.relative(root, path.resolve(root, file)));
  const accepted = new Map();
  for (const findings of inherited) {
    for (const [key, count] of findings) accepted.set(key, Math.max(accepted.get(key) ?? 0, count));
  }
  return findRatchetViolations(accepted, current);
};
export function typeCheckEnvironment(fast, platform, env) {
  if (!fast || platform !== 'darwin' || env.CI || env.GITHUB_ACTIONS) return env;
  return { ...env, OPENCHAMBER_FAST_GATE: '1' };
}

// Steps run together and report in turn: output is held until the step's turn
// comes, then passed on as it arrives, unless the whole text gets summarized.
const startStep = (label, command, args, { env = process.env, summarize } = {}) => {
  const child = spawn(command, args, { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = [];
  let live = false;
  const receive = (data) => { if (live) process.stdout.write(data); else output.push(data); };
  child.stdout.on('data', receive);
  child.stderr.on('data', receive);
  const finished = new Promise((resolve) => {
    child.once('error', (error) => { receive(`${error.message}\n`); resolve(false); });
    child.once('close', (code) => resolve(code === 0));
  });
  return {
    label,
    async report() {
      console.log(`\n▶ ${label}`);
      if (summarize) {
        const passed = await finished;
        const text = Buffer.concat(output.map((data) => Buffer.from(data))).toString();
        process.stdout.write(passed ? summarize(text) : text);
        return passed;
      }
      live = true;
      for (const data of output) process.stdout.write(data);
      output = [];
      return finished;
    },
  };
};

/** Lint warnings do not fail the gate: list those in changed files, count the rest. */
export const summarizeUiWarnings = (text, files) => {
  const changed = new Set(files);
  let hidden = 0;
  const lines = text.split('\n').filter((line) => {
    const file = /^@openchamber\/ui lint: (src\/.+?):\d+:\d+: warning /.exec(line)?.[1];
    if (!file || changed.has(`packages/ui/${file}`)) return true;
    hidden += 1;
    return false;
  });
  if (hidden) lines.splice(-1, 0, `${hidden} warning(s) in UI files this change does not touch. \`bun run lint:ui\` lists them.`);
  return lines.join('\n');
};

export const runChangedChecks = async () => {
  const argv = process.argv.slice(2);
  const bases = readBases(argv);
  const ratchetOnly = argv.includes('--ratchet-only');
  const fast = argv.includes('--fast');
  const histories = bases.map((base) => compareHistory(base));
  const files = listChangedFiles(histories);
  const bun = resolveBunExecutable();
  console.log(`Bases ${bases.join(', ')}; ${files.length} changed source file(s)${fast ? '; --fast: no dead code' : ''}.`);

  const steps = [startStep('i18n key parity', bun, ['scripts/check-i18n-keys.mjs'])];
  if (ratchetOnly) {
    steps.push(startStep('server TypeScript lint and declaration pairs', bun, ['run', '--cwd', 'packages/web', 'lint:server']));
  } else {
    steps.push(startStep('type-check', bun, ['run', 'type-check'], { env: typeCheckEnvironment(fast, process.platform, process.env) }));
    steps.push(startStep('lint', process.execPath, ['scripts/lib/gate-lint.mjs'], { summarize: (text) => summarizeUiWarnings(text, files) }));
    if (!fast) steps.push(startStep('dead code', bun, ['run', 'dead-code']));
  }
  // Settled so that a ratchet error waits for the steps to report.
  const ratcheting = Promise.allSettled([checkRatchet(histories, files, REPO_ROOT, bun)]);

  const failed = [];
  for (const step of steps) if (!await step.report()) failed.push(step.label);

  console.log('\n▶ ratchet');
  const [ratchet] = await ratcheting;
  if (ratchet.status === 'rejected') throw ratchet.reason;
  const violations = ratchet.value;
  for (const { rule, base: before, current, files: grown } of violations) {
    console.log(`  ${rule}: ${before} → ${current} (grew in ${grown.join(', ')})`);
  }
  if (violations.length > 0) {
    console.log(`  Run \`bun x oxlint -c oxlint.anti-slop.config.ts <file>\` for locations and what to do instead. Fix the new findings; the old ones may stay.`);
    failed.push('ratchet');
  } else {
    console.log('  No new findings.');
  }

  console.log('\n▶ file size');
  const oversized = checkFileSizes(histories, files);
  for (const { file, baseLines, currentLines } of oversized) {
    console.log(`  ${file}: ${baseLines === null ? 'new file' : baseLines} → ${currentLines} lines (limit ${SIZE_LIMIT})`);
  }
  if (oversized.length > 0) {
    console.log('  Put the new behavior in its own module in the feature\'s folder and import it. Do not make room by deleting unrelated code.');
    failed.push('file size');
  } else {
    console.log('  No file over the limit grew.');
  }

  if (failed.length > 0) {
    console.log(`\n✗ Failed: ${failed.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  console.log('\n✓ All checks passed.');
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--fast') && !args.includes('--ratchet-only') && process.platform === 'darwin'
    && !process.env.CI && !process.env.GITHUB_ACTIONS) {
    const { queueFastCheck } = await import('./lib/fast-queue.mjs');
    process.exitCode = await queueFastCheck();
  } else {
    await runChangedChecks();
  }
}
