/* Бот: минимакс с альфа-бета отсечением. Уровни: 1 лёгкий, 2 средний, 3 сложный. */
(function (root) {
  'use strict';
  const Rules = typeof module !== 'undefined' && module.exports ? require('./rules.js') : root.Rules;

  function evaluate(b, color) {
    let score = 0;
    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (!p) continue;
      const r = sq >> 3, c = sq & 7;
      let v;
      if (Math.abs(p) === 2) v = 300;
      else {
        const advance = p > 0 ? 7 - r : r;
        v = 100 + advance * 4;
        if (advance === 0) v += 8; // защита своей последней линии
      }
      if (r > 1 && r < 6 && c > 1 && c < 6) v += 6; // центр
      score += p > 0 ? v : -v;
    }
    return score * color;
  }

  function search(board, color, depth, alpha, beta, deadline) {
    if (Date.now() > deadline) throw new Error('timeout');
    const moves = Rules.legalMoves(board, color);
    if (!moves.length) return -100000 - depth;
    // на взятиях считаем дальше, чтобы не «зевать»
    if (depth <= 0 && (!moves[0].captures.length || depth < -6)) return evaluate(board, color);
    moves.sort((a, b) => b.captures.length - a.captures.length);
    for (const m of moves) {
      const s = -search(Rules.applyToBoard(board, m), -color, depth - 1, -beta, -alpha, deadline);
      if (s > alpha) alpha = s;
      if (alpha >= beta) break;
    }
    return alpha;
  }

  function choose(board, color, level) {
    const moves = Rules.legalMoves(board, color);
    if (moves.length < 2) return moves[0] || null;
    const random = list => list[Math.floor(Math.random() * list.length)];
    if (level === 1 && Math.random() < 0.5) return random(moves);

    const maxDepth = level === 1 ? 1 : level === 2 ? 4 : 14;
    const deadline = Date.now() + (level === 3 ? 1500 : 3000);
    let best = random(moves);
    try {
      for (let depth = 1; depth <= maxDepth; depth++) {
        let top = -Infinity, list = [];
        for (const m of moves) {
          const s = -search(Rules.applyToBoard(board, m), -color, depth - 1,
            -Infinity, -(top - 1), deadline);
          if (s > top) { top = s; list = [m]; }
          else if (s === top) list.push(m);
        }
        best = random(list);
      }
    } catch (e) {
      if (e.message !== 'timeout') throw e;
    }
    return best;
  }

  const api = { choose };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Bot = api;
})(this);
