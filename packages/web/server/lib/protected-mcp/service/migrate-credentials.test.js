import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate, parseManifest, readEnvironmentValue } from './migrate.js';

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const SECRET = 'synthetic-migration-token-8c41';
const fingerprintOf = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);

const manifestFor = (source) => parseManifest({
  version: 1,
  connections: [{
    id: 'pmcp_00000000000000a1',
    source: 'legacy:example/github',
    definition: { name: 'example-github', transport: 'stdio', stdio: { command: '/usr/local/bin/github-mcp-server', env: { GITHUB_PERSONAL_ACCESS_TOKEN: { secret: 'token' } } } },
    credentials: { token: source },
  }],
});

async function scratch() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'protected-mcp-migrate-credentials-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  return { root, stateDir: path.join(root, 'state') };
}

describe('credentials the migration reads', () => {
  it('reads quoted environment files the way systemd does', () => {
    expect(readEnvironmentValue(`A=1\nTOKEN=${JSON.stringify('va"lue$x')}\n`, 'TOKEN')).toBe('va"lue$x');
    expect(readEnvironmentValue('TOKEN=plain\n', 'TOKEN')).toBe('plain');
    expect(readEnvironmentValue("TOKEN='quoted value'\n", 'TOKEN')).toBe('quoted value');
    expect(readEnvironmentValue('TOKEN=first\nTOKEN=second\n', 'TOKEN')).toBe('first');
    expect(() => readEnvironmentValue('TOKEN="unfinished\n', 'TOKEN')).toThrow(expect.objectContaining({ code: 'credential_unreadable' }));
    expect(readEnvironmentValue('OTHER=1\n', 'TOKEN')).toBeNull();
  });

  it('reads a named credential file while removing only its final newline', async () => {
    // Given
    const { root, stateDir } = await scratch();
    const file = path.join(root, 'token.txt');
    await fs.writeFile(file, `${SECRET}\r\n\r\n`);
    // When
    const result = await migrate({ stateDir, manifest: manifestFor({ file }), dryRun: true });
    // Then
    expect(result.report[0].fingerprints.token).toBe(fingerprintOf(`${SECRET}\r\n`));
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('reads the string at a key path of a JSON credential file, such as a Google client\'s secret', async () => {
    // Given a client JSON that holds the secret beside other fields.
    const { root, stateDir } = await scratch();
    const file = path.join(root, 'client_secret.json');
    await fs.writeFile(file, JSON.stringify({ installed: { client_id: 'fixture-client', client_secret: SECRET } }));
    // When the migration reads it.
    const result = await migrate({ stateDir, manifest: manifestFor({ file, json: ['installed', 'client_secret'] }), dryRun: true });
    // Then the slot holds that string alone, a path to no string leaves it missing, and a malformed path is refused.
    expect(result.report[0].fingerprints.token).toBe(fingerprintOf(SECRET));
    await expect(migrate({ stateDir, manifest: manifestFor({ file, json: ['web', 'client_secret'] }), dryRun: true })).rejects.toMatchObject({ code: 'credential_missing' });
    expect(() => manifestFor({ file, json: [] })).toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
  });
});
