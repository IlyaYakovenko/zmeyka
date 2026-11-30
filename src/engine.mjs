export const moves = ['up', 'right', 'down', 'left'];
export const weights = { territory: 1.8, length: 7, food: 1.6, mobility: 2.5 };
const win = 10000;

export function readState(request) {
  const { board, game, you } = request;
  const { width, height } = board;
  const rules = [game.ruleset?.name, game.map].join(' ').toLowerCase();
  const wrapped = rules.includes('wrapped');
  const constrictor = rules.includes('constrictor');
  const size = width * height;
  const neighbors = new Int16Array(size * 4);
  for (let cell = 0; cell < size; cell++) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    neighbors.set([
      y + 1 < height ? cell + width : wrapped ? x : -1,
      x + 1 < width ? cell + 1 : wrapped ? cell - x : -1,
      y > 0 ? cell - width : wrapped ? size - width + x : -1,
      x > 0 ? cell - 1 : wrapped ? cell + width - 1 : -1
    ], cell * 4);
  }
  const index = ({ x, y }) => y * width + x;
  const hazards = new Uint8Array(size);
  for (const point of board.hazards ?? []) hazards[index(point)]++;
  const snakes = board.snakes.map(snake => ({
    id: snake.id, health: snake.health, body: snake.body.map(index)
  }));
  const self = snakes.findIndex(snake => snake.id === you.id);
  if (self < 0) throw new TypeError('Missing controlled snake');
  [snakes[0], snakes[self]] = [snakes[self], snakes[0]];
  return {
    field: {
      size, width, neighbors, hazards, constrictor, wrapped,
      hazardDamage: game.ruleset?.settings?.hazardDamagePerTurn ?? 14
    },
    snakes,
    food: (board.food ?? []).map(index)
  };
}

export function advance(state, directions) {
  const { field, food, snakes } = state;
  const { neighbors, hazards, hazardDamage, constrictor } = field;
  const next = snakes.map((snake, i) => {
    const head = neighbors[snake.body[0] * 4 + directions[i]];
    const eats = food.includes(head);
    const body = [head, ...snake.body.slice(0, -1)];
    if (eats) body.push(body.at(-1));
    const health = eats ? 100 : snake.health - 1 - (hazards[head] ?? 0) * hazardDamage;
    return { id: snake.id, health, body };
  });
  const viable = next.filter(snake => snake.body[0] >= 0 && snake.health > 0);
  const survivors = viable.filter(snake => {
    const head = snake.body[0];
    return !viable.some(other =>
      other.body.includes(head, 1) ||
      (other !== snake && other.body[0] === head && other.body.length >= snake.body.length)
    );
  });
  if (constrictor) {
    for (const snake of survivors) {
      snake.health = 100;
      if (snake.body.at(-1) !== snake.body.at(-2)) snake.body.push(snake.body.at(-1));
    }
  }
  const remainingFood = food.filter(cell => !next.some(snake => snake.body[0] === cell));
  return { field, food: remainingFood, snakes: survivors };
}

function occupancy(state, releaseTail) {
  const cells = new Uint8Array(state.field.size);
  for (const { body } of state.snakes) {
    const end = releaseTail && body.length > 1 ? body.length - 1 : body.length;
    for (let i = 0; i < end; i++) cells[body[i]] = 1;
  }
  return cells;
}

function distance(field, head, blocked, queue, distances, health) {
  distances.fill(-1);
  distances[head] = 0;
  queue[0] = head;
  let written = 1;
  let mobility = 0;
  for (let read = 0; read < written; read++) {
    const cell = queue[read];
    const steps = distances[cell] + 1;
    for (let dir = 0; dir < 4; dir++) {
      const next = field.neighbors[cell * 4 + dir];
      if (next < 0 || blocked[next] || distances[next] >= 0) continue;
      if (steps + field.hazards[next] * field.hazardDamage >= health) continue;
      if (read === 0) mobility++;
      distances[next] = steps;
      queue[written++] = next;
    }
  }
  return mobility;
}

