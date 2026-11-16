import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const inventory = JSON.parse(fs.readFileSync(path.join(here, 'endpoints.json'), 'utf8'));

export const ENDPOINTS = Object.freeze(inventory.endpoints);
export const ENDPOINTS_META = Object.freeze({
  source: inventory.source,
  baseUrl: inventory.baseUrl,
  generatedAt: inventory.generatedAt,
  count: inventory.count,
});

function segments(value) {
  return value.split('/').filter(Boolean);
}

/**
 * Matches a concrete request path against the inventory templates.
 * Returns { endpoint, params } or null. Only documented operations can be called.
 */
export function findEndpoint(method, requestPath) {
  const upper = String(method || '').toUpperCase();
  const clean = String(requestPath || '').split('?')[0].replace(/\/+$/, '') || '/';
  for (const endpoint of ENDPOINTS) {
    if (endpoint.method !== upper) continue;
    if (endpoint.path === clean) return { endpoint, params: {} };
    const templateParts = segments(endpoint.path);
    const actualParts = segments(clean);
    if (templateParts.length !== actualParts.length) continue;
    const params = {};
    let matches = true;
    for (let i = 0; i < templateParts.length; i += 1) {
      const part = templateParts[i];
      const actual = actualParts[i];
      if (part.startsWith('{') && part.endsWith('}')) {
        params[part.slice(1, -1)] = decodeURIComponent(actual);
      } else if (part !== actual) {
        matches = false;
        break;
      }
    }
    if (matches) return { endpoint, params };
  }
  return null;
}

export function weightFor(method, requestPath) {
  const found = findEndpoint(method, requestPath);
  return found?.endpoint.weight ?? 1;
}

export function listEndpoints() {
  return ENDPOINTS.map((endpoint) => ({
    method: endpoint.method,
    path: endpoint.path,
    summary: endpoint.summary,
    tag: endpoint.tag,
    auth: endpoint.auth,
    weight: endpoint.weight,
    params: endpoint.params,
    bodySchema: endpoint.bodySchema,
  }));
}
