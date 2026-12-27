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

it('does not copy a Bot home symlink that escapes its source tree even if the human owns the target', async () => {
  const { source, front, options } = await fixture();
  const relative = 'bots/home/bot-id/escaped.json';
  const file = path.join(source, relative);
  const external = path.join(source, 'preferences.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(external, '{"locale":"pt-BR"}');
  await fs.symlink(external, file);

  const report = await migrateAccounts(options);

  const target = path.join(front, relative);
  await expect(fs.lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(report.files).toContainEqual({ source: file, target, class: 'front-door', status: 'outside-skipped' });
});

it('reports a dangling OpenCode config symlink and still migrates its sibling', async () => {
  const { root, options } = await fixture();
  const config = path.join(root, OWNER.home, '.config/opencode');
  const agentConfig = path.join(root, AGENT.home, '.config/opencode');
  await fs.mkdir(config, { recursive: true });
  await fs.symlink('missing-dir', path.join(config, 'instructions'));
  await fs.writeFile(path.join(config, 'opencode.json'), '{}');

  const report = await migrateAccounts(options);

  expect(report.files).toContainEqual({
    source: path.join(config, 'instructions'), target: path.join(agentConfig, 'instructions'),
    class: 'opencode', status: 'dangling-skipped',
  });
  await expect(fs.lstat(path.join(agentConfig, 'instructions'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(path.join(agentConfig, 'opencode.json'), 'utf8')).toBe('{}');
});

it.each([
  ['/home/alice/.opencode/bin/opencode', false],
  ['/usr/local/bin/owner-opencode', true],
])('reports and drops the migrated agent binary at %s', async (binary, alias) => {
  const { root, source, front, options } = await fixture();
  const from = path.join(source, 'settings.json');
  const settings = { opencodeBinary: binary, locale: 'pt-BR' };
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(from, JSON.stringify(settings));
  if (alias) {
    const link = path.join(root, binary);
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(path.join(root, OWNER.home, '.opencode/bin/opencode'), link);
  }
  const messages = [];

  const report = await migrateAccounts({ ...options, say: (line) => messages.push(line) });

  const agentSettings = path.join(root, AGENT.home, '.config/openchamber/settings.json');
  expect(JSON.parse(await fs.readFile(agentSettings, 'utf8'))).toEqual({ locale: 'pt-BR' });
  expect(JSON.parse(await fs.readFile(path.join(front, 'settings.json'), 'utf8'))).toEqual({ locale: 'pt-BR' });
  expect(JSON.parse(await fs.readFile(from, 'utf8'))).toEqual(settings);
  expect(report.files).toContainEqual(expect.objectContaining({ target: agentSettings, code: 'owner_home_executable_dropped' }));
  expect(messages.some((line) => line.includes('opencodeBinary'))).toBe(true);
});

it('keeps an executable setting outside the human home even with a common prefix', async () => {
  const { root, source, options } = await fixture();
  const settings = { opencodeBinary: `${AGENT.home}/bin/opencode` };
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, 'settings.json'), JSON.stringify(settings));

  await migrateAccounts(options);

  expect(JSON.parse(await fs.readFile(path.join(root, AGENT.home, '.config/openchamber/settings.json'), 'utf8'))).toEqual(settings);
});
