import { weights } from './engine.mjs';

export const profiles = {
  piton: { weights },
  hunt: {
    weights: { territory: 1.2, length: 10, food: 3.2, mobility: 2.5, fallbackFood: 4 },
    color: '#a34b12',
    version: '1.0.1-hunt'
  },
  control: {
    weights: { territory: 2.9, length: 5, food: 1.3, mobility: 4, fallbackFood: 1.1 },
    color: '#185a9d'
  },
  press: {
    weights: { territory: 1.8, length: 7.5, food: 1.6, mobility: 2.5, pressure: 7 },
    color: '#80157a'
  }
};

export const hostedSearch = { maxNodes: 96, maxDepth: 3 };
export const duelSearch = { maxNodes: 192, maxDepth: 5, prune: true };
const duelEscapeSearch = { ...duelSearch, maxNodes: 384, maxDepth: 8, milliseconds: 7.5 };
const huntEscapeSearch = { ...duelSearch, maxNodes: 288, maxDepth: 7, milliseconds: 7.5 };

export function duelSearchFor(board, you, profileId = 'piton') {
  const opponent = board.snakes.find(snake => snake.id !== you.id);
  const { x, y } = you.body[0];
  const nearEdge = Math.min(x, y, board.width - 1 - x, board.height - 1 - y) <= 1;
  if (profileId === 'hunt') {
    return nearEdge && you.body.length >= 15 && you.body.length >= opponent.body.length
      ? huntEscapeSearch
      : hostedSearch;
  }
  return nearEdge && you.body.length >= 10 && you.body.length < opponent.body.length
    ? duelEscapeSearch
    : duelSearch;
}
