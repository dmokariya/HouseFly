import { ProxyAgent } from 'undici';

/**
 * trueIP HTTP proxy dispatcher. Every Delta REST call must egress through this proxy.
 * The proxy URL contains credentials and is never logged; callers only see booleans.
 */
export function createProxyDispatcher(proxyUrl) {
  if (!proxyUrl) return undefined;
  return new ProxyAgent(proxyUrl);
}
