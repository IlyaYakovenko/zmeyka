import { chooseMove, readState } from './engine.mjs';

export const metadata = {
  apiversion: '1', color: '#147d68', head: 'default', tail: 'default', version: '1.0.0'
};

export function move(request, options = {}) {
  const timeout = request.game.timeout ?? 500;
  return {
    move: chooseMove(readState(request), {
      ...options, milliseconds: Math.min(options.milliseconds ?? 18, Math.max(0, timeout - 100))
    })
  };
}
