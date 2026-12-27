// Techo de cristal: servidor sin dependencias. Necesita Node 18 o superior.
const http = require('http'), fs = require('fs'), path = require('path');
const PUERTO = process.env.PORT || 3000;
const ADSB = process.env.ADSB_URL || 'https://opendata.adsb.fi/api/v3';
const RUTAS = process.env.RUTAS_URL || 'https://api.adsbdb.com/v0';
const METEO = process.env.METEO_URL || 'https://api.open-meteo.com/v1/forecast';
const AURORA = process.env.AURORA_URL || 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg' };
const ARCHIVOS = new Set(['index.html', 'astronomy.js', 'qrcode.js', 'cielo.json', 'estrellas.csv', 'polvo.csv', 'fichas.csv', 'satellite.min.js', 'luna.jpg', 'relieve.jpg', 'climas.png', 'gas.jpg', ...['figtree-latin-400', 'figtree-latin-600', 'b612-latin-400', 'b612-latin-700', 'marcellus-latin-400', 'alegreya-latin-500', 'space-grotesk-latin-500', 'space-grotesk-latin-700'].map(n => 'letras/' + n + '-normal.woff2'), ...['lluvia', 'lluvia2', 'lluvia3', 'lona', 'lona2', 'hojas', 'mar', 'mar2', 'mar3', 'lago', 'rio', 'rio2', 'rio3', 'cascada', 'hoguera', 'hoguera2', 'hoguera3', 'grillos', 'grillos2', 'grillos3', 'viento', 'arboles', 'ventisca', 'selva', 'selva2', 'selva3', 'pajaros', 'pajaros2', 'pajaros3', 'pajaros4', 'buho', 'lobo', 'ranas', 'truenos', 'ballena', 'gaviotas', 'carpintero', 'cuervos'].map(n => 'sonido/' + n + '.mp3')]);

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
async function trae(url, como = 'json', ms = 9000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'user-agent': 'techo-de-cristal (uso personal)' } });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.estado = r.status; throw e; }
  return r[como]();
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
      mat: String(a.r || '').slice(0, 12), t: String(a.t || '').slice(0, 5), mil: a.dbFlags & 1 ? 1 : undefined, anno: /^\d{4}$/.test(a.year) ? String(a.year) : '', vv: +(a.baro_rate ?? a.geom_rate ?? 0) * 0.00508,
      alt: +(a.alt_baro ?? a.alt_geom) * 0.0003048, v: Math.round(a.gs * 1.852), tr: +(a.track ?? 0), hace: Math.min(60, +(a.seen_pos ?? 0))
    }));
  return { en, av };
})).then(d => ({ av: d.av.map(a => ({ ...a, hace: a.hace + (Date.now() - d.en) / 1000 })) }));

