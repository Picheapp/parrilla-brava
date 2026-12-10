// Mesas y reservaciones (pantalla del Host).
const crypto = require('crypto');
const TZ = 'America/Puerto_Rico';
const AREAS = ['Salón interior', 'Barra y lounge', 'Terraza'];
const SHAPES = ['cuadrada', 'redonda', 'larga', 'barra', 'taburete'];
const T_STATUS = ['libre', 'ocupada', 'reservada', 'sucia'];
const R_STATUS = ['pendiente', 'confirmada', 'sentada', 'cancelada', 'no-vino'];
const SEED = [].concat(
  [1,2,3,4,5,6,7,8].map(n => ({ name: 'M' + n, area: 'Salón interior', seats: 4, shape: n % 3 === 0 ? 'redonda' : 'cuadrada', x: 12 + ((n - 1) % 4) * 22, y: n <= 4 ? 28 : 68 })),
  [{ name: 'BARRA', area: 'Barra y lounge', seats: 8, shape: 'barra', x: 50, y: 18 }],
  [1,2,3,4].map(n => ({ name: 'L' + n, area: 'Barra y lounge', seats: n < 3 ? 2 : 4, shape: n < 3 ? 'redonda' : 'cuadrada', x: 15 + (n - 1) * 23, y: 68 })),
  [1,2,3,4].map(n => ({ name: 'T' + n, area: 'Terraza', seats: 6, shape: 'larga', x: n % 2 ? 28 : 72, y: n <= 2 ? 30 : 72 })));
const cleanArea = a => clean(a, 30);
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(2, Math.min(98, n)) : d; };

