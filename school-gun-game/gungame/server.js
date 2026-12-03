const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');

const W = 2400, H = 2400, TICK = 30;
const WEAPONS = [
  { name: 'Pistol',  delay: 350, dmg: 18, pellets: 1, spread: 0.02, speed: 900 },
  { name: 'Rifle',   delay: 110, dmg: 9,  pellets: 1, spread: 0.06, speed: 1100 },
  { name: 'Shotgun', delay: 800, dmg: 11, pellets: 6, spread: 0.22, speed: 800 },
];

// Fixed map (same every time the server starts)
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const walls = [];
for (let i = 0; i < 45; i++) {
  const horiz = rnd() > 0.5;
  walls.push({ x: 100 + rnd() * (W - 400), y: 100 + rnd() * (H - 400), w: horiz ? 160 + rnd() * 200 : 30, h: horiz ? 30 : 160 + rnd() * 200 });
}

const server = http.createServer((req, res) => {
  fs.readFile(path.join(__dirname, 'public', 'index.html'), (e, d) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(d);
  });
});
const wss = new WebSocketServer({ server });

const players = {}, bullets = [], feed = [];
let nextId = 1, zoneStart = Date.now();
const hitWall = (x, y, r) => walls.some(w => x + r > w.x && x - r < w.x + w.w && y + r > w.y && y - r < w.y + w.h);
const COLORS = ['#e4572e', '#17bebb', '#ffc914', '#76b041', '#a4508b', '#4d9de0', '#f28f3b'];

function spawn(p) {
  do { p.x = 150 + Math.random() * (W - 300); p.y = 150 + Math.random() * (H - 300); } while (hitWall(p.x, p.y, 24));
  p.hp = 100; p.alive = true; p.inv = Date.now() + 2000;
}

wss.on('connection', ws => {
  const id = nextId++;
  const p = players[id] = { id, name: 'Player' + id, x: 0, y: 0, a: 0, hp: 100, alive: true, kills: 0, deaths: 0,
    color: COLORS[id % COLORS.length], wp: 0, k: {}, shoot: false, last: 0, respawnAt: 0, inv: 0 };
  spawn(p);
  ws.send(JSON.stringify({ t: 'init', id, W, H, walls, weapons: WEAPONS.map(w => w.name) }));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join') p.name = String(m.name || '').replace(/[^\w \-]/g, '').slice(0, 14) || p.name;
    if (m.t === 'in') {
      p.k = m.k || {}; p.a = +m.a || 0; p.shoot = !!m.s;
      if (m.wp >= 0 && m.wp < WEAPONS.length) p.wp = m.wp | 0;
    }
  });
  ws.on('close', () => { delete players[id]; });
});

function addFeed(s) { feed.push({ s, t: Date.now() }); if (feed.length > 20) feed.shift(); }

function tick() {
  const dt = 1 / TICK, now = Date.now();
  const zt = (now - zoneStart) / 1000;
  if (zt > 200) zoneStart = now;
  const zr = 1700 - (1700 - 260) * Math.min(zt / 150, 1);

  for (const p of Object.values(players)) {
    if (!p.alive) { if (now > p.respawnAt) spawn(p); continue; }
    let dx = (p.k.d ? 1 : 0) - (p.k.a ? 1 : 0), dy = (p.k.s ? 1 : 0) - (p.k.w ? 1 : 0);
    const len = Math.hypot(dx, dy) || 1, sp = 260 * (p.k.shift ? 1.3 : 1);
    const nx = p.x + dx / len * sp * dt, ny = p.y + dy / len * sp * dt;
    if (!hitWall(nx, p.y, 20) && nx > 20 && nx < W - 20) p.x = nx;
    if (!hitWall(p.x, ny, 20) && ny > 20 && ny < H - 20) p.y = ny;
    if (Math.hypot(p.x - W / 2, p.y - H / 2) > zr) { p.hp -= 6 * dt; if (p.hp <= 0) die(p, null); }
    const wpn = WEAPONS[p.wp];
    if (p.shoot && now - p.last > wpn.delay) {
      p.last = now;
      for (let i = 0; i < wpn.pellets; i++) {
        const a = p.a + (Math.random() - 0.5) * wpn.spread;
        bullets.push({ x: p.x + Math.cos(p.a) * 30, y: p.y + Math.sin(p.a) * 30, vx: Math.cos(a) * wpn.speed, vy: Math.sin(a) * wpn.speed, o: p.id, d: wpn.dmg, life: 0.8 });
      }
    }
  }
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i]; b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
    let dead = b.life <= 0 || b.x < 0 || b.y < 0 || b.x > W || b.y > H || hitWall(b.x, b.y, 1);
    if (!dead) for (const p of Object.values(players)) {
      if (p.alive && p.id !== b.o && now > p.inv && Math.hypot(p.x - b.x, p.y - b.y) < 22) {
        p.hp -= b.d; dead = true; if (p.hp <= 0) die(p, players[b.o]); break;
      }
    }
    if (dead) bullets.splice(i, 1);
  }
  const state = JSON.stringify({ t: 's', z: zr,
    p: Object.values(players).map(p => [p.id, p.name, Math.round(p.x), Math.round(p.y), +p.a.toFixed(2), Math.max(0, Math.round(p.hp)), p.kills, p.deaths, p.color, p.wp, p.alive ? 1 : 0]),
    b: bullets.map(b => [Math.round(b.x), Math.round(b.y)]),
    f: feed.filter(f => now - f.t < 6000).map(f => f.s) });
  wss.clients.forEach(c => { if (c.readyState === 1) c.send(state); });
}

function die(p, killer) {
  p.alive = false; p.deaths++; p.respawnAt = Date.now() + 3000;
  if (killer && killer !== p) { killer.kills++; addFeed(killer.name + ' eliminated ' + p.name); }
  else addFeed(p.name + ' was caught by the zone');
}
setInterval(tick, 1000 / TICK);
server.listen(process.env.PORT || 3000, () => console.log('Game running on port', process.env.PORT || 3000));