const nubes = (lat, lon) => recuerda(`n${lat},${lon}`, 600000, async () => {
  const c = (await trae(`${METEO}?latitude=${lat}&longitude=${lon}&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_speed_10m,wind_direction_10m`)).current;
  const l = c.cloud_cover_low / 100, m = c.cloud_cover_mid / 100;
  return { total: c.cloud_cover, lo: l, mi: m, b: 1 - (1 - l) * (1 - m), a: c.cloud_cover_high / 100, v: Math.max(8, c.wind_speed_10m * 1.5), d: c.wind_direction_10m };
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
// la casilla con más aurora entre las que están a oscuras
const auroraMax = async () => {
  const d = new Date(), n = (d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5, g = Math.PI / 180, de = -23.44 * Math.cos((n + 10) / 365.25 * 2 * Math.PI) * g, h = d.getUTCHours() + d.getUTCMinutes() / 60;
  let b = null;
  for (const [k, v] of await rejilla()) {
    const lo = Math.round(k / 1000), la = k - lo * 1000; if (Math.abs(la) > 80 || (b && v <= b.v)) continue;
    const a = Math.sin(la * g) * Math.sin(de) + Math.cos(la * g) * Math.cos(de) * Math.cos(((h - 12) * 15 + lo) * g);
    if (a < -0.21) b = { lat: la, lon: lo > 180 ? lo - 360 : lo, v };
  }
  return b || {};
};
const intenta = async url => { try { return (await trae(url)).response || {}; } catch (e) { if (e.estado === 404 || e.estado === 400) return {}; throw e; } };
// ruta y avión: varias fuentes; se elige la que encaja con dónde está y hacia dónde va
const HEX = process.env.HEX_URL || 'https://hexdb.io/api/v1', VRS = process.env.VRS_URL || 'https://vrs-standing-data.adsb.lol/routes';
const calla = p => p.catch(() => null), g2 = Math.PI / 180;
const km = (a, b) => 12742 * Math.asin(Math.min(1, Math.sqrt(Math.sin((b.la - a.la) * g2 / 2) ** 2 + Math.cos(a.la * g2) * Math.cos(b.la * g2) * Math.sin((b.lo - a.lo) * g2 / 2) ** 2)));
const rumbo = (a, b) => Math.atan2(Math.sin((b.lo - a.lo) * g2) * Math.cos(b.la * g2), Math.cos(a.la * g2) * Math.sin(b.la * g2) - Math.sin(a.la * g2) * Math.cos(b.la * g2) * Math.cos((b.lo - a.lo) * g2));
const aeropuerto = c => recuerda('p' + c, 30 * 24 * 3600e3, async () => { const x = await trae(`${HEX}/airport/icao/${c}`); if (!isFinite(x.latitude)) throw new Error('sin aeropuerto'); return { c: x.airport.replace(/ (International )?Airport$/, ''), i: x.iata, la: x.latitude, lo: x.longitude }; });
const rutas = v => recuerda('r' + v, 3 * 3600e3, async () => {
  const [a, h, s] = await Promise.all([calla(intenta(`${RUTAS}/callsign/${v}`)), calla(trae(`${HEX}/route/icao/${v}`)), calla(trae(`${VRS}/${v.slice(0, 2)}/${v}.json`))]), l = [], f = a && a.flightroute, p = x => ({ c: x.municipality || x.name, i: x.iata_code, la: x.latitude, lo: x.longitude });
  if (f && f.origin && f.destination) l.push([p(f.origin), p(f.destination)]);
  if (s && s._airports) { const q = s._airports.map(k => ({ c: k.location || k.name, i: k.iata, la: k.lat, lo: k.lon })); for (let i = 0; i + 1 < q.length; i++) l.push([q[i], q[i + 1]]); }
  if (h && /^[A-Z]{4}(-[A-Z]{4})+$/.test(h.route || '')) { const q = await Promise.all(h.route.split('-').map(c => calla(aeropuerto(c)))); for (let i = 0; i + 1 < q.length; i++) if (q[i] && q[i + 1]) l.push([q[i], q[i + 1]]); }
  const n = {}; for (const r of l) for (const x of r) if (!n[x.i] || (x.c.length < n[x.i].length)) n[x.i] = x.c; for (const r of l) for (const x of r) x.c = n[x.i] || x.c;
  if (!a && !h && !s) throw new Error('sin fuentes'); return { l, cia: f && f.airline && f.airline.name, vuelo: f && (f.callsign_iata || f.callsign) };
});
function encaja(l, y) {
  if (!l.length) return null; if (!y) return { de: l[0][0], a: l[0][1] };
  let b = null; for (const [i, r] of l.entries()) for (const q of [0, 1]) {
    const [d, a] = q ? [r[1], r[0]] : r, D = km(d, a), x = km(y, d), z = km(y, a), des = (x + z - D) / (D + 80); let n = des * 3 + q * .55 + i * .08;
    n += (1 - Math.cos(y.tr * g2 - rumbo(y, a))) * (y.al > 5 && z > 120 ? 1 : .25); if (y.al < 4.5) { if (y.vv > 2 && z < x && z < 90) n += 1.6; if (y.vv < -2 && x < z && x < 90) n += 1.6; }
    if (y.al > 6 && x > 250 && z > 250 && Math.cos(y.tr * g2 - rumbo(y, a)) < 0) continue; // va hacia otro lado
    if (!b || n < b.n) b = { n, de: d, a, p: q || des > .3 ? 1 : undefined, des };
  }
  return !b || b.des > .9 ? null : { de: b.de, a: b.a, p: b.p };
}
const avionF = id => recuerda('h' + id, 24 * 3600e3, async () => {
  const [a, h] = await Promise.all([calla(intenta(`${RUTAS}/aircraft/${id}`)), calla(trae(`${HEX}/aircraft/${id}`))]), p = a && a.aircraft; if (!a && !h) throw new Error('sin fuentes');
  return p ? { modelo: [p.manufacturer, p.type].filter(Boolean).join(' '), duenno: p.registered_owner } : h && h.Type ? { modelo: [h.Manufacturer, h.Type].filter(Boolean).join(' '), duenno: h.RegisteredOwners } : {};
});
const vuelo = async (v, id, y) => {
  const [r, a] = await Promise.all([v ? calla(rutas(v)) : null, id ? calla(avionF(id)) : null]);
  return { ...(a || {}), ...(r ? { cia: r.cia, vuelo: r.vuelo, f: 1, r: encaja(r.l, y) || undefined } : {}) };
};

// ——— horizonte: perfil del terreno real alrededor del sitio, en grados sobre el horizonte ———
const zlib = require('zlib'), RELIEVE = process.env.RELIEVE_URL || 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
function alturas(b) { // PNG de 8 bits → metros
  let p = 8, w = 0, h = 0, n = 3; const d = [];
  while (p < b.length) { const l = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8); if (t === 'IHDR') { w = b.readUInt32BE(p + 8); h = b.readUInt32BE(p + 12); if (b[p + 16] !== 8 || b[p + 20] || ![2, 6].includes(b[p + 17])) throw new Error('png'); n = b[p + 17] === 6 ? 4 : 3; } else if (t === 'IDAT') d.push(b.subarray(p + 8, p + 8 + l)); p += 12 + l; }
  const z = zlib.inflateSync(Buffer.concat(d)), s = w * n, o = Buffer.alloc(s * h), r = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { const f = z[y * (s + 1)]; for (let x = 0; x < s; x++) {
    const v = z[y * (s + 1) + 1 + x], i = y * s + x, a = x >= n ? o[i - n] : 0, c = y ? o[i - s] : 0, e = y && x >= n ? o[i - s - n] : 0; let q = 0;
    if (f === 1) q = a; else if (f === 2) q = c; else if (f === 3) q = (a + c) >> 1; else if (f === 4) { const g = a + c - e, A = Math.abs(g - a), B = Math.abs(g - c), D = Math.abs(g - e); q = A <= B && A <= D ? a : B <= D ? c : e; }
    o[i] = v + q; } }
  for (let i = 0; i < r.length; i++) r[i] = o[i * n] * 256 + o[i * n + 1] + o[i * n + 2] / 256 - 32768;
  return { w, r };
}
async function mapa(lat, lon, km) {
  const z = Math.max(1, Math.min(13, Math.floor(Math.log2(40075 * Math.cos(lat * g2) / km)))), N = 2 ** z, X = (lon + 180) / 360 * N, Y = (1 - Math.asinh(Math.tan(lat * g2)) / Math.PI) / 2 * N, x0 = Math.floor(X) - 1, y0 = Math.floor(Y) - 1;
  const t = await Promise.all([...Array(9)].map((_, i) => { const x = ((x0 + i % 3) % N + N) % N, y = y0 + (i / 3 | 0); return y < 0 || y >= N ? null : trae(`${RELIEVE}/${z}/${x}/${y}.png`, 'arrayBuffer', 15000).then(b => alturas(Buffer.from(b))); }));
  const px = (i, j) => { const q = t[Math.min(2, Math.max(0, j >> 8)) * 3 + Math.min(2, Math.max(0, i >> 8))]; return q ? q.r[(j & 255) * 256 + (i & 255)] : 0; };
  return (la, lo) => { const a = ((lo + 180) / 360 * N - x0) * 256 - .5, b = ((1 - Math.asinh(Math.tan(la * g2)) / Math.PI) / 2 * N - y0) * 256 - .5, i = Math.floor(a), j = Math.floor(b), u = a - i, w = b - j; return (px(i, j) * (1 - u) + px(i + 1, j) * u) * (1 - w) + (px(i, j + 1) * (1 - u) + px(i + 1, j + 1) * u) * w; };
}
const horizonte = (lat, lon) => recuerda(`z${lat},${lon}`, 30 * 24 * 3600e3, async () => {
  const la = Math.max(-84, Math.min(84, +lat)), lo = +lon, P = [['n', .3, 6, .03], ['m', 6, 28, .12], ['f', 28, 110, .45]], o = {}, c = Math.cos(la * g2); let suelo = null;
  for (const [k, a, b, p] of P) { // de uno en uno, para no llenar la memoria
    const m = await mapa(la, lo, b); if (suelo === null) { suelo = m(la, lo); if (suelo < 0 && suelo > -450 && m(la + .01, lo) < 0 && m(la - .01, lo) < 0 && suelo < -1) suelo = 0; }
    const l = []; for (let i = 0; i < 720; i++) { const s = Math.sin(i / 2 * g2), n = Math.cos(i / 2 * g2); let x = 0; for (let d = a; d < b; d += p) { const h = Math.max(0, m(la + d * n / 111.2, lo + d * s / (111.2 * c))); x = Math.max(x, (h - suelo - 5 - d * d / 14.87 * 1) / (d * 1000)); } l.push(Math.round(Math.atan(x) / g2 * 100)); }
    o[k] = l;
  }
  return { suelo: Math.round(suelo), ...o };
});

// ——— espacio ———
const TLE = process.env.TLE_URL || 'https://celestrak.org/NORAD/elements/gp.php';
const TLE2 = process.env.TLE2_URL || 'https://tle.ivanstanojevic.me/api/tle';
const epoca = l => Date.UTC(2000 + +l.slice(18, 20), 0, 1) + (+l.slice(20, 32) - 1) * 24 * H;
const JPL = process.env.JPL_URL || 'https://ssd.jpl.nasa.gov/api/horizons.api';
const COMETAS = process.env.COMETAS_URL || 'https://www.minorplanetcenter.net/iau/Ephemerides/Comets/Soft00Cmt.txt';
const SOL = process.env.SOL_URL || 'https://sdo.gsfc.nasa.gov/assets/img/latest/latest_512_HMIIC.jpg';
const H = 3600e3, pausa = ms => new Promise(r => setTimeout(r, ms));
const SAT = new Set([25544, 48274, 20580, 25867, 25989, 33053, 38358, 49954, 36395, 25994, 27424, 39084, 49260, 40697, 54743]);
// CelesTrak pide descargar cada grupo como mucho cada dos horas; si un grupo falla se conserva el anterior
const grupos = new Map();
const naves = () => recuerda('naves', 4 * H, async () => {
  for (const q of ['GROUP=stations', 'GROUP=visual', 'GROUP=science', 'GROUP=resource', 'CATNR=54743']) {
    try {
      const l = (await trae(`${TLE}?${q}&FORMAT=tle`, 'text', 6000)).split(/\r?\n/).map(x => x.trimEnd()), o = [];
      for (let i = 0; i < l.length; i++) if (/^1 \d{5}/.test(l[i]) && /^2 /.test(l[i + 1] || '')) {
        const id = +l[i].slice(2, 7); if (SAT.has(id) || q === 'GROUP=visual') o.push([id, l[i], l[i + 1], (l[i - 1] || '').trim().slice(0, 30)]);
      }
      if (o.length) grupos.set(q, o); else throw new Error('sin órbitas');
    } catch (e) { console.error('naves', q, e.message); if (e.name === 'TimeoutError' || e.name === 'TypeError') break; }
  }
  // si CelesTrak no responde a este servidor, copia de las órbitas en otro servicio (la de cada estación, a través de uno de sus módulos)
  if (!grupos.has('GROUP=stations')) {
    const o = (await Promise.allSettled([...SAT].map(id => trae(`${TLE2}/${{ 25544: 49044, 48274: 54216 }[id] || id}`).then(x => [id, x.line1, x.line2, ''])))).flatMap(x => x.value && Math.abs(Date.now() - epoca(x.value[1])) < 20 * 24 * H ? [x.value] : []);
    if (o.length) grupos.set('otro', o);
  }
  const m = new Map(); for (const g of grupos.values()) for (const s of g) if (!m.has(s[0])) m.set(s[0], s);
  if (!m.size) throw new Error('sin órbitas'); return { n: [...m.values()] };
});
// posición de cada sonda vista desde la Tierra, un punto por día; el JPL pide las consultas de una en una
const sondas = () => recuerda('sondas', 12 * H, async () => {
  const d = new Date(Date.now() - 24 * H), f = x => x.toISOString().slice(0, 10), t0 = Date.parse(f(d)), fin = f(new Date(t0 + 5 * 24 * H)), s = [];
  for (const id of [31, 32, 98, 23, 170, 96, 159, 28, 255, 49, 91]) {
    try {
      const u = `${JPL}?format=json&COMMAND='-${id}'&OBJ_DATA='NO'&MAKE_EPHEM='YES'&EPHEM_TYPE='OBSERVER'&CENTER='500@399'&START_TIME='${f(d)}'&STOP_TIME='${fin}'&STEP_SIZE='1d'&QUANTITIES='1,20'&ANG_FORMAT='DEG'&CSV_FORMAT='YES'`;
      const r = (await trae(u, 'json', 15000)).result || '', m = r.match(/\$\$SOE\s*\n([\s\S]*?)\$\$EOE/);
      const p = m && m[1].trim().split('\n').map(l => l.split(',').slice(3, 6).map(Number)); if (p && p.length > 1 && p.every(x => x.every(isFinite))) s.push({ id, f: p }); else throw new Error('sin datos');
    } catch (e) { console.error('sonda', id, e.message); }
    await pausa(150);
  }
  if (!s.length) throw new Error('sin sondas'); return { t0, s };
});
// elementos orbitales de los cometas que podrían llegar a brillar
const cometas = () => recuerda('cometas', 12 * H, async () => {
  const c = [];
  for (const l of (await trae(COMETAS, 'text', 20000)).split(/\r?\n/)) {
    const m = l.match(/^.{5,14}?\s(\d{4})\s+(\d\d)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+\d{8}\s+(-?[\d.]+)\s+([\d.]+)\s+(.*)$/); if (!m) continue;
    const [a, me, dd, q, e, w, O, i, h, k] = m.slice(1, 11).map(Number), T = Date.UTC(a, me - 1, 1) + (dd - 1) * 24 * H;
    if (Math.abs(T - Date.now()) > 420 * 24 * H || q > 4) continue;
    if (h + 5 * Math.log10(Math.max(0.15, Math.abs(q - 1))) + 2.5 * k * Math.log10(q) > 10) continue;
    c.push({ n: m[11].split(/\s{2,}/)[0].trim().slice(0, 40), T, q, e, w, O, i, H: h, k });
  }
  return { c };
});
const sol = () => recuerda('sol', H, async () => Buffer.from(await trae(SOL, 'arrayBuffer', 15000)));

// salas: el móvil escribe, las pantallas del techo escuchan
const salas = new Map();
const sala = c => { let s = salas.get(c); if (!s) { if (salas.size >= 500) return null; salas.set(c, s = { techos: new Set(), ult: null, t: 0 }); } s.t = Date.now(); return s; };
setInterval(() => { for (const [c, s] of salas) { for (const r of s.techos) r.write(': sigo\n\n'); if (!s.techos.size && Date.now() - s.t > 12 * 3600e3) salas.delete(c); } }, 20000).unref();

const json = (res, x, n = 200) => { res.writeHead(n, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(x)); };

const servidor = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    if (p === '/api/salud') return json(res, { ok: true, version: 25 });
    if (p === '/api/aurora-max') return json(res, await auroraMax());
    if (p === '/api/naves') return json(res, await naves());
    if (p === '/api/sondas') return json(res, await sondas());
    if (p === '/api/cometas') return json(res, await cometas());
    if (p === '/api/sol') { const b = await sol(); res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=1800' }); return res.end(b); }
    if (p === '/api/aviones' || p === '/api/horizonte' || p === '/api/nubes' || p === '/api/aurora') {
      const a = u.searchParams.get('lat'), b = u.searchParams.get('lon'), lat = Number(a), lon = Number(b);
      if (!a || !b || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return json(res, { error: 'coordenadas' }, 400);
      if (p === '/api/horizonte') return json(res, await horizonte(lat.toFixed(3), lon.toFixed(3)));
      return json(res, await (p === '/api/nubes' ? nubes : p === '/api/aurora' ? aurora : aviones)(lat.toFixed(2), lon.toFixed(2)));
    }
    if (p === '/api/vuelo') {
      const v = (u.searchParams.get('v') || '').toUpperCase(), id = (u.searchParams.get('id') || '').toUpperCase();
      const n = k => parseFloat(u.searchParams.get(k)), y = { la: n('la'), lo: n('lo'), tr: n('tr') || 0, al: n('al') || 0, vv: n('vv') || 0 };
      return json(res, await vuelo(/^[A-Z0-9]{3,8}$/.test(v) ? v : '', /^[A-F0-9]{6}$/.test(id) ? id : '', isFinite(y.la) && isFinite(y.lo) ? y : null));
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
