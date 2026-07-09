import './style.css';

const STAGE_W = 1280;
const STAGE_H = 720;
const TILE = 32;
const COLS = 36;
const ROWS = 18;
const OX = 64;
const OY = 80;
const DIRS = {
  up: { x: 0, y: -1, frame: 2 },
  down: { x: 0, y: 1, frame: 0 },
  left: { x: -1, y: 0, frame: 4 },
  right: { x: 1, y: 0, frame: 6 },
};
const OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };
const COLORS = {
  bg: '#03060c',
  floor: '#0a1422',
  wall: '#16293d',
  rim: '#24506b',
  player: '#46f0e0',
  plankton: '#b8f5c8',
  sonar: '#5ef2ff',
  lure: '#ffd166',
  listener: '#c46bff',
  flare: '#ff7a59',
  ink: '#0b0a1f',
  text: '#e6edf3',
  dim: '#8a94a6',
};

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

const rawAssets = import.meta.glob('../assets/**/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});

function frames(name) {
  return Object.entries(rawAssets)
    .filter(([path]) => path.includes(`/assets/${name}/`))
    .sort((a, b) => Number(a[0].match(/(\d+)\.png$/)[1]) - Number(b[0].match(/(\d+)\.png$/)[1]))
    .map(([, url]) => {
      const img = new Image();
      img.src = url;
      return img;
    });
}

const assets = {
  player: frames('glimmerfin'),
  lure: frames('lanternjaw'),
  listener: frames('gloamfin'),
  flarefish: frames('flarefish'),
  sonar: frames('sonar-pulse'),
  flare: frames('flare-bloom'),
  trench: frames('trench-walls'),
};

function allImagesLoaded() {
  return Promise.all(
    Object.values(assets)
      .flat()
      .map((img) => (img.complete ? Promise.resolve() : new Promise((res, rej) => {
        img.onload = res;
        img.onerror = rej;
      }))),
  );
}

const keyState = new Set();
const menuItems = ['DIVE', 'HOW TO PLAY'];
let state = 'title';
let menuIndex = 0;
let pauseIndex = 0;
let overIndex = 0;
let lastTime = performance.now();
let accumulator = 0;
let animTime = 0;
let score = 0;
let lives = 3;
let depth = 1;
let finalScore = 0;
let finalDepth = 1;
let countdown = 2.2;
let clearTimer = 0;

const game = {
  grid: [],
  wall: [],
  den: new Set(),
  gates: new Set(),
  wrapRow: 12,
  playerStart: { c: 17, r: 15 },
  player: null,
  predators: [],
  plankton: new Set(),
  remembered: [],
  lit: [],
  sonarMarks: [],
  sonarCooldown: 0,
  inkCooldown: 0,
  brightness: 0,
  effects: [],
  inks: [],
  drifter: null,
  drifterTimer: 25,
};

function tkey(c, r) {
  return `${c},${r}`;
}

function center(c, r) {
  return { x: OX + c * TILE + TILE / 2, y: OY + r * TILE + TILE / 2 };
}

function tileOf(x, y) {
  return { c: Math.floor((x - OX) / TILE), r: Math.floor((y - OY) / TILE) };
}

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function inGrid(c, r) {
  return c >= 0 && r >= 0 && c < COLS && r < ROWS;
}

function makeMaze() {
  game.grid = Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => {
    if (r === 0 || r === ROWS - 1 || c === 0 || c === COLS - 1) return 1;
    return (r % 2 === 1 || c % 2 === 1) ? 0 : 1;
  }));

  for (let c = 16; c <= 19; c += 1) {
    for (let r = 7; r <= 9; r += 1) {
      game.grid[r][c] = 0;
      game.den.add(tkey(c, r));
    }
  }
  for (const c of [17, 18]) {
    game.grid[6][c] = 0;
    game.gates.add(tkey(c, 6));
  }

  game.grid[game.wrapRow][0] = 0;
  game.grid[game.wrapRow][COLS - 1] = 0;
  game.grid[15][17] = 0;
  game.grid[15][18] = 0;
  game.wall = game.grid.map((row) => row.map(Boolean));
}

function isOpen(c, r, actor = 'player') {
  if (!inGrid(c, r)) return false;
  if (game.wall[r][c]) return false;
  if (actor === 'player' && (game.den.has(tkey(c, r)) || game.gates.has(tkey(c, r)))) return false;
  return true;
}

function isWall(c, r) {
  return !inGrid(c, r) || game.wall[r][c];
}

