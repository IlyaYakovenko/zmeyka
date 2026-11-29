import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { candidates, hillclimbDuel } from '../src/api.mjs';
import { createBotServer } from '../src/server.mjs';
import { profiles } from '../src/profiles.mjs';

const cli = process.argv[2] ?? 'battlesnake';
const seedStart = Number(process.argv[3] ?? 9100);
const finalists = process.argv.slice(4);
const climbing = finalists.length === 1 && finalists[0] === 'hillclimb';
const challenging = finalists.length === 1 && ['challenge', 'escape-challenge'].includes(finalists[0]);
if (!Number.isSafeInteger(seedStart) || seedStart < 0 || seedStart > 2147483524) {
  throw new Error('Provide a non-negative integer seed no greater than 2147483524');
}
if (!climbing && !challenging && (new Set(finalists).size !== finalists.length ||
    finalists.some(candidate => candidate === 'baseline' || !candidates.includes(candidate)))) {
  throw new Error('Provide distinct, known candidates for direct confirmation');
}
const run = promisify(execFile);
await run(cli, ['play', '--help']);
const deeperSearch = { maxNodes: 512, maxDepth: 8, riskNodes: 768, milliseconds: 24 };
const challengeRivals = [
  ['deep-growth', { ...hillclimbDuel, ...deeperSearch,
    w: { ...hillclimbDuel.w, length: 12, food: 3.4 } }],
  ['deep-pressure', { ...hillclimbDuel, ...deeperSearch,
    w: { ...hillclimbDuel.w, territory: 3, pressure: 7 } }]
];

async function series(candidate, firstSeed, pairs, duelTuning, fixed = false, challenge = false) {
  const servers = [
    createBotServer({ candidate, duelTuning, fixed }),
    createBotServer({ fixed, candidate: challenge ? 'hillclimb' : 'baseline' }),
    ...(challenge ? challengeRivals.map(([, tuning]) =>
      createBotServer({ duelTuning: tuning, fixed })) : [])
  ];
  try {
    for (const server of servers) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    const urls = servers.map(s => 'http://127.0.0.1:' + s.address().port);
    const opponents = Object.keys(profiles).map(name => [name, urls[1] + '/' + name]);
    if (challenge) {
      for (const [i, [name]] of challengeRivals.entries()) opponents.push([name, urls[i + 2] + '/piton']);
    }
    let score = 0, personal = 0, elapsed = 0, moves = 0, wins = 0;
    const byOpponent = {};
    servers[0].on('request', (req, res) => {
      if (req.url !== '/piton/move') return;
      const start = performance.now();
      res.once('finish', () => { elapsed += performance.now() - start; moves++; });
    });
    for (const [opponent, url] of opponents) {
      byOpponent[opponent] = 0;
      for (let seed = firstSeed; seed < firstSeed + pairs; seed++) {
        for (const swap of [false, true]) {
          const sides = [['--name', 'candidate', '--url', urls[0] + '/piton'],
            ['--name', 'opponent', '--url', url]];
          const { stdout, stderr } = await run(cli, ['play', '--width', '11', '--height', '11', '--gametype', 'standard',
            '--map', 'standard', '--timeout', '500', '--seed', String(seed),
            ...(swap ? sides.reverse() : sides).flat()], { maxBuffer: 16 * 1024 * 1024 });
          const ending = (stdout + stderr).match(/Game completed after \d+ turns\. (It was a draw|candidate was the winner|opponent was the winner)\./);
          if (!ending) throw new Error('Unknown CLI result: ' + (stdout + stderr).slice(-500));
          const points = ending[1] === 'It was a draw' ? 0.5 : Number(ending[1].startsWith('candidate'));
          wins += Number(points === 1);
          score += points;
          byOpponent[opponent] += points;
          if (opponent === 'piton') personal += points - 0.5;
        }
      }
    }
    const result = { candidate, firstSeed, games: pairs * opponents.length * 2, score, wins, personal,
      meanMs: elapsed / moves, byOpponent };
    console.log(JSON.stringify(result));
    return result;
  } finally {
    await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve))));
  }
}
function order(a, b) {
  return b.score - a.score || Number(b.candidate === 'baseline') -
    Number(a.candidate === 'baseline') || a.meanMs - b.meanMs;
}

async function confirm(names, firstSeed) {
  if (!names.length) return 'baseline';
  const control = await series('baseline', firstSeed, 24);
  const passed = [];
  for (const name of names) {
    const check = await series(name, firstSeed, 24);
    if ((check.score - control.score) / check.games >= 0.05 && check.personal > 0) passed.push(check);
  }
  return passed.sort(order)[0]?.candidate ?? 'baseline';
}

