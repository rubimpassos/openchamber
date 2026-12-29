import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServeCommand } from './commands-serve.js';
import { INJECTED_ENV_KEY } from '../../server/lib/injected-env.js';

it('a foreground server keeps its selected binary after dropping an app shell environment', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-serve-env-'));
  const keys = [INJECTED_ENV_KEY, 'OPENCHAMBER_DATA_DIR', 'OPENCHAMBER_DIST_DIR', 'OPENCODE_BINARY'];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const selectedBinary = '/qa/selected-opencode';
  const fixture = path.join(directory, 'server.mjs');
  await fs.writeFile(fixture, `export function startWebUiServer() {
    const error = new Error('fixture reached');
    error.binary = process.env.OPENCODE_BINARY;
    error.dist = process.env.OPENCHAMBER_DIST_DIR;
    throw error;
  }`);
  try {
    process.env.OPENCHAMBER_DATA_DIR = directory;
    process.env.OPENCHAMBER_DIST_DIR = '/qa/installed-assets';
    process.env.OPENCODE_BINARY = '/qa/inherited-opencode';
    process.env[INJECTED_ENV_KEY] = 'OPENCODE_BINARY,OPENCHAMBER_DIST_DIR';
    const serve = createServeCommand({
      serverPath: fixture,
      checkOpenCodeCLI: async () => selectedBinary,
      getServerRuntimeBinary: () => process.execPath,
      setForegroundServerActive: () => {},
      setForegroundShutdown: () => {},
    });

    await expect(serve({ port: 0, explicitPort: true, foreground: true, host: '127.0.0.1', suppressUiPasswordWarning: true }))
      .rejects.toMatchObject({ message: 'fixture reached', binary: selectedBinary, dist: undefined });
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

it('a front door starts without looking for an OpenCode of its own', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-serve-front-door-'));
  const keys = [INJECTED_ENV_KEY, 'OPENCHAMBER_DATA_DIR', 'OPENCODE_BINARY', 'OPENCHAMBER_AGENT_SERVER_URL', 'OPENCHAMBER_AGENT_SERVER_TOKEN'];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const fixture = path.join(directory, 'server.mjs');
  await fs.writeFile(fixture, `export function startWebUiServer() {
    const error = new Error('fixture reached');
    error.binary = process.env.OPENCODE_BINARY;
    throw error;
  }`);
  try {
    process.env.OPENCHAMBER_DATA_DIR = directory;
    delete process.env.OPENCODE_BINARY;
    process.env.OPENCHAMBER_AGENT_SERVER_URL = 'http://127.0.0.1:41890';
    process.env.OPENCHAMBER_AGENT_SERVER_TOKEN = 'synthetic-token';
    let looked = 0;
    const serve = createServeCommand({
      serverPath: fixture,
      checkOpenCodeCLI: async () => { looked += 1; throw new Error('Unable to locate the opencode CLI'); },
      getServerRuntimeBinary: () => process.execPath,
      setForegroundServerActive: () => {},
      setForegroundShutdown: () => {},
    });
    await expect(serve({ port: 0, explicitPort: true, foreground: true, host: '127.0.0.1', suppressUiPasswordWarning: true }))
      .rejects.toMatchObject({ message: 'fixture reached', binary: undefined });
    expect(looked).toBe(0);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

describe('serve passwordless LAN output', () => {
  const spawnDaemon = vi.fn();
  const serve = createServeCommand({
    serverPath: 'missing-server.js',
    spawnDaemon,
    checkOpenCodeCLI: async () => undefined,
    getServerRuntimeBinary: () => process.execPath,
    setForegroundServerActive: () => {},
    setForegroundShutdown: () => {},
  });
  const lanOptions = { host: '0.0.0.0', port: 0, explicitPort: true };
  const daemonPort = 39101;
  let stdout;
  let stderr;

  const daemonStartup = (ready, unauthenticatedLan = true) => {
    spawnDaemon.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), {
        pid: ready ? process.pid : undefined,
        connected: false,
        unref: () => {},
      });
      queueMicrotask(() => {
        if (ready) child.emit('message', { type: 'openchamber:ready', port: daemonPort, unauthenticatedLan });
        else child.emit('exit', 1);
      });
      return child;
    });
  };

  beforeEach(() => {
    vi.stubEnv('OPENCHAMBER_ALLOW_UNAUTHENTICATED_LAN', 'true');
    stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    spawnDaemon.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('keeps one structured LAN notice in daemon JSON output', async () => {
    daemonStartup(true);
    await serve({ ...lanOptions, json: true });
    expect(JSON.parse(stdout.mock.calls.map(([chunk]) => chunk).join(''))).toMatchObject({
      port: daemonPort,
      messages: [{
        level: 'warning',
        code: 'UI_PASSWORD_MISSING',
        message: expect.stringContaining('reachable on your network with no UI auth'),
      }],
    });
    expect(stderr).not.toHaveBeenCalled();
  });

  it('hands its notices to a caller that prints its own JSON', async () => {
    daemonStartup(true);
    const jsonMessages = [];
    expect(await serve({ ...lanOptions, json: true, jsonMessages })).toBe(daemonPort);
    expect(jsonMessages).toMatchObject([{ level: 'warning', code: 'UI_PASSWORD_MISSING' }]);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it('omits the LAN notice when the daemon authenticated with the legacy password', async () => {
    vi.stubEnv('OPENCHAMBER_UI_PASSWORD', undefined);
    vi.stubEnv('OPENCODE_UI_PASSWORD', 'test-password');
    daemonStartup(true, false);
    await serve({ ...lanOptions, json: true });
    expect(spawnDaemon.mock.calls[0][2].env.OPENCODE_UI_PASSWORD).toBe('test-password');
    expect(JSON.parse(stdout.mock.calls.map(([chunk]) => chunk).join(''))).toMatchObject({
      port: daemonPort,
      messages: [],
    });
  });

  it('prints only the port in quiet daemon mode', async () => {
    daemonStartup(true);
    await serve({ ...lanOptions, quiet: true });
    expect(stdout.mock.calls).toEqual([[`${daemonPort}\n`]]);
    expect(stderr).not.toHaveBeenCalled();
  });

  it('keeps the password hint for loopback', async () => {
    daemonStartup(true, false);
    await serve({ ...lanOptions, host: '127.0.0.1', json: true });
    expect(JSON.parse(stdout.mock.calls.map(([chunk]) => chunk).join(''))).toMatchObject({
      messages: [{
        code: 'UI_PASSWORD_MISSING',
        message: expect.stringContaining('browser UI is unsecured'),
      }],
    });
  });

  it('still refuses a passwordless LAN start without the opt-in', async () => {
    vi.stubEnv('OPENCHAMBER_ALLOW_UNAUTHENTICATED_LAN', '');
    await expect(serve(lanOptions)).rejects.toThrow('refuses to bind');
    expect(spawnDaemon).not.toHaveBeenCalled();
  });

  it('does not print a LAN warning when the daemon exits before listening', async () => {
    daemonStartup(false);
    await expect(serve(lanOptions)).rejects.toThrow('daemon exited before reporting ready');
    const output = [...stdout.mock.calls, ...stderr.mock.calls].map(([chunk]) => chunk).join('');
    expect(output).not.toContain('OPENCHAMBER_UI_PASSWORD is not set');
  });

  it('caps the young generation of a Node daemon unless the user set one, and passes Bun nothing', async () => {
    const launchArgs = async (runtime, nodeOptions) => {
      vi.stubEnv('NODE_OPTIONS', nodeOptions);
      daemonStartup(true);
      await createServeCommand({
        serverPath: 'missing-server.js',
        spawnDaemon,
        checkOpenCodeCLI: async () => undefined,
        getServerRuntimeBinary: () => runtime,
        setForegroundServerActive: () => {},
        setForegroundShutdown: () => {},
      })({ ...lanOptions, json: true });
      return spawnDaemon.mock.calls.at(-1)[1];
    };

    expect((await launchArgs('/usr/bin/node', '')).slice(0, 2)).toEqual(['--max-semi-space-size=16', 'missing-server.js']);
    expect((await launchArgs('/usr/bin/node', '--max-semi-space-size=64'))[0]).toBe('missing-server.js');
    expect((await launchArgs('/home/me/.bun/bin/bun', ''))[0]).toBe('missing-server.js');
  });
});
