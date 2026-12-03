import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { advance, chooseMove, moves, readState } from '../src/engine.mjs';
import { createBotServer } from '../src/server.mjs';
import worker from '../src/worker.mjs';
import { profileMove } from '../src/api.mjs';
import { duelSearch, duelSearchFor, hostedSearch, profiles } from '../src/profiles.mjs';

test('time-routes applies only to PITON on a standard 11-by-11 duel board', () => {
  // Arena game da47150f-2043-4c52-92b7-4dcb39859f07, turn 5.
  const you = snake('piton', [[6, 3], [6, 4], [6, 5]], 95);
  const rival = snake('rival', [[5, 4], [5, 5], [5, 6], [5, 7]], 99);
  const payload = request([you, rival], { map: 'standard', food: [[10, 4], [6, 10], [5, 1]] });
  Object.assign(payload.board, { width: 11, height: 11 });
  payload.turn = 5;
  const clock = () => 0;
  assert.equal(profileMove(payload, 'piton', 'hillclimb', clock).move, 'down');
  assert.equal(profileMove(payload, 'piton', 'time-routes', clock).move, 'right');
  for (const id of ['hunt', 'control', 'press']) {
    assert.deepEqual(profileMove(payload, id, 'time-routes', clock), profileMove(payload, id, 'hillclimb', clock));
  }
  payload.game.map = 'wrapped';
  assert.deepEqual(profileMove(payload, 'piton', 'time-routes', clock),
    profileMove(payload, 'piton', 'hillclimb', clock));
});

const point = ([x, y]) => ({ x, y });
const snake = (id, body, health = 100) => ({ id, body: body.map(point), health });
function request(snakes, { food = [], hazards = [], name = 'standard', map = '', timeout = 500 } = {}) {
  return {
    game: { timeout, map, ruleset: { name, settings: { hazardDamagePerTurn: 14 } } },
    turn: 1,
    you: snakes[0],
    board: { width: 7, height: 7, snakes, food: food.map(point), hazards: hazards.map(point) }
  };
}

test('a vacated tail is passable; a doubled tail remains occupied', () => {
  const a = snake('a', [[2, 3], [2, 2], [2, 1]]);
  const b = snake('b', [[5, 3], [4, 3], [3, 3]]);
  const doubled = snake('b', [[5, 3], [4, 3], [3, 3], [3, 3]]);
  assert.equal(advance(readState(request([a, b])), [1, 1]).snakes.length, 2);
  assert.deepEqual(advance(readState(request([a, doubled])), [1, 1]).snakes.map(s => s.id), ['b']);
});

test('equal heads draw, and food restores health before collisions', () => {
  const a = snake('a', [[2, 3], [2, 2], [2, 1]], 1);
  const b = snake('b', [[4, 3], [4, 2], [4, 1]]);
  const food = [[3, 3]];
  assert.equal(advance(readState(request([a, b], { food })), [1, 3]).snakes.length, 0);
  const result = advance(readState(request([a, b], { food, hazards: food })), [1, 1]);
  assert.equal(result.snakes[0].health, 100);
  assert.equal(result.snakes[0].body.length, 4);
  assert.equal(result.food.length, 0);
});

test('search takes an immediate forced win', () => {
  const a = snake('a', [[1, 1], [1, 0], [2, 0], [3, 0]]);
  const b = snake('b', [[0, 0], [1, 0], [1, 0]]);
  const state = readState(request([a, b]));
  assert.equal(chooseMove(state, { clock: () => 0 }), 'left');
});

test('PITON avoids an early head collision when two guaranteed exits are available', () => {
  // Arena replay e85ef35e-02f8-4f93-ba71-f41e7fbd10d0, turn 12.
  const piton = snake('piton', [[5, 5], [5, 6], [4, 6], [4, 5]], 96);
  const opponent = snake('opponent', [[3, 5], [2, 5], [2, 6], [2, 7]], 90);
  const payload = request([piton, opponent], { food: [[8, 10]] });
  Object.assign(payload.board, { width: 11, height: 11 });
  const state = readState(payload);
  const search = { ...duelSearch, clock: () => 0 };
  assert.equal(chooseMove(state, search), 'left');
  assert.ok(['right', 'down'].includes(chooseMove(state, { ...search, avoidOpeningDraw: true })));
});

test('PITON uses the only guaranteed exit from a double head collision threat', () => {
  // Arena replay 076a376f-a9e6-4a69-a24e-a243d0f06a30, turn 3.
  const piton = snake('piton', [[5, 6], [5, 7], [5, 8]], 97);
  const opponent = snake('opponent', [[6, 5], [7, 5], [8, 5]], 97);
  const payload = request([piton, opponent], { food: [[10, 4], [6, 10], [5, 5]] });
  Object.assign(payload.board, { width: 11, height: 11 });
  assert.equal(chooseMove(readState(payload), {
    ...duelSearch, clock: () => 0, avoidOpeningDraw: true
  }), 'left');
});

