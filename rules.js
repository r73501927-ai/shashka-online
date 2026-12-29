/* Правила русских шашек. Этот файл используют и браузер, и сервер.
   Доска: массив из 64 клеток. 1 = белая шашка, 2 = белая дамка,
   -1 = чёрная шашка, -2 = чёрная дамка, 0 = пусто. */
(function (root) {
  'use strict';
  const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const inside = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
  const colorOf = p => (p > 0 ? 1 : p < 0 ? -1 : 0);
  const promotes = (piece, sq) =>
    (piece === 1 && sq < 8) || (piece === -1 && sq >= 56);

  function initialBoard() {
    const b = new Array(64).fill(0);
    for (let r = 0; r < 8; r++)
      for (let c = 0; c < 8; c++)
        if ((r + c) % 2 === 1) {
          if (r < 3) b[r * 8 + c] = -1;
          if (r > 4) b[r * 8 + c] = 1;
        }
    return b;
  }

  // Все варианты взятия, начиная с клетки sq (включая многократные).
  // Побитые шашки снимаются только после конца хода и дважды не бьются.
  function captureSearch(b, from, sq, piece, path, caps, out) {
    const r = sq >> 3, c = sq & 7;
    const king = Math.abs(piece) === 2;
    let found = false;
    for (const [dr, dc] of DIRS) {
      let y = r + dr, x = c + dc;
      if (king) while (inside(y, x) && b[y * 8 + x] === 0) { y += dr; x += dc; }
      if (!inside(y, x)) continue;
      const victim = y * 8 + x;
      if (colorOf(b[victim]) !== -colorOf(piece) || caps.includes(victim)) continue;
      let landings = [];
      y += dr; x += dc;
      while (inside(y, x) && b[y * 8 + x] === 0) {
        landings.push(y * 8 + x);
        if (!king) break;
        y += dr; x += dc;
      }
      if (!landings.length) continue;
      found = true;
      const taken = caps.concat(victim);
      // Дамка обязана встать так, чтобы продолжить бой, если это возможно.
      if (king) {
        const further = landings.filter(l => canCapture(b, l, piece, taken));
        if (further.length) landings = further;
      }
      for (const land of landings) {
        const next = promotes(piece, land) ? piece * 2 : piece;
        captureSearch(b, from, land, next, path.concat(land), taken, out);
      }
    }
    if (!found && caps.length) out.push({ from, path, captures: caps });
  }

  function canCapture(b, sq, piece, taken) {
    const r = sq >> 3, c = sq & 7;
    const king = Math.abs(piece) === 2;
    for (const [dr, dc] of DIRS) {
      let y = r + dr, x = c + dc;
      if (king) while (inside(y, x) && b[y * 8 + x] === 0) { y += dr; x += dc; }
      if (!inside(y, x)) continue;
      const v = y * 8 + x;
      if (colorOf(b[v]) !== -colorOf(piece) || taken.includes(v)) continue;
      if (inside(y + dr, x + dc) && b[(y + dr) * 8 + x + dc] === 0) return true;
    }
    return false;
  }

  function legalMoves(board, color) {
    const b = board.slice();
    const captures = [], quiet = [];
    for (let sq = 0; sq < 64; sq++) {
      const piece = b[sq];
      if (colorOf(piece) !== color) continue;
      b[sq] = 0; // во время боя стартовая клетка свободна
      captureSearch(b, sq, sq, piece, [], [], captures);
      b[sq] = piece;
      if (captures.length) continue;
      const r = sq >> 3, c = sq & 7;
      const king = Math.abs(piece) === 2;
      for (const [dr, dc] of DIRS) {
        if (!king && dr !== -color) continue; // простая ходит только вперёд
        let y = r + dr, x = c + dc;
        while (inside(y, x) && b[y * 8 + x] === 0) {
          quiet.push({ from: sq, path: [y * 8 + x], captures: [] });
          if (!king) break;
          y += dr; x += dc;
        }
      }
    }
    return captures.length ? captures : quiet; // бить обязательно
  }

  function applyToBoard(board, move) {
    const b = board.slice();
    let piece = b[move.from];
    b[move.from] = 0;
    for (const sq of move.path) if (promotes(piece, sq)) piece *= 2;
    for (const sq of move.captures) b[sq] = 0;
    b[move.path[move.path.length - 1]] = piece;
    return b;
  }

  function createGame() {
    const board = initialBoard();
    return {
      board, turn: 1, ply: 0, winner: null, reason: '',
      quiet: 0, lone: 0, seen: { [board.join(',') + '|1']: 1 }
    };
  }

  function findMove(game, from, path) {
    if (!Array.isArray(path)) return null;
    return legalMoves(game.board, game.turn).find(m =>
      m.from === from && m.path.length === path.length &&
      m.path.every((s, i) => s === path[i])) || null;
  }

  // winner: 1 белые, -1 чёрные, 0 ничья, null игра идёт
  function play(game, move) {
    const piece = game.board[move.from];
    const capture = move.captures.length > 0;
    game.board = applyToBoard(game.board, move);
    game.turn = -game.turn;
    game.ply++;
    game.quiet = capture || Math.abs(piece) === 1 ? 0 : game.quiet + 1;

    const white = game.board.filter(p => p > 0);
    const black = game.board.filter(p => p < 0);
    const lonely = (a, z) => a.length === 1 && a[0] * a[0] === 4 &&
      z.length >= 3 && z.some(p => Math.abs(p) === 2);
    game.lone = !capture && (lonely(white, black) || lonely(black, white)) ? game.lone + 1 : 0;

    const key = game.board.join(',') + '|' + game.turn;
    game.seen[key] = (game.seen[key] || 0) + 1;

    if (!legalMoves(game.board, game.turn).length) {
      game.winner = -game.turn; game.reason = 'nomoves';
    } else if (game.seen[key] >= 3) {
      game.winner = 0; game.reason = 'repeat';
    } else if (game.quiet >= 30) {
      game.winner = 0; game.reason = 'kings';
    } else if (game.lone >= 30) {
      game.winner = 0; game.reason = 'lone';
    }
    return game;
  }

  const api = { initialBoard, legalMoves, applyToBoard, createGame, findMove, play };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Rules = api;
})(this);
