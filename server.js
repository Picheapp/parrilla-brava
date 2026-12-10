// Brava Órdenes: API + pantallas de cocina, barra, admin y seguimiento.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const floor = require('./floor');
const catering = require('./catering');
const users = require('./users');
const timeclock = require('./timeclock');
const analytics = require('./analytics');
const shop = require('./shop');
const makeExtra = require('./extra');
let extra;

const PORT = process.env.PORT || 3000;
const SECRET = process.env.APP_SECRET || crypto.randomBytes(16).toString('hex');
const PINS = { admin: process.env.ADMIN_PIN || '9999', staff: process.env.STAFF_PIN || '1234' };
const ORIGINS = (process.env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());
const BAR_WORDS = ['piña colada', 'frappé', 'frappe', 'cerveza', 'refresco', 'agua', 'trago', 'cocktail', 'mojito', 'sangría', 'sangria'];
const MODULES = { cocina: true, barra: true, host: true, mesero: true, delivery: true, reservas: true };
const DEFAULT_SETTINGS = { open: true, pointsPerDollar: 10, redeemPoints: 500, redeemValue: 5, prepMinutes: 20, modules: MODULES };
const mods = s => Object.assign({}, MODULES, s.modules || {});
const TZ = 'America/Puerto_Rico';
const dayKey = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const hourOf = d => Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(d)));
const STATUSES = ['nuevo', 'preparando', 'listo', 'completado', 'cancelado'];