test('PITON looks farther ahead before entering a late duel trap', () => {
  // Arena replay bcadd9cd-8de6-4fd5-b776-819202153c2f, turn 189.
  const piton = snake('piton', [
    [9, 2], [8, 2], [8, 1], [7, 1], [7, 2], [7, 3], [8, 3],
    [9, 3], [10, 3], [10, 4], [10, 5], [10, 6], [10, 7]
  ], 77);
  const opponent = snake('opponent', [
    [5, 0], [6, 0], [6, 1], [6, 2], [6, 3], [6, 4], [6, 5], [6, 6],
    [5, 6], [5, 7], [5, 8], [5, 9], [5, 10], [6, 10], [7, 10]
  ], 86);
  const food = [[0, 7], [0, 5], [3, 10], [2, 9], [2, 10], [0, 0], [4, 4]];
  const payload = request([piton, opponent], { food });
  Object.assign(payload.board, { width: 11, height: 11 });
  const state = readState(payload);
  assert.equal(chooseMove(state, { ...duelSearch, clock: () => 0 }), 'right');
  const options = duelSearchFor(payload.board, payload.you);
  assert.equal(chooseMove(state, { ...options, clock: () => 0 }), 'down');
  assert.strictEqual(duelSearchFor(payload.board, opponent), duelSearch);
  const awayFromEdge = { ...piton, body: [point([5, 5]), ...piton.body.slice(1)] };
  assert.strictEqual(duelSearchFor(payload.board, awayFromEdge), duelSearch);
});

test('constrictor grows after collisions and keeps health at 100', () => {
  const a = snake('a', [[2, 2], [2, 1], [2, 1]]);
  const constrictor = readState(request([a], { name: 'constrictor' }));
  const first = advance(constrictor, [0]);
  assert.equal(first.snakes[0].health, 100);
  assert.equal(first.snakes[0].body.length, 4);
  const second = advance(first, [0]);
  assert.equal(second.snakes[0].body.length, 5);
  assert.equal(second.snakes[0].body.at(-1), second.snakes[0].body.at(-2));
});

test('Hunt looks past a trap at the edge when it is already longer', () => {
  // Arena replay 290177dd-5ecc-46a3-98c0-d45dacd4fd26, turn 211.
  const hunt = snake('hunt', [
    [2, 1], [2, 2], [2, 3], [2, 4], [1, 4], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8],
    [0, 9], [0, 10], [1, 10], [2, 10], [3, 10], [4, 10], [4, 9], [3, 9], [2, 9], [1, 9]
  ], 92);
  const opponent = snake('opponent', [
    [4, 1], [4, 2], [4, 3], [4, 4], [5, 4], [6, 4], [7, 4], [8, 4],
    [9, 4], [10, 4], [10, 5], [10, 6], [10, 7], [9, 7], [8, 7]
  ], 50);
  const food = [[8, 0], [1, 0], [5, 0], [4, 0], [5, 2], [1, 2]];
  const payload = request([hunt, opponent], { food });
  Object.assign(payload.board, { width: 11, height: 11 });
  const state = readState(payload);
  const style = { w: profiles.hunt.weights, clock: () => 0 };
  const options = duelSearchFor(payload.board, payload.you, 'hunt');
  assert.equal(chooseMove(state, { ...hostedSearch, ...style }), 'left');
  assert.equal(chooseMove(state, { ...options, ...style }), 'down');
  assert.strictEqual(duelSearchFor(payload.board, opponent, 'hunt'), hostedSearch);
});

test('zero search budget returns a safe move and honors a lethal hazard', () => {
  const a = snake('a', [[0, 0], [0, 0], [0, 0]], 3);
  const state = readState(request([a], { name: 'royale', hazards: [[0, 1]] }));
  assert.equal(chooseMove(state, { maxNodes: 0 }), 'right');
});

test('runs all four API endpoints and handles concurrent move requests', async t => {
  const a = snake('a', [[2, 3], [2, 2], [2, 1]]);
  const b = snake('b', [[5, 3], [4, 3], [3, 3]]);
  const server = createBotServer({ profile: 'sandbox' }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await (await fetch(base)).json()).apiversion, '1');
  const post = (path, payload) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
  });
  for (const endpoint of ['/start', '/end']) {
    assert.equal((await post(endpoint, request([a, b]))).status, 200);
  }
  await Promise.all(['standard', 'standard', 'royale', 'constrictor'].map(async name => {
    const response = await post('/move', request([a, b], { name }));
    assert.equal(response.status, 200);
    assert.ok(moves.includes((await response.json()).move));
  }));
});

