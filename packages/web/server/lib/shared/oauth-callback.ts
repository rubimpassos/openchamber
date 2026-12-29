import type { Request } from './http-contracts.js';
import { isString } from './guards.js';

export const requestOrigin = (req: Pick<Request, 'headers' | 'secure'>) => {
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
