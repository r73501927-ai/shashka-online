/* Интерфейс игры: меню, 3D-доска, анимации, звук, профиль и связь с сервером. */
'use strict';
const $ = s => document.querySelector(s);

/* ---------- Сохранение данных ---------- */
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (e) { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}
const emptyProfile = () => ({ name: '', rating: 1000, wins: 0, losses: 0, draws: 0, online: 0, bot: 0, last: '' });
const profile = Object.assign(emptyProfile(), load('shashka.profile', {}));
const settings = Object.assign({ volume: 60, theme: 'walnut', tilt: true, hints: true }, load('shashka.settings', {}));

const THEMES = {
  walnut:   { light: ['#e9c891', '#d2a563'], dark: ['#7a4a26', '#4f2b13'], frame: ['#6b3a1a', '#2e1607'] },
  mahogany: { light: ['#efd2a8', '#d9aa78'], dark: ['#8b2f22', '#551309'], frame: ['#661e14', '#2a0704'] },
  emerald:  { light: ['#e8e0c4', '#cbc19b'], dark: ['#1f6b52', '#0d4231'], frame: ['#4a3216', '#1f1406'] },
  sapphire: { light: ['#d9e1f2', '#b4c0dd'], dark: ['#27498f', '#142a5c'], frame: ['#18285a', '#080f2a'] }
};

/* ---------- Звук ---------- */
let audio = null;
function unlockAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!audio && Ctx) audio = new Ctx();
  if (audio && audio.state !== 'running') audio.resume();
}
function tone(freq, when, length, type, power) {
  if (!audio || !settings.volume) return;
  const t = audio.currentTime + when;
  const osc = audio.createOscillator(), gain = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(power * settings.volume / 100, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + length);
}
const sound = {
  move: () => { tone(190, 0, .09, 'triangle', .6); tone(520, 0, .03, 'square', .1); },
  take: () => { tone(140, 0, .14, 'triangle', .8); tone(320, .05, .08, 'square', .18); },
  king: () => [523, 659, 784].forEach((f, i) => tone(f, i * .1, .3, 'sine', .35)),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .15, .45, 'sine', .4)),
  lose: () => [392, 330, 262].forEach((f, i) => tone(f, i * .2, .5, 'sine', .4))
};

/* ---------- Состояние игры ---------- */
let mode = null;        // 'bot' | 'local' | 'online'
let game = null;
let myColor = 1;        // 0 в локальной игре
let botLevel = 1;
let selected = null;    // выбранная шашка
let steps = [];         // уже пройденные клетки многократного взятия
let lastMove = null;
let anim = null;
let online = null;      // последнее состояние с сервера
let pendingState = null;
let botTimer = null;
let localNo = 0;
let gameKey = '';
let resultShown = '';
let raf = 0;         // цикл отрисовки

/* ---------- Навигация ---------- */
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  $('#modal').hidden = true;
  if (id === 'profile') renderProfile();
  if (id === 'menu') drawHero();
  cancelAnimationFrame(raf);
  if (id === 'game') { resize(); raf = requestAnimationFrame(frame); }
  window.scrollTo(0, 0);
}
let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 3000);
}

function resetBoardState() {
  clearTimeout(botTimer);
  selected = null; steps = []; lastMove = null; anim = null; pendingState = null;
  $('#modal').hidden = true;
}
function startOffline(kind, level) {
  if (socket || session) leaveOnline();
  resetBoardState();
  mode = kind;
  if (level) botLevel = level;
  game = Rules.createGame();
  online = null;
  myColor = kind === 'bot' ? 1 : 0;
  gameKey = 'local-' + Date.now() + '-' + (++localNo);
  show('game');
  update();
}

/* ---------- Доска: геометрия в перспективе ---------- */
const canvas = $('#board');
const ctx = canvas.getContext('2d');
const layer = document.createElement('canvas');
let G = null; // параметры проекции

const flipped = () => myColor === -1;
const toView = sq => (flipped() ? 63 - sq : sq);
const center = sq => { const v = toView(sq); return [(v & 7) + .5, (v >> 3) + .5]; };