test('Worker uses the same public API as the local bot', async () => {
  const a = snake('a', [[0, 0], [0, 0], [0, 0]]);
  const payload = request([a], { name: 'royale', hazards: [[0, 1]] });
  const result = await worker.fetch(new Request('https://example.com/move', {
    method: 'POST', body: JSON.stringify(payload)
  }));
  assert.equal(result.status, 200);
  assert.ok(moves.includes((await result.json()).move));
  const metadata = await worker.fetch(new Request('https://example.com/'));
  assert.equal((await metadata.json()).apiversion, '1');
});

test('deployed profiles use distinct metadata and their configured search policy', async () => {
  const a = snake('a', [[2, 3], [2, 2], [2, 1]]);
  const b = snake('b', [[5, 3], [4, 3], [3, 3]]);
  const payload = request([a, b], { food: [[3, 3], [4, 1]] });
  const colors = new Set();
  for (const [id, profile] of Object.entries(profiles)) {
    const env = { BOT_PROFILE: id };
    const details = await worker.fetch(new Request('https://example.com/'), env);
    const { color, version } = await details.json();
    colors.add(color);
    assert.equal(version, id === 'piton' ? '1.1.4' : profile.version ?? `1.0.0-${id}`);
    const response = await worker.fetch(new Request('https://example.com/move', {
      method: 'POST', body: JSON.stringify(payload)
    }), env);
    const expected = chooseMove(readState(payload), {
      ...(id === 'piton' ? duelSearch : hostedSearch), w: profile.weights, clock: () => 0,
      avoidOpeningDraw: id === 'piton'
    });
    assert.deepEqual(await response.json(), { move: expected });
  }
  assert.equal(colors.size, 4);
});

test('Render profile endpoints match Worker metadata and baseline moves', async t => {
  const server = createBotServer({ fixed: true }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const payload = request([snake('a', [[1,1],[1,0],[2,0],[3,0]]), snake('b', [[0,0],[1,0],[1,0]])]);
  for (const id of Object.keys(profiles)) {
    for (const path of ['/', '/move', '/start', '/end']) {
      const init = path === '/' ? {} : { method: 'POST', body: JSON.stringify(payload) };
      const actual = await fetch(base + '/' + id + path, init);
      const expected = await worker.fetch(new Request('https://example.com' + path, init), { BOT_PROFILE: id });
      assert.equal(actual.status, 200);
      assert.deepEqual(await actual.json(), await expected.json());
    }
  }
  assert.equal((await fetch(base + '/missing/move')).status, 404);
});

test('safe candidate retains its only guaranteed exit on an exhausted budget', () => {
  const a = snake('a', [[5,6],[5,7],[5,8]]);
  const b = snake('b', [[6,5],[7,5],[8,5]]);
  const payload = request([a,b], { food: [[5,5]] });
  Object.assign(payload.board, { width: 11, height: 11 });
  assert.equal(chooseMove(readState(payload), { milliseconds: 0, safeRoot: true }), 'left');
});

test('hosted PITON 1.4.0 takes the escape from the longer snake', async t => {
  const a = snake('a', [[3, 9], [3, 8], [3, 7], [4, 7], [5, 7], [6, 7], [7, 7]], 99);
  const b = snake('b', [
    [4, 6], [3, 6], [3, 5], [3, 4], [3, 3], [3, 2], [3, 1], [2, 1], [1, 1], [0, 1], [0, 2], [1, 2], [2, 2]
  ], 97);
  const payload = request([a, b], { map: 'standard', food: [[9, 7]] });
  Object.assign(payload.board, { width: 11, height: 11 });
  const server = createBotServer({ candidate: 'strategy', fixed: true }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/piton';
  assert.equal((await (await fetch(url)).json()).version, '1.4.0');
  const response = await fetch(url + '/move', { method: 'POST', body: JSON.stringify(payload) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { move: 'left' });
});

test('hosted PITON Royale strategy can eat in an otherwise lethal hazard', () => {
  const a = snake('a', [[0, 0], [1, 0], [1, 0]], 15);
  const b = snake('b', [[9, 9], [9, 9], [9, 9]]);
  const payload = request([a, b], { name: 'royale', hazards: [[0, 1]], food: [[0, 1]] });
  Object.assign(payload.board, { width: 11, height: 11 });
  assert.deepEqual(profileMove(payload, 'piton', 'strategy'), { move: 'up' });
});

test('hosted PITON Constrictor fallback leaves room to continue growing', () => {
  const a = snake('a', [[2, 0], [1, 0], [0, 0]]);
  const b = snake('b', [[2, 2], [1, 2], [0, 2]]);
  const payload = request([a, b], { name: 'constrictor', timeout: 0 });
  Object.assign(payload.board, { width: 11, height: 11 });
  assert.deepEqual(profileMove(payload, 'piton', 'strategy'), { move: 'right' });
});
