import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { createBotServer } from '../src/server.mjs';
import { profiles } from '../src/profiles.mjs';

const { cli, firstSeed, pairCount, challenger } = isMainThread ? {
  cli: process.argv[2] ?? 'battlesnake',
  firstSeed: Number(process.argv[3] ?? 19500),
  pairCount: Number(process.argv[4] ?? 24),
  challenger: process.argv[5] ?? 'terminal-extended'
} : workerData;
if (!Number.isInteger(firstSeed) || firstSeed < 0 || !Number.isInteger(pairCount) || pairCount < 1) {
  throw new Error('Provide a non-negative starting seed and a positive pair count');
}
const incumbent = process.env.PITON_DUEL_CONTROL ?? 'hillclimb';
const variants = [incumbent, challenger];
const external = Object.entries(JSON.parse(process.env.PITON_DUEL_RIVALS ?? '{}'));
for (const [, endpoint] of external) {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
    throw new Error('External rivals must use a loopback HTTP URL');
  }
}
const roster = external.length ? external.map(([name]) => name)
  : [...Object.keys(profiles), 'deep-growth', 'deep-pressure'];
const stages = [[firstSeed, pairCount]];
const deep = { safeRoot: true, maxNodes: 512, maxDepth: 8, riskNodes: 768, milliseconds: 24 };
const deepWeights = { ...profiles.piton.weights, escapeSpace: 3, pressure: 3, lengthAdvantage: 3 };
const rivals = {
  'deep-growth': { ...deep, w: { ...deepWeights, length: 12, food: 3.4 } },
  'deep-pressure': { ...deep, w: { ...deepWeights, territory: 3, pressure: 7 } }
};

async function play(rival) {
  const dir = await mkdtemp(join(tmpdir(), 'piton-terminal-check-'));
  const log = join(dir, 'game.log');
  const tuning = rivals[rival];
  const endpoint = external.find(([name]) => name === rival)?.[1];
  const controllers = variants.map(candidate => createBotServer({ candidate }));
  const opponent = endpoint ? null : createBotServer({ candidate: incumbent, duelTuning: tuning });
  const servers = opponent ? [...controllers, opponent] : controllers;
  const boards = new Map();
  let opening;
  for (const server of controllers) {
    server.prependListener('request', (request) => {
      if (request.url !== '/piton/start') return;
      const chunks = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        const { board, you } = JSON.parse(Buffer.concat(chunks));
        const cell = p => p.y * board.width + p.x;
        const heads = board.snakes.map(s => cell(s.body[0])).sort((a, b) => a - b);
        const snapshot = JSON.stringify([heads, board.food.map(cell).sort((a, b) => a - b)]);
        if (!boards.has(opening.seed)) boards.set(opening.seed, snapshot);
        opening.seen = true;
        opening.mismatch = boards.get(opening.seed) !== snapshot;
        if (opening.mismatch || heads[opening.side] !== cell(you.body[0])) {
          opening.discarded = true;
          opening.child.kill();
        }
      });
    });
  }
  try {
    await Promise.all(servers.map(server => {
      server.listen(0, '127.0.0.1');
      return once(server, 'listening');
    }));
    const url = (server, profile) => `http://127.0.0.1:${server.address().port}/${profile}`;
    const results = [];
    for (const [first, seeds] of stages) {
      const result = variants.map(() => ({ wins: 0, losses: 0, draws: 0, discarded: 0 }));
      for (let seed = first; seed < first + seeds; seed++) {
        for (const side of [0, 1]) {
          for (const index of (seed % 2 === side ? [0, 1] : [1, 0])) {
            const snakes = [['--name', 'candidate', '--url', url(controllers[index], 'piton')],
              ['--name', 'opponent', '--url', endpoint ?? url(opponent, tuning ? 'piton' : rival)]];
            const args = ['play', '--width', '11', '--height', '11', '--gametype', 'standard', '--map', 'standard',
              '--timeout', '500', '--seed', String(seed)];
            let accepted = false;
            for (let attempt = 0; attempt < 16; attempt++) {
              const order = (side + attempt) % 2 ? snakes.toReversed() : snakes;
              const file = await open(log, 'w');
              let code;
              try {
                const child = spawn(cli, [...args, ...order.flat()], { stdio: ['ignore', file.fd, file.fd] });
                opening = { seed, side, child };
                [code] = await once(child, 'close');
              } finally {
                await file.close();
              }
              const context = `${rival}, seed ${seed}, side ${side}, ${variants[index]}`;
              const output = await readFile(log, 'utf8');
              if (!opening.seen || opening.mismatch) throw new Error(`Unverified opening for ${context}\n${output.slice(-800)}`);
              if (opening.discarded) {
                result[index].discarded++;
                continue;
              }
              const end = output.match(/Game completed after \d+ turns\. (It was a draw|candidate was the winner|opponent was the winner)\./);
              if (code !== 0 || /^WARN\b/m.test(output) || !end) throw new Error(`${context}\n${output.slice(-800)}`);
              result[index][end[1].startsWith('candidate') ? 'wins' : end[1].startsWith('opponent') ? 'losses' : 'draws']++;
              accepted = true;
              break;
            }
            if (!accepted) throw new Error(`Could not pair ${rival}, seed ${seed}, side ${side}`);
          }
        }
        if ((seed - first + 1) % 8 === 0 && seed + 1 < first + seeds) {
          console.log(JSON.stringify({ rival, first, completedSeeds: seed - first + 1, seeds }));
        }
      }
      console.log(JSON.stringify({ rival, first, seeds, control: result[0], candidate: result[1] }));
      results.push(result);
    }
    return { rival, results, boards: [...boards] };
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await rm(log, { force: true });
    await rmdir(dir);
  }
}

if (!isMainThread) {
  parentPort.postMessage(await play(workerData.rival));
} else {
  const runs = await Promise.all(roster.map(async rival => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { rival, cli, firstSeed, pairCount, challenger } });
    const [result] = await once(worker, 'message');
    return result;
  }));
  const expected = JSON.stringify(runs[0].boards);
  if (runs.some(run => JSON.stringify(run.boards) !== expected)) throw new Error('Roster started from different boards');
  const summaries = stages.map(([first, seeds], stage) => {
    const points = index => runs.reduce((sum, run) => {
      const { wins, draws } = run.results[stage][index];
      return sum + wins + draws / 2;
    }, 0);
    const perArm = seeds * 2 * roster.length;
    const control = points(0), candidate = points(1);
    return { first, seeds, perArm, control, candidate, gain: (candidate - control) / perArm,
      headToHead: runs.find(run => run.rival === 'piton')?.results[stage][1] ?? null };
  });
  const result = summaries.at(-1);
  console.log(JSON.stringify({ variants, roster, summaries, passes: Boolean(result.headToHead &&
    result.gain >= 0.05 && result.headToHead.wins > result.headToHead.losses) }));
}

