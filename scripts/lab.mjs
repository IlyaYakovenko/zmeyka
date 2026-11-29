import { once } from 'node:events';
import { advance, chooseMove, moves, readState, weights } from '../src/engine.mjs';
import { duelSearch, hostedSearch, profiles } from '../src/profiles.mjs';
import { createBotServer } from '../src/server.mjs';

const width = 11;
const turns = 250;
const seeds = [101, 207, 331, 409];
const holdout = [541, 613, 727, 839, 919, 1049, 1151, 1277];
const mode = process.argv[2];

function rng(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function startRequest(seed, rules = 'standard', count = 2) {
  const random = rng(seed);
  const corners = [[1, 1], [9, 9], [1, 9], [9, 1]];
  const shift = Math.floor(random() * corners.length);
  const snakes = Array.from({ length: count }, (_, i) => {
    const [x, y] = corners[(i + shift) % corners.length];
    return { id: String(i), health: 100, body: Array.from({ length: 3 }, () => ({ x, y })) };
  });
  const food = rules === 'constrictor' ? [] : [{ x: 5, y: 5 }, ...snakes.map(snake => {
    const { x, y } = snake.body[0];
    return { x: x === 1 ? 2 : 8, y: y === 1 ? 2 : 8 };
  })];
  if (food.length && random() < 0.5) {
    food[0] = { x: 4 + Math.floor(random() * 3), y: 4 + Math.floor(random() * 3) };
  }
  return {
    game: { ruleset: { name: rules, settings: { hazardDamagePerTurn: 14 } }, timeout: 500 },
    board: { width, height: width, snakes, food, hazards: [] },
    turn: 0, you: snakes[0]
  };
}

function updateMap(state, random, rules, turn) {
  if (rules === 'constrictor') return;
  if (rules === 'royale' && turn % 25 === 0) {
    const margin = Math.min(4, Math.floor(turn / 50));
    for (let i = 0; i < state.field.size; i++) {
      const x = i % width;
      const y = Math.floor(i / width);
      if (Math.min(x, y, width - 1 - x, width - 1 - y) < margin) state.field.hazards[i] = 1;
    }
  }
  if (!state.food.length || random() < 0.15) {
    const available = Array.from({ length: state.field.size }, (_, i) => i).filter(cell =>
      !state.field.hazards[cell] && !state.food.includes(cell) &&
      !state.snakes.some(snake => snake.body.includes(cell)));
    if (available.length) state.food.push(available[Math.floor(random() * available.length)]);
  }
}

function game(seed, policies, rules, turnLimit = turns) {
  const random = rng(seed ^ 0x83e1);
  let state = readState(startRequest(seed, rules, policies.length));
  for (let turn = 1; turn <= turnLimit; turn++) {
    const directions = state.snakes.map((snake, i) => {
      const ordered = [snake, ...state.snakes.filter((_, index) => index !== i)];
      return moves.indexOf(chooseMove({ ...state, snakes: ordered }, {
        maxNodes: 160, maxDepth: 4, clock: () => 0, ...policies[Number(snake.id)]
      }));
    });
    state = advance(state, directions);
    if (state.snakes.length <= 1) return state.snakes[0]?.id;
    updateMap(state, random, rules, turn);
  }
}

function series(candidate, opponents, seedList, rules = 'standard', turnLimit = turns) {
  const result = { wins: 0, losses: 0, draws: 0 };
  for (const opponent of opponents) {
    for (const seed of seedList) {
      for (const seat of [0, 1]) {
        const winner = game(seed, seat === 0 ? [candidate, opponent] : [opponent, candidate], rules, turnLimit);
        if (winner === undefined) result.draws++;
        else if (winner === String(seat)) result.wins++;
        else result.losses++;
      }
    }
  }
  return result;
}

function tune() {
  const opponents = [{ policy: 'space' }, { policy: 'food' }, { w: weights, maxNodes: 100 }];
  const score = result => result.wins - result.losses;
  let best = { ...weights };
  let record = series({ w: best }, opponents, seeds);
  console.log(JSON.stringify({ train: 'initial', weights: best, ...record }));
  for (const parameter of Object.keys(weights)) {
    const before = best;
    for (const factor of [0.8, 1.2]) {
      const candidate = { ...before, [parameter]: Number((before[parameter] * factor).toFixed(4)) };
      const recordCandidate = series({ w: candidate }, opponents, seeds);
      console.log(JSON.stringify({ parameter, weights: candidate, ...recordCandidate }));
      if (score(recordCandidate) > score(record)) {
        best = candidate;
        record = recordCandidate;
      }
    }
  }
  const evaluation = series({ w: best }, [{ w: weights }], holdout);
  const alternate = ['royale', 'constrictor'].map(rules => ({
    rules, ...series({ w: best }, [{ w: weights }], holdout.slice(0, 4), rules)
  }));
  console.log(JSON.stringify({ holdout: evaluation, alternate, candidate: best,
    promote: evaluation.wins > evaluation.losses && alternate.every(s => s.wins >= s.losses) }));
}

function tournament() {
  const roster = Object.entries(profiles);
  const standings = Object.fromEntries(roster.map(([id]) => [id, { wins: 0, losses: 0, draws: 0 }]));
  for (const [index, [a, first]] of roster.entries()) {
    for (const [b, second] of roster.slice(index + 1)) {
      const result = series({ ...hostedSearch, w: first.weights },
        [{ ...hostedSearch, w: second.weights }], [...seeds, ...holdout]);
      standings[a].wins += result.wins;
      standings[a].losses += result.losses;
      standings[b].wins += result.losses;
      standings[b].losses += result.wins;
      standings[a].draws += result.draws;
      standings[b].draws += result.draws;
      console.log(JSON.stringify({ first: a, second: b, ...result }));
    }
  }
  console.log(JSON.stringify({ standings }));
}

function compareDuelSearch() {
  const baseline = { ...hostedSearch, w: weights };
  const replacements = [
    ['deep', { ...duelSearch, w: weights }],
    ['deep-press', { ...duelSearch, w: profiles.press.weights }]
  ];
  const opponents = [
    ['piton', baseline],
    ...Object.entries(profiles).filter(([id]) => id !== 'piton')
      .map(([id, profile]) => [id, { ...hostedSearch, w: profile.weights }])
  ];
  const matchSeeds = [...seeds, ...holdout];
  for (const [name, opponent] of opponents) {
    for (const [candidate, policy] of [['baseline', baseline], ...replacements]) {
      if (name === 'piton' && candidate === 'baseline') continue;
      const result = series(policy, [opponent], matchSeeds, 'standard', 450);
      console.log(JSON.stringify({ candidate, opponent: name, ...result }));
    }
  }
}

function benchmarkPosition(seed, rules, count, phase, profile) {
  const request = startRequest(seed, rules, count);
  if (phase === 0) return request;
  const huntDuel = profile === 'hunt' && rules === 'standard' && count === 2;
  const extent = phase === 1 ? 5 : huntDuel ? 16 : 11;
  for (const [index, snake] of request.board.snakes.entries()) {
    const { x, y } = snake.body[0];
    const dx = x === 1 ? 1 : -1;
    const dy = y === 1 ? 1 : -1;
    const path = [
      [0, 0], [1, 0], [2, 0], [3, 0], [3, -1], [2, -1],
      [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1],
      [-1, 2], [0, 2], [1, 2], [2, 2], [3, 2]
    ];
    const shorter = phase === 2 && rules === 'standard' && count === 2 && index === Number(huntDuel);
    const length = shorter ? extent - 1 : extent;
    snake.body = path.slice(0, length).map(([a, b]) => ({ x: x + a * dx, y: y + b * dy }));
    if (rules === 'constrictor') snake.body.push(snake.body.at(-1));
    snake.health = rules === 'constrictor' ? 100 : phase === 1 ? 64 : 18;
  }
  if (rules === 'royale' && phase === 2) {
    for (let i = 0; i < width; i++) {
      request.board.hazards.push({ x: i, y: 0 }, { x: i, y: width - 1 });
    }
  }
  request.turn = phase === 1 ? 25 : 120;
  return request;
}

async function benchmark(url, duelsOnly = false) {
  const profile = process.env.SEARCH_PROFILE ?? 'local';
  const server = url ? null : createBotServer({ profile, candidate: process.env.DUEL_CANDIDATE }).listen(0, '127.0.0.1');
  if (server) await once(server, 'listening');
  const target = (url ?? `http://127.0.0.1:${server.address().port}`).replace(/\/$/, '');
  const render = mode === 'bench-render';
  const samples = [];
  try {
    for (let batch = 0; batch < (url && !render ? 40 : 100); batch++) {
      const modes = duelsOnly ? Array(4).fill('standard') : ['standard', 'standard', 'royale', 'constrictor'];
      await Promise.all(modes.map(async (rules, i) => {
        const seed = duelsOnly ? (batch + 15) * 997 + i * 89 : batch + 15;
        const id = render ? Object.keys(profiles)[(batch + i) % 4] : profile;
        const request = benchmarkPosition(seed, rules, duelsOnly || i === 0 ? 2 : 4, batch % 3, id);
        const start = performance.now();
        const response = await fetch(target + (render ? '/' + id : '') + '/move', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request), signal: AbortSignal.timeout(2000)
        });
        if (!response.ok) {
          throw new Error(`Move failed with HTTP ${response.status} in ${rules}, turn ${request.turn}`);
        }
        const result = await response.json();
        samples.push(performance.now() - start);
        if (!moves.includes(result.move)) throw new Error('Invalid move response');
      }));
    }
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
  }
  samples.sort((a, b) => a - b);
  const percentile = p => samples[Math.ceil(p * samples.length) - 1].toFixed(1);
  console.log(JSON.stringify({ target: url ? 'remote' : profile, duelsOnly, samples: samples.length, p50: percentile(0.5),
    p99: percentile(0.99), max: percentile(1) }));
  if (samples.at(-1) >= 500 || samples[Math.ceil(0.99 * samples.length) - 1] >= (render ? 350 : 300)) process.exitCode = 1;
}

if (mode === 'tune') tune();
else if (mode === 'tournament') tournament();
else if (mode === 'duel-search') compareDuelSearch();
else if (mode === 'bench' || mode === 'bench-render') await benchmark(process.argv[3]);
else if (mode === 'bench-duels') await benchmark(process.argv[3], true);
else if (mode === 'smoke') {
  const search = {};
  const food = { policy: 'food' };
  const space = { policy: 'space' };
  for (const rules of ['standard', 'royale', 'constrictor']) {
    for (const count of rules === 'standard' ? [2, 4] : [4]) {
      const policies = [search, food, space, food].slice(0, count);
      const winners = seeds.map(seed => game(seed, policies, rules) ?? 'draw');
      console.log(JSON.stringify({ rules, count, winners }));
    }
  }
} else {
  console.error('Usage: node scripts/lab.mjs smoke|tune|tournament|duel-search|bench|bench-duels [public-url]');
  process.exitCode = 2;
}