function neighbors(c, r, actor = 'player') {
  const out = [];
  for (const [name, d] of Object.entries(DIRS)) {
    let nc = c + d.x;
    const nr = r + d.y;
    if (r === game.wrapRow && c === 0 && name === 'left') nc = COLS - 1;
    if (r === game.wrapRow && c === COLS - 1 && name === 'right') nc = 0;
    if (isOpen(nc, nr, actor)) out.push({ dir: name, c: nc, r: nr });
  }
  return out;
}

function resetRun() {
  score = 0;
  lives = 3;
  depth = 1;
  resetTrench(true);
}

function resetTrench(newFog) {
  game.player = {
    ...center(game.playerStart.c, game.playerStart.r),
    dir: 'left',
    desired: 'left',
    speed: 128,
    moving: true,
  };
  game.predators = [
    makePredator('lure', 17, 8, 0, 116, COLORS.lure),
    makePredator('listener', 18, 8, 5, 120, COLORS.listener),
    makePredator('flarefish', 17, 9, 10, 116, COLORS.flare),
  ];
  game.sonarCooldown = 0;
  game.inkCooldown = 0;
  game.brightness = 0;
  game.effects = [];
  game.inks = [];
  game.drifter = null;
  game.drifterTimer = 25;
  game.lit = Array.from({ length: ROWS }, () => Array(COLS).fill(false));
  if (newFog) {
    game.remembered = Array.from({ length: ROWS }, () => Array(COLS).fill(false));
    game.plankton = new Set();
    for (let r = 0; r < ROWS; r += 1) {
      for (let c = 0; c < COLS; c += 1) {
        if (!game.wall[r][c] && !game.den.has(tkey(c, r)) && !game.gates.has(tkey(c, r)) && !(r === game.wrapRow && (c === 0 || c === COLS - 1))) {
          game.plankton.add(tkey(c, r));
        }
      }
    }
  }
  countdown = 2.2;
  state = 'dive';
}

function makePredator(kind, c, r, release, speed, color) {
  return {
    kind,
    ...center(c, r),
    home: { c, r },
    dir: kind === 'listener' ? 'right' : 'left',
    speed,
    baseSpeed: speed,
    currentSpeed: speed,
    release,
    released: false,
    mode: 'patrol',
    fix: null,
    linger: 0,
    mark: 0,
    pulseTimer: 1.5,
    flareTimer: 2.5,
    flarePhase: 0,
    color,
  };
}

function atCenter(ent) {
  const t = tileOf(ent.x, ent.y);
  const p = center(t.c, t.r);
  return Math.abs(ent.x - p.x) < 2 && Math.abs(ent.y - p.y) < 2;
}

function snap(ent) {
  const t = tileOf(ent.x, ent.y);
  const p = center(t.c, t.r);
  ent.x = p.x;
  ent.y = p.y;
  return t;
}

function canMove(ent, dir, actor) {
  const t = tileOf(ent.x, ent.y);
  const d = DIRS[dir];
  let nc = t.c + d.x;
  const nr = t.r + d.y;
  if (t.r === game.wrapRow && t.c === 0 && dir === 'left') nc = COLS - 1;
  if (t.r === game.wrapRow && t.c === COLS - 1 && dir === 'right') nc = 0;
  return isOpen(nc, nr, actor);
}

function moveEntity(ent, dt, actor) {
  const speed = ent.currentSpeed || ent.speed;
  if (ent.desired && OPP[ent.dir] === ent.desired) ent.dir = ent.desired;
  if (atCenter(ent)) {
    const t = snap(ent);
    if (ent.desired && canMove(ent, ent.desired, actor)) ent.dir = ent.desired;
    if (!canMove(ent, ent.dir, actor)) {
      ent.moving = false;
      return;
    }
    ent.moving = true;
    if (actor === 'predator') choosePredatorDir(ent, t);
  }
  const d = DIRS[ent.dir];
  ent.x += d.x * speed * dt;
  ent.y += d.y * speed * dt;
  if (ent.y > OY + game.wrapRow * TILE && ent.y < OY + (game.wrapRow + 1) * TILE) {
    if (ent.x < OX - TILE / 2) ent.x = OX + (COLS - 0.5) * TILE;
    if (ent.x > OX + (COLS - 0.5) * TILE) ent.x = OX - TILE / 2;
  }
}

