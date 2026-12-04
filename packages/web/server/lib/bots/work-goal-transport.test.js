import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { afterEach, expect, it } from 'vitest';
import { createSpaceDispatcher } from '../spaces/dispatcher.js';
import { SpaceError } from '../spaces/errors.js';
import { mutationModule } from './native-work-correction.test-support.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const drain = async (response) => { for await (const _chunk of response) { /* Consume the native response. */ } };
async function fixture(createDispatcher = createSpaceDispatcher) {
  const state = { logins: 0, prompts: 0, connects: 0, status: 200,
    beforeToken: async () => {}, beforeConnect: async () => {} };
  const server = http.createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      if (request.url === '/auth/session') {
        state.logins++;
        response.setHeader('set-cookie', 'fixture=session; Max-Age=3600');
        response.setHeader('connection', 'close');
        response.end('{}');
        return;
      }
      state.prompts++;
      response.writeHead(state.status);
      state.status = 200;
      response.end(JSON.stringify({ data: { id: 'msg_calculator', sessionID: 'ses_calculator', type: 'user' } }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The controlled peer has no TCP address');
  const dispatcher = createDispatcher({ transport: {
    listSpaceIds: async () => ({ ids: ['abcdef123456'], failure: null }),
    readToken: async () => { await state.beforeToken(); return 'disposable-fixture-value'; },
    connect: async () => { await state.beforeConnect(++state.connects); return net.connect(address.port, '127.0.0.1'); },
  } });
  cleanups.push(async () => {
    dispatcher.close();
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const request = (beforeDispatch, signal) => {
    const input = {
      method: 'POST', path: '/api/session/ses_calculator/prompt', body: '{"id":"msg_calculator","text":"Verify calculator sum."}',
      beforeDispatch,
    };
    if (signal) input.signal = signal;
    return dispatcher.requestInside('abcdef123456', input);
  };
  return { state, request };
}

async function preflight(createDispatcher) {
  const f = await fixture(createDispatcher);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let current = true;
  f.state.beforeToken = async () => { entered.resolve(); await release.promise; };
  const pending = f.request(() => { if (!current) throw new Error('The calculator operation was interrupted'); });
  await entered.promise;
  current = false;
  release.resolve();

  await expect(pending).rejects.toThrow('The calculator operation was interrupted');
  expect(f.state.prompts).toBe(0);
  current = true;
  await drain(await f.request(() => { if (!current) throw new Error('Interrupted'); }));
  expect(f.state.prompts).toBe(1);
  expect(f.state.logins).toBe(1);
}
it('checks the operation after authenticated preflight and permits the independent allowed control', async () => { await preflight(); });

async function unauthorized(createDispatcher) {
  const f = await fixture(createDispatcher);
  f.state.status = 401;
  let dispatches = 0;

  const response = await f.request(() => { dispatches++; });
  await drain(response);

  expect(response.statusCode).toBe(401);
  expect(f.state.prompts).toBe(1);
  expect(f.state.logins).toBe(1);
  expect(dispatches).toBe(1);
  f.state.status = 200;
  await drain(await f.request(() => { dispatches++; }));
  expect(f.state.prompts).toBe(2);
}
it('does not renew and replay an admitted prompt after 401', async () => { await unauthorized(); });

async function failedConnection(createDispatcher) {
  const f = await fixture(createDispatcher);
  f.state.beforeConnect = async (index) => {
    if (index === 2) throw new SpaceError('command_stream_failed', 'Controlled connection failure after dispatch');
  };

  await expect(f.request(() => {})).rejects.toMatchObject({ code: 'command_stream_failed' });
  expect(f.state.connects).toBe(2);
  expect(f.state.prompts).toBe(0);
  await drain(await f.request(() => {}));
  expect(f.state.prompts).toBe(1);
}
it('keeps a failed admitted connection uncertain without another send', async () => { await failedConnection(); });

async function cancelConnection(createDispatcher) {
  const f = await fixture(createDispatcher);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const controller = new AbortController();
  f.state.beforeConnect = async (index) => {
    if (index === 2) { entered.resolve(); await release.promise; }
  };
  const pending = f.request(() => {}, controller.signal);
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await entered.promise;
  controller.abort();
  release.resolve();

  await rejected;
  await drain(await f.request(() => {}));
  expect(f.state.prompts).toBe(1);
}
it('cancels a prompt while its native HTTP connection is still pending', async () => { await cancelConnection(); });

const mutations = [
  { name: 'post-preflight admission', from: 'beforeDispatch?.();', to: '', probe: preflight },
  { name: '401 replay refusal', from: 'beforeDispatch || response.statusCode !== 401', to: 'response.statusCode !== 401', probe: unauthorized },
  { name: 'connection replay refusal', from: "beforeDispatch || spaceErrorProperty(error, 'code')", to: "spaceErrorProperty(error, 'code')", probe: failedConnection },
  { name: 'HTTP cancellation', from: 'method, signal,', to: 'method,', probe: cancelConnection },
];
it.each(mutations)('the $name probe rejects its disposable defect and passes with the dispatcher', async (mutation) => {
  const copy = await fs.mkdtemp('/tmp/opencode/bot-goal-native-dispatch-');
  cleanups.push(() => fs.rm(copy, { recursive: true, force: true }));
  const changed = await mutationModule(copy, { module: '../spaces/dispatcher.ts', ...mutation });

  await expect(mutation.probe(changed.createSpaceDispatcher)).rejects.toMatchObject({ name: 'AssertionError' });
  await mutation.probe();
});
