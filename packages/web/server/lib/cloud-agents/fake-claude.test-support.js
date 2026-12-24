// Stands in for the `claude` program: `state.json` beside it says what the cloud answers, `calls.jsonl` keeps what it was asked.
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';

const folder = process.env.FAKE_CLAUDE_DIR;
const state = () => JSON.parse(fs.readFileSync(path.join(folder, 'state.json'), 'utf8'));
const args = process.argv.slice(2);

if (args[0] === 'auth') {
  process.stdout.write(JSON.stringify(state().auth));
} else if (args[0] === 'mcp') {
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    const reply = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    if (method === 'initialize') {
      reply({ capabilities: {} });
      return;
    }
    const call = params.arguments;
    fs.appendFileSync(path.join(folder, 'calls.jsonl'), `${JSON.stringify(call)}\n`);
    const { status = 200, body = {}, log = '', dies = false } = state()[call.action];
    if (dies) process.exit(1);
    reply({ content: [{ type: 'text', text: JSON.stringify({ status, json: JSON.stringify(body), summary: log }) }] });
  });
} else {
  const sessionId = args[args.indexOf('--session-id') + 1];
  const project = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'home');
  const rows = state().environments.map(({ id, name }) => `- ${name} (id: ${id}, kind: anthropic_cloud)`);
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, `${sessionId}.jsonl`), `${JSON.stringify({ type: 'user', isMeta: true, message: { content: ['Available environments:', ...rows].join('\n') } })}\n`);
  // The real one can stay open for over a minute after it wrote the list.
  createServer().listen(0, '127.0.0.1');
}
