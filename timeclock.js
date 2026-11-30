// Ponchador: entrada y salida de turno de cada empleado.
const users = require('./users');
let st;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=disable|localhost/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
  const q = (s, a) => pool.query(s, a).then(r => r.rows);
  st = {
    async init() { await q(`create table if not exists shifts(id serial primary key, user_id int not null, name text not null, role text, clock_in timestamptz not null default now(), clock_out timestamptz, note text)`); await q(`create index if not exists shifts_in on shifts(clock_in desc)`); },
    open: uid => q(`select * from shifts where user_id=$1 and clock_out is null order by clock_in desc limit 1`, [uid]).then(r => r[0] || null),
    start: u => q(`insert into shifts(user_id,name,role) values($1,$2,$3) returning *`, [u.id, u.name, u.role]).then(r => r[0]),
    stop: (id, note) => q(`update shifts set clock_out=now(), note=coalesce($2,note) where id=$1 returning *`, [id, note || null]).then(r => r[0]),
    list: days => q(`select * from shifts where clock_in > now() - ($1 || ' days')::interval or clock_out is null order by clock_in desc limit 2000`, [String(days)])
  };
} else {
  const m = { s: [], i: 0 };
  st = {
    async init() {},
    async open(uid) { return m.s.find(x => x.user_id === uid && !x.clock_out) || null; },
    async start(u) { const r = { id: ++m.i, user_id: u.id, name: u.name, role: u.role, clock_in: new Date().toISOString(), clock_out: null, note: null }; m.s.unshift(r); return r; },
    async stop(id, note) { const r = m.s.find(x => x.id === id); r.clock_out = new Date().toISOString(); if (note) r.note = note; return r; },
    async list(days) { const t = Date.now() - days * 864e5; return m.s.filter(x => !x.clock_out || new Date(x.clock_in).getTime() > t); }
  };
}
const hrs = s => ((s.clock_out ? new Date(s.clock_out) : new Date()) - new Date(s.clock_in)) / 3600e3;
const pub = s => Object.assign({}, s, { hours: Math.round(hrs(s) * 100) / 100 });

async function punch(u, want) {
  const o = await st.open(u.id);
  if (o && want !== 'in') return { action: 'out', shift: pub(await st.stop(o.id)) };
  if (!o && want !== 'out') return { action: 'in', shift: pub(await st.start(u)) };
  return { action: 'none', shift: o ? pub(o) : null };
}

module.exports = {
  init: () => st.init(),
  async handle(req, res, { p, kind, uid, role, send, body, limited, ip }) {
    if (!p.startsWith('/api/clock')) return false;
    // ponchar con PIN desde el panel del equipo, sin iniciar sesión
    if (p === '/api/clock/punch' && req.method === 'POST') {
      if (limited('clock:' + ip)) { send(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' }); return true; }
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Datos inválidos.' }); return true; }
      const u = b.pin ? await users.login({ pin: String(b.pin) }) : null;
      if (!u) { send(res, 401, { error: 'PIN incorrecto. Usa tu PIN personal.' }); return true; }
      const r = await punch(u, b.want); send(res, 200, Object.assign(r, { name: u.name })); return true;
    }
    if (!role) { send(res, 401, { error: 'Inicia sesión.' }); return true; }
    if (p === '/api/clock/me') {
      if (!uid) { send(res, 200, { personal: false }); return true; }
      const u = users.byId(uid);
      if (req.method === 'POST') { let b = {}; try { b = await body(req); } catch {} const r = await punch(u, b.want); send(res, 200, Object.assign(r, { personal: true })); return true; }
      const o = await st.open(uid); send(res, 200, { personal: true, shift: o ? pub(o) : null, now: new Date().toISOString() }); return true;
    }
    if (role !== 'admin') { send(res, 403, { error: 'Solo administración.' }); return true; }
    if (p === '/api/clock' && req.method === 'GET') {
      const days = Math.max(1, Math.min(62, parseInt(new URL(req.url, 'http://x').searchParams.get('days'), 10) || 14));
      send(res, 200, { shifts: (await st.list(days)).map(pub), now: new Date().toISOString() }); return true;
    }
    let m;
    if ((m = p.match(/^\/api\/clock\/(\d+)\/out$/)) && req.method === 'POST') {
      const all = await st.list(62), s = all.find(x => x.id === +m[1]);
      if (!s || s.clock_out) { send(res, 404, { error: 'Ese turno ya está cerrado.' }); return true; }
      const by = users.byId(uid); send(res, 200, { shift: pub(await st.stop(s.id, 'Cerrado por ' + (by ? by.name : 'administración'))) }); return true;
    }
    send(res, 404, { error: 'No existe.' }); return true;
  }
};
