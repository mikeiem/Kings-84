// Collects Los Angeles Kings skater data into data/*.json for the web page.
//   node scripts/update.mjs                    refresh the current season
//   node scripts/update.mjs --force            refresh even if no new game has finished
//   node scripts/update.mjs --season 20112012  (re)build one past season
// No dependencies. Needs Node 20 or newer.
//
// Sources
//   api-web.nhle.com        schedule, results, rosters, official player game logs
//   nhl.com htmlreports     official Event Summary per game: EV/PP/SH ice time, hits, blocks, face-offs...
//   moneypuck.com           individual expected goals, on-ice xG share, shift start zones (season level)
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const TEAM = 'LAK', TEAM_NAME = 'LOS ANGELES KINGS', REGULAR = 2;
const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const CACHE = process.env.CACHE_DIR || '';           // optional, used for bulk back-fills
const API = 'https://api-web.nhle.com/v1';
const UA = 'Mozilla/5.0 (compatible; hockey-stats-page)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf('--' + n); return i < 0 ? null : args[i + 1] ?? true; };

// Column order of every row in player.log. The page reads this from the file, so keep names stable.
const COLS = ['gid', 'g', 'a', 'p', 'pm', 'toi', 'ev', 'pp', 'sh', 'sog', 'shifts', 'ppg', 'ppp', 'shg', 'shp', 'gwg', 'pim', 'hit', 'blk', 'gv', 'tk', 'fw', 'fl', 'att'];
const EXTRA = ['ev', 'pp', 'sh', 'hit', 'blk', 'gv', 'tk', 'fw', 'fl', 'att'];

let requests = 0;
async function get(url, { json = true, cache = false } = {}) {
  const file = CACHE && cache ? path.join(CACHE, url.replace(/[^\w.-]+/g, '_')) : '';
  if (file) { try { const t = await fs.readFile(file, 'utf8'); return json ? JSON.parse(t) : t; } catch { /* not cached */ } }
  let err;
  for (let n = 0; n < 4; n++) {
    if (n) await sleep(2000 * 3 ** (n - 1));
    try {
      requests++;
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
      if (r.status === 404) throw Object.assign(new Error('404 ' + url), { fatal: true });
      if (!r.ok) throw new Error(r.status + ' ' + url);
      const t = await r.text(), out = json ? JSON.parse(t) : t;
      if (file) { await fs.mkdir(CACHE, { recursive: true }); await fs.writeFile(file, t); }
      await sleep(+process.env.DELAY || 150);
      return out;
    } catch (e) { err = e; if (e.fatal) break; }
  }
  throw err;
}
async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}
const readJSON = async f => { try { return JSON.parse(await fs.readFile(path.join(DATA, f), 'utf8')); } catch { return null; } };
const secs = t => { const m = /^(\d+):(\d\d)$/.exec(t || ''); return m ? m[1] * 60 + +m[2] : null; };
const plain = s => (s || '').normalize('NFD').replace(/[^A-Za-z]/g, '').toUpperCase();
const isFinal = g => g.gameState === 'FINAL' || g.gameState === 'OFF';