async function hillClimb(firstSeed) {
  const trainingPairs = 3;
  const base = await series('baseline', firstSeed, trainingPairs, undefined, true);
  let best = { w: { ...profiles.piton.weights, escapeSpace: 3, pressure: 3, lengthAdvantage: 2 },
    safeRoot: true, riskNodes: 384 };
  let record = await series('baseline', firstSeed, trainingPairs, best, true);
  const steps = { territory: 0.6, length: 3, food: 0.8, mobility: 1.2,
    escapeSpace: 3, pressure: 3, lengthAdvantage: 2 };
  for (const scale of [1, 0.5]) {
    for (const [key, step] of Object.entries(steps)) {
      const center = best;
      for (const direction of [-1, 1]) {
        const value = Math.max(0, Number((center.w[key] + direction * step * scale).toFixed(2)));
        if (value === center.w[key]) continue;
        const trial = { ...center, w: { ...center.w, [key]: value } };
        console.log(JSON.stringify({ trial: key, value, scale, weights: trial.w }));
        const next = await series('baseline', firstSeed, trainingPairs, trial, true);
        if (next.score > record.score || (next.score === record.score && next.wins > record.wins)) {
          best = trial;
          record = next;
          console.log(JSON.stringify({ accepted: best, score: record.score, wins: record.wins }));
        }
      }
    }
  }
  const holdoutSeed = firstSeed + 100;
  const control = await series('baseline', holdoutSeed, 24);
  const heldOut = await series('baseline', holdoutSeed, 24, best);
  const gain = (heldOut.score - control.score) / heldOut.games;
  const selected = gain >= 0.05 && heldOut.personal > 0 ? 'hillclimb' : 'baseline';
  console.log(JSON.stringify({ trainingBaseline: base.score, trainingScore: record.score,
    trainingWins: record.wins, testingGain: gain, tuning: best, selected }));
  return selected;
}

async function challengeRelease(firstSeed) {
  const growth = { w: { ...hillclimbDuel.w, length: 10, food: 2.4 } };
  const searchVariants = [
    ['depth', { ...hillclimbDuel, ...deeperSearch }],
    ['growth', { ...hillclimbDuel, ...growth }],
    ['growth-depth', { ...hillclimbDuel, ...growth, ...deeperSearch }]
  ];
  const escapeVariants = [
    ['tail-travel', { ...hillclimbDuel, w: { ...hillclimbDuel.w, tailTravel: true } }],
    ['catchup', { ...hillclimbDuel, w: { ...hillclimbDuel.w, catchup: true } }],
    ['tail-and-catchup', { ...hillclimbDuel, w: { ...hillclimbDuel.w, tailTravel: true, catchup: true } }]
  ];
  const variants = finalists[0] === 'escape-challenge' ? escapeVariants : searchVariants;
  const play = (seed, pairs, tuning) => series('hillclimb', seed, pairs, tuning, false, true);
  console.log(JSON.stringify({ trial: 'incumbent' }));
  const control = await play(firstSeed, 8);
  let best;
  let record = control;
  for (const [name, tuning] of variants) {
    console.log(JSON.stringify({ trial: name, tuning }));
    const next = await play(firstSeed, 8, tuning);
    if (next.score > record.score) {
      best = [name, tuning];
      record = next;
    }
  }
  if (!best) return 'hillclimb';
  const [name, tuning] = best;
  const holdoutSeed = firstSeed + 100;
  console.log(JSON.stringify({ finalist: name, tuning }));
  const baseline = await play(holdoutSeed, 16);
  const trial = await play(holdoutSeed, 16, tuning);
  const gain = (trial.score - baseline.score) / trial.games;
  const selected = gain >= 0.05 && trial.personal > 0 ? name : 'hillclimb';
  console.log(JSON.stringify({ finalist: name, gain, baseline, trial, tuning, selected }));
  return selected;
}

let selected;
if (challenging) {
  selected = await challengeRelease(seedStart);
} else if (climbing) {
  selected = await hillClimb(seedStart);
} else if (finalists.length) {
  selected = await confirm(finalists, seedStart);
} else {
  const qualifying = [];
  for (const candidate of candidates) qualifying.push(await series(candidate, seedStart, 12));
  const winner = qualifying.sort(order)[0].candidate;
  selected = await confirm(winner === 'baseline' ? [] : [winner], seedStart + 100);
}
console.log(JSON.stringify({ selected }));
