import { weights } from './engine.mjs';

export const profiles = {
  piton: { weights },
  hunt: {
    weights: { territory: 1.2, length: 10, food: 3.2, mobility: 2.5, fallbackFood: 4 },
    color: '#a34b12'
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

export function duelSearchFor(snakes, you) {
  const opponent = snakes.find(snake => snake.id !== you.id);
  return you.body.length >= 10 && you.body.length < opponent.body.length
    ? duelEscapeSearch
    : duelSearch;
}
