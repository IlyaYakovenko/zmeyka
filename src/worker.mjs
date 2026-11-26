import { metadata, move } from './api.mjs';
import { hostedSearch, profiles } from './profiles.mjs';

export default {
  async fetch(request, env = {}) {
    const path = new URL(request.url).pathname.replace(/\/$/, '') || '/';
    const profileId = env.BOT_PROFILE ?? 'piton';
    const profile = Object.hasOwn(profiles, profileId) ? profiles[profileId] : null;
    if (!profile) return Response.json({ error: 'Unknown bot profile' }, { status: 500 });
    if (request.method === 'GET' && path === '/') {
      return Response.json(profile.color
        ? { ...metadata, color: profile.color, version: `${metadata.version}-${profileId}` }
        : metadata);
    }
    if (request.method === 'GET' && path === '/health') return Response.json({ status: 'ok' });
    if (request.method !== 'POST' || !['/start', '/move', '/end'].includes(path)) {
      return Response.json({ error: 'Unknown endpoint' }, { status: 404 });
    }
    if (path !== '/move') return Response.json({});
    try {
      return Response.json(move(await request.json(), { ...hostedSearch, w: profile.weights }));
    } catch {
      return Response.json({ error: 'Invalid game request' }, { status: 400 });
    }
  }
};
