// Finds newly launched apps/games that are already in the top charts.
// Uses public store pages/feeds only: no API key, no paid service.
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const CONFIG = {
  maxAgeDays: 90,            // "newly launched" = released within this many days
  countries: ['us', 'in', 'gb', 'ca', 'au', 'de', 'fr', 'es', 'it', 'br', 'mx', 'tr', 'id', 'ph', 'vn', 'th', 'jp', 'kr', 'sa', 'za'],
  genreCountries: ['us', 'in'], // extra per-genre game charts, to catch apps early
  chartSize: 200,
  maxNewLookups: 4000,       // per run; the rest continue on the next run
  parallel: 3,
  pauseMs: 250
};
const DAY = 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const OFFLINE = /\boffline\b|\bno[ -]?(wi-?fi|internet)\b|without (an? )?(wi-?fi|internet)/i;
const NOT_OFFLINE = /(not|n't|cannot|no) (be )?(available|playable|played|play|work|support\w*|used?)( \w+)? offline|(requires?|needs?) (an? )?(\w+ )?(internet|network|online)|(internet|network) connection (is )?(required|needed)/i;
const ONLINE = [
  [/multiplayer|\bpvp\b|\bpubg\b|battle royale|\bmmo|\b(clan|alliance|squad)s?\b|\bco-?op\b|other players|players (around|across|from|all over)|global (server|players|rank)|matchmaking|esports|\bguilds?\b|real[- ]time battle|play with friends online/i, 'online multiplayer'],
  [/chat ?gpt|\bgpt|\bai[- ](powered|chat|generat\w+|assistant|photo|video)|artificial intelligence/i, 'AI features'],
  [/\bvpn\b|live ?stream|\bstreaming\b|live (tv|scores?)|video calls?|short dramas?/i, 'live/streaming content'],
  [/sign (in|up)|log ?in|create an account|cloud (sync|save)/i, 'account or cloud sync']
];
const ONLINE_GENRE = /social|communicat|dating|finance|shopping|news|travel|maps|navigation|food|video players|entertainment|weather|business|medical/i;
const LOCAL_GENRE = /puzzle|arcade|casual|board|card|word|trivia|simulation|action|racing|adventure|music|tools|utilities|education|productivity|personalization|photo|^games?$|family|strategy|role|sports|casino|parenting|art/i;

// Only phone/tablet titles: drop ones that need a PC, console or VR headset to be used.
const OTHER_DEVICE = /(?<!not |n't |never |no )(requires?|needs?|must have) (an? |your )?(\w+ )?(gaming pc|pc|computer|console|xbox|playstation|vr headset|meta quest|oculus)\b|(?<!no )(vr headset|gaming pc|console) (is )?(required|needed)|(stream|play|control|access) (all )?(your )?(pc|console|xbox|playstation|steam|desktop) (games?|library)|\bremote play\b|\bcloud gaming\b|companion app for (the )?(\w+ )?(pc|console|xbox|playstation)/i;
export const needsOtherDevice = text => OTHER_DEVICE.test(text);

// status: offline = strong evidence, likely = guess from genre, online = needs a server, unknown
export function classify({ text = '', genre = '', perms = null }) {
  if (perms?.length && !perms.some(p => /network access|internet/i.test(p.permission || p)))
    return { status: 'offline', why: 'App does not request internet permission' };
  if (NOT_OFFLINE.test(text)) return { status: 'online', why: 'Description says internet is needed' };
  const on = ONLINE.find(([re]) => re.test(text));
  if (OFFLINE.test(text))
    return { status: 'offline', why: 'Description says it works offline' + (on ? `, but also mentions ${on[1]}` : '') };
  if (on) return { status: 'online', why: `Description mentions ${on[1]}` };
  if (ONLINE_GENRE.test(genre)) return { status: 'online', why: `${genre} apps usually need a server` };
  if (LOCAL_GENRE.test(genre)) return { status: 'likely', why: 'No online feature found in the description' };
  return { status: 'unknown', why: 'Not enough information' };
}

export function score(a, now, totalCountries) {
  const spread = Math.min(1, Object.keys(a.ranks).length / totalCountries);
  const best = Math.min(...Object.values(a.ranks), 201);
  const rank = Math.max(0, (201 - best) / 200);
  if (a.store === 'android') {
    const age = Math.max(1, (now - Date.parse(a.released)) / DAY);
    a.perDay = a.installs == null ? null : Math.round(a.installs / age);
    return Math.round(60 * Math.min(1, Math.log10((a.perDay || 0) + 1) / 5.5) + 20 * spread + 20 * rank);
  }
  return Math.round(50 * rank + 50 * spread);
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}
async function retry(fn, wait, tries = 3) {
  for (let t = 1; ; t++) try { return await fn(); } catch (e) {
    if (t >= tries || e.status === 404) throw e;
    await sleep(wait * 4 ** t);
  }
}
async function fetchJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
  return r.json();
}

export async function run({ gplay, getJson = fetchJson, now = Date.now(), cfg = CONFIG, prev = { apps: [] }, seen = {} }) {
  const today = new Date(now).toISOString().slice(0, 10);
  const isNew = d => { const t = Date.parse(d); return t <= now + DAY && now - t <= cfg.maxAgeDays * DAY; };
  const old = new Map(prev.apps.map(a => [a.key, a]));
  const out = new Map(), status = { android: { ok: 0, failed: 0 }, ios: { ok: 0, failed: 0 } };

  // ---- Google Play charts ----
  const jobs = [];
  for (const c of cfg.countries) for (const cat of ['GAME', 'APPLICATION']) jobs.push({ c, cat, overall: true });
  for (const c of cfg.genreCountries) for (const cat of Object.values(gplay.category).filter(x => x.startsWith('GAME_'))) jobs.push({ c, cat });
  const charts = new Map();
  await pool(jobs, cfg.parallel, async ({ c, cat, overall }) => {
    try {
      const list = await retry(() => gplay.list({ category: cat, collection: gplay.collection.TOP_FREE, country: c, lang: 'en', num: cfg.chartSize }), cfg.pauseMs);
      status.android.ok++;
      list.forEach((x, i) => {
        if (!x.appId) return;
        const e = charts.get(x.appId) || { ranks: {}, from: c };
        if (overall) e.ranks[c] = Math.min(e.ranks[c] ?? 999, i + 1);
        charts.set(x.appId, e);
      });
    } catch (e) { status.android.failed++; console.warn('play chart', c, cat, e.message); }
    await sleep(cfg.pauseMs);
  });

  // Look up unseen apps, plus every app still inside the "new" window.
  const active = new Set(prev.apps.filter(a => a.store === 'android' && isNew(a.released)).map(a => a.id));
  const fresh = [...charts.keys()].filter(id => !active.has(id) && (!(id in seen) || isNew(seen[id]))).slice(0, cfg.maxNewLookups);
  let lookupsFailed = 0;
  await pool([...active, ...fresh], cfg.parallel, async id => {
    const key = 'android:' + id, was = old.get(key), chart = charts.get(id);
    try {
      const d = await retry(() => gplay.app({ appId: id, country: chart?.from || was?.from || 'us', lang: 'en' }), cfg.pauseMs);
      seen[id] = d.released ? new Date(d.released + ' UTC').toISOString().slice(0, 10) : '1970-01-01';
      if (isNew(seen[id]) && !needsOtherDevice(`${d.title}\n${d.summary || ''}\n${d.description || ''}`)) {
        let perms = null;
        try { perms = await gplay.permissions({ appId: id, lang: 'en', country: 'us' }); } catch { /* optional */ }
        const installs = d.maxInstalls ?? d.minInstalls ?? null;
        const hist = (was?.hist || []).filter(h => h[0] !== today);
        if (installs != null) hist.push([today, installs]);
        const net = classify({ text: `${d.title}\n${d.summary || ''}\n${d.description || ''}`, genre: d.genre, perms });
        out.set(key, {
          key, id, store: 'android', type: /^GAME/.test(d.genreId || '') ? 'game' : 'app', name: d.title, dev: d.developer, genre: d.genre,
          icon: d.icon, url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(id)}`, released: seen[id], from: chart?.from || was?.from || 'us',
          installs, rating: d.score ?? null, ads: !!d.adSupported, iap: !!d.offersIAP, net, ranks: chart?.ranks || {}, hist: hist.slice(-cfg.maxAgeDays), checked: today
        });
      }
    } catch (e) {
      lookupsFailed++;
      if (was && e.status !== 404) out.set(key, { ...was, ranks: chart?.ranks || {} });
    }
    await sleep(cfg.pauseMs);
  });

  // ---- Apple top charts (public RSS feed, includes the release date) ----
  for (const c of cfg.countries) for (const kind of ['game', 'app']) {
    try {
      const feed = await retry(() => getJson(`https://itunes.apple.com/${c}/rss/topfreeapplications/limit=100/${kind === 'game' ? 'genre=6014/' : ''}json`), cfg.pauseMs);
      const entries = [].concat(feed.feed?.entry || []);
      if (!entries.length) throw new Error('empty feed');
      status.ios.ok++;
      entries.forEach((x, i) => {
        const id = x.id?.attributes?.['im:id'], released = x['im:releaseDate']?.label?.slice(0, 10), genre = x.category?.attributes?.label || '';
        const isGame = x.category?.attributes?.['im:id'] === '6014' || /^games$/i.test(genre) || kind === 'game';
        if (!id || !released || !isNew(released) || (kind === 'app' && isGame) || needsOtherDevice(`${x['im:name'].label}\n${x.summary?.label || ''}`)) return;
        const key = 'ios:' + id;
        const a = out.get(key) || {
          key, id, store: 'ios', type: isGame ? 'game' : 'app', name: x['im:name'].label, dev: x['im:artist']?.label, genre: isGame ? 'Games' : genre,
          icon: x['im:image']?.at(-1)?.label, url: `https://apps.apple.com/${c}/app/id${id}`, released, installs: null, perDay: null, rating: null,
          net: classify({ text: `${x['im:name'].label}\n${x.summary?.label || ''}`, genre: isGame ? 'Games' : genre }), ranks: {}, hist: [], checked: today
        };
        a.ranks[c] = i + 1;
        out.set(key, a);
      });
    } catch (e) { status.ios.failed++; console.warn('apple chart', c, kind, e.message); }
    await sleep(cfg.pauseMs);
  }

  // If one store was completely unreachable, keep its last good data.
  for (const s of ['android', 'ios']) if (!status[s].ok)
    for (const a of prev.apps) if (a.store === s && isNew(a.released) && !out.has(a.key)) out.set(a.key, a);

  const apps = [...out.values()];
  for (const a of apps) {
    a.score = score(a, now, cfg.countries.length);
    const p = a.hist?.at(-2), l = a.hist?.at(-1);
    a.gain = p && l && l[0] === today ? Math.round((l[1] - p[1]) / Math.max(1, (Date.parse(l[0]) - Date.parse(p[0])) / DAY)) : null;
  }
  apps.sort((a, b) => b.score - a.score);
  return { data: { generatedAt: new Date(now).toISOString(), countries: cfg.countries, maxAgeDays: cfg.maxAgeDays, status, lookupsFailed, apps }, seen };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const gplay = (await import('google-play-scraper')).default;
  const read = async (f, d) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return d; throw e; } };
  const { data, seen } = await run({ gplay, prev: await read('data/apps.json', { apps: [] }), seen: await read('data/seen.json', {}) });
  if (!data.status.android.ok && !data.status.ios.ok) { console.error('Neither store could be reached; old data kept.'); process.exit(1); }
  await fs.mkdir('data', { recursive: true });
  await fs.writeFile('data/apps.json', JSON.stringify(data));
  await fs.writeFile('data/seen.json', JSON.stringify(seen));
  console.log(`Saved ${data.apps.length} new apps`, JSON.stringify(data.status), 'failed lookups:', data.lookupsFailed);
}