function canArrive(release, rival, cell, step, winsTie) {
  return cell >= 0 && release[cell] <= step &&
    (!rival || rival[cell] < 0 || rival[cell] > step || (winsTie && rival[cell] === step));
}

function arrivalDistances(field, snake, release, queue, distances, rival, winsTie, start) {
  distances.fill(-1);
  const head = start?.cell ?? snake.body[0];
  const limit = start?.limit ?? snake.health;
  distances[head] = start?.step ?? 0;
  queue[0] = head;
  let written = 1;
  for (let read = 0; read < written; read++) {
    const cell = queue[read];
    const step = distances[cell] + 1;
    if (step >= limit) continue;
    for (let dir = 0; dir < 4; dir++) {
      const next = field.neighbors[cell * 4 + dir];
      if (distances[next] >= 0 || !canArrive(release, rival, next, step, winsTie)) continue;
      distances[next] = step;
      queue[written++] = next;
    }
  }
  return written;
}

function projectedExits(field, release, rival, cell, step, winsTie) {
  let exits = 0;
  for (let dir = 0; dir < 4; dir++) {
    if (canArrive(release, rival, field.neighbors[cell * 4 + dir], step, winsTie)) exits++;
  }
  return exits;
}

function foodChainValue(state, context, snake, rival, winsTieAfterGrowth, first) {
  const { field, food } = state;
  const { routes, release, afterFoodRelease, afterFoodRoutes, queue, w } = context;
  const firstStep = routes[first];
  if (firstStep < 1 || firstStep > 8) return 0;
  afterFoodRelease.set(release);
  const length = snake.body.length;
  for (let i = 0; i < length - firstStep; i++) {
    const cell = snake.body[i];
    afterFoodRelease[cell] = Math.max(afterFoodRelease[cell], length - i + 1);
  }
  // Reconstruct one admissible shortest path and keep its body on the board
  // until each segment can clear. An intermediate food would change that body.
  let cell = first;
  for (let step = firstStep; step > 0; step--) {
    if (cell !== first && food.includes(cell)) return 0;
    if (step + length > firstStep) {
      afterFoodRelease[cell] = Math.max(afterFoodRelease[cell], step + length + 1);
    }
    let previous = -1;
    for (let dir = 0; dir < 4; dir++) {
      const adjacent = field.neighbors[cell * 4 + dir];
      if (routes[adjacent] === step - 1) {
        previous = adjacent;
        break;
      }
    }
    if (previous < 0) return 0;
    cell = previous;
  }
  arrivalDistances(field, snake, afterFoodRelease, queue, afterFoodRoutes, rival, winsTieAfterGrowth,
    { cell: first, step: firstStep, limit: firstStep + 9 });
  let total = 16;
  for (const target of food) {
    if (target === first) continue;
    const step = afterFoodRoutes[target];
    if (step <= firstStep || step >= total) continue;
    if (projectedExits(field, afterFoodRelease, rival, target, step + 1, winsTieAfterGrowth) >= 2) total = step;
  }
  return w.foodChain * (16 - total);
}

function projectedTerritory(state, context, features) {
  const { field, snakes, food } = state;
  const { arrivals, release, routes, queue, w } = context;
  release.fill(0);
  for (const { body } of snakes) {
    for (let index = 0; index < body.length; index++) {
      const cell = body[index];
      release[cell] = Math.max(release[cell], body.length - index);
    }
  }
  for (let i = 0; i < snakes.length; i++) {
    arrivalDistances(field, snakes[i], release, queue, arrivals[i]);
  }
  const counts = [0, 0];
  const gap = snakes[0].body.length - snakes[1].body.length;
  for (let cell = 0; cell < field.size; cell++) {
    const left = arrivals[0][cell], right = arrivals[1][cell];
    if (left < 0 && right < 0) continue;
    if (right < 0 || (left >= 0 && (left < right || (left === right && gap > 0)))) counts[0]++;
    else if (left < 0 || right < left || gap < 0) counts[1]++;
  }
  for (let i = 0; i < snakes.length; i++) {
    const feature = features[i];
    let territory = counts[i];
    if (routes) {
      const snake = snakes[i];
      const rival = arrivals[1 - i];
      const winsTie = snake.body.length > snakes[1 - i].body.length;
      const area = arrivalDistances(field, snake, release, queue, routes, rival, winsTie);
      territory = Math.min(territory, area);
      if (food.length && snake.health > 20) {
        let nearest = 20;
        let first = -1;
        for (const cell of food) {
          const step = routes[cell];
          if (step < 0 || step >= nearest) continue;
          if (projectedExits(field, release, rival, cell, step + 1, winsTie) >= 2) {
            nearest = step;
            first = cell;
          }
        }
        feature.foodDistance += w.arrivalBlend * (nearest - feature.foodDistance);
        if (w.foodChain && first >= 0 && food.length > 1) {
          feature.foodChain = foodChainValue(state, context, snake, rival,
            snake.body.length + 1 > snakes[1 - i].body.length, first);
        }
      }
    }
    feature.territory += w.arrivalBlend * (territory - feature.territory);
  }
}

