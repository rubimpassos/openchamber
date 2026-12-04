import { OpenCode } from '@opencode/client';
import { assertOpenCodeApiResponse } from '../opencode/prompt-response.js';
import type { SessionClient } from './opencode-client-contract.js';

const buildDirectoryHeaders = (directory: string | undefined) => {
  const headers: Record<string, string> = {};
  if (directory) headers['x-opencode-directory'] = encodeURIComponent(directory);
  return headers;
};

export interface OpenCodeClientOptions {
  baseUrl: string;
  headers?: Parameters<typeof OpenCode.make>[0]['headers'];
  directory?: string | undefined;
  fetchImpl?: Parameters<typeof OpenCode.make>[0]['fetch'];
}

export function createOpenCodeClient(options: OpenCodeClientOptions): SessionClient;
export function createOpenCodeClient({ baseUrl, headers, directory, fetchImpl }: OpenCodeClientOptions) {
  return OpenCode.make({
    baseUrl,
    headers: { ...headers, ...buildDirectoryHeaders(directory) },
    fetch: async (...args) => {
      const response = await (fetchImpl ?? globalThis.fetch)(...args);
      assertOpenCodeApiResponse(response);
      return response;
    },
  });
}
