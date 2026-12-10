import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createShutdownInterruptionsStore, SHUTDOWN_INTERRUPTIONS_MAX_AGE_MS } from './shutdown-interruptions.js';

const dirs = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shutdown-interruptions-'));
  dirs.push(dir);
  return dir;
};

describe('sessions cut by shutdown store', () => {
  afterEach(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it('hands the saved sessions to the next process once', () => {
    const dataDir = tempDir();
    const sessions = [{ sessionId: 'a' }, { sessionId: 'b', resumeId: 'msg_1', resumeAttempted: true, announced: true }];
    createShutdownInterruptionsStore({ dataDir }).save(sessions);

    const next = createShutdownInterruptionsStore({ dataDir });
    expect(next.take()).toEqual(sessions);
    expect(next.take()).toEqual([]);
  });

  it('hands nothing over when the OpenCode that ran the saved turns still runs', () => {
    const dataDir = tempDir();
    const store = createShutdownInterruptionsStore({ dataDir });
    store.save([{ sessionId: 'a' }], 4242);
    expect(store.take(4242)).toEqual([]);
    store.save([{ sessionId: 'a' }], 4242);
    expect(store.take(5151)).toEqual([{ sessionId: 'a' }]);
  });

  it('clears an older file when a stop cuts off nothing', () => {
    const dataDir = tempDir();
    const store = createShutdownInterruptionsStore({ dataDir });
    store.save([{ sessionId: 'a' }]);
    store.save([]);
    expect(store.take()).toEqual([]);
  });

  it('drops sessions saved by a server that stayed down for more than a day', () => {
    const dataDir = tempDir();
    let now = 1_000;
    const store = createShutdownInterruptionsStore({ dataDir, now: () => now });
    store.save([{ sessionId: 'a' }]);
    now += SHUTDOWN_INTERRUPTIONS_MAX_AGE_MS + 1;
    expect(store.take()).toEqual([]);
    expect(store.take()).toEqual([]);
  });

  it('removes an unreadable file and reports it', () => {
    const dataDir = tempDir();
    fs.writeFileSync(path.join(dataDir, 'sessions-cut-by-shutdown.json'), '{"savedAt":1,"sessions":[{}]}');
    const store = createShutdownInterruptionsStore({ dataDir, now: () => 2 });
    expect(() => store.take()).toThrow(/Unreadable/);
    expect(store.take()).toEqual([]);
  });
});