const webOk = t => t.web == null ? !['barra', 'taburete'].includes(t.shape) : !!t.web;
const toMin = s => { const [h, m] = String(s || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const HOLD = 120; // minutos que una reservación ocupa la mesa
const ACTIVE = ['pendiente', 'confirmada', 'sentada'];
function nowMin() { const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()); return toMin(p); }
async function takenIds(date, time, skipId) {
  const rs = await st.resByDate(date), t0 = toMin(time), ids = new Set();
  rs.forEach(r => { if (r.table_id && r.id !== skipId && ACTIVE.includes(r.status) && Math.abs(toMin(r.time) - t0) < HOLD) ids.add(r.table_id); });
  if (date === today() && Math.abs(t0 - nowMin()) < 90) (await st.tables()).forEach(t => { if (t.status === 'ocupada' || t.status === 'reservada') ids.add(t.id); });
  return ids;
}
function today() { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n || 200);
function normPhone(p) { let d = String(p || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d; }

let st;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=disable|localhost/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
  const q = (s, a) => pool.query(s, a).then(r => r.rows);
  st = {
    async init() {
      await q(`create table if not exists tables(id serial primary key, name text not null, area text not null, seats int not null default 4, status text not null default 'libre', party text, party_size int, seated_at timestamptz, res_id int, sort int not null default 0)`);
      await q(`create table if not exists reservations(id serial primary key, code text, name text not null, phone text, party_size int not null, date text not null, time text not null, area text, note text, status text not null default 'pendiente', table_id int, source text, created_at timestamptz default now())`);
      await q(`create index if not exists res_date on reservations(date)`);
      await q(`alter table tables add column if not exists x real`);
      await q(`alter table tables add column if not exists y real`);
      await q(`alter table tables add column if not exists shape text not null default 'cuadrada'`);
      await q(`alter table tables add column if not exists web boolean`);
      const nx = await q(`select id, area from tables where x is null order by area, sort, id`); const per = {};
      for (const t of nx) { const i = per[t.area] = (per[t.area] || 0) + 1; await q(`update tables set x=$2, y=$3 where id=$1`, [t.id, 12 + ((i - 1) % 4) * 25, 22 + Math.floor((i - 1) / 4) * 26]); }
      const c = await q(`select count(*)::int n from tables`);
      if (!c[0].n) for (let i = 0; i < SEED.length; i++) await q(`insert into tables(name,area,seats,sort,shape,x,y) values($1,$2,$3,$4,$5,$6,$7)`, [SEED[i].name, SEED[i].area, SEED[i].seats, i, SEED[i].shape, SEED[i].x, SEED[i].y]);
    },
    tables: () => q(`select * from tables order by sort, id`),
    table: id => q(`select * from tables where id=$1`, [id]).then(r => r[0]),
    addTable: t => q(`insert into tables(name,area,seats,shape,x,y,sort) values($1,$2,$3,$4,$5,$6,(select coalesce(max(sort),0)+1 from tables)) returning *`, [t.name, t.area, t.seats, t.shape, t.x, t.y]).then(r => r[0]),
    setTable: (id, t) => q(`update tables set name=$2,area=$3,seats=$4,status=$5,party=$6,party_size=$7,seated_at=$8,res_id=$9,shape=$10,x=$11,y=$12,web=$13 where id=$1 returning *`, [id, t.name, t.area, t.seats, t.status, t.party, t.party_size, t.seated_at, t.res_id, t.shape, t.x, t.y, t.web == null ? null : !!t.web]).then(r => r[0]),
    delTable: id => q(`delete from tables where id=$1`, [id]),
    resByDate: d => q(`select * from reservations where date=$1 order by time, id`, [d]),
    resFrom: d => q(`select * from reservations where date>=$1 order by date, time limit 300`, [d]),
    res: id => q(`select * from reservations where id=$1`, [id]).then(r => r[0]),
    addRes: r => q(`insert into reservations(code,name,phone,party_size,date,time,area,note,status,source,table_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`, [r.code, r.name, r.phone, r.party_size, r.date, r.time, r.area, r.note, r.status, r.source, r.table_id || null]).then(x => x[0]),
    setRes: (id, r) => q(`update reservations set status=$2, table_id=$3 where id=$1 returning *`, [id, r.status, r.table_id]).then(x => x[0])
  };
} else {
  const m = { t: [], r: [], ti: 0, ri: 0 };
  st = {
    async init() { SEED.forEach((s, i) => m.t.push(Object.assign({ id: ++m.ti, status: 'libre', party: null, party_size: null, seated_at: null, res_id: null, sort: i }, s))); },
    async tables() { return m.t.slice().sort((a, b) => a.sort - b.sort); },
    async table(id) { return m.t.find(t => t.id === +id); },
    async addTable(t) { const r = Object.assign({ id: ++m.ti, status: 'libre', sort: m.t.length, party: null, party_size: null, seated_at: null, res_id: null }, t); m.t.push(r); return r; },
    async setTable(id, t) { const r = m.t.find(x => x.id === +id); Object.assign(r, t); return r; },
    async delTable(id) { m.t = m.t.filter(t => t.id !== +id); },
    async resByDate(d) { return m.r.filter(r => r.date === d).sort((a, b) => a.time.localeCompare(b.time)); },
    async resFrom(d) { return m.r.filter(r => r.date >= d); },
    async res(id) { return m.r.find(r => r.id === +id); },
    async addRes(r) { const x = Object.assign({ id: ++m.ri, created_at: new Date().toISOString(), table_id: null }, r, { table_id: r.table_id || null }); m.r.push(x); return x; },
    async setRes(id, r) { const x = m.r.find(y => y.id === +id); Object.assign(x, r); return x; }
  };
}

module.exports = {
  init: () => st.init(),
  store: () => st,
  async handle(req, res, c) {
    const { p, url, role, send, body, limited, ip } = c; let m;
    if (p === '/api/reservations' && req.method === 'POST') {
      if (!role && limited('res:' + ip)) { send(res, 429, { error: 'Demasiadas solicitudes. Llama al 787-690-3922.' }); return true; }
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Datos inválidos.' }); return true; }
      const r = { name: clean(b.name, 80), phone: normPhone(b.phone), party_size: Math.max(1, Math.min(60, parseInt(b.party_size, 10) || 0)), date: clean(b.date, 10), time: clean(b.time, 5), area: cleanArea(b.area), note: clean(b.note, 300) };
      if (!r.name) { send(res, 400, { error: 'Escribe tu nombre.' }); return true; }
      if (!role && r.phone.length !== 10) { send(res, 400, { error: 'Escribe un teléfono de 10 dígitos.' }); return true; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || r.date < today()) { send(res, 400, { error: 'Escoge una fecha de hoy en adelante.' }); return true; }
      if (!/^\d{2}:\d{2}$/.test(r.time)) { send(res, 400, { error: 'Escoge la hora.' }); return true; }
      if (b.table_id) {
        const t = await st.table(parseInt(b.table_id, 10) || 0);
        if (!t || (!role && !webOk(t))) { send(res, 400, { error: 'Esa mesa no está disponible para reservar en línea.' }); return true; }
        if (r.party_size > t.seats + 1) { send(res, 400, { error: 'La mesa ' + t.name + ' es para ' + t.seats + ' personas. Escoge una más grande.' }); return true; }
        if ((await takenIds(r.date, r.time)).has(t.id)) { send(res, 409, { error: 'Alguien acaba de reservar la mesa ' + t.name + ' a esa hora. Escoge otra.' }); return true; }
        r.table_id = t.id; r.area = t.area;
      }
      r.code = Array.from({ length: 4 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[crypto.randomInt(31)]).join('');
      r.status = role ? 'confirmada' : 'pendiente'; r.source = role ? 'host' : 'web';
      const saved = await st.addRes(r);
      const tb = saved.table_id ? await st.table(saved.table_id) : null;
      send(res, 201, { reservation: { code: saved.code, date: saved.date, time: saved.time, party_size: saved.party_size, status: saved.status, table: tb ? tb.name : null, area: saved.area } }); return true;
    }
    if (p === '/api/floor/public' && req.method === 'GET') {
      const d = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : today();
      const tm = /^\d{2}:\d{2}$/.test(url.searchParams.get('time') || '') ? url.searchParams.get('time') : '19:00';
      const taken = await takenIds(d, tm), ts = (await st.tables()).filter(webOk);
      const areas = AREAS.filter(a => ts.some(t => t.area === a)).concat([...new Set(ts.map(t => t.area))].filter(a => !AREAS.includes(a)));
      send(res, 200, { date: d, time: tm, hold: HOLD, areas, tables: ts.map(t => ({ id: t.id, name: t.name, area: t.area, seats: t.seats, shape: t.shape, x: t.x, y: t.y, taken: taken.has(t.id) })) }); return true;
    }
    if (!p.startsWith('/api/floor') && !p.startsWith('/api/tables') && !p.startsWith('/api/reservations')) return false;
    if (!role) { send(res, 401, { error: 'Inicia sesión.' }); return true; }
    if (p === '/api/floor' && req.method === 'GET') {
      const d = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') || '') ? url.searchParams.get('date') : today();
      const ts = await st.tables(); const areas = AREAS.concat([...new Set(ts.map(t => t.area))].filter(a => !AREAS.includes(a)));
      send(res, 200, { date: d, today: today(), areas, shapes: SHAPES, tables: ts, reservations: await st.resByDate(d), now: new Date().toISOString() }); return true;
    }
    if (p === '/api/reservations' && req.method === 'GET') { send(res, 200, { reservations: await st.resFrom(url.searchParams.get('from') || today()) }); return true; }
    if (p === '/api/tables' && req.method === 'POST') {
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Inválido.' }); return true; }
      const t = { name: clean(b.name, 12) || 'Mesa', area: cleanArea(b.area) || AREAS[0], seats: Math.max(1, Math.min(30, parseInt(b.seats, 10) || 4)), shape: SHAPES.includes(b.shape) ? b.shape : 'cuadrada', x: num(b.x, 50), y: num(b.y, 50) };
      send(res, 201, { table: await st.addTable(t) }); return true;
    }
    if ((m = p.match(/^\/api\/tables\/(\d+)$/))) {
      const t = await st.table(m[1]); if (!t) { send(res, 404, { error: 'No existe.' }); return true; }
      if (req.method === 'DELETE') { await st.delTable(t.id); send(res, 200, { ok: true }); return true; }
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Inválido.' }); return true; }
      const n = Object.assign({}, t);
      if (b.name !== undefined) n.name = clean(b.name, 12) || t.name;
      if (b.area !== undefined && cleanArea(b.area)) n.area = cleanArea(b.area);
      if (b.shape !== undefined && SHAPES.includes(b.shape)) n.shape = b.shape;
      if (b.x !== undefined) n.x = num(b.x, t.x); if (b.y !== undefined) n.y = num(b.y, t.y);
      if (b.web !== undefined) n.web = !!b.web;
      if (b.seats !== undefined) n.seats = Math.max(1, Math.min(30, parseInt(b.seats, 10) || t.seats));
      if (b.status && T_STATUS.includes(b.status)) {
        n.status = b.status;
        if (b.status === 'libre' || b.status === 'sucia') { n.party = null; n.party_size = null; n.seated_at = null; n.res_id = null; }
        if (b.status === 'ocupada') { n.party = clean(b.party, 60) || t.party || 'Cliente'; n.party_size = parseInt(b.party_size, 10) || t.party_size || t.seats; n.seated_at = t.status === 'ocupada' ? t.seated_at : new Date().toISOString(); }
        if (b.status === 'reservada') { n.party = clean(b.party, 60) || t.party; n.party_size = parseInt(b.party_size, 10) || t.party_size; n.seated_at = null; }
      }
      send(res, 200, { table: await st.setTable(t.id, n) }); return true;
    }
    if ((m = p.match(/^\/api\/reservations\/(\d+)$/)) && req.method === 'PATCH') {
      const r = await st.res(m[1]); if (!r) { send(res, 404, { error: 'No existe.' }); return true; }
      let b; try { b = await body(req); } catch { send(res, 400, { error: 'Inválido.' }); return true; }
      const status = R_STATUS.includes(b.status) ? b.status : r.status;
      let table_id = b.table_id !== undefined ? (parseInt(b.table_id, 10) || null) : r.table_id;
      if (table_id) {
        const t = await st.table(table_id);
        if (!t) { send(res, 400, { error: 'Esa mesa no existe.' }); return true; }
        if (status === 'sentada') await st.setTable(t.id, Object.assign({}, t, { status: 'ocupada', party: r.name, party_size: r.party_size, seated_at: new Date().toISOString(), res_id: r.id }));
        else if (status === 'confirmada' && t.status === 'libre' && r.date === today()) await st.setTable(t.id, Object.assign({}, t, { status: 'reservada', party: r.name, party_size: r.party_size, res_id: r.id }));
      }
      send(res, 200, { reservation: await st.setRes(r.id, { status, table_id }) }); return true;
    }
    send(res, 404, { error: 'No existe.' }); return true;
  }
};