function choosePredatorDir(p, t) {
  const opts = neighbors(t.c, t.r, 'predator').filter((o) => o.dir !== OPP[p.dir] || neighbors(t.c, t.r, 'predator').length === 1);
  if (!opts.length) return;
  if (p.kind === 'listener' && p.mode === 'hunt' && p.currentSpeed > 130) {
    if (canMove(p, p.dir, 'predator')) return;
  }
  if (p.mode === 'hunt' && p.fix) {
    opts.sort((a, b) => Math.abs(a.c - p.fix.c) + Math.abs(a.r - p.fix.r) - (Math.abs(b.c - p.fix.c) + Math.abs(b.r - p.fix.r)));
    p.dir = opts[0].dir;
  } else {
    p.dir = opts[Math.floor(Math.random() * opts.length)].dir;
  }
}

function lineClear(ax, ay, bx, by) {
  const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / 8);
  for (let i = 1; i < steps; i += 1) {
    const x = ax + (bx - ax) * (i / steps);
    const y = ay + (by - ay) * (i / steps);
    const t = tileOf(x, y);
    if (isWall(t.c, t.r)) return false;
  }
  return true;
}

function passiveLight() {
  game.lit = Array.from({ length: ROWS }, () => Array(COLS).fill(false));
  const radius = 96 + 64 * game.brightness;
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const p = center(c, r);
      if (dist(game.player, p) <= radius && lineClear(game.player.x, game.player.y, p.x, p.y)) {
        game.lit[r][c] = true;
        game.remembered[r][c] = true;
      }
    }
  }
  for (const fx of game.effects) {
    if (fx.reveal) {
      for (const cell of fx.reveal) {
        game.lit[cell.r][cell.c] = true;
        game.remembered[cell.r][cell.c] = true;
      }
    }
    if (fx.kind === 'flare' && fx.phase === 'bloom') {
      for (let r = 0; r < ROWS; r += 1) {
        for (let c = 0; c < COLS; c += 1) {
          const p = center(c, r);
          if (dist(fx, p) <= 192 && lineClear(fx.x, fx.y, p.x, p.y)) {
            game.lit[r][c] = true;
            game.remembered[r][c] = true;
          }
        }
      }
    }
  }
}

function sonarFlood(origin, range) {
  const q = [{ ...origin, d: 0 }];
  const seen = new Set([tkey(origin.c, origin.r)]);
  const out = [];
  while (q.length) {
    const cur = q.shift();
    out.push({ c: cur.c, r: cur.r });
    if (cur.d >= range) continue;
    for (const n of neighbors(cur.c, cur.r, 'player')) {
      const k = tkey(n.c, n.r);
      if (!seen.has(k)) {
        seen.add(k);
        q.push({ c: n.c, r: n.r, d: cur.d + 1 });
      }
    }
  }
  return out;
}

function emitSonar(x = game.player.x, y = game.player.y, color = COLORS.sonar, playerPulse = true) {
  const origin = tileOf(x, y);
  const range = playerPulse ? Math.max(5, 9 - (depth - 1)) : 4;
  const reveal = sonarFlood(origin, range);
  if (playerPulse) {
    game.sonarCooldown = 3.5;
    for (const p of game.predators) {
      const pt = tileOf(p.x, p.y);
      if (reveal.some((c) => c.c === pt.c && c.r === pt.r)) p.mark = 1.5;
      if (p.kind === 'listener') {
        p.mode = 'hunt';
        p.fix = tileOf(game.player.x, game.player.y);
        p.linger = 5;
      }
    }
  }
  game.effects.push({ kind: 'sonar', x, y, t: 0, life: 0.9, color, reveal });
}

function dropInk() {
  if (game.inkCooldown > 0) return;
  game.inkCooldown = 8;
  game.inks.push({ x: game.player.x, y: game.player.y, life: 3 });
}

function inkBlinds(p) {
  if (p.kind === 'listener') return false;
  return game.inks.some((ink) => dist(ink, p) < 80 || segmentCircle(p.x, p.y, game.player.x, game.player.y, ink.x, ink.y, 80));
}

function segmentCircle(ax, ay, bx, by, cx, cy, r) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy || 1;
  const t = clamp(((cx - ax) * dx + (cy - ay) * dy) / l2, 0, 1);
  return Math.hypot(ax + dx * t - cx, ay + dy * t - cy) <= r;
}

function update(dt) {
  animTime += dt;
  if (state === 'dive') {
    countdown -= dt;
    updateWorld(dt, false);
    if (countdown <= 0) state = 'play';
  } else if (state === 'play') {
    updateWorld(dt, true);
  } else if (state === 'clear') {
    clearTimer -= dt;
    updateWorld(dt, false);
    if (clearTimer <= 0) {
      depth += 1;
      resetTrench(true);
    }
  }
}