function project(u, v) {
  const s = 1 / (1 + G.k * (1 - v / 8));
  return { x: G.cx + (u - 4) * G.cell * s, y: G.top + G.height * (v / 8) * s, s };
}
function unproject(x, y) {
  const yy = (y - G.top) / G.height;
  const v = 8 * yy * (1 + G.k) / (1 + G.k * yy);
  const s = 1 / (1 + G.k * (1 - v / 8));
  return [(x - G.cx) / (G.cell * s) + 4, v];
}

function resize() {
  const width = canvas.clientWidth;
  if (!width) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const cell = width / 9.1;
  const k = settings.tilt ? .2 : 0;
  const squash = settings.tilt ? .84 : 1;
  const height = 8 * cell * squash;
  const top = cell * (.5 * squash + .2);
  const total = top + height + cell * (.55 * squash + .45);
  G = { width, total, cell, k, squash, height, top, cx: width / 2, dpr };
  canvas.width = layer.width = Math.round(width * dpr);
  canvas.height = layer.height = Math.round(total * dpr);
  canvas.style.height = total + 'px';
  paintBoard();
}

function polygon(c, points) {
  c.beginPath();
  points.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
  c.closePath();
}
const quad = (u1, v1, u2, v2) => [project(u1, v1), project(u2, v1), project(u2, v2), project(u1, v2)];

function wood(c, u1, v1, u2, v2, colors, seed) {
  const pts = quad(u1, v1, u2, v2);
  const g = c.createLinearGradient(pts[0].x, pts[0].y, pts[2].x, pts[2].y);
  g.addColorStop(0, colors[0]);
  g.addColorStop(1, colors[1]);
  polygon(c, pts);
  c.fillStyle = g;
  c.fill();
  c.save();
  c.clip();
  let n = seed * 9301 + 49297;
  const rnd = () => ((n = (n * 9301 + 49297) % 233280) / 233280);
  const lines = Math.round((v2 - v1) * 11);
  for (let i = 0; i < lines; i++) { // древесные волокна
    const v = v1 + rnd() * (v2 - v1), wave = rnd() * .09, phase = rnd() * 6;
    c.beginPath();
    for (let j = 0; j <= 8; j++) {
      const u = u1 + (u2 - u1) * j / 8;
      const p = project(u, v + Math.sin(phase + u * 3.5) * wave);
      j ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y);
    }
    c.strokeStyle = rnd() > .5 ? 'rgba(45,18,0,.17)' : 'rgba(255,230,185,.11)';
    c.lineWidth = .5 + rnd() * 1.4;
    c.stroke();
  }
  c.restore();
}

