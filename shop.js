// Tienda: menú editable y agotados, especiales, horario, encargos con cupo, delivery por barrio, cupones, reseñas y puntos extra.
const crypto = require('crypto');
const CATALOG = require('./catalog.json');
const TZ = 'America/Puerto_Rico';
const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const money = n => Math.round(Number(n) * 100) / 100;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n || 120);
const DEFAULTS = {
  menu: {}, specials: [], caps: {},
  hours: { enabled: false, days: [['10:00', '20:00'], ['10:00', '20:00'], ['10:00', '20:00'], ['10:00', '20:00'], ['10:00', '20:00'], ['10:00', '21:00'], ['10:00', '21:00']] },
  sched: { enabled: true, maxDays: 14, slot: 30 },
  delivery: { enabled: false, minOrder: 0, zones: [] },
  coupons: [],
  rewards: { birthdayMult: 2, referralPoints: 250 },
  reviewUrl: 'https://search.google.com/local/writereview?placeid=ChIJUYZPfTynBIwRfVAz3WZBnR4'
};

/* ---------- storage ---------- */
let st;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=disable|localhost/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
  const q = (s, a) => pool.query(s, a).then(r => r.rows);
  st = {
    async init() {
      await q(`create table if not exists shop_kv(key text primary key, value jsonb not null)`);
      await q(`create table if not exists customer_bonus(id serial primary key, phone text not null, points int not null, reason text, created_at timestamptz default now())`);
      await q(`create index if not exists customer_bonus_phone on customer_bonus(phone)`);
      for (const c of ['birthday text', 'ref_code text', 'referred_by text']) await q(`alter table customers add column if not exists ${c}`);
      for (const c of ['delivery_fee numeric(10,2) not null default 0', 'coupon text', 'coupon_off numeric(10,2) not null default 0', 'sched_date text', 'zone text']) await q(`alter table orders add column if not exists ${c}`);
    },
    get: async () => { const r = await q(`select value from shop_kv where key='shop'`); return r[0] ? r[0].value : {}; },
    set: v => q(`insert into shop_kv(key,value) values('shop',$1) on conflict(key) do update set value=$1`, [JSON.stringify(v)]),
    bonus: (phone, points, reason) => q(`insert into customer_bonus(phone,points,reason) values($1,$2,$3)`, [phone, points, reason]),
    bonusTotal: phone => q(`select coalesce(sum(points),0)::int as n from customer_bonus where phone=$1`, [phone]).then(r => r[0].n),
    bonuses: phone => q(`select points,reason,created_at from customer_bonus where phone=$1 order by created_at desc limit 50`, [phone]),
    capCount: (key, date) => q(`select coalesce(sum((i->>'q')::int),0)::int as n from orders, jsonb_array_elements(items) i where sched_date=$2 and status<>'cancelado' and (i->>'n') like $1`, [key.replace(/[%_]/g, '') + '%', date]).then(r => r[0].n),
    custExtra: phone => q(`select birthday, ref_code, referred_by from customers where phone=$1`, [phone]).then(r => r[0] || {}),
    setCustExtra: (phone, f) => q(`update customers set birthday=coalesce($2,birthday), ref_code=coalesce($3,ref_code), referred_by=coalesce($4,referred_by) where phone=$1`, [phone, f.birthday || null, f.ref_code || null, f.referred_by || null]),
    byRef: code => q(`select phone from customers where ref_code=$1`, [code]).then(r => r[0] ? r[0].phone : null),
    orderCount: phone => q(`select count(*)::int as n from orders where phone=$1 and status<>'cancelado'`, [phone]).then(r => r[0].n)
  };
} else {
  const m = { v: {}, b: [], cx: {} };
  st = {
    async init() {},
    async get() { return m.v; }, async set(v) { m.v = v; },
    async bonus(phone, points, reason) { m.b.push({ phone, points, reason, created_at: new Date().toISOString() }); },
    async bonusTotal(phone) { return m.b.filter(x => x.phone === phone).reduce((a, x) => a + x.points, 0); },
    async bonuses(phone) { return m.b.filter(x => x.phone === phone); },
    capCount: async () => 0, // en memoria lo cuenta el servidor con la lista de órdenes
    async custExtra(phone) { return m.cx[phone] || {}; },
    async setCustExtra(phone, f) { m.cx[phone] = Object.assign(m.cx[phone] || {}, Object.fromEntries(Object.entries(f).filter(([, v]) => v))); },
    async byRef(code) { const e = Object.entries(m.cx).find(([, v]) => v.ref_code === code); return e ? e[0] : null; },
    orderCount: async () => null
  };
}
let S = JSON.parse(JSON.stringify(DEFAULTS));
const load = async () => { const v = await st.get(); S = Object.assign(JSON.parse(JSON.stringify(DEFAULTS)), v || {}); return S; };
const save = async () => { await st.set(S); };

