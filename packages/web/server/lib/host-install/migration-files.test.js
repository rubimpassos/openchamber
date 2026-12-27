import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AGENT, fakeSystem, FRONT, hostRoot, OWNER } from './fake-system.test-support.js';
import { migrateAccounts } from './migrate-accounts.js';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture() {
  const root = await hostRoot(cleanups);
  const accounts = { human: { ...OWNER, uid: process.getuid() }, front: FRONT, agent: AGENT };
  return {
    root,
    options: { root, accounts, system: fakeSystem(root), envFile: path.join(root, 'etc/openchamber/openchamber.env') },
    source: path.join(root, OWNER.home, '.config/openchamber'),
    front: path.join(root, FRONT.home, '.config/openchamber'),
  };
}

it('copies arbitrary Bot home files byte for byte without interpreting them as records', async () => {
  const { source, front, options } = await fixture();
  const relative = 'bots/home/bot-id/.omo/v2-state/toasts.json';
  const bytes = Buffer.from(' [ {"message":"hello"} ]\r\n');
  const file = path.join(source, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);

  await migrateAccounts(options);

  expect(await fs.readFile(path.join(front, relative))).toEqual(bytes);
});
