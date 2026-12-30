import { BridgeRequestError, bridgeRequestErrorResponse, sendBridgeMessage } from './api/bridge';
import { jsonResponse } from './jsonResponse';

type McpBridgeRequest = { method: string; encodedName: string; body: unknown; directory?: string };

export const mcpBridgeResponse = async ({ encodedName, ...request }: McpBridgeRequest): Promise<Response> => {
  if (encodedName.includes('/')) return jsonResponse({ error: 'Not available in VS Code' }, 501);
  const name = encodedName ? decodeURIComponent(encodedName) : undefined;
  try {
    return jsonResponse(await sendBridgeMessage('api:config/mcp', { ...request, name }));
  } catch (error) {
    if (error instanceof BridgeRequestError && error.status !== undefined) return bridgeRequestErrorResponse(error);
    return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
};
