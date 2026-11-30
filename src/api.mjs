import { profiles, hostedSearch, duelSearchFor } from './profiles.mjs';
import { chooseMove, readState } from './engine.mjs';

export const metadata = {
  apiversion: '1', color: '#147d68', head: 'default', tail: 'default', version: '1.0.0'
};

export function move(request, options = {}) {
  const timeout = request.game.timeout ?? 500;
  const budget = Math.max(0, timeout - 100);
  return {
    move: chooseMove(readState(request), {
      ...options, milliseconds: Math.min(options.milliseconds ?? 18, budget),
      terminalMilliseconds: Math.min(options.terminalMilliseconds ?? 0, budget)
    })
  };
}

export const candidates = [
  'baseline', 'safe', 'risk384', 'risk768', 'safe-risk384', 'safe-risk768',
  'escape384', 'escape-press384', 'hillclimb', 'terminal-check', 'terminal-extended', 'time-race', 'time-routes'
];

const hillclimbDuel = {
  w: { ...profiles.piton.weights, escapeSpace: 3, pressure: 3, lengthAdvantage: 3 },
  safeRoot: true,
  riskNodes: 384
};

const timeDuelWeights = {
  'time-race': { ...hillclimbDuel.w, arrivalBlend: 0.6 },
  'time-routes': { ...hillclimbDuel.w, arrivalBlend: 0.5, safeRoutes: true }
};

export function profileMetadata(id, candidate = 'baseline') {
  const profile = profiles[id];
  if (id === 'piton' && candidate === 'terminal-check') {
    return { ...metadata, version: '1.2.1-terminal-check' };
  }
  if (id === 'piton' && candidate === 'terminal-extended') {
    return { ...metadata, version: '1.2.1-terminal-extended' };
  }
  if (id === 'piton' && candidate === 'hillclimb') {
    return { ...metadata, version: '1.2.0-hillclimb' };
  }
  if (id === 'piton' && Object.hasOwn(timeDuelWeights, candidate)) {
    return { ...metadata, version: `1.3.0-${candidate}` };
  }
  const version = id === 'piton' ? '1.1.4' : profile.version ?? `${metadata.version}-${id}`;
  return { ...metadata, color: profile.color ?? metadata.color,
    version: id === 'piton' && candidate !== 'baseline' ? `${version}-${candidate}` : version };
}

export function profileMove(payload, id, candidate = 'baseline', clock, duelTuning) {
  const duel = (id === 'piton' || id === 'hunt') && payload.board.snakes.length === 2 &&
    payload.game.ruleset?.name === 'standard' && !payload.board.hazards?.length;
  const search = duel ? duelSearchFor(payload.board, payload.you, id) : hostedSearch;
  const terminal = candidate === 'terminal-check' || candidate === 'terminal-extended';
  const standardArena = payload.board.width === 11 &&
    payload.board.height === 11 && (!payload.game.map || payload.game.map === 'standard');
  const terminalCheck = terminal && standardArena;
  const timeWeights = Object.hasOwn(timeDuelWeights, candidate) ? timeDuelWeights[candidate] : null;
  const tuning = duelTuning ?? (candidate === 'hillclimb' || terminal || timeWeights ? hillclimbDuel : undefined);
  if (duel && id === 'piton' && tuning) {
    const w = !duelTuning && standardArena && timeWeights ? timeWeights : tuning.w;
    return move(payload, { ...search, ...tuning, w, clock, avoidOpeningDraw: true, terminalCheck,
      terminalMilliseconds: candidate === 'terminal-extended' && terminalCheck ? 50 : 0 });
  }
  const active = duel && id === 'piton' ? candidate : 'baseline';
  const escape = active.startsWith('escape');
  const baseWeights = profiles[id].weights;
  const w = escape
    ? { ...baseWeights, escapeSpace: 6, pressure: active === 'escape-press384' ? 5 : 0 }
    : baseWeights;
  return move(payload, { ...search, w, clock,
    avoidOpeningDraw: duel && id === 'piton', safeRoot: escape || active.includes('safe'),
    riskNodes: escape || active.includes('risk') ? Number(active.slice(-3)) : 0 });
}