/* ---------------- storage ---------------- */
let db;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=disable|localhost/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
  db = {
    async init() {
      await pool.query(`create table if not exists orders(
        id serial primary key, code text unique not null, created_at timestamptz default now(), updated_at timestamptz default now(),
        status text not null default 'nuevo', type text not null, name text, phone text, address text, note text, pickup text,
        subtotal numeric(10,2) not null default 0, points int not null default 0, items jsonb not null, ready_at timestamptz)`);
      await pool.query(`create index if not exists orders_created on orders(created_at desc)`);
      await pool.query(`create index if not exists orders_phone on orders(phone)`);
      await pool.query(`create table if not exists settings(key text primary key, value jsonb not null)`);
      await pool.query(`alter table orders add column if not exists discount numeric(10,2) not null default 0`);
      await pool.query(`alter table orders add column if not exists redeemed int not null default 0`);
      for (const c of ['driver text', 'driver_id int', 'out_at timestamptz', 'delivered_at timestamptz']) await pool.query(`alter table orders add column if not exists ${c}`);
      await pool.query(`create table if not exists customers(phone text primary key, name text, pin_hash text not null, created_at timestamptz default now())`);
    },
    async insert(o) {
      const r = await pool.query(`insert into orders(code,status,type,name,phone,address,note,pickup,subtotal,points,items,discount,redeemed,delivery_fee,coupon,coupon_off,sched_date,zone) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning *`,
        [o.code, o.status, o.type, o.name, o.phone, o.address, o.note, o.pickup, o.subtotal, o.points, JSON.stringify(o.items), o.discount || 0, o.redeemed || 0, o.delivery_fee || 0, o.coupon || null, o.coupon_off || 0, o.sched_date || null, o.zone || null]);
      return row(r.rows[0]);
    },
    async byCode(code) { const r = await pool.query(`select * from orders where code=$1`, [code]); return r.rows[0] ? row(r.rows[0]) : null; },
    async byId(id) { const r = await pool.query(`select * from orders where id=$1`, [id]); return r.rows[0] ? row(r.rows[0]) : null; },
    async update(id, f) {
      const r = await pool.query(`update orders set status=$2, items=$3, updated_at=now(), ready_at=case when $2='listo' and ready_at is null then now() else ready_at end where id=$1 returning *`,
        [id, f.status, JSON.stringify(f.items)]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async assign(id, f) {
      const r = await pool.query(`update orders set driver=$2, driver_id=$3, out_at=$4, delivered_at=$5, status=$6, updated_at=now() where id=$1 returning *`, [id, f.driver, f.driver_id, f.out_at, f.delivered_at, f.status]);
      return r.rows[0] ? row(r.rows[0]) : null;
    },
    async list(sinceHours, lim) { const r = await pool.query(`select * from orders where created_at > now() - ($1 || ' hours')::interval order by created_at desc limit $2`, [String(sinceHours), lim || 500]); return r.rows.map(row); },
    async customers() {
      const r = await pool.query(`select phone, max(name) as name, count(*)::int as orders, coalesce(sum(subtotal),0)::float as spent, (coalesce(sum(points),0)-coalesce(sum(redeemed),0))::int as points, max(created_at) as last
        from orders where phone is not null and phone<>'' and status<>'cancelado' group by phone order by last desc limit 500`);
      return r.rows;
    },
    async ordersByPhone(phone) { const r = await pool.query(`select * from orders where phone=$1 order by created_at desc limit 100`, [phone]); return r.rows.map(row); },
    async balance(phone) { const r = await pool.query(`select coalesce(sum(case when status<>'cancelado' then points else 0 end),0)::int as earned, coalesce(sum(case when status<>'cancelado' then redeemed else 0 end),0)::int as redeemed from orders where phone=$1`, [phone]); return r.rows[0]; },
    async getCustomer(phone) { const r = await pool.query(`select * from customers where phone=$1`, [phone]); return r.rows[0] || null; },
    async addCustomer(c) { await pool.query(`insert into customers(phone,name,pin_hash) values($1,$2,$3)`, [c.phone, c.name, c.pin_hash]); return c; },
    async getSettings() { const r = await pool.query(`select value from settings where key='app'`); return Object.assign({}, DEFAULT_SETTINGS, r.rows[0] ? r.rows[0].value : {}); },
    async setSettings(v) { await pool.query(`insert into settings(key,value) values('app',$1) on conflict(key) do update set value=$1`, [JSON.stringify(v)]); return v; }
  };
  function row(r) { return Object.assign({}, r, { subtotal: Number(r.subtotal), discount: Number(r.discount || 0), delivery_fee: Number(r.delivery_fee || 0), coupon_off: Number(r.coupon_off || 0) }); }
} else {
  console.warn('DATABASE_URL no está definido: usando memoria (solo para pruebas).');
  const mem = { orders: [], settings: Object.assign({}, DEFAULT_SETTINGS), seq: 0, customers: {} };
  db = {
    async init() {},
    async insert(o) { const r = Object.assign({ id: ++mem.seq, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ready_at: null }, o); mem.orders.unshift(r); return r; },
    async byCode(c) { return mem.orders.find(o => o.code === c) || null; },
    async byId(id) { return mem.orders.find(o => o.id === Number(id)) || null; },
    async update(id, f) { const o = mem.orders.find(o => o.id === Number(id)); if (!o) return null; o.status = f.status; o.items = f.items; o.updated_at = new Date().toISOString(); if (f.status === 'listo' && !o.ready_at) o.ready_at = o.updated_at; return o; },
    async assign(id, f) { const o = mem.orders.find(o => o.id === Number(id)); if (!o) return null; Object.assign(o, f, { updated_at: new Date().toISOString() }); return o; },
    async list(h) { const t = Date.now() - h * 3600e3; return mem.orders.filter(o => new Date(o.created_at).getTime() > t); },
    async customers() {
      const m = {}; mem.orders.filter(o => o.phone && o.status !== 'cancelado').forEach(o => { const c = m[o.phone] || (m[o.phone] = { phone: o.phone, name: o.name, orders: 0, spent: 0, points: 0, last: o.created_at }); c.orders++; c.spent += o.subtotal; c.points += o.points - (o.redeemed || 0); });
      return Object.values(m);
    },
    async ordersByPhone(ph) { return mem.orders.filter(o => o.phone === ph); },
    async balance(ph) { const l = mem.orders.filter(o => o.phone === ph && o.status !== 'cancelado'); return { earned: l.reduce((a, o) => a + o.points, 0), redeemed: l.reduce((a, o) => a + (o.redeemed || 0), 0) }; },
    async getCustomer(ph) { return mem.customers[ph] || null; },
    async addCustomer(c) { mem.customers[c.phone] = c; return c; },
    async getSettings() { return Object.assign({}, mem.settings); },
    async setSettings(v) { mem.settings = v; return v; }
  };
}

/* ---------------- helpers ---------------- */
const money = n => Math.round(Number(n) * 100) / 100;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n || 200);
const station = name => BAR_WORDS.some(w => name.toLowerCase().includes(w)) ? 'barra' : 'cocina';
function newCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 4; i++) s += a[crypto.randomInt(a.length)]; return s; }
function sign(role) { const exp = Date.now() + 1000 * 60 * 60 * 16; const p = role + '.' + exp; return p + '.' + crypto.createHmac('sha256', SECRET).update(p).digest('hex').slice(0, 32); }
function verify(tok) {
  if (!tok) return null; const [role, exp, sig] = String(tok).split('.');
  if (!role || !exp || !sig || Number(exp) < Date.now()) return null;
  const good = crypto.createHmac('sha256', SECRET).update(role + '.' + exp).digest('hex').slice(0, 32);
  return (sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) ? role : null;
}
function cors(req, res) {
  const o = req.headers.origin;
  if (o && (ORIGINS.includes('*') || ORIGINS.includes(o))) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
}
function send(res, code, data) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
function body(req) {
  return new Promise((ok, bad) => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e5) { bad(new Error('too big')); req.destroy(); } }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } }); });
}
function normPhone(p) { let d = String(p || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d; }
function hashPin(pin, salt) { salt = salt || crypto.randomBytes(12).toString('hex'); return salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex'); }
function checkPin(pin, h) { const [salt, hex] = String(h).split(':'); const a = Buffer.from(hex, 'hex'), b = crypto.scryptSync(String(pin), salt, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const hits = new Map();
function limited(ip) { const now = Date.now(), w = hits.get(ip) || []; const r = w.filter(t => now - t < 600e3); r.push(now); hits.set(ip, r); return r.length > 12; }
function publicOrder(o) {
  return { driver: o.driver ? String(o.driver).split(' ')[0] : null, out_at: o.out_at || null, code: o.code, status: o.status, type: o.type, name: (o.name || '').split(' ')[0], created_at: o.created_at, ready_at: o.ready_at, subtotal: o.subtotal, discount: o.discount || 0, redeemed: o.redeemed || 0, delivery_fee: o.delivery_fee || 0, coupon: o.coupon || null, coupon_off: o.coupon_off || 0, sched_date: o.sched_date || null, zone: o.zone || null, total: money(o.subtotal - (o.discount || 0) + (o.delivery_fee || 0)), points: o.points, pickup: o.pickup, items: o.items.map(i => ({ n: i.n, q: i.q, p: i.p })) };
}

/* ---------------- routes ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg' };
const PAGES = { '/': 'index.html', '/cocina': 'station.html', '/barra': 'station.html', '/admin': 'admin.html', '/host': 'host.html', '/mesero': 'mesero.html', '/delivery': 'delivery.html' };

async function handle(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x'); const p = url.pathname.replace(/\/+$/, '') || '/';
  const tokRole = verify((req.headers.authorization || '').replace(/^Bearer /, ''));
  const [tk, tuid] = String(tokRole || '').split('~');
  let kind = tk || null, uid = tuid ? Number(tuid) : null;
  if (uid) { const u = users.byId(uid); if (!u || !u.active || u.role !== kind) { kind = null; uid = null; } }
  const role = ['admin', 'gerente'].includes(kind) ? 'admin' : ['staff', 'cocina', 'barra', 'host', 'mesero', 'delivery'].includes(kind) ? 'staff' : null;
  const custPhone = tokRole && /^c\d{10}$/.test(tokRole) ? tokRole.slice(1) : null;
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

  if (p === '/api/health') return send(res, 200, { ok: true });
  if (p === '/api/reservations' && req.method === 'POST' && !role) {
    const s0 = await db.getSettings();
    if (!mods(s0).reservas) return send(res, 409, { error: 'Las reservaciones en línea están en pausa. Llama al 787-690-3922 para reservar.' });
  }
  if (await floor.handle(req, res, { p, url, role, ip, send, body, limited })) return;
  if (await catering.handle(req, res, { p, role, ip, send, body, limited })) return;
  if (await users.handle(req, res, { p, kind: role ? kind : null, uid, send, body })) return;
  if (await analytics.handle(req, res, { p, role, ip, send, body, limited: k => { const now = Date.now(), w = (hits.get(k) || []).filter(t => now - t < 60e3); w.push(now); hits.set(k, w); return w.length > 60; } })) return;
  if (await shop.handle(req, res, { p, kind, role, send, body })) return;
  if (await timeclock.handle(req, res, { p, kind, uid, role, send, body, limited, ip })) return;
  if (await extra(req, res, { p, role, custPhone })) return;

  if (p === '/api/config' && req.method === 'GET') { const s = await db.getSettings(); const sh = shop.publicConfig(); return send(res, 200, Object.assign({ open: s.open, prepMinutes: s.prepMinutes, pointsPerDollar: s.pointsPerDollar, redeemPoints: s.redeemPoints, redeemValue: s.redeemValue, modules: mods(s) }, sh)); }

  if (p === '/api/orders' && req.method === 'POST') {
    if (limited(ip)) return send(res, 429, { error: 'Demasiadas órdenes seguidas. Llama al 787-690-3922.' });
    let b; try { b = await body(req); } catch { return send(res, 400, { error: 'Orden inválida.' }); }
    const s = await db.getSettings();
    if (!s.open) return send(res, 409, { error: 'Ahora mismo no estamos recibiendo órdenes en línea. Llama al 787-690-3922.' });
    // ¿para cuándo?
    let when = null;
    if (b.when && b.when.date) {
      const day = shop.slots().find(d => d.date === b.when.date);
      if (!day || !day.times.includes(b.when.time)) return send(res, 400, { error: 'Esa hora ya no está disponible. Escoge otra.' });
      when = { date: day.date, time: b.when.time, label: day.label };
    } else if (!shop.status().openNow) return send(res, 409, { error: shop.status().msg + ' Puedes programar tu orden para cuando abramos.', closed: true });
    let items = (Array.isArray(b.items) ? b.items : []).slice(0, 60).map(i => {
      const n = clean(i.n, 120), q = Math.max(1, Math.min(50, parseInt(i.q, 10) || 1)), pr = money(Math.max(0, Math.min(1000, Number(i.p) || 0)));
      return { n, q, p: pr, station: station(n), done: false };
    }).filter(i => i.n);
    const name = clean(b.name, 80), phone = custPhone || normPhone(b.phone);
    const type = b.type === 'delivery' ? 'delivery' : 'pickup';
    if (!items.length) return send(res, 400, { error: 'Tu orden está vacía.' });
    if (!name) return send(res, 400, { error: 'Escribe tu nombre.' });
    if (phone.length !== 10) return send(res, 400, { error: 'Escribe un teléfono de 10 dígitos.' });
    if (type === 'delivery' && !clean(b.address)) return send(res, 400, { error: 'Escribe la dirección para el delivery.' });
    const ck = shop.checkItems(items); if (ck.error) return send(res, 409, { error: ck.error, soldOut: true }); items = ck.items;
    const schedDate = when ? when.date : new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
    const cap = await shop.checkCaps(items, schedDate, process.env.DATABASE_URL ? null : await db.list(24 * 40, 20000)); if (cap.error) return send(res, 409, { error: cap.error });
    const subtotal = money(items.reduce((a, i) => a + i.p * i.q, 0));
    let fee = 0, zone = null;
    if (type === 'delivery' && shop.S.delivery.enabled) {
      const z = shop.zoneFor(clean(b.zone, 40)); if (!z) return send(res, 400, { error: 'Escoge tu barrio para el delivery.' });
      zone = z.name; fee = money(z.fee);
      if (shop.S.delivery.minOrder && subtotal < shop.S.delivery.minOrder) return send(res, 400, { error: 'El delivery es para órdenes de $' + shop.S.delivery.minOrder + ' o más.' });
    }
    let discount = 0, redeemed = 0, couponCode = null, couponOff = 0;
    if (b.redeem) {
      if (!custPhone) return send(res, 401, { error: 'Entra a tu cuenta para usar tus puntos.' });
      const bal = await db.balance(custPhone), avail = bal.earned - bal.redeemed + await shop.bonusTotal(custPhone);
      if (avail < s.redeemPoints) return send(res, 400, { error: 'No tienes puntos suficientes para canjear.' });
      redeemed = Number(s.redeemPoints); discount = money(Math.min(Number(s.redeemValue), subtotal));
    }
    if (b.coupon) { const c = shop.couponFor(b.coupon, subtotal - discount); if (c.error) return send(res, 400, { error: c.error }); couponCode = c.coupon.code; couponOff = c.off; discount = money(discount + c.off); }
    const mult = await shop.pointsMult(phone);
    const prevCount = process.env.DATABASE_URL ? await shop.orderCount(phone) : (await db.ordersByPhone(phone)).filter(o => o.status !== 'cancelado').length;
    const pickup = when ? 'Programada: ' + when.label + ', ' + new Date('2000-01-01T' + when.time).toLocaleTimeString('es-PR', { hour: 'numeric', minute: '2-digit' }) : 'Lo antes posible';
    const o = { status: 'nuevo', type, name, phone, address: type === 'delivery' ? clean(b.address, 200) : '', note: clean(b.note, 300), pickup, subtotal, discount, redeemed, points: Math.floor((subtotal - discount) * (Number(s.pointsPerDollar) || 0) * mult), items, delivery_fee: fee, coupon: couponCode, coupon_off: couponOff, sched_date: schedDate, zone };
    let saved, tries = 0;
    while (!saved && tries++ < 5) { o.code = newCode(); try { saved = await db.insert(o); } catch (e) { if (!/unique/i.test(e.message)) throw e; } }
    if (couponCode) shop.useCoupon(couponCode).catch(() => {});
    shop.afterOrder(phone, prevCount).catch(e => console.error('referido', e.message));
    return send(res, 201, { order: publicOrder(saved), prepMinutes: s.prepMinutes, scheduled: !!when, birthday: mult > 1 });
  }

  let m;
  if ((m = p.match(/^\/api\/track\/([A-Z0-9]{4})$/i)) && req.method === 'GET') {
    const o = await db.byCode(m[1].toUpperCase()); if (!o) return send(res, 404, { error: 'No encontramos esa orden.' });
    const s = await db.getSettings(); return send(res, 200, { order: publicOrder(o), prepMinutes: s.prepMinutes });
  }

  if (p === '/api/account/register' && req.method === 'POST') {
    if (limited('acct:' + ip)) return send(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
    let b; try { b = await body(req); } catch { return send(res, 400, { error: 'Datos inválidos.' }); }
    const phone = normPhone(b.phone), name = clean(b.name, 80), pin = String(b.pin || '');
    if (phone.length !== 10) return send(res, 400, { error: 'Escribe un teléfono de 10 dígitos.' });
    if (!name) return send(res, 400, { error: 'Escribe tu nombre.' });
    if (!/^\d{4}$/.test(pin)) return send(res, 400, { error: 'El PIN debe tener 4 números.' });
    if (await db.getCustomer(phone)) return send(res, 409, { error: 'Ese teléfono ya tiene cuenta. Entra con tu PIN.' });
    const past = await db.ordersByPhone(phone);
    if (past.length) {
      const code = clean(b.code, 8).toUpperCase().replace('#', '');
      if (!code) return send(res, 428, { error: 'Ese teléfono ya tiene órdenes. Para proteger tus puntos, escribe el número de una de tus órdenes (ej. W3MT).', needCode: true });
      if (!past.some(o => o.code === code)) return send(res, 403, { error: 'Ese número de orden no es de este teléfono.', needCode: true });
    }
    await db.addCustomer({ phone, name, pin_hash: hashPin(pin) });
    await shop.onRegister(phone, b).catch(e => console.error('registro', e.message));
    return send(res, 201, { token: sign('c' + phone), name });
  }
  if (p === '/api/account/login' && req.method === 'POST') {
    if (limited('acct:' + ip)) return send(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
    let b; try { b = await body(req); } catch { return send(res, 400, { error: 'Datos inválidos.' }); }
    const phone = normPhone(b.phone), c = await db.getCustomer(phone);
    if (!c) return send(res, 404, { error: 'No hay cuenta con ese teléfono. Crea una.', noAccount: true });
    if (!checkPin(String(b.pin || ''), c.pin_hash)) return send(res, 401, { error: 'PIN incorrecto.' });
    return send(res, 200, { token: sign('c' + phone), name: c.name });
  }
  if (p === '/api/account/me' && req.method === 'GET') {
    if (!custPhone) return send(res, 401, { error: 'Entra a tu cuenta.' });
    const c = await db.getCustomer(custPhone); if (!c) return send(res, 401, { error: 'Entra a tu cuenta.' });
    const [bal, list, s, bonus, bonuses, x, ref] = await Promise.all([db.balance(custPhone), db.ordersByPhone(custPhone), db.getSettings(), shop.bonusTotal(custPhone), shop.bonuses(custPhone), shop.custExtra(custPhone), shop.ensureRef(custPhone)]);
    return send(res, 200, { name: c.name, phone: custPhone, since: c.created_at, points: bal.earned - bal.redeemed + bonus, earned: bal.earned + bonus, redeemedTotal: bal.redeemed, bonuses, birthday: x.birthday || '', refCode: ref, referralPoints: shop.S.rewards.referralPoints, birthdayMult: shop.S.rewards.birthdayMult,
      rules: { pointsPerDollar: s.pointsPerDollar, redeemPoints: s.redeemPoints, redeemValue: s.redeemValue }, orders: list.map(o => Object.assign(publicOrder(o), { id: undefined })) });
  }

  if (p === '/api/account/me' && req.method === 'PATCH') {
    if (!custPhone) return send(res, 401, { error: 'Entra a tu cuenta.' });
    let b; try { b = await body(req); } catch { return send(res, 400, { error: 'Datos inválidos.' }); }
    if (b.birthday !== undefined && !(await shop.setBirthday(custPhone, b.birthday))) return send(res, 400, { error: 'Escoge el mes y el día de tu cumpleaños.' });
    return send(res, 200, { ok: true });
  }
  if (p === '/api/login' && req.method === 'POST') {
    if (limited('login:' + ip)) return send(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
    let b; try { b = await body(req); } catch { return send(res, 400, { error: 'PIN inválido.' }); }
    const pin = String(b.pin || '');
    let k = null, u = null;
    if (b.username) { u = await users.login({ username: b.username, password: b.password }); if (!u) return send(res, 401, { error: 'Usuario o contraseña incorrectos.' }); }
    else if (pin && pin === PINS.admin) k = 'admin';
    else if (pin && pin === PINS.staff) k = 'staff';
    else if (pin) u = await users.login({ pin });
    if (u) k = u.role;
    if (!k) return send(res, 401, { error: 'PIN incorrecto.' });
    const r = ['admin', 'gerente'].includes(k) ? 'admin' : 'staff';
    return send(res, 200, { token: sign(k + (u ? '~' + u.id : '')), role: r, kind: k, name: u ? u.name : (k === 'admin' ? 'Administración' : 'Equipo') });
  }

  if (p.startsWith('/api/')) {
    if (!role) return send(res, 401, { error: 'Inicia sesión.' });
    if (p === '/api/me' && req.method === 'GET') { const u = uid && users.byId(uid); return send(res, 200, { kind, role, name: u ? u.name : (kind === 'admin' ? 'Administración' : kind === 'staff' ? 'Equipo' : kind), user: u ? users.pub(u) : null }); }
    if (p === '/api/orders' && req.method === 'GET') { const h = Math.min(24 * 31, Number(url.searchParams.get('hours')) || 24); return send(res, 200, { orders: await db.list(h), now: new Date().toISOString() }); }
    if ((m = p.match(/^\/api\/orders\/(\d+)$/)) && req.method === 'PATCH') {
      const o = await db.byId(m[1]); if (!o) return send(res, 404, { error: 'No existe.' });
      let b; try { b = await body(req); } catch { return send(res, 400, { error: 'Inválido.' }); }
      let items = o.items, status = o.status;
      if (Number.isInteger(b.item) && items[b.item]) { items[b.item].done = !!b.done; }
      if (b.station) items.forEach(i => { if (i.station === b.station) i.done = true; });
      if (Array.isArray(b.stations)) items.forEach(i => { if (b.stations.includes(i.station)) i.done = true; });
      if (b.status && STATUSES.includes(b.status)) status = b.status;
      if (status === 'nuevo' && items.some(i => i.done)) status = 'preparando';
      if (['nuevo', 'preparando'].includes(status) && items.length && items.every(i => i.done)) status = 'listo';
      return send(res, 200, { order: await db.update(o.id, { status, items }) });
    }
    if (p === '/api/delivery' && req.method === 'GET') {
      const l = (await db.list(24)).filter(o => o.type === 'delivery' && o.status !== 'cancelado');
      return send(res, 200, { orders: l, me: uid || null, now: new Date().toISOString() });
    }
    if ((m = p.match(/^\/api\/delivery\/(\d+)$/)) && req.method === 'POST') {
      const o = await db.byId(m[1]); if (!o || o.type !== 'delivery') return send(res, 404, { error: 'No existe esa orden de delivery.' });
      let b; try { b = await body(req); } catch { return send(res, 400, { error: 'Inválido.' }); }
      const u = uid && users.byId(uid), name = clean(b.name, 40) || (u ? u.name : 'Equipo'), mine = o.driver && (uid ? o.driver_id === uid : o.driver === name);
      const f = { driver: o.driver || null, driver_id: o.driver_id || null, out_at: o.out_at || null, delivered_at: o.delivered_at || null, status: o.status };
      if (['completado', 'cancelado'].includes(o.status)) return send(res, 409, { error: 'Esa orden ya está cerrada.' });
      if (b.action === 'take') { if (o.driver && !mine && role !== 'admin') return send(res, 409, { error: 'Esa orden ya la tiene ' + o.driver + '.' }); f.driver = name; f.driver_id = uid || null; }
      else if (b.action === 'release') { if (!mine && role !== 'admin') return send(res, 403, { error: 'Esa orden no es tuya.' }); f.driver = null; f.driver_id = null; f.out_at = null; }
      else if (b.action === 'out') { if (!mine) return send(res, 403, { error: 'Acepta la orden primero.' }); f.out_at = new Date().toISOString(); if (['nuevo', 'preparando'].includes(o.status)) f.status = 'listo'; }
      else if (b.action === 'done') { if (!mine && role !== 'admin') return send(res, 403, { error: 'Esa orden no es tuya.' }); f.delivered_at = new Date().toISOString(); f.status = 'completado'; if (!f.out_at) f.out_at = f.delivered_at; }
      else return send(res, 400, { error: 'Acción inválida.' });
      return send(res, 200, { order: await db.assign(o.id, f) });
    }
    if (role !== 'admin') return send(res, 403, { error: 'Solo administración.' });
    if (p === '/api/stats' && req.method === 'GET') {
      const days = Math.max(1, Math.min(90, parseInt(url.searchParams.get('days'), 10) || 7));
      const all = (await db.list(days * 48 + 24, 20000)).filter(o => o.status !== 'cancelado');
      const keys = []; for (let i = days - 1; i >= 0; i--) keys.push(dayKey(Date.now() - i * 864e5));
      const first = keys[0], prevKeys = []; for (let i = 2 * days - 1; i >= days; i--) prevKeys.push(dayKey(Date.now() - i * 864e5));
      const cur = all.filter(o => keys.includes(dayKey(o.created_at))), prev = all.filter(o => prevKeys.includes(dayKey(o.created_at)));
      const net = o => o.subtotal - (o.discount || 0);
      const sum = l => ({ sales: money(l.reduce((a, o) => a + net(o), 0)), orders: l.length, points: l.reduce((a, o) => a + (o.points || 0), 0), customers: new Set(l.filter(o => o.phone).map(o => o.phone)).size });
      const series = keys.map(k => { const l = cur.filter(o => dayKey(o.created_at) === k); return { date: k, sales: money(l.reduce((a, o) => a + net(o), 0)), orders: l.length }; });
      const byType = { pickup: 0, delivery: 0, mesa: 0 }; cur.forEach(o => { byType[o.type] = (byType[o.type] || 0) + 1; });
      const top = {}; cur.forEach(o => o.items.forEach(i => { if (!i.p) return; const t = top[i.n] || (top[i.n] = { n: i.n, q: 0, sales: 0 }); t.q += i.q; t.sales = money(t.sales + i.q * i.p); }));
      const tk = dayKey(Date.now()), hours = Array(24).fill(0); all.filter(o => dayKey(o.created_at) === tk).forEach(o => hours[hourOf(o.created_at)]++);
      const st = { cocina: 0, barra: 0 }; cur.forEach(o => o.items.forEach(i => { st[i.station] = (st[i.station] || 0) + i.q; }));
      return send(res, 200, { days, from: first, totals: sum(cur), previous: sum(prev), series, byType, stations: st, top: Object.values(top).sort((a, b) => b.q - a.q).slice(0, 8), hours, today: sum(all.filter(o => dayKey(o.created_at) === tk)) });
    }
    if (p === '/api/customers' && req.method === 'GET') return send(res, 200, { customers: await db.customers() });
    if (p === '/api/settings' && req.method === 'GET') return send(res, 200, { settings: await db.getSettings() });
    if (p === '/api/settings' && req.method === 'PUT') {
      if (kind !== 'admin') return send(res, 403, { error: 'Solo el administrador cambia los ajustes.' });
      let b; try { b = await body(req); } catch { return send(res, 400, { error: 'Inválido.' }); }
      const cur = await db.getSettings();
      const next = { open: b.open !== undefined ? !!b.open : cur.open, modules: mods(cur) };
      if (b.modules && typeof b.modules === 'object') Object.keys(MODULES).forEach(k => { if (k in b.modules) next.modules[k] = !!b.modules[k]; });
      ['pointsPerDollar', 'redeemPoints', 'redeemValue', 'prepMinutes'].forEach(k => { const v = Number(b[k]); next[k] = Number.isFinite(v) && v >= 0 ? v : cur[k]; });
      return send(res, 200, { settings: await db.setSettings(next) });
    }
    return send(res, 404, { error: 'No existe.' });
  }

  // pages + static
  let file = PAGES[p];
  if (!file && /^\/p\/[A-Z0-9]{4}$/i.test(p)) file = 'track.html';
  if (!file && /^\/factura\/[A-Z0-9]{6}$/i.test(p)) file = 'factura.html';
  if (!file) file = p.slice(1);
  const fp = path.join(__dirname, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
  if (!fp.startsWith(path.join(__dirname, 'public'))) return send(res, 404, { error: 'No existe.' });
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('No existe.'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': file.endsWith('.html') ? 'no-cache' : 'public, max-age=3600' });
    res.end(data);
  });
}

db.init().then(() => floor.init()).then(() => catering.init()).then(() => users.init()).then(() => timeclock.init()).then(() => analytics.init()).then(() => shop.init()).then(() => {
  extra = makeExtra({ db, floor, send, body, clean, normPhone, money, newCode, publicOrder });
  http.createServer((req, res) => handle(req, res).catch(e => { console.error(e); send(res, 500, { error: 'Error del servidor.' }); }))
    .listen(PORT, () => console.log('Brava Órdenes en puerto ' + PORT));
}).catch(e => { console.error('No pude iniciar la base de datos', e); process.exit(1); });
