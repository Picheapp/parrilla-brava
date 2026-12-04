// Estadísticas propias de la página: visitas, de dónde vienen, qué miran y qué hacen. No guarda IP.
const crypto = require('crypto');
const TYPES = ['view', 'add', 'cart', 'order', 'catering', 'salon', 'reserva', 'whatsapp', 'call', 'map', 'account', 'link'];
const TZ = 'America/Puerto_Rico';
const dayKey = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const hourOf = d => Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(d)));
const dowOf = d => new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(new Date(d));
const cut = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

let st;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=disable|localhost/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
  const q = (s, a) => pool.query(s, a).then(r => r.rows);
  st = {
    async init() {
      await q(`create table if not exists site_events(id bigserial primary key, ts timestamptz not null default now(), vid text, sid text, type text not null, view text, label text, source text, ref text, src text, utm_source text, utm_medium text, utm_campaign text, device text, os text, browser text, country text, region text, city text, lang text, value numeric(10,2))`);
      await q(`create index if not exists site_events_ts on site_events(ts desc)`);
    },
    add: rows => rows.length ? q(`insert into site_events(vid,sid,type,view,label,source,ref,src,utm_source,utm_medium,utm_campaign,device,os,browser,country,region,city,lang,value) select * from json_to_recordset($1) as x(vid text,sid text,type text,view text,label text,source text,ref text,src text,utm_source text,utm_medium text,utm_campaign text,device text,os text,browser text,country text,region text,city text,lang text,value numeric)`, [JSON.stringify(rows)]) : null,
    since: (days) => q(`select ts,vid,sid,type,view,label,source,ref,src,utm_source,utm_campaign,device,os,browser,country,region,city,value from site_events where ts > now() - ($1 || ' days')::interval order by ts limit 300000`, [String(days)]),
    prune: () => q(`delete from site_events where ts < now() - interval '400 days'`)
  };
} else {
  const m = [];
  st = { async init() {}, async add(rows) { rows.forEach(r => m.push(Object.assign({ ts: new Date().toISOString() }, r))); }, async since(days) { const t = Date.now() - days * 2 * 864e5; return m.filter(r => new Date(r.ts).getTime() > t); }, async prune() {} };
}

function sourceOf(ref, ua, utm, host) {
  const r = (ref || '').toLowerCase(), u = (utm || '').toLowerCase();
  const pick = s => /instagram|ig\b/.test(s) ? 'Instagram' : /facebook|fb\b|fb\.|messenger/.test(s) ? 'Facebook' : /whatsapp|wa\.me/.test(s) ? 'WhatsApp' : /tiktok/.test(s) ? 'TikTok' : /google/.test(s) ? 'Google' : /bing|yahoo|duckduckgo/.test(s) ? 'Otros buscadores' : /t\.co|twitter|x\.com/.test(s) ? 'X / Twitter' : null;
  if (u) return pick(u) || cut(utm, 30);
  if (/Instagram/.test(ua)) return 'Instagram';
  if (/FBAN|FBAV|FB_IAB|FBIOS/.test(ua)) return 'Facebook';
  if (/TikTok|musical_ly|BytedanceWebview/i.test(ua)) return 'TikTok';
  if (!r || (host && r.includes(host))) return 'Directo';
  return pick(r) || 'Otras páginas';
}
function deviceOf(ua) {
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iPhone / iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux|CrOS/.test(ua) ? 'Linux / Chromebook' : 'Otro';
  const device = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'Tablet' : /Mobi|iPhone|Android/.test(ua) ? 'Celular' : 'Computadora';
  const browser = /Instagram/.test(ua) ? 'Instagram (app)' : /FBAN|FBAV|FB_IAB/.test(ua) ? 'Facebook (app)' : /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Otro';
  return { device, os, browser };
}
const decode = s => { try { return decodeURIComponent(s || ''); } catch { return s || ''; } };

