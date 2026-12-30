import type { Request } from './http-contracts.js';
import { frontDoorStamp } from '../security/client-address.js';
import { isString } from './guards.js';

const CLIENT_ORIGIN_HEADER = 'x-openchamber-client-origin';

export const requestOrigin = (req: Pick<Request, 'headers' | 'secure' | 'socket'>) => {
  const stamped = frontDoorStamp(req, CLIENT_ORIGIN_HEADER);
  if (stamped) return stamped;
  const forwarded = req.headers['x-forwarded-proto'];
  const forwardedProtocol = isString(forwarded) ? forwarded.split(',', 1)[0] : undefined;
  const proto = forwardedProtocol ? forwardedProtocol.trim() : req.secure ? 'https' : 'http';
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const host = isString(hostHeader) ? hostHeader.split(',', 1)[0]?.trim() : undefined;
  if (!host) {
    return null;
  }
  return `${proto}://${host}`;
};

export const stampClientOrigin = (req: Request) => {
  const origin = requestOrigin(req);
  if (origin) req.headers[CLIENT_ORIGIN_HEADER] = origin;
  else delete req.headers[CLIENT_ORIGIN_HEADER];
};

export const isOAuthCallbackPath = (pathname: string) => (
  /^\/api\/(?:guests\/[a-z][a-z0-9-]*|tracker\/ext-[a-z][a-z0-9-]*)\/oauth\/callback$/.test(pathname)
  || /^\/api\/mcp\/oauth\/[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?\/callback$/.test(pathname)
);