/* ---------- tiempo ---------- */
function nowPR() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute), dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
const toMin = t => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) ? h * 60 + (m || 0) : null; };
const fmtTime = mins => { const h = Math.floor(mins / 60), m = mins % 60; return (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 ? ' am' : ' pm'); };
const dowOf = date => new Date(date + 'T12:00:00Z').getUTCDay();
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function dayHours(dow) { const d = S.hours.days[dow]; if (!d || !d[0] || !d[1]) return null; const o = toMin(d[0]), c = toMin(d[1]); return o == null || c == null || c <= o ? null : [o, c]; }
function status() {
  if (!S.hours.enabled) return { openNow: true, msg: '' };
  const n = nowPR(), h = dayHours(n.dow);
  if (h && n.min >= h[0] && n.min < h[1]) return { openNow: true, closesAt: fmtTime(h[1]), msg: 'Abierto hasta las ' + fmtTime(h[1]) };
  // próxima apertura
  for (let i = 0; i < 8; i++) {
    const dow = (n.dow + i) % 7, hh = dayHours(dow);
    if (!hh) continue;
    if (i === 0 && n.min >= hh[0]) continue;
    return { openNow: false, msg: 'Cerrado ahora. Abrimos ' + (i === 0 ? 'hoy' : i === 1 ? 'mañana' : 'el ' + DAYS[dow].toLowerCase()) + ' a las ' + fmtTime(hh[0]) + '.' };
  }
  return { openNow: false, msg: 'Cerrado ahora.' };
}
// horarios disponibles para programar
function slots() {
  if (!S.sched.enabled) return [];
  const n = nowPR(), out = [], step = Math.max(15, Number(S.sched.slot) || 30);
  for (let i = 0; i <= Math.min(30, Number(S.sched.maxDays) || 14); i++) {
    const date = addDays(n.date, i), dow = dowOf(date);
    let h = S.hours.enabled ? dayHours(dow) : [toMin('10:00'), toMin('21:00')];
    if (!h) continue;
    const times = [];
    for (let t = Math.ceil(h[0] / step) * step; t <= h[1] - step; t += step) if (i > 0 || t >= n.min + 45) times.push(String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'));
    if (times.length) out.push({ date, label: i === 0 ? 'Hoy' : i === 1 ? 'Mañana' : DAYS[dow] + ' ' + Number(date.slice(8)) + '/' + Number(date.slice(5, 7)), times });
  }
  return out;
}

/* ---------- catálogo ---------- */
function entryFor(name) {
  let best = null;
  for (const c of CATALOG) if (c.prefix ? name.startsWith(c.key) : name === c.key) { if (!best || c.key.length > best.key.length) best = c; }
  if (!best) for (const sp of S.specials) if (name === spName(sp)) return Object.assign({ key: 'sp:' + sp.id, price: sp.price, special: sp }, {});
  return best;
}
const spName = sp => sp.name + (sp.place === 'club' ? ' (Club Brava)' : '');
const ov = key => S.menu[key] || {};
const priceOf = e => (e.special ? e.special.price : (ov(e.key).price != null ? ov(e.key).price : e.price));
const soldOut = e => e.special ? !!e.special.soldOut : !!ov(e.key).soldOut;
function publicMenu() {
  const items = {};
  for (const [k, v] of Object.entries(S.menu)) if (v.price != null || v.soldOut || v.hidden) items[k] = { price: v.price != null ? v.price : undefined, soldOut: !!v.soldOut, hidden: !!v.hidden };
  return { items, specials: S.specials.filter(x => !x.hidden).map(x => ({ id: x.id, name: x.name, desc: x.desc || '', price: x.price, place: x.place, soldOut: !!x.soldOut, img: x.img || '' })) };
}
// valida y ajusta los platos de una orden; ingredientes del arma-tu-pizza incluidos
function checkItems(items) {
  for (const it of items) {
    const e = entryFor(it.n);
    if (!e) continue;
    if (soldOut(e) || (!e.special && ov(e.key).hidden)) return { error: (e.name || it.n).replace(/ \(Club Brava\)$/, '') + ' se agotó. Quítalo de tu orden para seguir.' };
    if (e.composite) {
      const m = it.n.match(/a tu gusto: ([^—(]*)/); const names = m ? m[1].split(',').map(s => s.trim().toLowerCase()) : [];
      for (const c of CATALOG.filter(c => c.ingredient)) { const nm = c.name.replace('Ingrediente: ', '').toLowerCase(); if (ov(c.key).soldOut && names.some(x => x.includes(nm.split(' ')[0]))) return { error: 'Se acabó ' + nm + ' para pizza. Quítalo de tu pizza para seguir.' }; }
      continue;
    }
    if (!e.prefix || e.special) it.p = money(priceOf(e));
    else if (ov(e.key).price != null && Math.abs(it.p - e.price) < 0.01) it.p = money(ov(e.key).price);
  }
  return { items };
}
async function checkCaps(items, date, listForMem) {
  for (const [key, cap] of Object.entries(S.caps)) {
    const per = Number(cap && cap.perDay); if (!per) continue;
    const want = items.filter(i => i.n.startsWith(key)).reduce((a, i) => a + i.q, 0); if (!want) continue;
    let used = await st.capCount(key, date);
    if (listForMem) used = listForMem.filter(o => o.sched_date === date && o.status !== 'cancelado').reduce((a, o) => a + o.items.filter(i => i.n.startsWith(key)).reduce((x, i) => x + i.q, 0), 0);
    if (used + want > per) { const left = Math.max(0, per - used), nm = (CATALOG.find(c => c.key === key) || { name: key }).name; return { error: left ? `Para ese día solo quedan ${left} de ${nm}. Escoge menos o otro día.` : `${nm} está agotado para ese día. Escoge otro día.` }; }
  }
  return {};
}
function couponFor(code, subtotal) {
  const c = S.coupons.find(x => x.code === String(code || '').trim().toUpperCase());
  if (!c || !c.active) return { error: 'Ese cupón no existe o ya no está activo.' };
  if (c.expires && nowPR().date > c.expires) return { error: 'Ese cupón venció.' };
  if (c.maxUses && (c.uses || 0) >= c.maxUses) return { error: 'Ese cupón ya se usó todas las veces.' };
  if (c.minOrder && subtotal < c.minOrder) return { error: `Ese cupón es para órdenes de $${c.minOrder} o más.` };
  const off = money(c.type === 'pct' ? subtotal * Math.min(100, c.value) / 100 : Math.min(c.value, subtotal));
  return { coupon: c, off, label: c.type === 'pct' ? c.value + '% de descuento' : '$' + c.value + ' de descuento' };
}
function zoneFor(name) { return (S.delivery.zones || []).find(z => z.name === name); }
const newRef = () => { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; let s = 'BRAVA'; for (let i = 0; i < 4; i++) s += a[crypto.randomInt(a.length)]; return s; };

/* ---------- validación de ajustes ---------- */
const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const hhmm = v => /^\d{2}:\d{2}$/.test(String(v || '')) ? v : '';
function applyConfig(b) {
  if (b.hours) S.hours = { enabled: !!b.hours.enabled, days: [0, 1, 2, 3, 4, 5, 6].map(i => { const d = (b.hours.days || [])[i] || []; return [hhmm(d[0]), hhmm(d[1])]; }) };
  if (b.sched) S.sched = { enabled: !!b.sched.enabled, maxDays: num(b.sched.maxDays, 14, 1, 30), slot: [15, 30, 60].includes(+b.sched.slot) ? +b.sched.slot : 30 };
  if (b.delivery) S.delivery = { enabled: !!b.delivery.enabled, minOrder: num(b.delivery.minOrder, 0, 0, 500), zones: (b.delivery.zones || []).slice(0, 40).map(z => ({ name: clean(z.name, 40), fee: num(z.fee, 0, 0, 100) })).filter(z => z.name) };
  if (b.rewards) S.rewards = { birthdayMult: num(b.rewards.birthdayMult, 2, 1, 5), referralPoints: num(b.rewards.referralPoints, 250, 0, 5000) };
  if (b.reviewUrl !== undefined) S.reviewUrl = /^https:\/\//.test(b.reviewUrl) ? clean(b.reviewUrl, 300) : '';
}

module.exports = {
  async init() { await st.init(); await load(); },
  status, slots, checkItems, checkCaps, couponFor, zoneFor, priceOf, entryFor,
  get S() { return S; },
  publicConfig() {
    const s = status();
    return { hours: { enabled: S.hours.enabled, openNow: s.openNow, msg: s.msg }, sched: { enabled: S.sched.enabled, slots: slots() }, delivery: { enabled: S.delivery.enabled, minOrder: S.delivery.minOrder, zones: S.delivery.zones }, rewards: S.rewards, reviewUrl: S.reviewUrl };
  },
  async useCoupon(code) { const c = S.coupons.find(x => x.code === code); if (c) { c.uses = (c.uses || 0) + 1; await save(); } },
  bonusTotal: phone => st.bonusTotal(phone),
  bonuses: phone => st.bonuses(phone),
  custExtra: phone => st.custExtra(phone),
  // al crear la cuenta: cumpleaños y código de quien lo recomendó
  async onRegister(phone, b) {
    const f = { ref_code: newRef() };
    const bd = String(b.birthday || '').match(/^(\d{2})-(\d{2})$/); if (bd && +bd[1] >= 1 && +bd[1] <= 12 && +bd[2] >= 1 && +bd[2] <= 31) f.birthday = bd[0];
    const rc = clean(b.ref, 12).toUpperCase(); if (rc) { const who = await st.byRef(rc); if (who && who !== phone) f.referred_by = who; }
    await st.setCustExtra(phone, f);
  },
  async setBirthday(phone, b) { const bd = String(b || '').match(/^(\d{2})-(\d{2})$/); if (!bd) return false; await st.setCustExtra(phone, { birthday: bd[0] }); return true; },
  async ensureRef(phone) { const x = await st.custExtra(phone); if (x.ref_code) return x.ref_code; const r = newRef(); await st.setCustExtra(phone, { ref_code: r }); return r; },
  // puntos dobles en el mes del cumpleaños
  async pointsMult(phone) { if (!phone) return 1; const x = await st.custExtra(phone); return x.birthday && x.birthday.slice(0, 2) === nowPR().date.slice(5, 7) ? S.rewards.birthdayMult : 1; },
  // primera orden de alguien recomendado: puntos para los dos
  async afterOrder(phone, prevCount) {
    if (!phone || prevCount !== 0) return;
    const x = await st.custExtra(phone); if (!x.referred_by || !S.rewards.referralPoints) return;
    await st.bonus(phone, S.rewards.referralPoints, 'Bienvenida por recomendación');
    await st.bonus(x.referred_by, S.rewards.referralPoints, 'Recomendaste a un amigo');
  },
  orderCount: phone => st.orderCount(phone),

  async handle(req, res, { p, kind, role, send, body }) {
    if (p === '/api/menu' && req.method === 'GET') { send(res, 200, publicMenu()); return true; }
    if (p === '/api/coupon/check' && req.method === 'POST') {
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Inválido.' }); return true; }
      const r = couponFor(b.code, Number(b.subtotal) || 0); send(res, r.error ? 400 : 200, r.error ? r : { code: r.coupon.code, off: r.off, label: r.label }); return true;
    }
    if (!p.startsWith('/api/shop')) return false;
    if (role !== 'admin') { send(res, role ? 403 : 401, { error: 'Solo administración.' }); return true; }
    let b = {}, m;
    if (req.method !== 'GET') { try { b = await body(req); } catch { send(res, 400, { error: 'Inválido.' }); return true; } }
    if (p === '/api/shop' && req.method === 'GET') { send(res, 200, { catalog: CATALOG, config: S, status: status() }); return true; }
    if (p === '/api/shop/item' && req.method === 'PUT') {
      const e = CATALOG.find(c => c.key === b.key); if (!e) { send(res, 404, { error: 'Ese plato no existe.' }); return true; }
      const cur = Object.assign({}, S.menu[e.key]);
      if ('price' in b) cur.price = b.price === null || b.price === '' ? undefined : num(b.price, undefined, 0, 5000);
      if ('soldOut' in b) cur.soldOut = !!b.soldOut;
      if ('hidden' in b) cur.hidden = !!b.hidden;
      if (cur.price == null && !cur.soldOut && !cur.hidden) delete S.menu[e.key]; else S.menu[e.key] = cur;
      if ('cap' in b) { const n = num(b.cap, 0, 0, 10000); if (n) S.caps[e.key] = { perDay: n }; else delete S.caps[e.key]; }
      await save(); send(res, 200, { ok: true, item: S.menu[e.key] || {}, cap: S.caps[e.key] || null }); return true;
    }
    if (p === '/api/shop/soldout-reset' && req.method === 'POST') { Object.values(S.menu).forEach(v => { v.soldOut = false; }); S.specials.forEach(x => { x.soldOut = false; }); await save(); send(res, 200, { ok: true }); return true; }
    if (p === '/api/shop/special' && req.method === 'POST') {
      const name = clean(b.name, 70), price = num(b.price, NaN, 0, 5000);
      if (!name || !Number.isFinite(price)) { send(res, 400, { error: 'Escribe el nombre y el precio.' }); return true; }
      const sp = { id: crypto.randomBytes(4).toString('hex'), name, price, desc: clean(b.desc, 160), place: b.place === 'club' ? 'club' : 'parrilla', soldOut: false, hidden: false, img: /^https:\/\//.test(b.img || '') ? clean(b.img, 400) : '' };
      S.specials.push(sp); await save(); send(res, 201, { special: sp }); return true;
    }
    if ((m = p.match(/^\/api\/shop\/special\/([a-f0-9]{8})$/))) {
      const sp = S.specials.find(x => x.id === m[1]); if (!sp) { send(res, 404, { error: 'No existe.' }); return true; }
      if (req.method === 'DELETE') { S.specials = S.specials.filter(x => x !== sp); await save(); send(res, 200, { ok: true }); return true; }
      if (b.name !== undefined) sp.name = clean(b.name, 70) || sp.name;
      if (b.price !== undefined) sp.price = num(b.price, sp.price, 0, 5000);
      if (b.desc !== undefined) sp.desc = clean(b.desc, 160);
      if (b.place !== undefined) sp.place = b.place === 'club' ? 'club' : 'parrilla';
      if (b.soldOut !== undefined) sp.soldOut = !!b.soldOut;
      if (b.hidden !== undefined) sp.hidden = !!b.hidden;
      if (b.img !== undefined) sp.img = /^https:\/\//.test(b.img || '') ? clean(b.img, 400) : '';
      await save(); send(res, 200, { special: sp }); return true;
    }
    if (p === '/api/shop/config' && req.method === 'PUT') {
      if (kind !== 'admin') { send(res, 403, { error: 'Solo el administrador cambia estos ajustes.' }); return true; }
      applyConfig(b); await save(); send(res, 200, { config: S, status: status() }); return true;
    }
    if (p === '/api/shop/coupon' && req.method === 'POST') {
      const code = clean(b.code, 20).toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (code.length < 3) { send(res, 400, { error: 'El código necesita 3 letras o números por lo menos.' }); return true; }
      if (S.coupons.some(c => c.code === code)) { send(res, 409, { error: 'Ese código ya existe.' }); return true; }
      const type = b.type === 'pct' ? 'pct' : 'amt', value = num(b.value, 0, 0, type === 'pct' ? 100 : 500);
      if (!value) { send(res, 400, { error: 'Escribe cuánto descuenta.' }); return true; }
      const c = { code, type, value, minOrder: num(b.minOrder, 0, 0, 1000), expires: /^\d{4}-\d{2}-\d{2}$/.test(b.expires || '') ? b.expires : '', maxUses: num(b.maxUses, 0, 0, 100000), uses: 0, active: true, note: clean(b.note, 80) };
      S.coupons.push(c); await save(); send(res, 201, { coupon: c }); return true;
    }
    if ((m = p.match(/^\/api\/shop\/coupon\/([A-Z0-9-]{3,20})$/))) {
      const c = S.coupons.find(x => x.code === m[1]); if (!c) { send(res, 404, { error: 'No existe.' }); return true; }
      if (req.method === 'DELETE') { S.coupons = S.coupons.filter(x => x !== c); await save(); send(res, 200, { ok: true }); return true; }
      if (b.active !== undefined) c.active = !!b.active;
      await save(); send(res, 200, { coupon: c }); return true;
    }
    send(res, 404, { error: 'No existe.' }); return true;
  }
};
