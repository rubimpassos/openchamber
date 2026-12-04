import { expect } from 'vitest';

export const calculatorRegression = `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { value } from './value.js';
const head = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
fs.appendFileSync('/tmp/bot-native-calculator-observations.jsonl', JSON.stringify({ head, value }) + '\\n');
assert.equal(value, 2 + 3);
`;
export const calculatorFix = 'export const value = 2 + 3;\n';

// Serialized into the disposable provider. It chooses genuine tools; replies
// still come from the packed child's authenticated managed callback.
export function checkpointTool(body, regression, fix) {
  const prompt = JSON.stringify(body.messages.filter((message) => message.role === 'user').at(-1)?.content);
  const marker = /LIVE_BOT_(REGRESSION_WRITE|FIX_WRITE|LATER_WRITE|RESTORE_README|SEAL_REGRESSION_REPLAY|SEAL_REGRESSION|SEAL_FIX|SEAL_UNAVAILABLE)/.exec(prompt)?.[1];
  if (!marker) return;
  const id = `call_fixture_${marker.toLowerCase()}`;
  if (body.messages.some((message) => message.role === 'tool' && message.tool_call_id === id)) return;
  if (marker.startsWith('SEAL_')) {
    return { id, type: 'function', function: { name: 'openchamber_bot',
      arguments: JSON.stringify({ action: 'work.checkpoint', parameters: { phase: marker === 'SEAL_FIX' ? 'fix' : 'regression' } }) } };
  }
  const offered = body.tools.find((tool) => tool.function.name === 'write').function;
  const pathField = Object.keys(offered.parameters.properties).find((key) => /path/i.test(key));
  const files = {
    REGRESSION_WRITE: ['value.test.js', regression],
    FIX_WRITE: ['value.js', fix],
    LATER_WRITE: ['value.js', 'export const value = 99;\n'],
    RESTORE_README: ['README.md', 'Synthetic Bot project.\n'],
  };
  const [file, content] = files[marker];
  return { id, type: 'function', function: { name: 'write', arguments: JSON.stringify({ [pathField]: file, content }) } };
}

export async function readLiveSpaceState(fixture, directory) {
  const result = await fixture.spaces.manager.exec(fixture.spaceId, ['/usr/local/bin/node', '-e', `
const fs = require('node:fs'); const cp = require('node:child_process'); const path = require('node:path');
const directory = process.argv[1];
const git = (...args) => cp.execFileSync('/usr/bin/git', ['-C', directory, ...args],
  { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
const files = Object.fromEntries(['README.md', 'value.js', 'value.test.js', '.git/index']
  .map(file => [file, fs.readFileSync(path.join(directory, file)).toString('base64')]));
console.log(JSON.stringify({ head: git('rev-parse', 'HEAD'), branch: git('symbolic-ref', 'HEAD'),
  status: git('status', '--porcelain=v1', '-z'), files }));
`, directory], { timeoutMs: 30_000 });
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

export async function readLiveProofObservations(fixture) {
  const result = await fixture.spaces.manager.exec(fixture.spaceId, ['/usr/local/bin/node', '-e',
    "process.stdout.write(require('node:fs').readFileSync('/tmp/bot-native-calculator-observations.jsonl', 'utf8'))"],
  { timeoutMs: 30_000 });
  expect(result.code, result.stderr).toBe(0);
  return result.stdout.trim().split('\n').map((line) => JSON.parse(line));
}
