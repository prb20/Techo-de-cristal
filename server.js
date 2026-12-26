// Techo de cristal: servidor sin dependencias. Necesita Node 18 o superior.
const http = require('http'), fs = require('fs'), path = require('path');
const PUERTO = process.env.PORT || 3000;
const ADSB = process.env.ADSB_URL || 'https://opendata.adsb.fi/api/v3';
const RUTAS = process.env.RUTAS_URL || 'https://api.adsbdb.com/v0';
const METEO = process.env.METEO_URL || 'https://api.open-meteo.com/v1/forecast';
const AURORA = process.env.AURORA_URL || 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8' };
const ARCHIVOS = new Set(['index.html', 'astronomy.js', 'qrcode.js', 'cielo.json', 'estrellas.csv', 'polvo.csv']);

// caché en memoria: no repite consultas y comparte las que están en curso
const cache = new Map();
function recuerda(clave, ms, pedir) {
  const h = cache.get(clave);
  if (h && Date.now() < h.hasta) return h.p;
  if (cache.size > 800) for (const [k, v] of cache) if (Date.now() > v.hasta || cache.size > 800) cache.delete(k);
  const p = pedir();
  cache.set(clave, { p, hasta: Date.now() + ms });
  p.catch(() => cache.set(clave, { p, hasta: Date.now() + 5000 }));
  return p;
}
async function trae(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(9000), headers: { 'user-agent': 'techo-de-cristal (uso personal)' } });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.estado = r.status; throw e; }
  return r.json();
}
// adsb.fi admite una consulta por segundo
let turno = Promise.resolve();
const enTurno = f => { const p = turno.then(f); turno = p.catch(() => {}).then(() => new Promise(r => setTimeout(r, 1100))); return p; };

const aviones = (lat, lon) => recuerda(`a${lat},${lon}`, 6000, () => enTurno(async () => {
  const j = await trae(`${ADSB}/lat/${lat}/lon/${lon}/dist/40`), en = Date.now();
  const av = (j.ac || j.aircraft || []).filter(a => isFinite(a.lat) && isFinite(a.lon) && isFinite(a.alt_baro ?? a.alt_geom) && a.gs > 30)
    .slice(0, 80).map(a => ({
      id: String(a.hex || '').replace(/[^0-9a-f]/gi, '').slice(0, 8), n: String(a.flight || a.r || a.hex || '').trim().slice(0, 12),
      m: String(a.desc || a.t || '').slice(0, 40), lat: a.lat, lon: a.lon,
      mat: String(a.r || '').slice(0, 12), anno: /^\d{4}$/.test(a.year) ? String(a.year) : '', vv: +(a.baro_rate ?? a.geom_rate ?? 0) * 0.00508,
      alt: +(a.alt_baro ?? a.alt_geom) * 0.0003048, v: Math.round(a.gs * 1.852), tr: +(a.track ?? 0), hace: Math.min(60, +(a.seen_pos ?? 0))
    }));
  return { en, av };
})).then(d => ({ av: d.av.map(a => ({ ...a, hace: a.hace + (Date.now() - d.en) / 1000 })) }));

const nubes = (lat, lon) => recuerda(`n${lat},${lon}`, 600000, async () => {
  const c = (await trae(`${METEO}?latitude=${lat}&longitude=${lon}&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_speed_10m,wind_direction_10m`)).current;
  const l = c.cloud_cover_low / 100, m = c.cloud_cover_mid / 100;
  return { total: c.cloud_cover, b: 1 - (1 - l) * (1 - m), a: c.cloud_cover_high / 100, v: Math.max(8, c.wind_speed_10m * 1.5), d: c.wind_direction_10m };
});

