const moveNames = ['up', 'left', 'down', 'right'];
const width11 = 11;
const cells11 = width11 ** 2;
const bits = Array.from({ length: cells11 }, (_, i) => 1n << BigInt(i));
const boardMask = (1n << BigInt(cells11)) - 1n;
const leftEdge = bits.filter((_, i) => i % width11 === 0).reduce((a, b) => a | b, 0n);
const rightEdge = leftEdge << 10n;
const win = 10_000;

function adjacent(cells) {
  return ((cells & ~leftEdge) >> 1n) | ((cells & ~rightEdge) << 1n) |
    (cells >> 11n) | ((cells << 11n) & boardMask);
}

function countCells(cells) {
  let count = 0;
  for (; cells; cells >>= 32n) {
    let word = Number(cells & 0xffffffffn);
    word -= (word >>> 1) & 0x55555555;
    word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
    count += ((((word + (word >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24);
  }
  return count;
}

function makePosition(request) {
  const { board, game, you } = request;
  const { width, height } = board;
  const size = width * height;
  const toCell = ({ x, y }) => x >= 0 && x < width && y >= 0 && y < height ? y * width + x : -1;
  const rules = [game.ruleset?.name, game.map].map(value => value?.toLowerCase() ?? '');
  const standard = rules.every(value => !value || value === 'standard');
  const royale = rules.includes('royale');
  const constrictor = rules.includes('constrictor');
  const opponents = board.snakes.filter(snake => snake.id !== you.id);
  const snakes = [you, ...opponents].map(snake => ({ health: snake.health, body: snake.body.map(toCell) }));
  const neighbors = Array.from({ length: size }, (_, i) => [
    i + width < size ? i + width : -1,
    i % width > 0 ? i - 1 : -1,
    i >= width ? i - width : -1,
    i % width + 1 < width ? i + 1 : -1
  ]);
  const food = new Uint8Array(size);
  for (const point of board.food ?? []) food[toCell(point)] = 1;
  const hazards = new Uint32Array(size);
  for (const point of board.hazards ?? []) {
    const cell = toCell(point);
    if (cell >= 0) hazards[cell]++;
  }
  const damage = Math.max(0, Math.min(100, game.ruleset?.settings?.hazardDamagePerTurn ?? 14));
  const blocked = new Uint8Array(size);
  for (const { body } of snakes) {
    for (let i = 0; i < body.length - Number(!constrictor); i++) blocked[body[i]] = 1;
  }
  return { width, height, size, neighbors, standard, royale, constrictor, snakes, blocked, food, hazards, damage };
}

function spread(position, starts, visit) {
  const { size, neighbors, blocked } = position;
  const distance = new Int16Array(size).fill(-1);
  const queue = [...new Set(starts)];
  for (const cell of queue) distance[cell] = 0;
  for (let i = 0; i < queue.length; i++) {
    const cell = queue[i];
    visit?.(cell, distance[cell]);
    for (const next of neighbors[cell]) {
      if (next < 0 || blocked[next] || distance[next] >= 0) continue;
      distance[next] = distance[cell] + 1;
      queue.push(next);
    }
  }
  return distance;
}

function routeCapacity(position, root) {
  const { size, width, blocked, neighbors } = position;
  const seen = new Uint8Array(size);
  const color = cell => (cell % width + Math.floor(cell / width)) % 2;
  const rootColor = color(root);
  seen[root] = 1;
  let longest = 1;
  for (const exit of neighbors[root]) {
    if (exit < 0 || blocked[exit] || seen[exit]) continue;
    const queue = [exit];
    seen[exit] = 1;
    let same = 1;
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      if (color(current) === rootColor) same++;
      for (const next of neighbors[current]) {
        if (next < 0 || blocked[next] || seen[next]) continue;
        seen[next] = 1;
        queue.push(next);
      }
    }
    longest = Math.max(longest, Math.min(same * 2, (queue.length + 1 - same) * 2 + 1));
  }
  return longest;
}

function refugeCost(position, root, health) {
  const { food, hazards, damage, blocked, neighbors, size } = position;
  if (health <= 0) return 180;
  const best = new Int16Array(size);
  best[root] = health;
  const queue = [{ cell: root, health, depth: 0 }];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    const depth = current.depth + 1;
    for (const next of neighbors[current.cell]) {
      if (next < 0 || blocked[next]) continue;
      const remaining = food[next] ? 100 : current.health - 1 - hazards[next] * damage;
      if (remaining <= best[next]) continue;
      if (food[next] || !hazards[next]) return depth * 3 + Math.max(0, 35 - remaining);
      best[next] = remaining;
      queue.push({ cell: next, health: remaining, depth });
    }
  }
  return 180;
}

function pickFallback(position) {
  const { width, height, size, neighbors, snakes, blocked, food, hazards, damage, royale, constrictor, standard } = position;
  const [ours, ...opponents] = snakes;
  const danger = new Uint8Array(size);
  const opportunity = new Float64Array(size);
  const healthAfter = (cell, health) => constrictor || food[cell] ? 100 : health - 1 - hazards[cell] * damage;
  const rivalHeads = [];
  for (const { body, health } of opponents) {
    const head = body[0];
    if (!(head >= 0)) continue;
    rivalHeads.push(head);
    const options = neighbors[head].filter(cell => cell >= 0 && !blocked[cell] && healthAfter(cell, health) > 0);
    for (const cell of options) {
      if (body.length >= ours.body.length) danger[cell] = 1;
      else opportunity[cell] += 12 / options.length;
    }
  }
  const rivalDistance = spread(position, rivalHeads);
  let move = 0;
  let safety = 0;
  let score = -Infinity;
  for (const [direction, cell] of neighbors[ours.body[0]].entries()) {
    if (cell < 0 || blocked[cell]) continue;
    const health = healthAfter(cell, ours.health);
    const tier = health <= 0 ? 1 : danger[cell] ? 2 : 3;
    if (tier < safety) continue;
    let area = 0;
    let territory = 0;
    let safeCells = 0;
    let nearestFood = -1;
    spread(position, [cell], (next, steps) => {
      area++;
      if (rivalDistance[next] < 0 || steps + 1 < rivalDistance[next]) territory++;
      if (!hazards[next]) safeCells++;
      if (food[next] && nearestFood < 0) nearestFood = steps;
    });
    const exits = neighbors[cell].filter(next => next >= 0 && next !== cell && !blocked[next]).length;
    const centerDistance = Math.abs(2 * (cell % width) - width + 1) +
      Math.abs(2 * Math.floor(cell / width) - height + 1);
    let value = 1.4 * area + 0.8 * territory + 3 * exits + opportunity[cell] - 0.1 * centerDistance;
    if (!exits) value -= 80;
    if (constrictor) {
      value -= 1.5 * (area - routeCapacity(position, cell));
    } else {
      value -= 4 * Math.max(0, ours.body.length + 2 - area);
      if (nearestFood >= 0) {
        let foodValue = 15 + 1.3 * Math.max(0, 65 - ours.health);
        if (standard && snakes.length > 2) foodValue += 4 * Math.max(0, 12 - ours.body.length) + 18 * Number(nearestFood === 0);
        value += foodValue / (nearestFood + 1);
      }
      if (royale || hazards[cell]) {
        const cost = Math.max(0, ours.health - 1 - health);
        value += 0.8 * safeCells - 1.2 * cost;
        if (royale && cost > 0) value -= refugeCost(position, cell, health);
      }
    }
    if (tier > safety || value > score) {
      move = direction;
      safety = tier;
      score = value;
    }
  }
  return { move, danger, safe: safety === 3 };
}

function scoreDuel(snakes, territory, reach, food, mobility) {
  const [ours, theirs] = snakes;
  const gap = ours.body.length - theirs.body.length;
  let score = 2 * (territory[0] - territory[1]) + 13 * Math.max(-8, Math.min(8, gap)) +
    4 * (mobility[0] - mobility[1]) + Math.trunc((ours.health - theirs.health) / 8);
  for (let player = 0; player < 2; player++) {
    const snake = snakes[player];
    const hunger = Math.max(0, 55 - snake.health);
    const growth = food[player] ? Math.trunc((45 + 2 * hunger) / food[player]) : -hunger;
    const room = 5 * Math.min(0, reach[player] - snake.body.length - 3);
    score += (player === 0 ? 1 : -1) * (growth + room);
  }
  return score;
}

function evaluateStandard(snakes, food, releases, mobility) {
  const opens = [];
  let free = boardMask;
  for (const { body } of snakes) {
    for (const [i, cell] of body.entries()) {
      const release = body.length - i;
      if (release <= 1 || releases[cell] !== release) continue;
      free &= ~bits[cell];
      opens[release] = (opens[release] ?? 0n) | bits[cell];
    }
  }
  let ours = bits[snakes[0].body[0]], theirs = bits[snakes[1].body[0]];
  let seenOurs = ours, seenTheirs = theirs;
  let ownedOurs = ours, ownedTheirs = theirs;
  const nearest = [ours & food ? 1 : 0, theirs & food ? 1 : 0];
  const gap = snakes[0].body.length - snakes[1].body.length;
  for (let step = 1; ours || theirs; step++) {
    free |= opens[step] ?? 0n;
    const claimed = seenOurs | seenTheirs;
    ours = step <= snakes[0].health ? adjacent(ours) & free & ~seenOurs : 0n;
    theirs = step <= snakes[1].health ? adjacent(theirs) & free & ~seenTheirs : 0n;
    seenOurs |= ours;
    seenTheirs |= theirs;
    const contested = ours & theirs;
    ours &= ~(claimed | (gap <= 0 ? contested : 0n));
    theirs &= ~(claimed | (gap >= 0 ? contested : 0n));
    ownedOurs |= ours;
    ownedTheirs |= theirs;
    if (!nearest[0] && (ours & food)) nearest[0] = step + 1;
    if (!nearest[1] && (theirs & food)) nearest[1] = step + 1;
  }
  return scoreDuel(snakes, [countCells(ownedOurs), countCells(ownedTheirs)],
    [countCells(seenOurs), countCells(seenTheirs)], nearest, mobility);
}

function evaluateRoyale(position, snakes, food, releases, mobility) {
  const { neighbors, hazards, damage } = position;
  const arrivals = snakes.map(snake => {
    const time = new Uint8Array(cells11);
    const health = new Uint8Array(cells11);
    const head = snake.body[0];
    const queue = [head];
    time[head] = 1;
    health[head] = snake.health;
    for (let i = 0; i < queue.length; i++) {
      const cell = queue[i];
      for (const next of neighbors[cell]) {
        if (next < 0 || time[next] || releases[next] > time[cell]) continue;
        const remaining = food & bits[next] ? 100 : health[cell] - 1 - hazards[next] * damage;
        if (remaining <= 0) continue;
        time[next] = time[cell] + 1;
        health[next] = remaining;
        queue.push(next);
      }
    }
    return time;
  });
  const territory = [0, 0], reach = [0, 0], nearest = [0, 0];
  const gap = snakes[0].body.length - snakes[1].body.length;
  for (let cell = 0; cell < cells11; cell++) {
    const us = arrivals[0][cell], them = arrivals[1][cell];
    if (us) reach[0]++;
    if (them) reach[1]++;
    let owner = -1;
    if (us && (!them || us < them || (us === them && gap > 0))) owner = 0;
    else if (them && (!us || them < us || (us === them && gap < 0))) owner = 1;
    if (owner < 0) continue;
    territory[owner]++;
    const steps = arrivals[owner][cell];
    if ((food & bits[cell]) && (!nearest[owner] || steps < nearest[owner])) nearest[owner] = steps;
  }
  return scoreDuel(snakes, territory, reach, nearest, mobility);
}

function searchDuel(position, fallback, clock, deadline, maxNodes) {
  const { snakes, neighbors, hazards, damage, royale } = position;
  const maxDepth = royale ? 4 : 10;
  const releaseByDepth = Array.from({ length: maxDepth + 1 }, () => new Uint8Array(cells11));
  const initialFood = position.food.reduce((mask, food, cell) => food ? mask | bits[cell] : mask, 0n);
  const avoids = fallback.safe ? fallback.danger : null;
  const result = [];
  let nodes = 0;
  const costOf = cell => 1 + (royale ? hazards[cell] * damage : 0);

  function solve(snakes, food, depth, alpha, beta, prefer = 0, root = false) {
    if (nodes >= maxNodes || clock() >= deadline) return null;
    nodes++;
    const releases = releaseByDepth[depth];
    releases.fill(0);
    for (const { body } of snakes) {
      for (let i = 0; i < body.length; i++) releases[body[i]] = Math.max(releases[body[i]], body.length - i);
    }
    const options = snakes.map(({ body, health }, player) => {
      const moves = [];
      for (let i = 0; i < 4; i++) {
        const direction = (i + (player === 0 ? prefer : 0)) % 4;
        const cell = neighbors[body[0]][direction];
        if (cell >= 0 && releases[cell] <= 1 && ((food & bits[cell]) || health > costOf(cell))) moves.push(direction);
      }
      return moves;
    });
    const [ours, theirs] = options;
    if (!ours.length) return theirs.length ? -win - depth : 0;
    if (!theirs.length) {
      if (root) result[0] = ours[0];
      return win + depth;
    }
    if (!depth) {
      const mobility = options.map(moves => moves.length);
      return royale ? evaluateRoyale(position, snakes, food, releases, mobility) :
        evaluateStandard(snakes, food, releases, mobility);
    }
    const project = ({ body, health }, direction) => {
      const head = neighbors[body[0]][direction];
      const next = [head, ...body.slice(0, -1)];
      const eats = food & bits[head];
      if (eats) next.push(next.at(-1));
      return { body: next, health: eats ? 100 : health - costOf(head) };
    };
    const responses = theirs.map(direction => project(snakes[1], direction));
    let best = -2 * win;
    for (const direction of ours) {
      const head = neighbors[snakes[0].body[0]][direction];
      if (root && avoids?.[head]) continue;
      const next = project(snakes[0], direction);
      let worst = 2 * win;
      for (const rival of responses) {
        const opposing = rival.body[0];
        const difference = Math.sign(next.body.length - rival.body.length);
        const score = head === opposing ? difference * (win + depth) :
          solve([next, rival], food & ~(bits[head] | bits[opposing]), depth - 1,
            Math.max(alpha, best), Math.min(beta, worst));
        if (score === null) return null;
        worst = Math.min(worst, score);
        if (worst <= Math.max(alpha, best)) break;
      }
      if (worst > best) {
        best = worst;
        if (root) result[0] = direction;
      }
      if (best >= beta) break;
    }
    return best;
  }

  let preferred = fallback.move;
  for (let depth = 2; depth <= maxDepth; depth++) {
    result.length = 0;
    const score = solve(snakes, initialFood, depth, -2 * win, 2 * win, preferred, true);
    if (score === null || !result.length) break;
    preferred = result[0];
  }
  return preferred;
}

function searchConstrictor(position, fallback, turn, clock, deadline) {
  const { snakes, neighbors } = position;
  const heads = snakes.map(snake => snake.body[0]);
  const lengths = snakes.map(snake => snake.body.length);
  const bodies = snakes.map(({ body }) => body.reduce((mask, cell) => mask | bits[cell], 0n));
  const candidates = neighbors[heads[0]].map((cell, move) => ({ cell, move })).filter(({ cell }) =>
    cell >= 0 && !position.blocked[cell] && !fallback.danger[cell]);
  if (candidates.length < 2 || !candidates.some(({ move }) => move === fallback.move)) return fallback.move;

  function rollout(first, sample) {
    const current = heads.slice();
    const occupied = bodies.slice();
    let seed = BigInt((turn + 1) * 87143 + (sample + 1) * 174343 + current[0]);
    const random = () => {
      seed = BigInt.asUintN(64, seed ^ (seed << 13n));
      seed ^= seed >> 7n;
      seed = BigInt.asUintN(64, seed ^ (seed << 17n));
      return Number(seed % 17n);
    };
    for (let step = 0; step < cells11; step++) {
      if (clock() >= deadline) return null;
      const free = boardMask & ~occupied.reduce((mask, body) => mask | body, 0n);
      const choices = current.map(head => head < 0 ? 0n : adjacent(bits[head]) & free);
      const next = current.map((head, player) => {
        if (head < 0) return -1;
        if (player === 0 && step === 0) return first;
        let best = -1, score = -Infinity;
        for (const cell of neighbors[head]) {
          if (cell < 0 || !(choices[player] & bits[cell])) continue;
          const target = bits[cell];
          const exits = countCells(adjacent(target) & free);
          let seen = target, frontier = target;
          while (frontier) {
            frontier = adjacent(frontier) & free & ~seen;
            seen |= frontier;
          }
          let value = 4 * countCells(seen) + random() + ((sample + player) % 3 === 0 ? -4 : 4) * exits;
          if (!exits) value -= 45;
          if (choices.some((mask, rival) => rival !== player && lengths[rival] >= lengths[player] && (mask & target))) value -= 100;
          if (value > score) { best = cell; score = value; }
        }
        return best;
      });
      let alive = 0, eliminated = 0;
      for (const [player, target] of next.entries()) {
        if (current[player] < 0) continue;
        if (target < 0 || next.some((cell, rival) => rival !== player && cell === target && lengths[rival] >= lengths[player])) {
          current[player] = -1;
          occupied[player] = 0n;
          if (player !== 0) eliminated++;
        } else {
          alive++;
          current[player] = target;
          occupied[player] |= bits[target];
        }
      }
      if (current[0] < 0) return -4 * alive - eliminated;
      if (alive === 1) return 12;
    }
    return 0;
  }

  const totals = new Int16Array(4);
  for (let sample = 0; sample < 20; sample++) {
    const results = candidates.map(({ cell }) => rollout(cell, sample));
    if (results.includes(null)) break;
    for (const [i, { move }] of candidates.entries()) totals[move] += results[i];
  }
  return candidates.reduce((best, { move }) => totals[move] > totals[best] + 3 ? move : best, fallback.move);
}

export function strategyMove(request, { clock = () => performance.now(), timeout = 500, maxNodes = 4096 } = {}) {
  const { width, height } = request.board;
  if (width < 1 || width > 25 || height < 1 || height > 25 || !request.you.body.length) return 'up';
  const position = makePosition(request);
  const { standard, royale, constrictor, snakes } = position;
  if (snakes[0].body[0] < 0) return 'up';
  const fallback = pickFallback(position);
  const validSearchBoard = width === 11 && height === 11 && snakes.every(({ body }) =>
    body.length > 0 && body.length <= cells11 + 1 && body.every(cell => cell >= 0));
  let move = fallback.move;
  if (validSearchBoard && constrictor && snakes.length >= 2 && snakes.length <= 4) {
    move = searchConstrictor(position, fallback, request.turn ?? 0, clock, clock() + Math.min(12, timeout));
  } else if (validSearchBoard && snakes.length === 2 && (royale || (standard && !request.board.hazards?.length))) {
    move = searchDuel(position, fallback, clock, clock() + Math.min(30, timeout), maxNodes);
  }
  return moveNames[move];
}