/* ---------- parsers ---------- */
function parseGames(sched) {
  return sched.games.filter(g => g.gameType === REGULAR).map(g => {
    const home = g.homeTeam.abbrev === TEAM, us = home ? g.homeTeam : g.awayTeam, them = home ? g.awayTeam : g.homeTeam;
    const done = isFinal(g) && us.score != null, end = g.gameOutcome?.lastPeriodType || 'REG';
    const off = g.gameScheduleState !== 'OK' ? g.gameScheduleState : undefined;   // PPD, SUSP, CNCL, TBD
    return {
      id: g.id, date: g.gameDate, utc: g.startTimeUTC, home, opp: them.abbrev,
      oppName: `${them.placeName?.default || ''} ${them.commonName?.default || ''}`.trim(), done,
      ...(done ? { us: us.score, them: them.score, end, res: us.score > them.score ? 'W' : end === 'REG' ? 'L' : 'OTL' } : {}),
      ...(off ? { off } : {}),
    };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}
// Event Summary report -> [{name, toi, shifts, ev, pp, sh, hit, ...}] for Kings skaters
function parseSummary(html) {
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map(m =>
    [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(c => c[1].replace(/<[^>]+>|&nbsp;/g, '').replace(/&#0?39;/g, "'").trim()));
  const out = []; let ours = false;
  for (const r of rows) {
    if (r.length > 10 && r[1] === 'G' && r[2] === 'A') { ours = r[0].toUpperCase() === TEAM_NAME; continue; }
    if (!ours || r.length !== 25 || r[1] === 'G' || !/^\d+$/.test(r[0]) || secs(r[9]) == null) continue;
    const n = i => +r[i] || 0;
    out.push({ name: r[2], toi: secs(r[9]), shifts: n(10), pp: secs(r[12]), sh: secs(r[13]), ev: secs(r[14]), att: n(15) + n(16) + n(17), hit: n(18), gv: n(19), tk: n(20), blk: n(21), fw: n(22), fl: n(23) });
  }
  return out;
}
function parseCSV(text) {
  const lines = text.trim().split(/\r?\n/), head = lines[0].split(',');
  return lines.slice(1).map(l => { const c = l.split(','); return Object.fromEntries(head.map((h, i) => [h, c[i]])); });
}

/* ---------- one season ---------- */
async function buildSeason(season, { past = false } = {}) {
  const warn = [], year = +String(season).slice(0, 4), old = await readJSON(`season-${season}.json`);
  const cache = past;
  const games = parseGames(await get(`${API}/club-schedule-season/${TEAM}/${season}`, { cache }));
  const done = games.filter(g => g.done), byId = new Map(games.map(g => [g.id, g]));

  let stats = [];
  if (done.length) stats = (await get(`${API}/club-stats/${TEAM}/${season}/${REGULAR}`, { cache })).skaters;
  const roster = new Map();
  const r = await get(`${API}/roster/${TEAM}/${past ? season : 'current'}`, { cache }).catch(e => { warn.push('Roster unavailable: ' + e.message); return {}; });
  for (const p of [...(r.forwards || []), ...(r.defensemen || [])]) roster.set(p.id, p);

  const ids = [...new Set([...stats.map(s => s.playerId), ...roster.keys()])];
  const players = await pool(ids, 3, async id => {
    const s = stats.find(x => x.playerId === id); let b = roster.get(id), land = null;
    if (!b || !past && !b.birthDate) {
      land = await get(`${API}/player/${id}/landing`, { cache }).catch(() => null);
      if (!b) b = land || {};
    }
    const p = {
      id, first: (b.firstName || s?.firstName)?.default || '', last: (b.lastName || s?.lastName)?.default || '',
      pos: s?.positionCode || b.positionCode || b.position, num: b.sweaterNumber ?? null, shoots: b.shootsCatches || null,
      ht: b.heightInInches || null, wt: b.weightInPounds || null, born: b.birthDate || null,
      img: s?.headshot || b.headshot || null, active: roster.has(id),
      team: roster.has(id) ? TEAM : land?.currentTeamAbbrev || null, log: [], other: [],
    };
    let gl;
    try { gl = (await get(`${API}/player/${id}/game-log/${season}/${REGULAR}`, { cache })).gameLog || []; }
    catch (e) { if (s) throw e; gl = []; }
    const elsewhere = {};
    for (const g of gl) {
      if (g.teamAbbrev !== TEAM) {
        const t = elsewhere[g.teamAbbrev] ??= { team: g.teamAbbrev, gp: 0, g: 0, a: 0, p: 0, pm: 0, toi: 0, first: g.gameDate, last: g.gameDate };
        t.gp++; t.g += g.goals; t.a += g.assists; t.p += g.points; t.pm += g.plusMinus; t.toi += secs(g.toi) || 0;
        if (g.gameDate < t.first) t.first = g.gameDate; if (g.gameDate > t.last) t.last = g.gameDate;
        continue;
      }
      if (!byId.has(g.gameId)) { warn.push(`${p.last}: game ${g.gameId} is not on the schedule`); continue; }
      p.log.push({ gid: g.gameId, g: g.goals, a: g.assists, p: g.points, pm: g.plusMinus, toi: secs(g.toi), sog: g.shots, shifts: g.shifts, ppg: g.powerPlayGoals, ppp: g.powerPlayPoints, shg: g.shorthandedGoals, shp: g.shorthandedPoints, gwg: g.gameWinningGoals, pim: g.pim });
    }
    p.other = Object.values(elsewhere);
    p.log.sort((x, y) => byId.get(x.gid).date.localeCompare(byId.get(y.gid).date) || x.gid - y.gid);
    return p;
  });

  // Per-game extras. Keep what is stored, but re-read the newest games: the league corrects them.
  const stored = new Map();
  if (old && !past) for (const p of old.players) for (const row of p.log) {
    const o = Object.fromEntries(old.cols.map((c, i) => [c, row[i]]));
    if (o.ev != null) stored.set(o.gid + ':' + p.id, o);
  }
  const fresh = new Set(done.slice(-3).map(g => g.id));
  const need = done.filter(g => past || fresh.has(g.id) || players.some(p => p.log.some(l => l.gid === g.id && !stored.has(g.id + ':' + p.id))));
  const summaries = new Map();
  await pool(need, 3, async g => {
    const n = String(g.id).slice(4);
    try { summaries.set(g.id, parseSummary(await get(`https://www.nhl.com/scores/htmlreports/${season}/ES${n}.HTM`, { json: false, cache }))); }
    catch (e) { warn.push(`Game report missing for ${g.date} ${g.opp}`); }
  });
  let unmatched = 0; const gaps = new Set();
  for (const p of players) for (const l of p.log) {
    const sum = summaries.get(l.gid), key = l.gid + ':' + p.id;
    let x = null;
    if (sum?.length) {
      const same = sum.filter(s => plain(s.name.split(',')[0]) === plain(p.last));
      x = same.length === 1 ? same[0] : same.find(s => plain(s.name.split(',')[1]).slice(0, 3) === plain(p.first).slice(0, 3)) || same.find(s => s.toi === l.toi)
        || sum.find(s => s.toi === l.toi && s.shifts === l.shifts) || null;
    }
    x ||= stored.get(key) || null;
    if (!x) { unmatched++; gaps.add(l.gid); }
    for (const c of EXTRA) l[c] = x ? x[c] : null;
  }
  if (unmatched) warn.push(`The NHL report has no situational detail (EV, PP and PK time, hits, blocks, face-offs) for ${[...gaps].map(id => byId.get(id)).map(g => `${g.date} ${g.home ? 'vs' : 'at'} ${g.opp}`).join(', ')}`);

  // MoneyPuck season file (optional: the page says so when it is missing)
  let mp = false, mpUsed = null;
  if (done.length) try {
    const rows = parseCSV(await get(`https://moneypuck.com/moneypuck/playerData/seasonSummary/${year}/regular/skaters.csv`, { json: false, cache }));
    const pick = (id, sit) => rows.find(q => +q.playerId === id && q.situation === sit);
    for (const p of players) {
      const all = pick(p.id, 'all'), ev = pick(p.id, '5on5');
      if (!all) continue;
      const f = (o, k) => o && o[k] !== '' && Number.isFinite(+o[k]) ? +o[k] : null;
      p.mp = { gp: f(all, 'games_played'), team: all.team, ixg: f(all, 'I_F_xGoals'), xgp: f(ev, 'onIce_xGoalsPercentage'), cfp: f(ev, 'onIce_corsiPercentage'), oz: f(ev, 'I_F_oZoneShiftStarts'), dz: f(ev, 'I_F_dZoneShiftStarts'), nz: f(ev, 'I_F_neutralZoneShiftStarts') };
      mp = true;
    }
    if (mp) mpUsed = new Date().toISOString();
  } catch (e) { warn.push('MoneyPuck unavailable: ' + e.message); }
  if (!mp && old) for (const p of players) { const o = old.players.find(q => q.id === p.id); if (o?.mp) { p.mp = o.mp; mp = true; mpUsed = old.sources.moneypuck; } }

  // Cross-check: game logs added up must equal the NHL's own season totals.
  const mismatches = [];
  for (const s of stats) {
    const p = players.find(q => q.id === s.playerId), t = k => p.log.reduce((n, l) => n + (l[k] || 0), 0);
    const mine = { gp: p.log.length, g: t('g'), a: t('a'), p: t('p'), pm: t('pm'), sog: t('sog') };
    const nhl = { gp: s.gamesPlayed, g: s.goals, a: s.assists, p: s.points, pm: s.plusMinus, sog: s.shots };
    for (const k in mine) if (mine[k] !== nhl[k]) mismatches.push(`${p.last} ${k}: logs ${mine[k]}, NHL ${nhl[k]}`);
    const avg = t('toi') / (p.log.length || 1);
    if (Math.abs(avg - s.avgTimeOnIcePerGame) > 1) mismatches.push(`${p.last} avg TOI: logs ${avg.toFixed(1)}s, NHL ${s.avgTimeOnIcePerGame.toFixed(1)}s`);
  }

  const out = {
    season, label: `${year}-${year + 1}`, current: !past, cols: COLS,
    updated: new Date().toISOString(),
    sources: { nhl: true, reports: unmatched === 0, moneypuck: mpUsed }, checks: { players: stats.length, mismatches }, warnings: warn,
    games, players: players.sort((a, b) => a.last.localeCompare(b.last)).map(p => ({ ...p, log: p.log.map(l => COLS.map(c => l[c] ?? null)) })),
  };
  await save(out, old);
  console.log(`${out.label}: ${done.length}/${games.length} games, ${players.length} players, ${mismatches.length} mismatches, ${warn.length} warnings, ${requests} requests so far`);
  for (const w of [...mismatches, ...warn].slice(0, 12)) console.log('   ' + w);
  return out;
}

/* ---------- files ---------- */
const hash = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
const content = o => JSON.stringify({ ...o, updated: 0, sources: 0 });
async function save(out, old) {
  await fs.mkdir(DATA, { recursive: true });
  out.changed = !old || content({ ...old, changed: 0 }) !== content({ ...out, changed: 0 });
  const { changed, ...file } = out;
  if (changed) await fs.writeFile(path.join(DATA, `season-${out.season}.json`), JSON.stringify(file));
}
function record(games) {
  const n = r => games.filter(g => g.res === r).length;
  return { gp: games.filter(g => g.done).length, w: n('W'), l: n('L'), otl: n('OTL') };
}
async function writeMeta() {
  const now = new Date().toISOString(), files = (await fs.readdir(DATA)).filter(f => /^season-\d{8}\.json$/.test(f)).sort().reverse(), seasons = [], people = new Map();
  for (const f of files) {
    const t = await fs.readFile(path.join(DATA, f), 'utf8'), s = JSON.parse(t);
    seasons.push({ id: s.season, label: s.label, file: f, v: hash(t), updated: s.updated, scheduled: s.games.filter(g => g.off !== 'CNCL').length, ...record(s.games) });
    // Season totals with the Kings, for the historical pages.
    const at = Object.fromEntries(s.cols.map((c, i) => [c, i]));
    for (const p of s.players) {
      if (!p.log.length) continue;
      const sum = c => p.log.reduce((n, l) => n + (l[at[c]] || 0), 0), timed = p.log.filter(l => l[at.toi] != null).length;
      const who = people.get(p.id) || { id: p.id, first: p.first, last: p.last, pos: p.pos, s: [] };
      who.s.push([s.season, p.log.length, sum('g'), sum('a'), sum('p'), sum('pm'), timed ? Math.round(sum('toi') / timed) : null, sum('sog')]);
      people.set(p.id, who);
    }
  }
  const history = JSON.stringify({ cols: ['season', 'gp', 'g', 'a', 'p', 'pm', 'toi', 'sog'], players: [...people.values()].sort((a, b) => a.last.localeCompare(b.last)) });
  await fs.writeFile(path.join(DATA, 'history.json'), history);
  await fs.writeFile(path.join(DATA, 'meta.json'), JSON.stringify({ checked: now, history: hash(history), seasons }, null, 1));
}

/* ---------- main ---------- */
const one = opt('season');
if (one) {
  for (const s of String(one).split(',')) await buildSeason(+s, { past: !args.includes('--current') });
} else {
  const sched = await get(`${API}/club-schedule-season/${TEAM}/now`), season = sched.currentSeason || sched.games[0].season;
  const old = await readJSON(`season-${season}.json`);
  const doneNow = parseGames(sched).filter(g => g.done).length, doneOld = old ? old.games.filter(g => g.done).length : -1;
  const hour = new Date().getUTCHours(), daily = hour >= 16 && hour <= 18;
  // A new final game, or the once-a-day pass that picks up stat corrections, roster moves and schedule changes.
  if (args.includes('--force') || doneNow !== doneOld || daily) await buildSeason(season);
  else console.log(`No new final game (${doneNow} played).`);
}
await writeMeta();
