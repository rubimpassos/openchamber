import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JsonValue } from '../../shared/json-values.js';
import { awsSsoRecord } from './aws-sso-storage.js';
import { ProtectedMcpError } from './contract.js';
import type { AwsSsoDefinition } from './definition-types.js';
import { writePrivateFile } from './state-files.js';

type WorkerCredentials = {
  readonly definition: AwsSsoDefinition;
  readonly credentials: JsonValue | undefined;
  readonly secretDirectory: string;
  readonly portalEndpoint?: string | undefined;
  readonly now: () => number;
};

const quoteArgument = (value: string): string => {
  if (/[\r\n\0]/.test(value)) throw new ProtectedMcpError('aws_config_invalid', { status: 500 });
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
};

export async function prepareAwsWorkerCredentials({ definition, credentials, secretDirectory, portalEndpoint, now }: WorkerCredentials) {
  const { tokens } = awsSsoRecord(credentials);
  if (!tokens || tokens.expiresAt <= now()) {
    throw new ProtectedMcpError('authorization_required', { status: 409 });
  }
  const tokenFile = path.join(secretDirectory, '.aws-sso-token.json');
  const configFile = path.join(secretDirectory, '.aws-config');
  const helper = fileURLToPath(new URL('./aws-credential-process.js', import.meta.url));
  const endpoint = portalEndpoint ?? `https://portal.sso.${definition.region}.amazonaws.com${definition.region.startsWith('cn-') ? '.cn' : ''}`;
  await writePrivateFile(tokenFile, `${JSON.stringify({ tokens, endpoint })}\n`);
  const config = definition.profiles.map((profile) => [
    profile.name === 'default' ? '[default]' : `[profile ${profile.name}]`,
    'output = json',
    `credential_process = ${[process.execPath, helper, tokenFile, profile.accountId, profile.roleName].map(quoteArgument).join(' ')}`,
    '',
  ].join('\n')).join('\n');
  await writePrivateFile(configFile, config);
  return {
    configFile,
    accessToken: tokens.accessToken,
    expiresAt: tokens.expiresAt,
    profile: definition.defaultProfile,
    profiles: definition.profiles.map((profile) => profile.name).join(','),
  };
}