function evaluate(state, context) {
  const { field, snakes, food } = state;
  const blocked = occupancy(state, !field.constrictor);
  const { queue, distances, w } = context;
  const features = snakes.map((snake, i) => {
    const d = distances[i];
    const health = field.constrictor ? 32767 : snake.health;
    const mobility = distance(field, snake.body[0], blocked, queue, d, health);
    let foodDistance = 20;
    for (const cell of food) {
      let steps = d[cell];
      // Food can restore health on an otherwise lethal final step.
      if (steps < 0 && !blocked[cell]) {
        for (let direction = 0; direction < 4; direction++) {
          const adjacent = field.neighbors[cell * 4 + direction];
          if (adjacent >= 0 && d[adjacent] >= 0) {
            const cost = d[adjacent] + 1;
            steps = steps < 0 ? cost : Math.min(steps, cost);
          }
        }
      }
      if (steps >= 0) foodDistance = Math.min(foodDistance, steps);
    }
    return { mobility, foodDistance, space: 0, territory: 0, even: 0, odd: 0 };
  });
  for (let cell = 0; cell < field.size; cell++) {
    let owner = -1;
    let best = Infinity;
    let tied = false;
    for (let i = 0; i < snakes.length; i++) {
      const steps = distances[i][cell];
      if (steps < 0) continue;
      const feature = features[i];
      feature.space++;
      const length = snakes[i].body.length;
      if (steps < best || (steps === best && length > snakes[owner].body.length)) {
        owner = i;
        best = steps;
        tied = false;
      } else if (steps === best && length === snakes[owner].body.length) {
        tied = true;
      }
    }
    if (owner >= 0 && !tied) {
      const feature = features[owner];
      feature.territory += field.hazards[cell] ? 0.25 : 1;
      if (field.constrictor && !field.wrapped) {
        if ((cell % field.width + Math.floor(cell / field.width)) % 2) feature.odd++;
        else feature.even++;
      }
    }
  }
  if (context.arrivals && snakes.length === 2) projectedTerritory(state, context, features);
  const values = features.map((feature, i) => {
    const { body, health } = snakes[i];
    const trap = Math.max(0, Math.min(body.length + 2, 14) - feature.space);
    const mobility = w.mobility * feature.mobility - 4 * trap;
    if (field.constrictor) {
      const parity = field.wrapped ? 0 : Math.abs(feature.even - feature.odd);
      return w.territory * (feature.territory - parity) + mobility;
    }
    const urgency = 1 + Math.max(0, 50 - health) * 0.085;
    let crowding = 0;
    if (w.escapeSpace) {
      const shortfall = Math.max(0, Math.min(body.length, 24) - feature.space);
      const tailDistance = distances[i][body.at(-1)];
      // A reachable tail can let the snake follow itself out of a small pocket.
      const canFollowTail = tailDistance > 0 && tailDistance < body.length;
      crowding = shortfall * w.escapeSpace * (canFollowTail ? 0.35 : 1);
    }
    return w.territory * feature.territory + w.length * Math.min(body.length, 25) +
      mobility + health * 0.12 - w.food * urgency * feature.foodDistance - crowding +
      (feature.foodChain ?? 0);
  });
  const opponent = values.length > 1 ? Math.max(...values.slice(1)) : 0;
  // Reward positions that leave an opponent with fewer exits.
  const pressure = w.pressure
    ? w.pressure * Math.max(0, ...features.slice(1).map(feature => 3 - feature.mobility))
    : 0;
  const lengthAdvantage = w.lengthAdvantage && snakes.length === 2
    ? w.lengthAdvantage * Math.max(-8, Math.min(8, snakes[0].body.length - snakes[1].body.length))
    : 0;
  return values[0] - opponent + pressure + lengthAdvantage;
}

