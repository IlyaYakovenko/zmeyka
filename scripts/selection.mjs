import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { candidates } from '../src/api.mjs';
import { createBotServer } from '../src/server.mjs';
import { profiles } from '../src/profiles.mjs';

const cli = process.argv[2] ?? 'battlesnake';
const seedStart = Number(process.argv[3] ?? 9100);
if (!Number.isSafeInteger(seedStart) || seedStart < 0 || seedStart > 2147483524) {
  throw new Error('Provide a non-negative integer seed no greater than 2147483524');
}
const run = promisify(execFile);
await run(cli, ['play', '--help']);
async function series(candidate, firstSeed, pairs) {
  const servers = [createBotServer({ candidate }), createBotServer()];
  try {
    for (const server of servers) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    const urls = servers.map(s => 'http://127.0.0.1:' + s.address().port);
    let score = 0, personal = 0, elapsed = 0, moves = 0;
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
          score += points;
          if (opponent === 'piton') personal += points - 0.5;
        }
      }
    }
    const result = { candidate, firstSeed, games: pairs * 8, score, personal, meanMs: elapsed / moves };
    console.log(JSON.stringify(result));
    return result;
  } finally {
    await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve))));
  }
}
const qualifying = [];
for (const candidate of candidates) qualifying.push(await series(candidate, seedStart, 12));
qualifying.sort((a, b) => b.score - a.score || Number(b.candidate === 'baseline') -
  Number(a.candidate === 'baseline') || a.meanMs - b.meanMs);
const winner = qualifying[0].candidate;
let selected = 'baseline';
if (winner !== selected) {
  const control = await series('baseline', seedStart + 100, 24);
  const check = await series(winner, seedStart + 100, 24);
  if ((check.score - control.score) / check.games >= 0.05 && check.personal > 0) selected = winner;
}
console.log(JSON.stringify({ selected }));
