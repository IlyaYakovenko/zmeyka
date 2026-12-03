import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { metadata, move, candidates, profileMetadata, profileMove } from './api.mjs';

import { profiles as bots } from './profiles.mjs';

const profiles = {
  local: { milliseconds: 35, maxNodes: 2500 },
  sandbox: { milliseconds: 14, maxNodes: 800 }
};

export function createBotServer({ profile = 'hosted', candidate = 'baseline', duelTuning, onEnd, policy, w, onMove, fixed = false } = {}) {
  const options = profiles[profile];
  if (!candidates.includes(candidate)) throw new Error('Unknown duel candidate');
  if (!options && profile !== 'hosted') throw new Error(`Unknown search profile: ${profile}`);
  return createServer(async (request, response) => {
    const respond = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    let path = new URL(request.url, 'http://localhost').pathname.replace(/\/$/, '') || '/';
    const prefix = path.split('/')[1];
    const named = Object.hasOwn(bots, prefix);
    const id = named ? prefix : 'piton';
    if (named) path = path.slice(prefix.length + 1) || '/';
    const hosted = named || profile === 'hosted';
    const details = hosted ? profileMetadata(id, candidate) : metadata;
    if (request.method === 'GET' && (path === '/' || path === '/health')) {
      return respond(200, path === '/' ? details : { status: 'ok' });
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
      if (path === '/start' || (path === '/end' && !onEnd)) return respond(200, {});
      const body = JSON.parse(Buffer.concat(chunks));
      const event = { profile: id, version: details.version, gameId: body.game?.id, turn: body.turn, game: body.game?.ruleset?.name };
      if (path === '/end') {
        const living = body.board?.snakes;
        const outcome = !Array.isArray(living) ? 'unknown' : living.length === 0 ? 'draw'
          : !living.some(s => s.id === body.you?.id) ? 'loss' : living.length === 1 ? 'win' : 'unknown';
        onEnd({ ...event, outcome });
        return respond(200, {});
      }
      const started = performance.now();
      const clock = fixed ? () => 0 : undefined;
      const result = hosted
        ? profileMove(body, id, candidate, clock, duelTuning)
        : move(body, { ...options, policy, w, clock });
      respond(200, result);
      onMove?.({ ...event, milliseconds: performance.now() - started });
    } catch (error) {
      if (!response.headersSent) respond(400, { error: 'Invalid game request' });
      console.error(error.message);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8080);
  const profile = process.env.SEARCH_PROFILE ?? 'hosted';
  const log = event => data => console.log(JSON.stringify({ event, ...data }));
  const configuredCandidate = process.env.DUEL_CANDIDATE;
  const candidate = configuredCandidate === 'time-routes' ? 'strategy' : configuredCandidate ?? 'strategy';
  createBotServer({ profile, candidate, onMove: log('move'), onEnd: log('end') })
    .listen(port, '0.0.0.0', () => console.log(`Battlesnake listening on ${port} (${profile})`));
}