function updateWorld(dt, inputActive) {
  game.brightness *= Math.pow(0.5, dt / 0.9);
  game.sonarCooldown = Math.max(0, game.sonarCooldown - dt);
  game.inkCooldown = Math.max(0, game.inkCooldown - dt);
  game.effects.forEach((e) => { e.t += dt; });
  game.effects = game.effects.filter((e) => e.t < e.life);
  game.inks.forEach((i) => { i.life -= dt; });
  game.inks = game.inks.filter((i) => i.life > 0);
  game.predators.forEach((p) => { p.mark = Math.max(0, p.mark - dt); });

  if (inputActive) moveEntity(game.player, dt, 'player');
  eatPlankton();
  updateDrifter(dt);
  updatePredators(dt);
  passiveLight();
  if (inputActive) checkContact();
}

function eatPlankton() {
  const t = tileOf(game.player.x, game.player.y);
  const k = tkey(t.c, t.r);
  if (game.plankton.has(k)) {
    game.plankton.delete(k);
    score += 10;
    game.brightness = clamp(game.brightness + 0.34, 0, 1);
    if (game.plankton.size === 0) {
      score += 500;
      clearTimer = 2.2;
      state = 'clear';
    }
  }
  if (game.drifter && dist(game.player, game.drifter) < 18) {
    score += 200;
    game.drifter = null;
  }
}

function updateDrifter(dt) {
  game.drifterTimer -= dt;
  if (!game.drifter && game.drifterTimer <= 0 && game.plankton.size) {
    game.drifter = { ...center(17, 6), dir: 'left', speed: 64, currentSpeed: 64, life: 12 };
  }
  if (game.drifter) {
    game.drifter.life -= dt;
    if (atCenter(game.drifter)) {
      const t = snap(game.drifter);
      const opts = neighbors(t.c, t.r, 'predator').filter((o) => o.dir !== OPP[game.drifter.dir]);
      if (opts.length) game.drifter.dir = opts[Math.floor(Math.random() * opts.length)].dir;
    }
    moveEntity(game.drifter, dt, 'predator');
    if (game.drifter.life <= 0) {
      game.drifter = null;
      game.drifterTimer = 25;
    }
  }
}

function updatePredators(dt) {
  const speedScale = Math.min(1.4, 1 + 0.08 * (depth - 1));
  for (const p of game.predators) {
    p.release -= dt;
    if (!p.released && p.release <= 0) {
      p.released = true;
      p.y = center(17, 6).y;
    }
    if (!p.released) continue;
    sensePlayer(p, dt);
    if (p.kind === 'listener') {
      p.pulseTimer -= dt;
      if (p.pulseTimer <= 0) {
        p.pulseTimer = 3;
        emitSonar(p.x, p.y, COLORS.listener, false);
        p.mark = 0.9;
      }
      const target = p.mode === 'hunt' ? 184 * speedScale : 120 * speedScale;
      const sign = p.currentSpeed < target ? 1 : -1;
      p.currentSpeed += sign * 50 * dt;
      p.currentSpeed = sign > 0 ? Math.min(target, p.currentSpeed) : Math.max(target, p.currentSpeed);
    } else {
      p.currentSpeed = p.baseSpeed * speedScale;
    }
    if (p.kind === 'flarefish') updateFlare(p, dt);
    moveEntity(p, dt, 'predator');
  }
}

function sensePlayer(p, dt) {
  if (inkBlinds(p)) {
    p.mode = 'patrol';
    p.fix = null;
    p.linger = 0;
    return;
  }
  const pt = tileOf(game.player.x, game.player.y);
  let sensed = false;
  if (p.kind === 'lure') {
    const range = 128 + 192 * game.brightness;
    sensed = dist(p, game.player) <= range && lineClear(p.x, p.y, game.player.x, game.player.y);
    if (sensed) p.linger = 2;
  } else if (p.kind === 'listener') {
    sensed = dist(p, game.player) <= 64;
    if (sensed) p.linger = 1.5;
  }
  if (sensed) {
    p.mode = 'hunt';
    p.fix = pt;
  } else if (p.linger > 0) {
    p.linger -= dt;
    p.mode = 'hunt';
  } else if (p.kind !== 'flarefish') {
    p.mode = 'patrol';
    p.fix = null;
  }
}

