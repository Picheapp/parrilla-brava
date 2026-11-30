// Usuarios del equipo: tipos, contraseñas y PIN personales.
const crypto = require('crypto');
const ROLES = ['admin', 'gerente', 'cocina', 'barra', 'host', 'mesero', 'delivery'];
const ADMINISH = ['admin', 'gerente'];
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n || 80);
function hash(v, salt) { salt = salt || crypto.randomBytes(12).toString('hex'); return salt + ':' + crypto.scryptSync(String(v), salt, 32).toString('hex'); }
function check(v, h) { if (!h) return false; const [salt, hex] = String(h).split(':'); const a = Buffer.from(hex, 'hex'), b = crypto.scryptSync(String(v), salt, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const pub = u => ({ id: u.id, name: u.name, username: u.username || '', role: u.role, active: !!u.active, hasPassword: !!u.pass_hash, hasPin: !!u.pin_hash, created_at: u.created_at, last_login: u.last_login || null });

let st;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=disable|localhost/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
  const q = (s, a) => pool.query(s, a).then(r => r.rows);
  st = {
    async init() { await q(`create table if not exists staff_users(id serial primary key, name text not null, username text unique, role text not null, pass_hash text, pin_hash text, active boolean not null default true, created_at timestamptz default now(), last_login timestamptz)`); },
    all: () => q(`select * from staff_users order by active desc, (role='admin') desc, role, name`),
    add: u => q(`insert into staff_users(name,username,role,pass_hash,pin_hash,active) values($1,$2,$3,$4,$5,true) returning *`, [u.name, u.username, u.role, u.pass_hash, u.pin_hash]).then(r => r[0]),
    set: (id, u) => q(`update staff_users set name=$2,username=$3,role=$4,pass_hash=$5,pin_hash=$6,active=$7 where id=$1 returning *`, [id, u.name, u.username, u.role, u.pass_hash, u.pin_hash, u.active]).then(r => r[0]),
    seen: id => q(`update staff_users set last_login=now() where id=$1`, [id])
  };
} else {
  const m = { u: [], i: 0 };
  st = {
    async init() {},
    async all() { return m.u.slice(); },
    async add(u) { if (u.username && m.u.some(x => x.username === u.username)) throw new Error('unique'); const r = Object.assign({ id: ++m.i, active: true, created_at: new Date().toISOString() }, u); m.u.push(r); return r; },
    async set(id, u) { const r = m.u.find(x => x.id === +id); Object.assign(r, u); return r; },
    async seen(id) { const r = m.u.find(x => x.id === +id); if (r) r.last_login = new Date().toISOString(); }
  };
}

let cache = [];
const reload = async () => { cache = await st.all(); return cache; };

async function validate(b, cur, others) {
  const u = Object.assign({}, cur);
  if (b.name !== undefined) u.name = clean(b.name, 60);
  if (b.role !== undefined) { if (!ROLES.includes(b.role)) return { error: 'Escoge un tipo de usuario válido.' }; u.role = b.role; }
  if (b.username !== undefined) { const un = clean(b.username, 40).toLowerCase(); if (un && !/^[a-z0-9._-]{3,40}$/.test(un)) return { error: 'El usuario usa de 3 a 40 letras, números, punto, guion o guion bajo, sin espacios.' }; u.username = un || null; }
  if (b.password) { if (String(b.password).length < 8) return { error: 'La contraseña necesita por lo menos 8 caracteres.' }; u.pass_hash = hash(b.password); }
  if (b.pin) {
    const pin = String(b.pin); if (!/^\d{4,8}$/.test(pin)) return { error: 'El PIN usa de 4 a 8 números.' };
    if ([process.env.ADMIN_PIN, process.env.STAFF_PIN].includes(pin) || others.some(o => o.active && check(pin, o.pin_hash))) return { error: 'Ese PIN ya lo usa otra persona. Escoge otro.' };
    u.pin_hash = hash(pin);
  }
  if (b.active !== undefined) u.active = !!b.active;
  if (!u.name) return { error: 'Escribe el nombre.' };
  if (!u.role) return { error: 'Escoge el tipo de usuario.' };
  if (!u.pin_hash && !u.pass_hash) return { error: 'Ponle un PIN o una contraseña.' };
  if (u.pass_hash && !u.username) return { error: 'Para entrar con contraseña, ponle un usuario.' };
  return { user: u };
}

module.exports = {
  ROLES, ADMINISH, pub,
  async init() {
    await st.init(); await reload();
    if (process.env.SEED_USERS) {
      let seed = []; try { seed = JSON.parse(process.env.SEED_USERS); } catch (e) { console.error('SEED_USERS no es JSON válido'); }
      let added = 0;
      for (const s of seed) {
        if (cache.some(u => u.role === s.role && u.name === s.name)) continue; // ya existe (activo o no): no se vuelve a crear
        const v = await validate(s, {}, cache); if (v.user) { await st.add(v.user); await reload(); added++; } else console.error('Usuario inicial no creado:', s.name, v.error);
      }
      if (added) console.log('Usuarios iniciales añadidos: ' + added);
    }
  },
  byId: id => cache.find(u => u.id === +id),
  // devuelve el usuario si el PIN o usuario+contraseña coinciden
  async login({ pin, username, password }) {
    let u = null;
    if (username) { const un = String(username).trim().toLowerCase(); u = cache.find(x => x.active && x.username === un && check(password || '', x.pass_hash)); }
    else if (pin) u = cache.find(x => x.active && check(pin, x.pin_hash));
    if (u) st.seen(u.id).catch(() => {});
    return u;
  },
  async handle(req, res, { p, kind, uid, send, body }) {
    let m;
    if (p === '/api/me/password' && req.method === 'POST') {
      const u = uid && cache.find(x => x.id === uid); if (!u) { send(res, 401, { error: 'Inicia sesión con tu usuario.' }); return true; }
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Datos inválidos.' }); return true; }
      if (u.pass_hash && !check(b.current || '', u.pass_hash)) { send(res, 403, { error: 'La contraseña actual no es correcta.' }); return true; }
      const v = await validate({ password: b.password, pin: b.pin }, u, cache.filter(x => x.id !== u.id)); if (v.error) { send(res, 400, v); return true; }
      await st.set(u.id, v.user); await reload(); send(res, 200, { ok: true }); return true;
    }
    if (!p.startsWith('/api/users')) return false;
    if (kind !== 'admin') { send(res, 403, { error: 'Solo el administrador maneja los usuarios.' }); return true; }
    if (p === '/api/users' && req.method === 'GET') { send(res, 200, { users: (await reload()).map(pub), roles: ROLES }); return true; }
    if (p === '/api/users' && req.method === 'POST') {
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Datos inválidos.' }); return true; }
      const v = await validate(b, { active: true }, cache); if (v.error) { send(res, 400, v); return true; }
      try { const u = await st.add(v.user); await reload(); send(res, 201, { user: pub(u) }); } catch (e) { send(res, 409, { error: /unique/i.test(e.message) ? 'Ese usuario ya existe. Escoge otro.' : 'No se pudo crear.' }); }
      return true;
    }
    if ((m = p.match(/^\/api\/users\/(\d+)$/)) && req.method === 'PATCH') {
      const cur = cache.find(x => x.id === +m[1]); if (!cur) { send(res, 404, { error: 'No existe.' }); return true; }
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Datos inválidos.' }); return true; }
      if (cur.id === uid && (b.active === false || (b.role && b.role !== 'admin'))) { send(res, 400, { error: 'No puedes desactivarte ni quitarte el administrador a ti mismo.' }); return true; }
      const v = await validate(b, cur, cache.filter(x => x.id !== cur.id)); if (v.error) { send(res, 400, v); return true; }
      try { const u = await st.set(cur.id, v.user); await reload(); send(res, 200, { user: pub(u) }); } catch (e) { send(res, 409, { error: /unique/i.test(e.message) ? 'Ese usuario ya existe. Escoge otro.' : 'No se pudo guardar.' }); }
      return true;
    }
    send(res, 404, { error: 'No existe.' }); return true;
  }
};
