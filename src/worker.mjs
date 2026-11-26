import { metadata, move } from './api.mjs';

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname.replace(/\/$/, '') || '/';
    if (request.method === 'GET' && path === '/') return Response.json(metadata);
    if (request.method === 'GET' && path === '/health') return Response.json({ status: 'ok' });
    if (request.method !== 'POST' || !['/start', '/move', '/end'].includes(path)) {
      return Response.json({ error: 'Unknown endpoint' }, { status: 404 });
    }
    if (path !== '/move') return Response.json({});
    try {
      return Response.json(move(await request.json(), { maxNodes: 96, maxDepth: 3 }));
    } catch {
      return Response.json({ error: 'Invalid game request' }, { status: 400 });
    }
  }
};
