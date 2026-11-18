import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { bootstrap } from './bootstrap.js';
import { createApiRouter } from './api/routes.js';
import { createStaticHandler } from './api/static.js';

function hostnameOf(hostHeader = '') {
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1);
  return hostHeader.split(':')[0];
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function originAllowed(origin) {
  if (!origin) return true; // same-origin fetch sends Origin only for cross-origin/CORS
  try {
    const parsed = new URL(origin);
    return LOCAL_HOSTS.has(parsed.hostname === '::1' ? '[::1]' : parsed.hostname);
  } catch {
    return false;
  }
}

export function createApp({ rootDir, env } = {}) {
  const context = bootstrap({ rootDir, env });
  const { logger, config } = context;
  const api = createApiRouter(context);
  const serveStatic = createStaticHandler({ webDir: config.paths.webDir });

  const server = http.createServer((req, res) => {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    // Local-only guard also blocks DNS-rebinding attempts that arrive with a foreign Host.
    if (!LOCAL_HOSTS.has(hostnameOf(req.headers.host || ''))) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_host' }));
      return;
    }
    if (req.method === 'POST' && !originAllowed(req.headers.origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden_origin' }));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'GET, HEAD, POST' });
      res.end(JSON.stringify({ ok: false, error: 'method_not_allowed' }));
      return;
    }

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if (config.uiToken) {
        const authHeader = req.headers.authorization || '';
        const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
        const customToken = req.headers['x-housefly-token'] || url.searchParams.get('token');
        const providedToken = bearerToken || customToken;
        if (providedToken !== config.uiToken) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'unauthorized', message: 'Missing or invalid HouseFly UI token' }));
          return;
        }
      }
      api(req, res, url);
    } else {
      serveStatic(req, res, url);
    }
  });

  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    context.scheduler.stop();
    context.connections.stop();
    context.backtests?.close();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeIdleConnections?.();
      setTimeout(() => server.closeAllConnections?.(), 250).unref?.();
    });
    await context.close();
  }

  function listen(port = config.app.port, host = config.app.host) {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        const address = server.address();
        context.bound = { address: address.address, port: address.port };
        logger.info('http listening', { host: address.address, port: address.port });
        resolve(address);
      });
    });
  }

  return { context, server, listen, close };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const app = createApp();
  const { logger, config } = app.context;

  app
    .listen()
    .then((address) => {
      logger.info('HOUSEFLY dashboard', { url: `http://${address.address}:${address.port}` });
    })
    .catch((err) => {
      logger.error('failed to start', { error: err.message, code: err.code });
      process.exitCode = 1;
    });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutdown requested', { signal });
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      logger.error('shutdown failed', { error: err.message });
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('uncaughtException', (err) => {
    logger.error('uncaught exception', { error: err.message, stack: err.stack });
    shutdown('uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled rejection', { error: String(reason) });
  });
  void config;
}
