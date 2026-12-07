import fs from 'node:fs';
import path from 'node:path';
import { digestMutationInput as digest } from '../source-control/mutation-executor.js';
import { checkpointFixture, regression } from './native-work-checkpoints.test-support.js';
import { createNativeWorkReviewRepository } from './native-work-review-repository.js';

export const calculator = 'import { operand } from "./constant.js";\nexport const value = 2 + operand;\n';
export const binary = Buffer.from([0, 255, 128, 13, 10]);

export async function reviewRepositoryFixture(limits, factory = createNativeWorkReviewRepository) {
  const f = await checkpointFixture();
  f.write('value.test.js', regression);
  const test = await f.build().checkpoint(f.sessionId, 'regression');
  f.write('value.js', calculator);
  f.write('bytes.bin', binary);
  fs.symlinkSync('constant.js', path.join(f.inside, 'constant-link'));
  const fix = await f.build().checkpoint(f.sessionId, 'fix');
  await f.build()(f.sessionId);
  const state = { granted: true, checks: 0, revokeAt: 0 };
  const candidateSource = { id: 'local-sealed-calculator', read: f.build().readSealedCandidate };
  const admission = {
    readSettings: f.admission.readSettings,
    assertCurrent: async (scope) => {
      state.checks++;
      if (!state.granted || state.checks === state.revokeAt || scope.resultSha !== fix.resultSha) {
        throw Object.assign(new Error('The exact repository read grant is unavailable'), { code: 'READ_GRANT_REQUIRED' });
      }
    },
  };
  const build = (overrides = {}) => factory({ candidateSource, checkouts: f.checkouts, admission, limits, ...overrides });
  const ledger = path.join(f.dataDir, 'bots/native-work-correction', `${digest({ sessionId: f.sessionId })}.json`);
  const effects = () => ({
    primary: f.primaryState(),
    hostHead: f.host.sh(f.checkout.directory, ['rev-parse', 'HEAD']),
    hostIndex: fs.readFileSync(path.join(f.checkout.gitDirectory, 'index')),
    producerHead: f.insideGit(['rev-parse', 'HEAD']),
    producerIndex: fs.readFileSync(path.join(f.inside, '.git/index')),
    ledger: fs.readFileSync(ledger),
    exports: f.state.exports, checkpoints: f.checkpointState.requests.length,
  });
  const request = { sessionId: f.sessionId, resultSha: fix.resultSha };
  return { ...f, checkoutRequest: f.request, state, sourceState: f.state, test, fix, request, candidateSource, admission, build, effects };
}