module.exports = {
  init: async () => { await st.init(); setInterval(() => st.prune().catch(() => {}), 864e5).unref(); },
  async handle(req, res, { p, role, ip, send, body, limited }) {
    if (p === '/api/ev' && req.method === 'POST') {
      if (limited('ev:' + ip)) { res.writeHead(204); res.end(); return true; }
      let b; try { b = await body(req); } catch { res.writeHead(204); res.end(); return true; }
      const ua = String(req.headers['user-agent'] || '');
      if (/bot|crawl|spider|preview|headless|lighthouse|facebookexternalhit|WhatsApp\//i.test(ua)) { res.writeHead(204); res.end(); return true; }
      const d = deviceOf(ua), h = req.headers;
      const geo = { country: cut(h['x-vercel-ip-country'] || h['cf-ipcountry'] || '', 4), region: cut(decode(h['x-vercel-ip-country-region']), 40), city: cut(decode(h['x-vercel-ip-city']), 60) };
      const vid = cut(b.vid, 40), sid = cut(b.sid, 40), host = 'laparrillabrava';
      const evs = (Array.isArray(b.e) ? b.e : []).slice(0, 25).filter(e => TYPES.includes(e.t)).map(e => Object.assign({
        vid, sid, type: e.t, view: cut(e.v, 40), label: cut(e.l, 80),
        source: sourceOf(b.ref, ua, b.us, host), ref: cut((b.ref || '').replace(/^https?:\/\//, '').split('/')[0], 80),
        src: cut(b.src, 30), utm_source: cut(b.us, 40), utm_medium: cut(b.um, 40), utm_campaign: cut(b.uc, 60),
        lang: cut(b.lang, 10), value: Number.isFinite(+e.n) ? Math.max(0, Math.min(100000, +e.n)) : null
      }, d, geo));
      if (evs.length && vid) await st.add(evs).catch(e => console.error('ev', e.message));
      res.writeHead(204); res.end(); return true;
    }
    if (p !== '/api/analytics') return false;
    if (role !== 'admin') { send(res, role ? 403 : 401, { error: 'Solo administración.' }); return true; }
    const days = Math.max(1, Math.min(365, parseInt(new URL(req.url, 'http://x').searchParams.get('days'), 10) || 7));
    const all = await st.since(days * 2 + 1);
    const keys = []; for (let i = days - 1; i >= 0; i--) keys.push(dayKey(Date.now() - i * 864e5));
    const pkeys = []; for (let i = 2 * days - 1; i >= days; i--) pkeys.push(dayKey(Date.now() - i * 864e5));
    const ks = new Set(keys), pks = new Set(pkeys);
    const cur = all.filter(r => ks.has(dayKey(r.ts))), prev = all.filter(r => pks.has(dayKey(r.ts)));
    const firstSeen = {}; all.forEach(r => { if (r.vid && !firstSeen[r.vid]) firstSeen[r.vid] = r.ts; });
    const sum = l => {
      const v = new Set(l.map(r => r.vid)), s = new Set(l.map(r => r.sid)), views = l.filter(r => r.type === 'view').length;
      const by = t => new Set(l.filter(r => r.type === t).map(r => r.sid)).size;
      return { visitors: v.size, sessions: s.size, views, perSession: s.size ? Math.round(views / s.size * 10) / 10 : 0, addSessions: by('add'), cartSessions: by('cart'), orders: l.filter(r => r.type === 'order').length, catering: l.filter(r => r.type === 'catering').length, salon: l.filter(r => r.type === 'salon').length, reservas: l.filter(r => r.type === 'reserva').length, whatsapp: l.filter(r => r.type === 'whatsapp').length, calls: l.filter(r => r.type === 'call').length };
    };
    const count = (l, f, uniq) => { const m = {}; l.forEach((r, i) => { const k = f(r); if (!k) return; (m[k] || (m[k] = new Set())).add(uniq ? r[uniq] : i); }); return Object.entries(m).map(([k, s]) => ({ k, n: s.size })).sort((a, b) => b.n - a.n).slice(0, 25); };
    const sessFirst = {}; cur.forEach(r => { if (!sessFirst[r.sid]) sessFirst[r.sid] = r; });
    const entries = Object.values(sessFirst);
    const series = keys.map(k => { const l = cur.filter(r => dayKey(r.ts) === k); return { date: k, visitors: new Set(l.map(r => r.vid)).size, views: l.filter(r => r.type === 'view').length }; });
    const hours = Array(24).fill(0); entries.forEach(r => hours[hourOf(r.ts)]++);
    const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], dows = Array(7).fill(0); entries.forEach(r => dows[DOW.indexOf(dowOf(r.ts))]++);
    const vids = new Set(cur.map(r => r.vid)); let nuevos = 0; const t0 = new Date(keys[0] + 'T00:00:00-04:00').getTime();
    vids.forEach(v => { if (new Date(firstSeen[v]).getTime() >= t0) nuevos++; });
    const bySrc = {}; entries.forEach(r => { const o = bySrc[r.source] || (bySrc[r.source] = { k: r.source, sessions: 0, orders: 0 }); o.sessions++; });
    cur.filter(r => r.type === 'order').forEach(r => { const f = sessFirst[r.sid]; if (f && bySrc[f.source]) bySrc[f.source].orders++; });
    const live = new Set(all.filter(r => Date.now() - new Date(r.ts).getTime() < 5 * 60e3).map(r => r.vid)).size;
    send(res, 200, {
      days, from: keys[0], live, totals: sum(cur), previous: sum(prev), series, hours, dows, newVisitors: nuevos, returning: vids.size - nuevos,
      sources: Object.values(bySrc).sort((a, b) => b.sessions - a.sessions),
      views: count(cur.filter(r => r.type === 'view'), r => r.view, 'sid'),
      entryViews: count(entries, r => r.view, 'sid'),
      links: count(entries.filter(r => r.src), r => r.src, 'sid'),
      campaigns: count(entries.filter(r => r.utm_campaign), r => r.utm_campaign, 'sid'),
      referrers: count(entries.filter(r => r.ref && !/laparrillabrava|parrilla-brava/.test(r.ref)), r => r.ref, 'sid'),
      devices: count(entries, r => r.device, 'sid'), os: count(entries, r => r.os, 'sid'), browsers: count(entries, r => r.browser, 'sid'),
      places: count(entries.filter(r => r.city || r.country), r => [...new Set([r.city, r.region, r.country === 'PR' ? 'Puerto Rico' : r.country].filter(x => x && x !== 'PR'))].join(', '), 'vid'),
      added: count(cur.filter(r => r.type === 'add'), r => r.label, null).slice(0, 12),
      clicks: count(cur.filter(r => ['whatsapp', 'call', 'map', 'link'].includes(r.type)), r => ({ whatsapp: 'WhatsApp', call: 'Llamar', map: 'Cómo llegar', link: 'Enlace' }[r.type]) + (r.label ? ' · ' + r.label : ''), null).slice(0, 12)
    });
    return true;
  }
};