function updateFlare(p, dt) {
  p.flareTimer -= dt;
  if (p.flarePhase > 0) p.flarePhase -= dt;
  if (p.flareTimer <= 0) {
    p.flareTimer = 7;
    p.flarePhase = 1.6;
  }
  if (p.flarePhase > 0) {
    const phase = p.flarePhase > 1.1 ? 'charge' : p.flarePhase > 0.25 ? 'bloom' : 'fade';
    game.effects.push({ kind: 'flare', x: p.x, y: p.y, t: phase === 'charge' ? 0.05 : 0.55, life: 0.12, phase });
    if (phase === 'bloom' && dist(p, game.player) <= 192 && lineClear(p.x, p.y, game.player.x, game.player.y) && !inkBlinds(p)) {
      p.mode = 'hunt';
      p.fix = tileOf(game.player.x, game.player.y);
      p.linger = 4;
    }
  } else if (p.linger > 0) {
    p.linger -= dt;
  } else {
    p.mode = 'patrol';
    p.fix = null;
  }
}

function checkContact() {
  for (const p of game.predators) {
    if (p.released && dist(p, game.player) < 23) {
      lives -= 1;
      if (lives <= 0) {
        finalScore = score;
        finalDepth = depth;
        state = 'gameover';
      } else {
        resetTrench(false);
      }
      return;
    }
  }
}

function tileVisible(c, r) {
  return inGrid(c, r) && game.lit[r][c];
}

function actorVisible(a, extra = false) {
  const t = tileOf(a.x, a.y);
  if (tileVisible(t.c, t.r)) return true;
  if (a.mark > 0) return true;
  if (extra && dist(a, game.player) < 96 && lineClear(a.x, a.y, game.player.x, game.player.y)) return true;
  return false;
}

function render() {
  ctx.save();
  ctx.clearRect(0, 0, STAGE_W, STAGE_H);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, STAGE_W, STAGE_H);
  if (state === 'title') drawTitle();
  else if (state === 'how') drawHow();
  else {
    drawTrench();
    if (state === 'dive') drawCenterText(`DIVE ${Math.ceil(countdown)}`);
    if (state === 'pause') drawPause();
    if (state === 'clear') drawCenterText(`DEPTH ${depth} CLEARED`);
    if (state === 'gameover') drawGameOver();
  }
  ctx.restore();
}

function drawTrench() {
  drawHud();
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const x = OX + c * TILE;
      const y = OY + r * TILE;
      if (!game.remembered[r][c] && !game.lit[r][c]) {
        ctx.drawImage(assets.trench[17], x, y);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = game.lit[r][c] ? 1 : 0.28;
      if (game.wall[r][c]) ctx.drawImage(assets.trench[wallFrame(c, r)], x, y);
      else ctx.drawImage(assets.trench[game.gates.has(tkey(c, r)) ? 18 : 16], x, y);
      ctx.restore();
      if (game.plankton.has(tkey(c, r))) drawPlankton(c, r, game.lit[r][c] ? 1 : 0.32);
    }
  }
  drawLightPocket();
  for (const ink of game.inks) drawInk(ink);
  drawDrifter();
  for (const p of game.predators) drawPredator(p);
  drawPlayer();
  drawEffects();
}

function wallFrame(c, r) {
  let mask = 0;
  if (isWall(c, r - 1)) mask += 1;
  if (isWall(c + 1, r)) mask += 2;
  if (isWall(c, r + 1)) mask += 4;
  if (isWall(c - 1, r)) mask += 8;
  return mask;
}

function drawHud() {
  ctx.font = '700 48px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillStyle = COLORS.text;
  ctx.fillText(String(score).padStart(5, '0'), 40, 62);
  ctx.font = '18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillStyle = COLORS.dim;
  spaced('TRENCH', 1145, 44, 7);
  for (let i = 0; i < lives - 1; i += 1) {
    glowCircle(48 + i * 28, 690, 8, COLORS.player, 0.9);
  }
  gauge(548, 690, 'SONAR', 1 - game.sonarCooldown / 3.5, COLORS.sonar);
  gauge(666, 690, 'INK', 1 - game.inkCooldown / 8, '#aeb2ff');
  ctx.fillStyle = COLORS.dim;
  ctx.font = '20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced(`DEPTH ${depth}`, 1120, 693, 6);
}

function gauge(x, y, label, value, color) {
  ctx.fillStyle = COLORS.dim;
  ctx.font = '13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced(label, x - 66, y + 5, 4);
  ctx.fillStyle = '#16202d';
  roundRect(x, y - 4, 90, 6, 3, true);
  ctx.fillStyle = color;
  ctx.shadowBlur = 12;
  ctx.shadowColor = color;
  roundRect(x, y - 4, 90 * clamp(value, 0, 1), 6, 3, true);
  ctx.shadowBlur = 0;
}

function drawPlankton(c, r, alpha) {
  const p = center(c, r);
  ctx.save();
  ctx.globalAlpha = alpha;
  glowCircle(p.x, p.y, 3.5, COLORS.plankton, alpha);
  ctx.restore();
}