function moveOptions(state, snake, blocked) {
  const { neighbors, hazards, hazardDamage } = state.field;
  const cell = snake.body[0] * 4;
  return [0, 1, 2, 3].filter(dir => {
    const target = neighbors[cell + dir];
    return target >= 0 && !blocked[target] &&
      (state.food.includes(target) || snake.health > 1 + hazards[target] * hazardDamage);
  });
}

function replies(state, options, ownMove) {
  const { snakes, field, food } = state;
  const target = field.neighbors[snakes[0].body[0] * 4 + ownMove];
  const lists = options.slice(1).map((choices, i) => {
    if (choices.length === 0) return [0, 1, 2, 3];
    if (snakes.length <= 2) return choices;
    const head = snakes[i + 1].body[0] * 4;
    const threat = direction => {
      const cell = field.neighbors[head + direction];
      const span = Math.abs(cell % field.width - target % field.width) +
        Math.abs(Math.floor(cell / field.width) - Math.floor(target / field.width));
      return span + field.hazards[cell] * 2 - Number(food.includes(cell));
    };
    return [...choices].sort((a, b) => threat(a) - threat(b)).slice(0, 2);
  });
  if (lists.length <= 3) {
    return lists.reduce((combinations, list) =>
      combinations.flatMap(prefix => list.map(dir => [...prefix, dir])), [[ownMove]]);
  }
  const base = [ownMove, ...lists.map(list => list[0])];
  return [base, ...lists.slice(0, 7).flatMap((list, i) => list.slice(1, 2).map(dir => {
    const alternate = base.slice();
    alternate[i + 1] = dir;
    return alternate;
  }))];
}

function legalMoves(state) {
  const open = occupancy(state, true);
  return state.snakes.map(snake => moveOptions(state, snake, open));
}

function search(state, depth, context, previousMove, minimum = -Infinity, rootMoves) {
  const { id, deadline, clock, maxNodes, prune } = context;
  const options = legalMoves(state);
  const candidates = rootMoves?.slice() ?? (options[0].length ? options[0].slice() : [0, 1, 2, 3]);
  if (candidates.includes(previousMove)) {
    candidates.splice(candidates.indexOf(previousMove), 1);
    candidates.unshift(previousMove);
  }
  let best = { move: candidates[0], score: -Infinity, average: -Infinity };
  for (const move of candidates) {
    const threshold = Math.max(minimum, best.score);
    let score = Infinity;
    let sum = 0;
    let count = 0;
    for (const joint of replies(state, options, move)) {
      if (++context.nodes > maxNodes || clock() >= deadline) return null;
      const next = advance(state, joint);
      let value;
      if (!next.snakes.length) value = 0;
      else if (next.snakes[0].id !== id) value = -win - depth;
      else if (next.snakes.length === 1 && state.snakes.length > 1) value = win + depth;
      else if (depth === 1) value = evaluate(next, context);
      else {
        const deeper = search(next, depth - 1, context, undefined, prune ? threshold : -Infinity);
        if (!deeper) return null;
        value = deeper.score;
      }
      score = Math.min(score, value);
      sum += value;
      count++;
      if (score < threshold) break;
    }
    const average = sum / count;
    if (score > best.score || (score === best.score && average > best.average)) {
      best = { move, score, average };
    }
  }
  return best;
}

