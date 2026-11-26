import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { metadata, move } from './api.mjs';

const profiles = {
  local: { milliseconds: 35, maxNodes: 2500 },
  sandbox: { milliseconds: 14, maxNodes: 800 }
};

export function createBotServer({ profile = 'local', policy, w, onMove, fixed = false } = {}) {
  const options = profiles[profile];
  if (!options) throw new Error(`Unknown search profile: ${profile}`);
  return createServer(async (request, response) => {
    const respond = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const path = new URL(request.url, 'http://localhost').pathname.replace(/\/$/, '') || '/';
    if (request.method === 'GET' && (path === '/' || path === '/health')) {
      return respond(200, path === '/' ? metadata : { status: 'ok' });
    }
    if (request.method !== 'POST' || !['/start', '/move', '/end'].includes(path)) {
      return respond(404, { error: 'Unknown endpoint' });
    }
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 128 * 1024) {
          respond(413, { error: 'Request too large' });
          return;
        }
        chunks.push(chunk);
      }
      if (path !== '/move') return respond(200, {});
      const body = JSON.parse(Buffer.concat(chunks));
      const started = performance.now();
      const result = move(body, { ...options, policy, w, clock: fixed ? () => 0 : undefined });
      respond(200, result);
      onMove?.({ turn: body.turn, game: body.game.ruleset?.name, milliseconds: performance.now() - started });
    } catch (error) {
      if (!response.headersSent) respond(400, { error: 'Invalid game request' });
      console.error(error.message);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8080);
  const profile = process.env.SEARCH_PROFILE ?? 'local';
  createBotServer({ profile, onMove: ({ milliseconds, turn, game }) => {
    if (milliseconds >= 60) console.warn(JSON.stringify({ event: 'slow_move', milliseconds, turn, game }));
  } }).listen(port, '0.0.0.0', () => console.log(`Battlesnake listening on ${port} (${profile})`));
}