function drawLightPocket() {
  const rad = 96 + 64 * game.brightness;
  const g = ctx.createRadialGradient(game.player.x, game.player.y, 8, game.player.x, game.player.y, rad);
  g.addColorStop(0, 'rgba(70,240,224,0.20)');
  g.addColorStop(0.45, 'rgba(70,240,224,0.10)');
  g.addColorStop(1, 'rgba(70,240,224,0)');
  ctx.fillStyle = g;
  ctx.globalCompositeOperation = 'lighter';
  ctx.beginPath();
  ctx.arc(game.player.x, game.player.y, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
}

function drawInk(ink) {
  ctx.save();
  ctx.globalAlpha = clamp(ink.life / 3, 0, 1) * 0.9;
  const g = ctx.createRadialGradient(ink.x, ink.y, 10, ink.x, ink.y, 82);
  g.addColorStop(0, COLORS.ink);
  g.addColorStop(0.7, 'rgba(11,10,31,0.85)');
  g.addColorStop(1, 'rgba(11,10,31,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(ink.x, ink.y, 82, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawPlayer() {
  glowCircle(game.player.x, game.player.y, 15 + 25 * game.brightness, COLORS.player, 0.65);
  const movingFrame = game.player.moving ? Math.floor(animTime * 9) % 2 : 0;
  ctx.drawImage(assets.player[DIRS[game.player.dir].frame + movingFrame], game.player.x - 16, game.player.y - 16);
}

function drawPredator(p) {
  if (!p.released || !actorVisible(p, p.kind === 'lure')) return;
  const alpha = tileVisible(tileOf(p.x, p.y).c, tileOf(p.x, p.y).r) ? 1 : Math.max(0.2, p.mark / 1.5);
  ctx.save();
  ctx.globalAlpha = alpha;
  glowCircle(p.x, p.y, p.kind === 'lure' ? 18 : 13, p.color, 0.45 * alpha);
  let frame = 0;
  if (p.kind === 'lure' && p.mode === 'patrol' && p.currentSpeed < 118) frame = 8 + (Math.floor(animTime * 8) % 6);
  else frame = DIRS[p.dir].frame + (Math.floor(animTime * 7) % 2);
  const sheet = p.kind === 'lure' ? assets.lure : p.kind === 'listener' ? assets.listener : assets.flarefish;
  ctx.drawImage(sheet[frame], p.x - 16, p.y - 16);
  ctx.restore();
}

function drawDrifter() {
  if (!game.drifter || !actorVisible(game.drifter)) return;
  glowCircle(game.drifter.x, game.drifter.y, 16, COLORS.plankton, 0.6);
  ctx.fillStyle = COLORS.plankton;
  ctx.beginPath();
  ctx.ellipse(game.drifter.x, game.drifter.y - 2, 7, 9, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(184,245,200,0.65)';
  for (let i = -1; i <= 1; i += 1) {
    ctx.beginPath();
    ctx.moveTo(game.drifter.x + i * 4, game.drifter.y + 6);
    ctx.lineTo(game.drifter.x + i * 6, game.drifter.y + 17);
    ctx.stroke();
  }
}

const tintCache = new Map();
function tinted(img, color) {
  const key = img.src + color;
  if (tintCache.has(key)) return tintCache.get(key);
  const off = document.createElement('canvas');
  off.width = img.width;
  off.height = img.height;
  const o = off.getContext('2d');
  o.drawImage(img, 0, 0);
  o.globalCompositeOperation = 'source-atop';
  o.fillStyle = color;
  o.fillRect(0, 0, off.width, off.height);
  tintCache.set(key, off);
  return off;
}

function drawEffects() {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const e of game.effects) {
    if (e.kind === 'sonar') {
      const frame = Math.min(7, Math.floor((e.t / e.life) * 8));
      const size = 128 + 510 * (e.t / e.life);
      ctx.globalAlpha = 0.75 * (1 - e.t / e.life);
      ctx.drawImage(tinted(assets.sonar[frame], e.color), e.x - size / 2, e.y - size / 2, size, size);
    } else if (e.kind === 'flare') {
      const frame = e.phase === 'charge' ? Math.floor(animTime * 12) % 3 : e.phase === 'bloom' ? 3 + (Math.floor(animTime * 14) % 3) : 6 + (Math.floor(animTime * 10) % 2);
      const size = e.phase === 'charge' ? 180 : 384;
      ctx.globalAlpha = e.phase === 'fade' ? 0.45 : 0.85;
      ctx.drawImage(assets.flare[frame], e.x - size / 2, e.y - size / 2, size, size);
    }
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function drawTitle() {
  drawAtmosphere();
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.player;
  ctx.shadowColor = COLORS.player;
  ctx.shadowBlur = 32;
  ctx.font = '900 132px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced('FATHOM', 640, 306, 18, true);
  ctx.shadowBlur = 0;
  ctx.fillStyle = COLORS.dim;
  ctx.font = '22px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced('HUNT IN THE DARK', 640, 373, 20, true);
  ctx.font = '32px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  for (let i = 0; i < menuItems.length; i += 1) {
    ctx.fillStyle = i === menuIndex ? COLORS.text : COLORS.dim;
    const y = 470 + i * 57;
    spaced(menuItems[i], 640, y, 16, true);
    if (i === menuIndex) {
      ctx.fillStyle = COLORS.player;
      ctx.fillText('▸', 535, y);
      ctx.fillText('◂', 735, y);
    }
  }
  ctx.fillStyle = '#566176';
  ctx.font = '14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced('▲ ▼ MOVE     ENTER SELECT', 640, 681, 8, true);
  ctx.textAlign = 'left';
}

function drawAtmosphere() {
  drawLightSample(378, 548, COLORS.player, assets.player[4]);
  drawLightSample(1118, 288, COLORS.lure, assets.lure[10]);
}

function drawLightSample(x, y, color, sprite) {
  const g = ctx.createRadialGradient(x, y, 10, x, y, 145);
  g.addColorStop(0, `${color}33`);
  g.addColorStop(1, 'rgba(3,6,12,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x - 170, y - 130, 340, 260);
  ctx.globalAlpha = 0.35;
  for (let r = -2; r <= 2; r += 1) {
    for (let c = -3; c <= 3; c += 1) {
      const wall = (r + c) % 3 === 0;
      ctx.drawImage(assets.trench[wall ? 15 : 16], x + c * 32 - 16, y + r * 32 - 16);
    }
  }
  ctx.globalAlpha = 1;
  glowCircle(x, y, 11, color, 0.7);
  ctx.drawImage(sprite, x - 16, y - 16);
}

function drawHow() {
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.player;
  ctx.font = '700 58px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced('HOW TO PLAY', 640, 120, 8, true);
  ctx.fillStyle = COLORS.text;
  ctx.font = '22px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const lines = [
    'ARROWS / WASD MOVE THROUGH TILE CORRIDORS',
    'SPACE SENDS SONAR AROUND CORNERS, BUT THE LISTENER HEARS',
    'SHIFT DROPS INK; IT BLINDS THE LURE AND FLAREFISH',
    'EAT PLANKTON TO SCORE, BUT BRIGHTNESS PULLS THE LURE',
    'FLARES REVEAL THE TRENCH; DO NOT STAND IN THEIR BLOOM',
    'CLEAR ALL PLANKTON TO DESCEND',
  ];
  lines.forEach((line, i) => spaced(line, 640, 220 + i * 48, 2, true));
  ctx.fillStyle = COLORS.dim;
  spaced('ESC BACK', 640, 640, 8, true);
  ctx.textAlign = 'left';
}

function drawPause() {
  drawPanel(420, 205, 440, 300);
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.player;
  ctx.font = '700 42px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced('PAUSED', 640, 275, 8, true);
  ['RESUME', 'RESTART', 'QUIT TO MENU'].forEach((item, i) => {
    ctx.fillStyle = pauseIndex === i ? COLORS.text : COLORS.dim;
    spaced(item, 640, 345 + i * 52, 8, true);
  });
  ctx.textAlign = 'left';
}

function drawGameOver() {
  drawPanel(360, 150, 560, 420);
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.dim;
  ctx.font = '20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced('LOST IN THE DARK', 640, 224, 10, true);
  ctx.fillStyle = COLORS.player;
  ctx.font = '700 54px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced('GAME OVER', 640, 288, 8, true);
  ctx.fillStyle = COLORS.text;
  ctx.font = '36px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced(`SCORE ${String(finalScore).padStart(5, '0')}`, 640, 353, 8, true);
  ctx.fillStyle = COLORS.dim;
  ctx.font = '20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced(`REACHED DEPTH ${finalDepth}`, 640, 388, 8, true);
  ['PLAY AGAIN', 'MENU'].forEach((item, i) => {
    ctx.fillStyle = overIndex === i ? COLORS.text : COLORS.dim;
    ctx.font = '32px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    spaced(item, 640, 456 + i * 58, 10, true);
  });
  ctx.fillStyle = COLORS.player;
  ctx.fillText('▸', 450, 456 + overIndex * 58);
  ctx.fillText('◂', 792, 456 + overIndex * 58);
  ctx.textAlign = 'left';
}

function drawCenterText(text) {
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.player;
  ctx.shadowColor = COLORS.player;
  ctx.shadowBlur = 22;
  ctx.font = '700 48px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  spaced(text, 640, 360, 8, true);
  ctx.shadowBlur = 0;
  ctx.textAlign = 'left';
}

function drawPanel(x, y, w, h) {
  ctx.fillStyle = 'rgba(10,20,34,0.94)';
  ctx.strokeStyle = 'rgba(94,242,255,0.18)';
  ctx.lineWidth = 1;
  roundRect(x, y, w, h, 18, true, true);
}

function glowCircle(x, y, r, color, alpha) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.5);
  g.addColorStop(0, `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`);
  g.addColorStop(1, `${color}00`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.45, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function roundRect(x, y, w, h, r, fill, stroke) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  if (fill) ctx.fill();
  if (stroke) ctx.stroke();
}

function spaced(text, x, y, gap, centered = false) {
  const chars = [...text];
  const widths = chars.map((ch) => ctx.measureText(ch).width + gap);
  const total = widths.reduce((a, b) => a + b, 0) - gap;
  let px = centered ? x - total / 2 : x;
  for (let i = 0; i < chars.length; i += 1) {
    ctx.fillText(chars[i], px, y);
    px += widths[i];
  }
}

function handleConfirm() {
  if (state === 'title') {
    if (menuIndex === 0) resetRun();
    else state = 'how';
  } else if (state === 'gameover') {
    if (overIndex === 0) resetRun();
    else state = 'title';
  } else if (state === 'pause') {
    if (pauseIndex === 0) state = 'play';
    if (pauseIndex === 1) resetRun();
    if (pauseIndex === 2) state = 'title';
  }
}

window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'Shift'].includes(e.key)) e.preventDefault();
  if (keyState.has(e.code)) return;
  keyState.add(e.code);
  const dirMap = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
  const dir = dirMap[e.code];
  if (dir) {
    if (state === 'title') menuIndex = clamp(menuIndex + (dir === 'down' ? 1 : dir === 'up' ? -1 : 0), 0, menuItems.length - 1);
    else if (state === 'pause') pauseIndex = clamp(pauseIndex + (dir === 'down' ? 1 : dir === 'up' ? -1 : 0), 0, 2);
    else if (state === 'gameover') overIndex = clamp(overIndex + (dir === 'down' ? 1 : dir === 'up' ? -1 : 0), 0, 1);
    else if (game.player) game.player.desired = dir;
  }
  if (e.code === 'Enter' || e.code === 'Space') {
    if (state === 'play' && e.code === 'Space' && game.sonarCooldown <= 0) emitSonar();
    else handleConfirm();
  }
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    if (state === 'play') dropInk();
  }
  if (e.code === 'Escape' || e.code === 'KeyP') {
    if (state === 'how') state = 'title';
    else if (state === 'play') state = 'pause';
    else if (state === 'pause') state = 'play';
  }
});

