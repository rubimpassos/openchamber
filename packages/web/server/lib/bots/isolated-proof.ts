import { z } from 'zod';
import type { createSpaceManager } from '../spaces/manager.js';
import { BotServiceError } from './services/contracts.js';

type VerifiedProofSource = { readonly spaceId: string; readonly directory: string };
type ProofCandidate = {
  readonly testSha: string; readonly fixSha: string;
  readonly command: string; readonly args: readonly string[];
};
type ProofCancellation = { readonly signal?: AbortSignal | undefined };

export const BOT_ISOLATED_PROOF_PROGRAM = `
const fs = require('node:fs'); const path = require('node:path'); const cp = require('node:child_process');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const result = {status:'inconclusive',testSha:input.testSha,fixSha:input.fixSha,command:input.command,args:input.args,testExitCode:null,fixExitCode:null};
const git = (args) => cp.spawnSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-C',input.directory,...args],{encoding:'utf8',timeout:30000,maxBuffer:4194304});
let root; const checkouts=[];
try {
  if (input.testSha === input.fixSha || git(['merge-base','--is-ancestor',input.testSha,input.fixSha]).status !== 0) throw Error('Invalid proof ancestry.');
  const changed=git(['diff-tree','--root','--no-commit-id','--name-only','--no-renames','-r','-z',input.testSha,'--']);
  if (changed.status !== 0) throw Error('Test files could not be read.');
  const files=changed.stdout.split('\\0').filter(Boolean); if (!files.length) throw Error('Test commit changes no files.');
  result.args=input.args.flatMap(arg=>arg === '{files}' ? files : [arg]);
  root=fs.mkdtempSync('/tmp/openchamber-bot-proof-');
  for (const [name,sha] of [['test',input.testSha],['fix',input.fixSha]]) {
    const directory=path.join(root,name);
    if (git(['worktree','add','--detach',directory,sha]).status !== 0) throw Error('Proof snapshot could not be created.');
    checkouts.push(directory);
    const run=cp.spawnSync(input.command,result.args,{cwd:directory,shell:false,timeout:120000,maxBuffer:4194304,stdio:['ignore','pipe','pipe']});
    const code=!run.error && !run.signal && Number.isInteger(run.status) && ![126,127].includes(run.status) ? run.status : null;
    result[name+'ExitCode']=code;
    if (code === null) throw Error('Test process did not complete.');
  }
  result.status=result.testExitCode !== 0 && result.fixExitCode === 0 ? 'passed' : 'failed';
} catch { result.reason='Isolated proof did not establish a failing test followed by a passing fix.'; }
finally { for (const dir of checkouts.reverse()) { if (git(['worktree','remove','--force',dir]).status !== 0) {result.status='inconclusive';result.reason='Proof snapshot cleanup failed.';} } if(root) fs.rmSync(root,{recursive:true,force:true}); }
process.stdout.write(JSON.stringify(result));
`;

const text = z.string().min(1);
const resultSchema = z.object({
  status: z.enum(['passed', 'failed', 'inconclusive']), testSha: text, fixSha: text, command: text,
  args: z.array(z.string()), testExitCode: z.number().int().nullable(), fixExitCode: z.number().int().nullable(), reason: text.optional(),
}).strict();

export function createIsolatedProofExecutor(manager: Pick<ReturnType<typeof createSpaceManager>, 'exec'>) {
  return async (source: VerifiedProofSource, input: ProofCandidate, { signal }: ProofCancellation = {}) => {
    signal?.throwIfAborted();
    const result = await manager.exec(source.spaceId, ['/usr/bin/timeout', '-s', 'KILL', '300', '/usr/local/bin/node', '-e', BOT_ISOLATED_PROOF_PROGRAM], {
      stdin: JSON.stringify({ ...input, directory: source.directory }), timeoutMs: 330_000, maxOutputBytes: 128 * 1024, killTree: true, signal,
    });
    signal?.throwIfAborted();
    if (result.code !== 0) throw new BotServiceError('BOT_ISOLATED_PROOF_FAILED', 'The recorded isolated bot space needs attention. No host session or proof was started.');
    const parsed = resultSchema.parse(JSON.parse(result.stdout));
    if (parsed.testSha !== input.testSha || parsed.fixSha !== input.fixSha || parsed.command !== input.command) {
      throw new BotServiceError('BOT_ISOLATED_PROOF_MISMATCH', 'The recorded isolated bot space needs attention. No host session or proof was started.');
    }
    return parsed;
  };
}
