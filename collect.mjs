// Collects public data into commons.db (SQLite) and writes data/latest.json for the map.
// Needs Node 22.13 or newer and no packages. Run: node collect.mjs
// Each source is independent: when one fails, its earlier data stays and the failure is recorded in the run table.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';

const HOSPITAL_PLACES_PER_RUN = Number(process.env.HOSPITAL_PLACES_PER_RUN ?? 4); // Overpass is run by volunteers: keep this low
const HOSPITAL_PAUSE_MS = 20000;
const HOSPITAL_RECHECK_DAYS = 30;
const RADIUS_KM = 50;
const NEAR_PROJECT_KM = 600;
const PROJECTS_PER_RUN = Number(process.env.PROJECTS_PER_RUN ?? 40);
const HISTORY_DAYS = 90; // earthquakes given to the map's timeline
const ARCHIVE_FROM = 2001; // GDACS lists nothing earlier
const ARCHIVE_EVERY_HOURS = 20, ARCHIVE_RECHECK_DAYS = 120; // once a day, look again at recent months: GDACS corrects them
const EVENT_KEEP_HOURS = 48; // an event leaves the map this long after its source stops listing it

const now = new Date().toISOString();
const db = new DatabaseSync(new URL('commons.db', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
db.exec(`
CREATE TABLE IF NOT EXISTS event(id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, alert TEXT, date TEXT, lat REAL NOT NULL, lon REAL NOT NULL,
  severity TEXT, url TEXT, source TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS quake(id TEXT PRIMARY KEY, time TEXT NOT NULL, magnitude REAL, place TEXT, lat REAL NOT NULL, lon REAL NOT NULL);
CREATE TABLE IF NOT EXISTS project(id INTEGER PRIMARY KEY, name TEXT, priority TEXT, lat REAL NOT NULL, lon REAL NOT NULL,
  percent_mapped REAL, percent_validated REAL, checked TEXT, last_seen TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hospital(event_id TEXT NOT NULL REFERENCES event(id) ON DELETE CASCADE, osm_id TEXT NOT NULL, name TEXT, lat REAL NOT NULL, lon REAL NOT NULL,
  has_phone INTEGER NOT NULL, has_beds INTEGER NOT NULL, has_emergency INTEGER NOT NULL, PRIMARY KEY(event_id, osm_id));
CREATE TABLE IF NOT EXISTS hospital_check(event_id TEXT PRIMARY KEY REFERENCES event(id) ON DELETE CASCADE, checked TEXT NOT NULL, found INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS weather(event_id TEXT PRIMARY KEY REFERENCES event(id) ON DELETE CASCADE, at TEXT NOT NULL, temperature_c REAL, wind_kmh REAL, rain_mm REAL);
CREATE TABLE IF NOT EXISTS run(id INTEGER PRIMARY KEY, started TEXT NOT NULL, source TEXT NOT NULL, ok INTEGER NOT NULL, records INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS event_change(event_id TEXT NOT NULL REFERENCES event(id) ON DELETE CASCADE, at TEXT NOT NULL, alert TEXT, severity TEXT, PRIMARY KEY(event_id, at));
CREATE TABLE IF NOT EXISTS past_event(id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, alert TEXT, started TEXT NOT NULL, ended TEXT, lat REAL NOT NULL, lon REAL NOT NULL,
  severity TEXT, country TEXT, iso3 TEXT, glide TEXT);
CREATE TABLE IF NOT EXISTS past_year(year INTEGER PRIMARY KEY, checked TEXT NOT NULL);
`);
// GDACS writes 'Magnitude 0' for events that have no magnitude, such as floods
for (const table of ['event', 'event_change']) db.exec(`UPDATE ${table} SET severity='' WHERE severity='Magnitude 0'`);
for (const [table, column, type] of [['event', 'started', 'TEXT'], ['quake', 'depth_km', 'REAL']])
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);

const sleep = ms => new Promise(done => setTimeout(done, ms));
async function getJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { 'User-Agent': 'public-data-collector/1.0', ...options.headers }, signal: AbortSignal.timeout(40000) });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return response.status === 204 ? null : response.json(); // 204: nothing found
}
const text = value => String(value ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const severityOf = p => text(p.severitydata?.severitytext).replace(/^Magnitude 0$/, '');
const round = (value, digits) => Number(Number(value).toFixed(digits));
const place = (lat, lon) => { if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('Bad coordinates'); return [round(lat, 4), round(lon, 4)]; };
function km(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180, a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}
let failures = 0;
async function collect(source, work) {
  let ok = 1, records = null, note = null;
  try { records = await work(); if (typeof records === 'object') ({ records, note } = records); }
  catch (error) { ok = 0; failures++; note = String(error.message).slice(0, 200); }
  db.prepare('INSERT INTO run(started, source, ok, records, note) VALUES(?,?,?,?,?)').run(now, source, ok, records, note);
  console.log(ok ? 'ok    ' : 'FAILED', source, records ?? '', note ?? '');
}
// Writes one source's rows together, so a failure half way leaves the earlier data as it was.
function save(rows, write) {
  if (!rows.length) throw new Error('The source returned nothing');
  db.exec('BEGIN');
  try { rows.forEach(write); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
  return rows.length;
}
const upsertEvent = db.prepare(`INSERT INTO event(id, type, name, alert, date, lat, lon, severity, url, source, first_seen, last_seen, started) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, alert=excluded.alert, date=excluded.date,
  lat=excluded.lat, lon=excluded.lon, severity=excluded.severity, url=excluded.url, last_seen=excluded.last_seen, started=excluded.started`);
// Every change of alert level or severity is kept, so a place's story can be followed over time.
const lastChange = db.prepare('SELECT alert, severity FROM event_change WHERE event_id=? ORDER BY at DESC LIMIT 1'), putChange = db.prepare('INSERT OR REPLACE INTO event_change VALUES(?,?,?,?)');
const putEvent = { run(...v) { upsertEvent.run(...v); const [id, , , alert, , , , severity] = v, was = lastChange.get(id); if (!was || was.alert !== alert || was.severity !== severity) putChange.run(id, now, alert, severity); } };
const utc = value => { const d = new Date(/[Zz]|[+-]\d\d:?\d\d$/.test(value ?? '') ? value : value + 'Z'); return Number.isNaN(+d) ? null : d.toISOString(); };

const gdacs = collect('GDACS', async () => {
  const data = await getJson('https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP');
  return save(data.features.filter(f => f.properties.eventtype !== 'DR'), f => {
    const p = f.properties, [lat, lon] = place(f.geometry.coordinates[1], f.geometry.coordinates[0]);
    putEvent.run(p.eventtype + p.eventid, p.eventtype, text(p.name), p.alertlevel ?? null, String(p.todate ?? '').slice(0, 10), lat, lon, severityOf(p), p.url?.report ?? null, 'GDACS', now, now, utc(p.fromdate));
  });
});
const eonet = collect('NASA EONET', async () => {
  const data = await getJson('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=volcanoes&limit=60');
  return save(data.events.filter(e => typeof e.geometry.at(-1)?.coordinates[0] === 'number'), e => {
    const g = e.geometry.at(-1), [lat, lon] = place(g.coordinates[1], g.coordinates[0]);
    putEvent.run(e.id, 'VO', text(e.title), 'Watch', g.date.slice(0, 10), lat, lon, 'Active volcano', e.sources[0]?.url ?? e.link, 'NASA EONET', now, now, utc(e.geometry[0].date));
  });
});
const usgs = collect('USGS', async () => {
  // The first run, or one after a long gap, asks for the whole history; the others only for the last week.
  const { oldest, newest, bare } = db.prepare('SELECT min(time) AS oldest, max(time) AS newest, sum(depth_km IS NULL) AS bare FROM quake').get(), ago = days => new Date(Date.now() - days * 864e5).toISOString();
  const full = !oldest || bare || oldest > ago(HISTORY_DAYS - 2) || newest < ago(6);
  const data = await getJson(full ? `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minmagnitude=4.5&starttime=${ago(HISTORY_DAYS).slice(0, 10)}` : 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson');
  const put = db.prepare(`INSERT INTO quake(id, time, magnitude, place, lat, lon, depth_km) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET depth_km=excluded.depth_km, magnitude=excluded.magnitude, place=excluded.place, lat=excluded.lat, lon=excluded.lon`);
  return save(data.features, f => { const [lat, lon] = place(f.geometry.coordinates[1], f.geometry.coordinates[0]); put.run(f.id, new Date(f.properties.time).toISOString(), f.properties.mag, text(f.properties.place), lat, lon, round(f.geometry.coordinates[2] ?? 0, 1)); });
});
let front = [];
const hot = collect('HOT Tasking Manager', async () => {
  const data = await getJson('https://tasking-manager-production-api.hotosm.org/api/v2/projects/');
  const put = db.prepare(`INSERT INTO project(id, priority, lat, lon, last_seen) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET priority=excluded.priority, lat=excluded.lat, lon=excluded.lon, last_seen=excluded.last_seen`);
  const count = save(data.mapResults.features, f => { const [lat, lon] = place(f.geometry.coordinates[1], f.geometry.coordinates[0]); put.run(f.properties.projectId, f.properties.priority ?? null, lat, lon, now); });
  const name = db.prepare('UPDATE project SET name=?, percent_mapped=?, percent_validated=?, checked=? WHERE id=?');
  front = data.results.slice(0, 8).map(r => r.projectId);
  data.results.forEach(r => name.run(text(r.name), r.percentMapped ?? null, r.percentValidated ?? null, now, r.projectId));
  return count;
});
await Promise.all([gdacs, eonet, usgs, hot]);

// Past disasters. All orange and red alerts, and green ones for floods, storms, volcanoes and droughts.
// Green earthquakes are left out (USGS lists them better) and so are green wildfires (one to two thousand a month).
const archiveRun = db.prepare("SELECT max(started) AS at FROM run WHERE source='GDACS archive' AND ok=1").get().at;
if (!archiveRun || archiveRun < new Date(Date.now() - ARCHIVE_EVERY_HOURS * 3600e3).toISOString()) await collect('GDACS archive', async () => {
  const put = db.prepare(`INSERT INTO past_event VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, alert=excluded.alert, started=excluded.started, ended=excluded.ended,
    lat=excluded.lat, lon=excluded.lon, severity=excluded.severity, country=excluded.country, iso3=excluded.iso3, glide=excluded.glide`);
  const bad = new Set(); // records whose place or date can't be right, such as a latitude of 124: left out and counted
  const fetchRange = async (from, to) => {
    const found = [];
    for (const query of ['eventlist=EQ;FL;TC;VO;WF;DR&alertlevel=orange;red', 'eventlist=FL;TC;VO;DR&alertlevel=green'])
      for (let page = 1; ; page++) {
        const features = (await getJson(`https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?${query}&fromDate=${from}&toDate=${to}&pagesize=100&pagenumber=${page}`))?.features ?? [];
        found.push(...features);
        await sleep(300);
        if (features.length < 100) break;
        if (page === 50) throw new Error(`More than 5,000 events from ${from} to ${to}`);
      }
    if (found.length) save(found, f => {
      const p = f.properties, started = utc(p.fromdate);
      let lat, lon;
      try { [lat, lon] = place(f.geometry.coordinates[1], f.geometry.coordinates[0]); if (!started) throw new Error('No start date'); } catch { bad.add(p.eventtype + p.eventid); return; }
      put.run(p.eventtype + p.eventid, p.eventtype, text(p.name), p.alertlevel ? p.alertlevel[0].toUpperCase() + p.alertlevel.slice(1).toLowerCase() : null, started, utc(p.todate), lat, lon, severityOf(p), text(p.country), p.iso3 || null, p.glide || null);
    });
    return found.length;
  };
  const today = now.slice(0, 10), done = new Set(db.prepare('SELECT year FROM past_year').all().map(r => r.year)), mark = db.prepare('INSERT INTO past_year VALUES(?,?)');
  // Each finished year is marked, so a run that stops half way goes on from there.
  for (let year = ARCHIVE_FROM; year < now.slice(0, 4); year++) if (!done.has(year)) { await fetchRange(`${year}-01-01`, `${year}-12-31`); mark.run(year, now); }
  const first = !db.prepare('SELECT 1 FROM past_event WHERE started >= ? AND started < ?').get(`${now.slice(0, 4)}-01-01`, new Date(Date.now() - (ARCHIVE_RECHECK_DAYS + 10) * 864e5).toISOString());
  const recent = new Date(Date.now() - ARCHIVE_RECHECK_DAYS * 864e5).toISOString().slice(0, 10), yearStart = `${now.slice(0, 4)}-01-01`;
  return { records: await fetchRange(first && yearStart < recent ? yearStart : recent, today), note: `${db.prepare('SELECT count(*) AS n FROM past_event').get().n} in the archive${bad.size ? `, left out for a bad place or date: ${[...bad].join(' ')}` : ''}` };
});

const expired = new Date(Date.now() - EVENT_KEEP_HOURS * 3600e3).toISOString();
const current = () => db.prepare('SELECT * FROM event WHERE last_seen >= ?').all(expired);
const projects = db.prepare('SELECT * FROM project WHERE last_seen=(SELECT max(last_seen) FROM project)').all();
const nearest = e => projects.map(p => [p.id, Math.round(km(e.lat, e.lon, p.lat, p.lon))]).filter(p => p[1] < NEAR_PROJECT_KM).sort((a, b) => a[1] - b[1]).slice(0, 3);

await collect('HOT project details', async () => {
  const stale = new Date(Date.now() - 7 * 864e5).toISOString(), byId = new Map(projects.map(p => [p.id, p]));
  // projects near current events first, then the rest in turn
  const near = new Set(current().flatMap(e => nearest(e).map(p => p[0]))), wanted = [...byId.keys()].filter(id => !byId.get(id).checked || byId.get(id).checked < stale)
    .sort((a, b) => near.has(b) - near.has(a) || String(byId.get(a).checked ?? '').localeCompare(String(byId.get(b).checked ?? '')) || a - b).slice(0, PROJECTS_PER_RUN);
  const put = db.prepare('UPDATE project SET name=?, percent_mapped=?, percent_validated=?, checked=? WHERE id=?');
  let done = 0, missing = 0;
  for (const id of wanted) {
    try { const r = await getJson(`https://tasking-manager-production-api.hotosm.org/api/v2/projects/${id}/queries/summary/`); put.run(text(r.name), r.percentMapped ?? null, r.percentValidated ?? null, now, id); done++; }
    catch (error) { if (error.status === 429 || !error.status) throw error; missing++; put.run(byId.get(id).name, byId.get(id).percent_mapped, byId.get(id).percent_validated, now, id); }
    await sleep(300);
  }
  return { records: done, note: missing ? `${missing} projects gave no summary` : null };
});

await collect('OpenStreetMap hospitals', async () => {
  const recheck = new Date(Date.now() - HOSPITAL_RECHECK_DAYS * 864e5).toISOString();
  const checked = new Map(db.prepare('SELECT event_id, checked FROM hospital_check').all().map(r => [r.event_id, r.checked]));
  const alert = { Red: 0, Orange: 1 }, type = { EQ: 0, FL: 1, TC: 1, VO: 2, WF: 3 };
  const wanted = current().filter(e => !checked.has(e.id) || checked.get(e.id) < recheck)
    .sort((a, b) => (alert[a.alert] ?? 2) - (alert[b.alert] ?? 2) || nearest(b).length - nearest(a).length || (type[a.type] ?? 4) - (type[b.type] ?? 4) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id)).slice(0, HOSPITAL_PLACES_PER_RUN);
  const clear = db.prepare('DELETE FROM hospital WHERE event_id=?'), put = db.prepare('INSERT OR IGNORE INTO hospital VALUES(?,?,?,?,?,?,?,?)');
  const mark = db.prepare('INSERT INTO hospital_check VALUES(?,?,?) ON CONFLICT(event_id) DO UPDATE SET checked=excluded.checked, found=excluded.found');
  let places = 0, tried = 0, skipped = 0;
  for (const e of wanted) {
    if (tried++) await sleep(HOSPITAL_PAUSE_MS);
    let data;
    try {
      data = await getJson('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: `[out:json][timeout:25];nwr[amenity=hospital](around:${RADIUS_KM * 1000},${e.lat},${e.lon});out center tags;` }) });
      if (data.remark) throw new Error(`Incomplete answer: ${data.remark}`); // a timeout looks like "no hospitals" unless this is checked
    } catch (error) {
      // Too many requests: stop at once. Anything else: one slow place must not block the others, but two in a row means the server is busy.
      if (error.status === 429 || ++skipped === 2) throw new Error(`${error.message}; stopped after ${places} of ${wanted.length} places`);
      continue;
    }
    skipped = 0;
    const found = data.elements.filter(x => Number.isFinite(x.lat ?? x.center?.lat));
    db.exec('BEGIN');
    clear.run(e.id);
    for (const x of found) { const t = x.tags ?? {}; put.run(e.id, x.type[0] + x.id, text(t['name:en'] || t.name), round(x.lat ?? x.center.lat, 4), round(x.lon ?? x.center.lon, 4), Number(!!(t.phone || t['contact:phone'])), Number(!!(t.beds || t['capacity:beds'] || t.capacity)), Number(!!t.emergency)); }
    mark.run(e.id, now, found.length);
    db.exec('COMMIT');
    places++;
  }
  return { records: places, note: 'places checked' };
});

await collect('Open-Meteo', async () => {
  const wanted = db.prepare('SELECT e.* FROM event e JOIN hospital_check h ON h.event_id=e.id WHERE e.last_seen >= ? ORDER BY e.last_seen DESC, e.id LIMIT 90').all(expired);
  if (!wanted.length) return 0;
  const data = [await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${wanted.map(e => e.lat)}&longitude=${wanted.map(e => e.lon)}&current=temperature_2m,wind_speed_10m,precipitation`)].flat();
  if (data.length !== wanted.length) throw new Error('Weather answer does not match the places asked for');
  const put = db.prepare('INSERT INTO weather VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET at=excluded.at, temperature_c=excluded.temperature_c, wind_kmh=excluded.wind_kmh, rain_mm=excluded.rain_mm');
  return save(wanted, (e, i) => { const c = data[i].current; put.run(e.id, now, c.temperature_2m, c.wind_speed_10m, c.precipitation); });
});

db.exec('DELETE FROM run WHERE id <= (SELECT max(id) FROM run) - 500');
db.prepare("DELETE FROM quake WHERE time < ?").run(new Date(Date.now() - 365 * 864e5).toISOString());

// data/latest.json: the short form the map reads. Hospitals are nearest first.
const history = db.prepare('SELECT at, alert, severity FROM event_change WHERE event_id=? ORDER BY at');
const hospitals = db.prepare('SELECT * FROM hospital WHERE event_id=?'), checks = new Map(db.prepare('SELECT * FROM hospital_check').all().map(r => [r.event_id, r])), weather = new Map(db.prepare('SELECT * FROM weather').all().map(r => [r.event_id, r]));
const ev = current().sort((a, b) => a.id.localeCompare(b.id)).map(e => {
  const out = { id: e.id, t: e.type, n: e.name, a: e.alert, d: e.date, st: e.started, la: e.lat, lo: e.lon, s: e.severity, u: e.url, src: e.source, p: nearest(e) }, check = checks.get(e.id), w = weather.get(e.id);
  if (check) { out.ht = check.found; out.hc = check.checked; out.h = hospitals.all(e.id).sort((a, b) => km(e.lat, e.lon, a.lat, a.lon) - km(e.lat, e.lon, b.lat, b.lon)).slice(0, 120).map(h => [h.osm_id, h.lat, h.lon, h.name.slice(0, 70), h.has_phone, h.has_beds, h.has_emergency]); }
  const changes = history.all(e.id);
  if (changes.length > 1) out.ch = changes.map(c => [c.at, c.alert, c.severity]);
  if (w) out.w = [w.temperature_c, w.wind_kmh, w.rain_mm];
  return out;
});
const used = new Set([...front, ...ev.flatMap(e => e.p.map(p => p[0]))]);
const names = Object.fromEntries(projects.filter(p => p.name && (used.has(p.id) || p.percent_mapped < 100)).map(p => [p.id, [p.name.slice(0, 90), p.percent_mapped, p.percent_validated]]));
const status = Object.fromEntries(db.prepare('SELECT source, max(CASE WHEN ok=1 THEN started END) AS last_ok FROM run GROUP BY source ORDER BY source').all().map(r => [r.source, r.last_ok]));
mkdirSync(new URL('data/', import.meta.url), { recursive: true });
writeFileSync(new URL('data/latest.json', import.meta.url), JSON.stringify({ at: now, status, ev, proj: projects.map(p => [p.id, round(p.lat, 2), round(p.lon, 2), p.priority]), names,
  q: db.prepare('SELECT lat, lon, magnitude FROM quake WHERE time >= ? ORDER BY time DESC').all(new Date(Date.now() - 7 * 864e5).toISOString()).map(q => [round(q.lat, 1), round(q.lon, 1), q.magnitude]),
  // the timeline: latitude, longitude, magnitude, minutes since 1970, depth in km
  qh: db.prepare('SELECT * FROM quake WHERE time >= ? ORDER BY time').all(new Date(Date.now() - HISTORY_DAYS * 864e5).toISOString()).map(q => [round(q.lat, 2), round(q.lon, 2), q.magnitude, Math.round(Date.parse(q.time) / 6e4), q.depth_km]), front }));
// The same data as plain files with fixed names, for spreadsheets, R and Python.
const KIND = { EQ: 'Earthquake', FL: 'Flood', TC: 'Storm', VO: 'Volcano', WF: 'Wildfire', DR: 'Drought' };
const cell = v => { v = v ?? ''; if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) v = "'" + v; v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const csv = (name, rows) => { if (rows.length) writeFileSync(new URL(`data/${name}.csv`, import.meta.url), [Object.keys(rows[0]), ...rows.map(Object.values)].map(r => r.map(cell).join(',')).join('\n') + '\n'); };
csv('events-now', ev.map(e => ({ id: e.id, kind: KIND[e.t], name: e.n, alert: e.a, started_utc: e.st, last_update: e.d, latitude: e.la, longitude: e.lo, severity: e.s, hospitals_within_50_km: e.ht, source: e.src, report: e.u })));
csv('past-disasters', db.prepare('SELECT * FROM past_event ORDER BY started, id').all().map(e => ({ id: e.id, kind: KIND[e.type], name: e.name, alert: e.alert, started_utc: e.started, ended_utc: e.ended, latitude: e.lat, longitude: e.lon,
  severity: e.severity, country: e.country, iso3: e.iso3, glide: e.glide, report: `https://www.gdacs.org/report.aspx?eventid=${e.id.slice(2)}&eventtype=${e.type}` })));
csv('earthquakes', db.prepare('SELECT id, time AS time_utc, magnitude, depth_km, place, lat AS latitude, lon AS longitude FROM quake ORDER BY time, id').all());
csv('hospitals', db.prepare('SELECT h.*, e.name AS event_name FROM hospital h JOIN event e ON e.id=h.event_id ORDER BY h.event_id, h.osm_id').all().map(h => ({ osm_id: h.osm_id, name: h.name, latitude: h.lat, longitude: h.lon, has_phone: h.has_phone, has_beds: h.has_beds,
  has_emergency: h.has_emergency, near_event: h.event_id, near_event_name: h.event_name, openstreetmap: `https://www.openstreetmap.org/${{ n: 'node', w: 'way', r: 'relation' }[h.osm_id[0]]}/${h.osm_id.slice(1)}` })));
csv('mapping-projects', projects.map(p => ({ id: p.id, name: p.name, priority: p.priority, latitude: p.lat, longitude: p.lon, percent_mapped: p.percent_mapped, percent_validated: p.percent_validated, checked: p.checked, page: `https://tasks.hotosm.org/projects/${p.id}` })));
db.exec('VACUUM');
db.close();
console.log(`${ev.length} current events, ${ev.filter(e => e.h).length} with a hospital check, ${failures} sources failed`);
if (failures >= 4) process.exitCode = 1; // most sources down: show the scheduled run as failed