function paintBoard() {
  const c = layer.getContext('2d');
  const t = THEMES[settings.theme] || THEMES.walnut;
  c.setTransform(G.dpr, 0, 0, G.dpr, 0, 0);
  c.clearRect(0, 0, G.width, G.total);
  const f = .45;
  const edge = quad(-f, -f, 8 + f, 8 + f);
  const thick = G.cell * (settings.tilt ? .36 : .1);
  c.save();
  c.shadowColor = 'rgba(0,0,0,.6)';
  c.shadowBlur = 22 * G.dpr;
  c.shadowOffsetY = 10 * G.dpr;
  polygon(c, [edge[3], edge[2], { x: edge[2].x, y: edge[2].y + thick }, { x: edge[3].x, y: edge[3].y + thick }]);
  c.fillStyle = t.frame[1];
  c.fill();
  c.restore();
  wood(c, -f, -f, 8 + f, 8 + f, t.frame, 7);
  for (let r = 0; r < 8; r++)
    for (let col = 0; col < 8; col++)
      wood(c, col, r, col + 1, r + 1, (r + col) % 2 ? t.dark : t.light, r * 8 + col + 11);
  c.strokeStyle = '#d9b260';
  c.lineWidth = 2;
  polygon(c, quad(-.04, -.04, 8.04, 8.04));
  c.stroke();
  c.lineWidth = 1;
  polygon(c, edge);
  c.stroke();
  c.fillStyle = '#e8c77e';
  c.font = `700 ${Math.max(9, G.cell * .22)}px Georgia, serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (let i = 0; i < 8; i++) {
    const n = flipped() ? 7 - i : i;
    let p = project(i + .5, 8.24);
    c.fillText('abcdefgh'[n], p.x, p.y);
    p = project(-.23, i + .5);
    c.fillText(String(8 - n), p.x, p.y);
  }
}

/* ---------- Объёмная шашка ---------- */
function disc(c, x, y, rx, ry, h, white) {
  const side = c.createLinearGradient(x - rx, 0, x + rx, 0);
  const s = white ? ['#9b8868', '#eadbb9', '#8c7a5a'] : ['#050506', '#3b383d', '#030304'];
  side.addColorStop(0, s[0]); side.addColorStop(.35, s[1]); side.addColorStop(1, s[2]);
  c.fillStyle = side;
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, Math.PI);
  c.ellipse(x, y - h, rx, ry, 0, Math.PI, 0, true);
  c.closePath();
  c.fill();
  const face = c.createRadialGradient(x - rx * .35, y - h - ry * .45, rx * .1, x, y - h, rx * 1.15);
  face.addColorStop(0, white ? '#fffdf6' : '#5b565d');
  face.addColorStop(1, white ? '#d6c29a' : '#121114');
  c.fillStyle = face;
  c.beginPath();
  c.ellipse(x, y - h, rx, ry, 0, 0, Math.PI * 2);
  c.fill();
  c.lineWidth = Math.max(1, rx * .05);
  for (const q of [.95, .72, .5]) {
    c.strokeStyle = white ? 'rgba(115,88,45,.45)' : 'rgba(190,180,200,.22)';
    c.beginPath();
    c.ellipse(x, y - h, rx * q, ry * q, 0, 0, Math.PI * 2);
    c.stroke();
  }
}

function drawPiece(c, x, y, r, squash, piece, lift = 0, alpha = 1) {
  const white = piece > 0, ry = r * squash, h = r * (squash < 1 ? .3 : .14);
  c.save();
  c.globalAlpha = alpha;
  c.fillStyle = 'rgba(0,0,0,.4)';
  c.beginPath();
  c.ellipse(x + r * .1 + lift * .2, y + r * .1, r * 1.04, ry * 1.04, 0, 0, Math.PI * 2);
  c.fill();
  y -= lift;
  disc(c, x, y, r, ry, h, white);
  if (Math.abs(piece) === 2) { // дамка: вторая шашка и золотая корона
    disc(c, x, y - h, r * .95, ry * .95, h, white);
    const cy = y - h * 2, w = r * .46, t = ry * .42;
    c.fillStyle = '#e7b93f';
    c.strokeStyle = '#6e4c0c';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x - w, cy + t);
    c.lineTo(x - w, cy - t);
    c.lineTo(x - w * .45, cy);
    c.lineTo(x, cy - t * 1.35);
    c.lineTo(x + w * .45, cy);
    c.lineTo(x + w, cy - t);
    c.lineTo(x + w, cy + t);
    c.closePath();
    c.fill();
    c.stroke();
  }
  c.restore();
}

function pieceAt(u, v, piece, lift, alpha) {
  const p = project(u, v);
  drawPiece(ctx, p.x, p.y + G.cell * .04, G.cell * .39 * p.s, G.squash, piece, lift, alpha);
}

/* ---------- Ходы игрока ---------- */
const legal = () => (game && game.winner === null ? Rules.legalMoves(game.board, game.turn) : []);
function canAct() {
  if (!game || anim || game.winner !== null) return false;
  if (mode === 'online')
    return game.turn === myColor && socket && socket.connected && online.opponent.connected;
  return mode === 'local' || game.turn === myColor;
}
const matching = () => legal().filter(m => m.from === selected && steps.every((s, i) => m.path[i] === s));

canvas.addEventListener('pointerdown', e => {
  unlockAudio();
  if (!canAct() || !G) return;
  const box = canvas.getBoundingClientRect();
  const [u, v] = unproject(e.clientX - box.left, e.clientY - box.top);
  if (u < 0 || u >= 8 || v < 0 || v >= 8) return;
  const sq = toView(Math.floor(v) * 8 + Math.floor(u));
  const moves = legal();

  if (selected !== null) {
    const next = matching().filter(m => m.path[steps.length] === sq);
    if (next.length) {
      const from = steps.length ? steps[steps.length - 1] : selected;
      steps.push(sq);
      const done = next.find(m => m.path.length === steps.length);
      if (done) commit(done, steps.length - 1);
      else animate(game.board[selected], from, [sq], next[0].captures.slice(steps.length - 1, steps.length), selected);
      return;
    }
    if (steps.length) return toast('Продолжайте бить этой шашкой');
  }
  if (moves.some(m => m.from === sq)) { selected = sq; steps = []; }
  else {
    selected = null;
    if (game.board[sq] * game.turn > 0)
      toast(moves[0].captures.length ? 'Бить обязательно: выберите шашку с подсветкой' : 'Этой шашке некуда ходить');
  }
});

// Делает ход. skip = сколько отрезков уже показано анимацией.
function commit(move, skip) {
  const piece = game.board[move.from];
  const from = skip ? move.path[skip - 1] : move.from;
  const before = game.board.slice();
  const ply = game.ply;
  if (mode === 'online') socket.emit('move', { from: move.from, path: move.path, ply });
  Rules.play(game, move);
  lastMove = move;
  selected = null; steps = [];
  animate(piece, from, move.path.slice(skip), move.captures.slice(skip), move.from, before, move, skip);
  update(true);
}

/* ---------- Анимация ---------- */
function animate(piece, from, path, captures, origin, before, move, skip = 0) {
  // шашка могла стать дамкой на предыдущем отрезке
  const passed = before ? move.path.slice(0, skip) : steps.slice(0, -1);
  for (const s of passed) if ((piece === 1 && s < 8) || (piece === -1 && s >= 56)) piece *= 2;
  anim = {
    piece, points: [from, ...path], captures, origin, start: performance.now(),
    passed: before ? move.captures.slice(0, skip) : [],
    board: (before || game.board).slice(), done: move ? move.captures : null, segment: -1
  };
}

function finishAnimation() {
  const a = anim;
  anim = null;
  if (pendingState) { const s = pendingState; pendingState = null; applyState(s); }
  else if (a.done) update();
}

function frame(now) {
  if (!$('#game').classList.contains('active') || !G) return;
  raf = requestAnimationFrame(frame);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(layer, 0, 0);
  ctx.setTransform(G.dpr, 0, 0, G.dpr, 0, 0);

  const mark = (sq, color) => {
    const v = toView(sq);
    polygon(ctx, quad(v & 7, v >> 3, (v & 7) + 1, (v >> 3) + 1));
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (sq, color) => {
    const p = project(...center(sq));
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, G.cell * .17, G.cell * .17 * G.squash, 0, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  };

  if (lastMove) [lastMove.from, ...lastMove.path].forEach(s => mark(s, 'rgba(240,200,90,.25)'));
  const mine = canAct();
  if (mine && settings.hints) {
    const pulse = .4 + .2 * Math.sin(now / 250);
    const moves = legal();
    if (selected === null) moves.forEach(m => mark(m.from, `rgba(255,215,90,${pulse * .7})`));
    else {
      mark(steps.length ? steps[steps.length - 1] : selected, 'rgba(255,215,90,.6)');
      matching().forEach(m => dot(m.path[steps.length], `rgba(90,235,160,${pulse + .35})`));
    }
  } else if (mine && selected !== null) mark(selected, 'rgba(255,215,90,.5)');

  // какую доску показывать
  const board = (anim ? anim.board : game.board).slice();
  let moving = null, ghosts = [];
  if (anim) {
    const length = 260;
    const total = (anim.points.length - 1) * length;
    const t = Math.min(now - anim.start, total);
    const i = Math.min(Math.floor(t / length), anim.points.length - 2);
    const raw = Math.max(0, Math.min(1, (t - i * length) / length));
    const e = raw * raw * (3 - 2 * raw);
    if (i !== anim.segment) {
      anim.segment = i;
      anim.captures.length ? sound.take() : sound.move();
    }
    const a = center(anim.points[i]), b = center(anim.points[i + 1]);
    for (let j = 0; j <= i; j++) {
      const s = anim.points[j];
      if ((anim.piece === 1 && s < 8) || (anim.piece === -1 && s >= 56)) { anim.piece *= 2; sound.king(); }
    }
    board[anim.origin] = 0;
    moving = {
      u: a[0] + (b[0] - a[0]) * e, v: a[1] + (b[1] - a[1]) * e, piece: anim.piece,
      lift: Math.sin(Math.PI * e) * G.cell * (anim.captures.length ? .9 : .25)
    };
    ghosts = anim.passed.concat(anim.captures.slice(0, i + 1));
  } else if (steps.length) {
    let piece = board[selected];
    board[selected] = 0;
    for (const s of steps) if ((piece === 1 && s < 8) || (piece === -1 && s >= 56)) piece *= 2;
    board[steps[steps.length - 1]] = piece;
    ghosts = matching()[0]?.captures.slice(0, steps.length) || [];
  }

  for (let v = 0; v < 64; v++) { // от дальнего ряда к ближнему
    const sq = toView(v);
    if (!board[sq]) continue;
    const [u, w] = center(sq);
    const lift = sq === selected && !anim && !steps.length ? G.cell * .12 : 0;
    pieceAt(u, w, board[sq], lift, ghosts.includes(sq) ? .35 : 1);
  }
  if (moving) {
    pieceAt(moving.u, moving.v, moving.piece, moving.lift, 1);
    if (now - anim.start >= (anim.points.length - 1) * 260) finishAnimation();
  }
  updateClock();
}

/* ---------- Тексты вокруг доски ---------- */
const REASONS = {
  nomoves: 'У соперника не осталось ходов', resign: 'Игрок сдался', time: 'Закончилось время на ход',
  disconnect: 'Игрок не вернулся после потери связи', repeat: 'Позиция повторилась трижды',
  kings: '15 ходов только дамками без взятий', lone: '15 ходов против одинокой дамки', agreed: 'По согласию игроков'
};
const BOT_NAMES = ['', 'Бот: лёгкий', 'Бот: средний', 'Бот: сложный'];

function setPlayer(el, color, name, note) {
  el.querySelector('i').className = color === 1 ? 'w' : 'b';
  el.querySelector('b').textContent = name;
  el.querySelector('em').textContent = note;
  el.classList.toggle('turn', game.winner === null && game.turn === color);
}

function update(moving) {
  if (!game) return;
  const bottom = myColor || 1;
  const count = c => game.board.filter(p => p * c > 0).length;
  let names = { [bottom]: profile.name || 'Вы', [-bottom]: BOT_NAMES[botLevel] };
  if (mode === 'local') names = { 1: 'Белые', '-1': 'Чёрные' };
  if (mode === 'online') names = { [myColor]: online.me.name, [-myColor]: online.opponent.name };
  setPlayer($('#top'), -bottom, names[-bottom], 'шашек: ' + count(-bottom));
  setPlayer($('#bottom'), bottom, names[bottom], 'шашек: ' + count(bottom));
  $('#roomTag').textContent = mode === 'online' ? 'Комната ' + online.code : '';

  const over = game.winner !== null;
  let status;
  if (over) status = resultTitle() + '. ' + REASONS[game.reason];
  else if (mode === 'online' && !socket.connected) status = 'Нет связи. Переподключаемся…';
  else if (mode === 'online' && !online.opponent.connected) status = 'Соперник отключился. Ждём до 60 секунд';
  else if (mode === 'local') status = 'Ход: ' + (game.turn === 1 ? 'белые' : 'чёрные');
  else status = game.turn === myColor ? 'Ваш ход' : mode === 'bot' ? 'Бот думает…' : 'Ход соперника';
  if (!over && mode === 'online' && online.drawBy === -myColor) status += '. Соперник предлагает ничью';
  $('#status').textContent = status;

  $('#drawBtn').hidden = over || mode === 'bot';
  $('#resignBtn').hidden = over;
  $('#againBtn').hidden = !over;
  if (mode === 'online') {
    $('#drawBtn').textContent = online.drawBy === -myColor ? 'Принять ничью' : online.drawBy === myColor ? 'Ничья предложена' : 'Ничья';
    const waiting = online.rematchMine;
    const text = waiting ? 'Ждём соперника' : online.rematchTheirs ? 'Принять реванш' : 'Реванш';
    for (const id of ['#againBtn', '#modalAgain']) {
      $(id).textContent = online.opponent.left ? 'Соперник вышел' : text;
      $(id).disabled = waiting || online.opponent.left;
    }
  } else {
    $('#drawBtn').textContent = 'Ничья';
    for (const id of ['#againBtn', '#modalAgain']) { $(id).textContent = 'Реванш'; $(id).disabled = false; }
  }

  if (!moving && !anim) {
    if (over) showResult();
    else if (mode === 'bot' && game.turn !== myColor) botMove();
  }
}

function botMove() {
  clearTimeout(botTimer);
  botTimer = setTimeout(() => {
    if (mode !== 'bot' || game.winner !== null || game.turn === myColor) return;
    const move = Bot.choose(game.board, game.turn, botLevel);
    if (move) commit(move, 0);
  }, 350);
}

function resultTitle() {
  if (game.winner === 0) return 'Ничья';
  if (mode === 'local') return game.winner === 1 ? 'Победили белые' : 'Победили чёрные';
  return game.winner === myColor ? 'Победа' : 'Поражение';
}

function record() {
  if (mode === 'local' || profile.last === gameKey) return '';
  profile.last = gameKey;
  const score = game.winner === 0 ? .5 : game.winner === myColor ? 1 : 0;
  const rival = mode === 'online' ? online.opponent.rating : [0, 800, 1100, 1400][botLevel];
  const delta = Math.round(32 * (score - 1 / (1 + 10 ** ((rival - profile.rating) / 400))));
  profile.rating = Math.max(100, profile.rating + delta);
  profile[score === 1 ? 'wins' : score === 0 ? 'losses' : 'draws']++;
  profile[mode]++;
  save('shashka.profile', profile);
  return `. Рейтинг: ${profile.rating} (${delta >= 0 ? '+' : ''}${delta})`;
}

function showResult() {
  if (resultShown === gameKey) return;
  resultShown = gameKey;
  const title = resultTitle();
  $('#modalTitle').textContent = title;
  $('#modalIcon').textContent = title.startsWith('Побед') ? '🏆' : title === 'Ничья' ? '🤝' : '🏳️';
  $('#modalText').textContent = REASONS[game.reason] + record();
  $('#modal').hidden = false;
  title === 'Поражение' ? sound.lose() : sound.win();
}

let clockEnd = 0;
function updateClock() {
  const times = [$('#top time'), $('#bottom time')];
  times.forEach(t => (t.textContent = ''));
  if (mode !== 'online' || game.winner !== null) return;
  const left = online.clockRunning ? Math.max(0, clockEnd - performance.now()) : online.timeLeft;
  const s = Math.ceil(left / 1000);
  times[game.turn === myColor ? 1 : 0].textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/* ---------- Онлайн ---------- */
let socket = null;
let pending = null; // запрос, ждущий подключения
let session = null; // { code, token } для переподключения
try { session = JSON.parse(sessionStorage.getItem('shashka.session')); } catch (e) {}

function setSession(value) {
  session = value;
  try { sessionStorage.setItem('shashka.session', JSON.stringify(value)); } catch (e) {}
}

function connect() {
  if (socket) { if (!socket.connected) socket.connect(); return true; }
  if (!SERVER_URL) { toast('Сначала впишите адрес сервера в config.js'); return false; }
  if (!window.io) { toast('Не загрузилась библиотека связи. Обновите страницу'); return false; }
  socket = io(SERVER_URL);

  socket.on('connect', () => {
    if (session) socket.emit('resume', session);
    else if (pending) socket.emit(pending.event, pending.data);
  });
  socket.on('disconnect', () => { if (mode === 'online') update(true); });
  socket.on('connect_error', () => {
    $('#waitText').textContent = 'Будим сервер. На бесплатном тарифе это занимает около минуты';
  });
  socket.on('joined', data => {
    // в случайном поиске сессию запоминаем только после начала игры
    if (pending?.event !== 'find') setSession(data);
    else pending.session = data;
  });
  socket.on('waiting', data => {
    showWaiting(data.code);
    if (data.code) pending = null;
  });
  socket.on('state', state => {
    if (pending?.session) setSession(pending.session);
    pending = null;
    if (anim && mode === 'online') pendingState = state;
    else applyState(state);
  });
  socket.on('err', message => {
    toast(message);
    if (!session && mode !== 'online') { pending = null; }
  });
  socket.on('gone', () => {
    setSession(null);
    if (pending) return socket.emit(pending.event, pending.data);
    if (mode === 'online' || $('#waiting').classList.contains('active')) {
      toast('Комната уже закрыта');
      mode = null;
      show('menu');
    }
  });
  return true;
}

function request(event, data = {}) {
  if (!connect()) return false;
  setSession(null);
  mode = null;
  pending = { event, data: { ...data, name: profile.name || 'Игрок', rating: profile.rating } };
  if (socket.connected) socket.emit(pending.event, pending.data);
  return true;
}

function showWaiting(code) {
  $('#waitTitle').textContent = code ? 'Код вашей комнаты' : 'Ищем соперника';
  $('#roomCode').textContent = code || '';
  $('#copy').hidden = !code;
  $('#waitText').textContent = code ? 'Отправьте код другу. Игра начнётся сама' : 'Игра начнётся, когда зайдёт ещё один игрок';
  show('waiting');
}

function applyState(s) {
  const key = s.code + '-' + s.gameNo;
  const fresh = mode !== 'online' || key !== gameKey;
  const next = !fresh && game && s.ply === game.ply + 1 && s.last;
  const same = !fresh && game && s.ply === game.ply && s.board.join() === game.board.join();
  const before = game && game.board.slice();
  if (fresh) { resetBoardState(); }
  const flip = fresh || myColor !== s.color;
  mode = 'online';
  online = s;
  myColor = s.color;
  gameKey = key;
  clockEnd = performance.now() + s.timeLeft;
  game = { board: s.board.slice(), turn: s.turn, ply: s.ply, winner: s.winner, reason: s.reason };
  lastMove = s.last;
  if (!same || s.winner !== null) { selected = null; steps = []; }
  if (!$('#game').classList.contains('active')) show('game');
  else if (flip) resize();
  if (s.winner === null) $('#modal').hidden = true;
  if (next) animate(before[s.last.from], s.last.from, s.last.path, s.last.captures, s.last.from, before, s.last);
  update(!!next);
}

function leaveOnline() {
  if (socket && socket.connected) socket.emit('leave');
  if (socket) socket.disconnect();
  pending = null;
  setSession(null);
}

/* ---------- Кнопки ---------- */
const actions = {
  local: () => startOffline('local'),
  random: () => { if (request('find')) { showWaiting(null); if (!socket.connected) $('#waitText').textContent = 'Подключаемся к серверу. Это может занять около минуты'; } },
  create: () => { if (request('create', { seconds: Number($('#seconds').value) })) { showWaiting(null); $('#waitTitle').textContent = 'Создаём комнату'; } },
  join: () => {
    const code = $('#code').value.replace(/\D/g, '');
    if (code.length !== 6) return toast('Введите 6 цифр кода');
    if (request('join', { code })) toast('Подключаемся…');
  },
  copy: () => {
    const code = $('#roomCode').textContent;
    navigator.clipboard?.writeText(code).then(() => toast('Код скопирован'), () => toast('Код: ' + code));
  },
  cancel: () => { leaveOnline(); mode = null; show('menu'); },
  exit: () => {
    if (mode === 'online') {
      if (game.winner === null) {
        if (!confirm('Выйти? Вам засчитают поражение')) return;
        game.winner = -myColor; game.reason = 'resign'; record();
      }
      leaveOnline();
    }
    mode = null;
    resetBoardState();
    show('menu');
  },
  close: () => ($('#modal').hidden = true),
  resign: () => {
    if (!confirm('Сдаться?')) return;
    if (mode === 'online') return socket.emit('resign');
    clearTimeout(botTimer);
    game.winner = mode === 'bot' ? -myColor : -game.turn;
    game.reason = 'resign';
    anim = null; selected = null; steps = [];
    update();
  },
  draw: () => {
    if (mode === 'online') return socket.emit('draw');
    if (!confirm('Оба игрока согласны на ничью?')) return;
    game.winner = 0; game.reason = 'agreed';
    anim = null; selected = null; steps = [];
    update();
  },
  rematch: () => {
    $('#modal').hidden = true;
    if (mode === 'online') socket.emit('rematch');
    else startOffline(mode);
  },
  reset: () => {
    if (!confirm('Обнулить рейтинг и статистику?')) return;
    Object.assign(profile, emptyProfile(), { name: profile.name });
    save('shashka.profile', profile);
    renderProfile();
  }
};

document.addEventListener('click', e => {
  const button = e.target.closest('button');
  if (!button) return;
  unlockAudio();
  if (button.dataset.go) show(button.dataset.go);
  if (button.dataset.bot) startOffline('bot', Number(button.dataset.bot));
  if (button.dataset.action) actions[button.dataset.action]();
});

/* ---------- Профиль, настройки, запуск ---------- */
function renderProfile() {
  $('#nick').value = profile.name;
  $('#rating').textContent = profile.rating;
  const list = $('#stats');
  list.textContent = '';
  const total = profile.wins + profile.losses + profile.draws;
  [['Победы', profile.wins], ['Поражения', profile.losses], ['Ничьи', profile.draws],
   ['Онлайн-партии', profile.online], ['Партии с ботом', profile.bot],
   ['Процент побед', total ? Math.round(100 * profile.wins / total) + '%' : '0%']]
    .forEach(([k, v]) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = k; dd.textContent = v;
      list.append(dt, dd);
    });
}
$('#nick').addEventListener('input', e => {
  profile.name = e.target.value.trim();
  save('shashka.profile', profile);
});

$('#volume').value = settings.volume;
$('#theme').value = settings.theme;
$('#tilt').checked = settings.tilt;
$('#hints').checked = settings.hints;
$('#settings').addEventListener('change', () => {
  settings.volume = Number($('#volume').value);
  settings.theme = $('#theme').value;
  settings.tilt = $('#tilt').checked;
  settings.hints = $('#hints').checked;
  save('shashka.settings', settings);
  unlockAudio();
  sound.move();
});

function drawHero() {
  const c = $('#hero'), width = c.clientWidth || 300, height = 130, dpr = window.devicePixelRatio || 1;
  c.width = width * dpr; c.height = height * dpr;
  const x = c.getContext('2d');
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  const m = width / 2;
  drawPiece(x, m - 54, 82, 48, .6, -1);
  drawPiece(x, m + 42, 98, 52, .6, 2);
}

window.addEventListener('resize', () => {
  if ($('#game').classList.contains('active')) resize();
  if ($('#menu').classList.contains('active')) drawHero();
});
// iPhone «засыпает» вкладку: при возврате сразу переподключаемся
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && socket && (session || pending) && !socket.connected) socket.connect();
});

drawHero();
if (session && SERVER_URL) connect(); // вернуться в игру после перезагрузки
