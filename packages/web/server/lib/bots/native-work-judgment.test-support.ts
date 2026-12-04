import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { botDefinitionSchema } from './config.js';
import { createNativeWorkJudgment } from './native-work-judgment.js';
import type { NativeWorkJudgmentAdmission, NativeWorkJudgmentCurrent } from './native-work-judgment.js';
import type { JsonValue } from '../shared/json-values.js';

export const HEAD = 'a'.repeat(40);
export const BASE = 'b'.repeat(40);
export const TEST = 'c'.repeat(40);
export const autoReport = {
  decision: 'auto', reason: 'The calculator correction is supported by the supplied evidence.',
  artifacts: [{ id: 'calculation', proven: true, reason: 'The example shows the expected sum.' }],
};
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const area = (level = 'judgment') =>
  `---\nname: Calculator\npaths: ["src/**"]\nlevel: ${level}\nowners: [lead]\n---\nCheck the calculation.\n`;
type Mutable<Value> = Value extends object ? { -readonly [Key in keyof Value]: Mutable<Value[Key]> } : Value;
type JudgmentState = {
  current: Mutable<NativeWorkJudgmentCurrent>;
  afterRead: () => Promise<void>;
};

export async function judgmentFixture() {
  const root = await fs.mkdtemp('/tmp/opencode/native-judgment-');
  const project = path.join(root, 'project');
  const dataDir = path.join(root, 'data');
  await fs.mkdir(path.join(project, '.agents/areas'), { recursive: true });
  await fs.mkdir(path.join(project, '.openchamber'));
  const people = JSON.stringify([{ id: 'lead', name: 'Project lead', roles: [], github: 'calculator-lead' }]);
  await fs.writeFile(path.join(project, '.openchamber/people.json'), people);
  const areaFile = path.join(project, '.agents/areas/calculator.md');
  await fs.writeFile(areaFile, area());
  const sessionId = 'work-calculator';
  const state: JudgmentState = {
    current: {
      local: true,
      bot: botDefinitionSchema.parse({
        id: 'calculator', name: 'Calculator', mission: 'Check ordinary calculator changes.',
        projects: { project: 'merge' }, artifacts: [{ id: 'calculation', label: 'Calculation example' }],
        proof: { command: 'node', args: ['--test', '{files}'] },
      }),
      work: {
        sessionId, directory: '/workspace/calculator', botId: 'calculator', projectId: 'project',
        mainSessionId: 'main-calculator', parentSessionId: 'main-calculator', role: 'work',
        space: { rootSessionId: sessionId, hostDirectory: project, spaceId: 'abcdef123456' },
      },
      approvals: {
        '.agents/areas/calculator.md': hash(area()), '.openchamber/people.json': hash(people),
      },
      candidate: {
        resultSha: HEAD,
        association: { spaceId: 'abcdef123456', source: {
          kind: 'native-bot-checkout', projectDirectory: project, projectId: 'project', botId: 'calculator', sessionId,
        } },
        snapshot: {
          baseSha: BASE, headSha: HEAD, baseBranch: 'main', remoteSha: null,
          changes: [{ newPath: 'src/calculator.ts' }], diff: 'calculator adds its two operands',
          testSha: TEST, fixSha: HEAD, testFiles: ['calculator.test.ts'],
        },
        execution: { spaceId: 'abcdef123456', directory: '/workspace/calculator' },
        configuration: { command: 'node', args: ['--test', '{files}'] },
        proof: {
          status: 'passed', testSha: TEST, fixSha: HEAD, command: 'node',
          args: ['--test', 'calculator.test.ts'], testExitCode: 1, fixExitCode: 0,
        },
      },
      artifacts: [{
        id: 'artifact-calculation', payloadDigest: hash('calculation'), requirement: 'calculation',
        title: 'Calculation example', createdAt: 1, content: '2 + 3 = 5',
      }],
    },
    afterRead: async () => {},
  };
  const reviews = new Map<string, Awaited<ReturnType<NativeWorkJudgmentAdmission['readVerifiedResult']>>>();
  const admission: NativeWorkJudgmentAdmission = {
    withCurrent: async (_sessionId, operation) => operation(structuredClone(state.current)),
    readVerifiedResult: async (reviewId) => {
      const result = reviews.get(reviewId);
      if (!result) throw new Error('The recorded independent review is unavailable');
      await state.afterRead();
      return structuredClone(result);
    },
  };
  const build = () => createNativeWorkJudgment({ dataDir, admission });
  const owner = build();
  const recordReview = async (reviewId = 'review-1', output: JsonValue = autoReport) => {
    const context = await owner.context(sessionId);
    const result = {
      source: { reviewId, sessionId: `judge-${reviewId}`, messageId: `message-${reviewId}` },
      contextDigest: digestMutationInput(context), output: JSON.stringify(output),
    };
    reviews.set(reviewId, result);
    return result;
  };
  return {
    root, dataDir, project, areaFile, sessionId, state, reviews, admission, owner, build, recordReview,
    close: () => fs.rm(root, { recursive: true, force: true }),
  };
}