// NOAA publica una rejilla mundial [longitud 0-359, latitud, 0-100]; se mira a ambos lados de aquí; km positivo es hacia el polo
const rejilla = () => recuerda('aurora', 600000, async () => {
  const g = new Map(); for (const [lo, la, v] of (await trae(AURORA)).coordinates) if (v > 1) g.set(lo * 1000 + la, v); return g;
});
const aurora = async (lat, lon) => {
  const g = await rejilla(), s = lat < 0 ? -1 : 1, lo = ((Math.round(lon) % 360) + 360) % 360; let f = 0, km = 0;
  for (let d = -9; d <= 9; d++) {
    const la = Math.round(+lat) + s * d; if (Math.abs(la) > 90) continue;
    const v = g.get(lo * 1000 + la) || 0, x = Math.max(0, Math.min(1, (v - 4) / 40)) * (1 - Math.abs(d) / 11);
    if (x > f) { f = x; km = d * 111; }
  }
  return { f: +f.toFixed(3), km, s };
};
const intenta = async url => { try { return (await trae(url)).response || {}; } catch (e) { if (e.estado === 404 || e.estado === 400) return {}; throw e; } };
const vuelo = (v, id) => recuerda(`v${v},${id}`, 3 * 3600e3, async () => {
  const [r, a] = await Promise.all([v ? intenta(`${RUTAS}/callsign/${v}`) : {}, id ? intenta(`${RUTAS}/aircraft/${id}`) : {}]);
  const f = r.flightroute, p = a.aircraft, s = x => x && (x.municipality || x.name) + (x.iata_code ? ` (${x.iata_code})` : ''), o = {};
  if (f) { o.cia = f.airline?.name; o.vuelo = f.callsign_iata || f.callsign; if (f.origin && f.destination) { o.de = s(f.origin); o.a = s(f.destination); } }
  if (p) { o.modelo = [p.manufacturer, p.type].filter(Boolean).join(' '); o.duenno = p.registered_owner; }
  return o;
});

// salas: el móvil escribe, las pantallas del techo escuchan
const salas = new Map();
const sala = c => { let s = salas.get(c); if (!s) { if (salas.size >= 500) return null; salas.set(c, s = { techos: new Set(), ult: null, t: 0 }); } s.t = Date.now(); return s; };
setInterval(() => { for (const [c, s] of salas) { for (const r of s.techos) r.write(': sigo\n\n'); if (!s.techos.size && Date.now() - s.t > 12 * 3600e3) salas.delete(c); } }, 20000).unref();

const json = (res, x, n = 200) => { res.writeHead(n, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(x)); };

const servidor = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    if (p === '/api/salud') return json(res, { ok: true, version: 4 });
    if (p === '/api/aviones' || p === '/api/nubes' || p === '/api/aurora') {
      const a = u.searchParams.get('lat'), b = u.searchParams.get('lon'), lat = Number(a), lon = Number(b);
      if (!a || !b || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return json(res, { error: 'coordenadas' }, 400);
      return json(res, await (p === '/api/nubes' ? nubes : p === '/api/aurora' ? aurora : aviones)(lat.toFixed(2), lon.toFixed(2)));
    }
    if (p === '/api/vuelo') {
      const v = (u.searchParams.get('v') || '').toUpperCase(), id = (u.searchParams.get('id') || '').toUpperCase();
      return json(res, await vuelo(/^[A-Z0-9]{3,8}$/.test(v) ? v : '', /^[A-F0-9]{6}$/.test(id) ? id : ''));
    }
    const m = /^\/api\/sala\/([A-Z2-9]{4})(\/eventos)?$/.exec(p);
    if (m && m[2] && req.method === 'GET') {
      const s = sala(m[1]); if (!s) return json(res, { error: 'lleno' }, 503);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
      res.write('retry: 2000\n\n'); if (s.ult) res.write(`data: ${s.ult}\n\n`);
      s.techos.add(res); req.on('close', () => s.techos.delete(res)); return;
    }
    if (m && !m[2] && req.method === 'POST') {
      let b = ''; for await (const c of req) { b += c; if (b.length > 8192) return json(res, { error: 'largo' }, 413); }
      const d = JSON.stringify(JSON.parse(b)), s = salas.get(m[1]);
      if (!s) return json(res, { techos: 0 });
      s.t = Date.now(); if (d !== s.ult) { s.ult = d; for (const r of s.techos) r.write(`data: ${d}\n\n`); }
      return json(res, { techos: s.techos.size });
    }
    const f = p === '/' || p === '/techo' ? 'index.html' : p.slice(1);
    if (!ARCHIVOS.has(f)) return json(res, { error: 'no existe' }, 404);
    res.writeHead(200, { 'content-type': TIPOS[path.extname(f)], 'cache-control': f === 'index.html' ? 'no-cache' : 'public, max-age=86400' });
    fs.createReadStream(path.join(__dirname, f)).pipe(res);
  } catch (e) { console.error(req.url.split('?')[0], e.message); if (!res.headersSent) json(res, { error: 'sin datos' }, e instanceof SyntaxError ? 400 : 502); }
});
servidor.listen(PUERTO, () => console.log('Techo de cristal en http://localhost:' + PUERTO));