window.addEventListener('keyup', (e) => keyState.delete(e.code));

function loop(now) {
  const frame = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  accumulator += frame;
  const step = 1 / 120;
  while (accumulator >= step) {
    update(step);
    accumulator -= step;
  }
  render();
  requestAnimationFrame(loop);
}

makeMaze();
resetTrench(true);
state = 'title';

window.FATHOM = {
  start: () => resetRun(),
  sonar: () => emitSonar(),
  ink: () => dropInk(),
  gameOver: () => {
    finalScore = score || 4280;
    finalDepth = depth;
    state = 'gameover';
  },
  setGameplayProof: () => {
    if (state === 'title') resetRun();
    state = 'play';
    game.player.x = center(17, 9).x;
    game.player.y = center(17, 9).y;
    game.player.dir = 'right';
    game.player.desired = 'right';
    game.brightness = 0.8;
    emitSonar();
    const l = game.predators.find((p) => p.kind === 'listener');
    Object.assign(l, { released: true, release: -1, x: center(23, 8).x, y: center(23, 8).y, mark: 1.5, mode: 'hunt', fix: tileOf(game.player.x, game.player.y) });
    const lure = game.predators.find((p) => p.kind === 'lure');
    Object.assign(lure, { released: true, release: -1, x: center(20, 7).x, y: center(20, 7).y, mark: 1.5 });
  },
};

allImagesLoaded().then(() => requestAnimationFrame(loop));