export function chooseMove(state, {
  milliseconds = 18, maxNodes = 1600, maxDepth = 5, clock = () => performance.now(),
  w = weights, policy = 'search', prune = false, avoidOpeningDraw = false, safeRoot = false, riskNodes = 0, onSearch
} = {}) {
  const start = clock();
  const { field, snakes, food } = state;
  const { neighbors } = field;
  const options = legalMoves(state);
  let candidates = options[0].length ? options[0] : [0, 1, 2, 3];
  const blocked = occupancy(state, !field.constrictor);
  const id = snakes[0].id;
  if ((safeRoot || riskNodes) && snakes.length === 2) {
    const safe = [];
    const narrow = new Set();
    for (const dir of candidates) {
      let survives = true;
      let wins = true;
      for (const joint of replies(state, options, dir)) {
        const next = advance(state, joint);
        const alive = next.snakes[0]?.id === id;
        survives &&= alive;
        wins &&= alive && next.snakes.length === 1;
        if (riskNodes && alive && next.snakes.length === 2 && legalMoves(next)[0].length <= 1) narrow.add(dir);
      }
      if (safeRoot && wins) return moves[dir];
      if (survives) safe.push(dir);
    }
    if (safeRoot && safe.length) candidates = safe;
    if (candidates.length > 1 && candidates.some(dir => narrow.has(dir))) {
      maxNodes = Math.max(maxNodes, riskNodes);
      maxDepth = Math.max(maxDepth, 8);
    }
  }
  if (avoidOpeningDraw && snakes.length === 2 && snakes[0].body.length <= 5 && snakes[0].health >= 70 &&
      snakes[0].body.length === snakes[1].body.length) {
    const head = snakes[0].body[0] * 4;
    const rivalHead = snakes[1].body[0] * 4;
    const canTie = candidates.some(dir => options[1].some(reply =>
      neighbors[head + dir] === neighbors[rivalHead + reply]));
    if (canTie) {
      const escapes = candidates.filter(dir =>
        replies(state, options, dir).every(joint => advance(state, joint).snakes.some(snake => snake.id === id))
      );
      if (escapes.length) candidates = escapes;
    }
  }
  const context = {
    clock, maxNodes, w, prune, nodes: 0, deadline: start + milliseconds, id,
    queue: new Int16Array(field.size),
    distances: snakes.map(() => new Int16Array(field.size)),
    arrivals: w.arrivalBlend ? [new Int16Array(field.size), new Int16Array(field.size)] : null,
    release: w.arrivalBlend ? new Uint16Array(field.size) : null,
    routes: w.safeRoutes ? new Int16Array(field.size) : null,
    afterFoodRelease: w.foodChain ? new Uint16Array(field.size) : null,
    afterFoodRoutes: w.foodChain ? new Int16Array(field.size) : null
  };
  const foodWeight = policy === 'food' ? 8 : policy === 'space' ? 0.2 : (w.fallbackFood ?? 2);
  let best = candidates[0];
  let bestValue = -Infinity;
  for (const dir of candidates) {
    const head = neighbors[snakes[0].body[0] * 4 + dir];
    if (head < 0) continue;
    const eats = food.includes(head);
    const danger = snakes.slice(1).some((snake, i) =>
      snake.body.length >= snakes[0].body.length &&
      options[i + 1].some(reply => neighbors[snake.body[0] * 4 + reply] === head));
    const d = context.distances[0];
    distance(field, head, blocked, context.queue, d, 32767);
    const area = d.reduce((sum, steps) => sum + Number(steps >= 0), 0);
    const nearest = food.reduce((current, cell) =>
      d[cell] >= 0 ? Math.min(current, d[cell]) : current, 20);
    const value = area - 500 * Number(danger) -
      field.hazards[head] * field.hazardDamage -
      nearest * foodWeight + Number(eats) * foodWeight * 2;
    if (value > bestValue) {
      bestValue = value;
      best = dir;
    }
  }
  let completed = 0;
  if (policy === 'search') {
    for (let depth = 1; depth <= maxDepth; depth++) {
      const result = search(state, depth, context, best, -Infinity, candidates);
      if (!result) break;
      best = result.move;
      completed = depth;
      if (result.score >= win) break;
    }
  }
  onSearch?.({ nodes: context.nodes, depth: completed, milliseconds: clock() - start });
  return moves[best];
}
