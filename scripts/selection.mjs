import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { candidates } from '../src/api.mjs';
import { createBotServer } from '../src/server.mjs';
import { profiles } from '../src/profiles.mjs';

const cli = process.argv[2] ?? 'battlesnake';
const seedStart = Number(process.argv[3] ?? 9100);
const finalists = process.argv.slice(4);
const climbing = finalists.length === 1 && finalists[0] === 'hillclimb';
if (!Number.isSafeInteger(seedStart) || seedStart < 0 || seedStart > 2147483524) {
  throw new Error('Provide a non-negative integer seed no greater than 2147483524');
}
if (!climbing && (new Set(finalists).size !== finalists.length ||
    finalists.some(candidate => candidate === 'baseline' || !candidates.includes(candidate)))) {
  throw new Error('Provide distinct, known candidates for direct confirmation');
}
const run = promisify(execFile);
await run(cli, ['play', '--help']);
async function series(candidate, firstSeed, pairs, duelTuning, fixed = false) {
  const servers = [createBotServer({ candidate, duelTuning, fixed }), createBotServer({ fixed })];
  try {
    for (const server of servers) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    const urls = servers.map(s => 'http://127.0.0.1:' + s.address().port);
    let score = 0, personal = 0, elapsed = 0, moves = 0, wins = 0;
    servers[0].on('request', (req, res) => {
      if (req.url !== '/piton/move') return;
      const start = performance.now();
      res.once('finish', () => { elapsed += performance.now() - start; moves++; });
    });
    for (const opponent of Object.keys(profiles)) {
      for (let seed = firstSeed; seed < firstSeed + pairs; seed++) {
        for (const swap of [false, true]) {
          const sides = [['--name', 'candidate', '--url', urls[0] + '/piton'],
            ['--name', 'opponent', '--url', urls[1] + '/' + opponent]];
          const { stdout, stderr } = await run(cli, ['play', '--width', '11', '--height', '11', '--gametype', 'standard',
            '--map', 'standard', '--timeout', '500', '--seed', String(seed),
            ...(swap ? sides.reverse() : sides).flat()], { maxBuffer: 16 * 1024 * 1024 });
          const ending = (stdout + stderr).match(/Game completed after \d+ turns\. (It was a draw|candidate was the winner|opponent was the winner)\./);
          if (!ending) throw new Error('Unknown CLI result: ' + (stdout + stderr).slice(-500));
          const points = ending[1] === 'It was a draw' ? 0.5 : Number(ending[1].startsWith('candidate'));
          wins += Number(points === 1);
          score += points;
          if (opponent === 'piton') personal += points - 0.5;
        }
      }
    }
    const result = { candidate, firstSeed, games: pairs * 8, score, wins, personal, meanMs: elapsed / moves };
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

let selected;
if (climbing) {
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
