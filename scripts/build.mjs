// LizTV channel builder: merges playlists, keeps chosen countries, tests every stream,
// and writes public/channels.json + public/liztv.m3u with working links first.
import fs from 'node:fs/promises';

const cfg = JSON.parse(await fs.readFile('config.json', 'utf8'));
const OUT = 'public/channels.json';
const UA = 'Mozilla/5.0 (Linux; VIDAA) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108 Safari/537.36';
const countries = cfg.countries.map((c) => c.toUpperCase());
const keepUnverified = new Set((cfg.keepUnverified || []).map((c) => c.toUpperCase()));
const dropAfter = cfg.dropAfterFails || 3;
const regionName = new Intl.DisplayNames(['en'], { type: 'region' });
const countryNames = Object.fromEntries(countries.map((c) => [c, (regionName.of(c) || c).toLowerCase()]));

// Previous results, so a link must fail several runs in a row before it is dropped
let prev = { channels: [] };
try { prev = JSON.parse(await fs.readFile(OUT, 'utf8')); } catch {}
const prevStream = new Map();
for (const ch of prev.channels || []) for (const s of ch.streams || []) prevStream.set(s.url, s);

function parseM3U(text, hintCountry) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let cur = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attrs = {};
      for (const m of line.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[m[1].toLowerCase()] = m[2];
      const lastQuote = line.lastIndexOf('"');
      const comma = line.indexOf(',', lastQuote > 0 ? lastQuote : 0);
      cur = { attrs, name: line.slice(comma + 1).trim(), hint: hintCountry };
    } else if (line.startsWith('#')) {
      continue;
    } else if (cur) {
      out.push({ ...cur, url: line.split('|')[0].trim() });
      cur = null;
    }
  }
  return out;
}

function countryOf(e) {
  const found = new Set();
  if (e.hint) found.add(e.hint);
  for (const c of (e.attrs['tvg-country'] || '').split(/[;,| ]+/)) if (c) found.add(c.toUpperCase());
  const id = e.attrs['tvg-id'] || '';
  const m = id.match(/\.([a-z]{2})(?:@|$)/i);
  if (m) found.add(m[1].toUpperCase());
  const group = (e.attrs['group-title'] || '').toLowerCase();
  for (const c of countries) if (group.includes(countryNames[c])) found.add(c);
  return countries.find((c) => found.has(c)) || null;
}

function cleanName(n) {
  return n
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\((?:\d{3,4}p|\d+p|SD|HD|FHD|4K)[^)]*\)/gi, '')
    .replace(/[ⓈⓎⒼⓋⓂ]/g, '')
    .replace(/@\w+$/, '')
    .replace(new RegExp('\\((?:' + Object.values(countryNames).join('|') + ')\\)', 'gi'), '')
    .replace(/\((?:HilayTV|Sun Play|PSM|PSM\/alt|RTV Web|SS Media)\)/gi, '')
    .replace(/\bby SS Media\b/gi, '')
    .replace(/\bFHD\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const displayName = (n) => { const c = cleanName(n); return aliases[c.toLowerCase()] || c; };
const keyOf = (n) => cleanName(n).toLowerCase().replace(/\b(hd|fhd|sd|uhd)\b/g, '').replace(/[^a-z0-9]/g, '');

const blockHosts = (cfg.blockHosts || []).map((h) => h.toLowerCase());
const aliases = Object.fromEntries(Object.entries(cfg.aliases || {}).map(([k, v]) => [k.toLowerCase(), v]));
function usable(url) {
  if (!/^https?:\/\//i.test(url)) return false;
  try { const host = new URL(url).hostname.toLowerCase(); if (blockHosts.some((h) => host === h || host.endsWith('.' + h))) return false; } catch { return false; }
  if (/youtube\.com|youtu\.be|twitch\.tv|facebook\.com|dailymotion\.com/i.test(url)) return false;
  return true;
}

async function fetchText(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.text();
}

async function readStart(res, max = 300000) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  let got = 0; const chunks = [];
  while (got < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
  }
  try { await reader.cancel(); } catch {}
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

async function checkStream(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(12000) });
    if (!r.ok) { r.body?.cancel?.(); return false; }
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    const text = await readStart(r);
    if (!text.includes('#EXTM3U')) {
      return /video|mp2t|octet-stream/.test(ct) && !/^\s*</.test(text);
    }
    if (text.includes('#EXT-X-STREAM-INF')) {
      const variant = text.split(/\r?\n/).map((s) => s.trim()).find((l) => l && !l.startsWith('#'));
      if (!variant) return false;
      const v = await fetch(new URL(variant, r.url).href, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
      if (!v.ok) { v.body?.cancel?.(); return false; }
      return (await readStart(v)).includes('#EXT');
    }
    return text.includes('#EXTINF') || text.includes('#EXT-X-TARGETDURATION');
  } catch {
    return false;
  }
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) { const idx = i++; await fn(items[idx], idx); }
  }));
}

// 1. Collect entries from all sources (plus iptv-org's per-country lists)
const sources = [
  ...cfg.sources.map((s) => (typeof s === 'string' ? { url: s } : { url: s.url, hint: s.country, groups: s.groups })),
  ...countries.map((c) => ({ url: `https://iptv-org.github.io/iptv/countries/${c.toLowerCase()}.m3u`, hint: c })),
];
const entries = [];
for (const s of sources) {
  try {
    let list = parseM3U(await fetchText(s.url), s.hint);
    if (s.groups) list = list.filter((e) => s.groups.includes((e.attrs['group-title'] || '').trim()));
    entries.push(...list);
    console.log(`source ok: ${s.url} (${list.length})`);
  } catch (e) {
    console.log(`source failed: ${s.url} (${e.message})`);
  }
}

// 1a. Fixed links you add by hand in config.json ("extras")
for (const x of cfg.extras || []) entries.push({ attrs: { 'tvg-logo': x.logo || '' }, name: x.name, url: x.url, hint: x.country });

// 1b. Official pages: pick up the broadcaster's current stream link automatically
for (const sc of cfg.scrapers || []) {
  try {
    const html = await fetchText(sc.page);
    const links = [...new Set(html.match(/https?:[^"'\s<>]+\.m3u8[^"'\s<>]*/g) || [])];
    for (const url of links) entries.push({ attrs: { 'tvg-logo': sc.logo || '' }, name: sc.name, url, hint: sc.country });
    console.log(`page ok: ${sc.page} (${links.length} links)`);
  } catch (e) {
    console.log(`page failed: ${sc.page} (${e.message})`);
  }
}

// 2. Group by country + channel name
const channels = new Map();
for (const e of entries) {
  if (!usable(e.url)) continue;
  const country = countryOf(e);
  if (!country) continue;
  const name = displayName(e.attrs['tvg-name'] || e.name) || e.name;
  const key = `${country}|${keyOf(name)}`;
  if (!keyOf(name)) continue;
  let ch = channels.get(key);
  if (!ch) {
    ch = { name, country, logo: e.attrs['tvg-logo'] || '', group: '', groups: new Set(), urls: new Set() };
    channels.set(key, ch);
  }
  if (!ch.logo && e.attrs['tvg-logo']) ch.logo = e.attrs['tvg-logo'];
  const g = e.attrs['group-title'] || '';
  if (g) ch.groups.add(g.toLowerCase());
  if (!ch.group && g && !g.toLowerCase().includes(countryNames[country])) ch.group = g.split(';')[0];
  ch.urls.add(e.url.trim());
}

// 2b. News only (except the countries listed in "allChannels")
const allChannels = new Set((cfg.allChannels || countries).map((c) => c.toUpperCase()));
const newsRe = new RegExp(cfg.newsKeywords || 'news', 'i');
for (const [key, ch] of channels) {
  if (allChannels.has(ch.country)) continue;
  const isNews = [...ch.groups].some((g) => /\bnews\b/i.test(g)) || newsRe.test(ch.name);
  if (!isNews) channels.delete(key);
  else if (!/news/i.test(ch.group)) ch.group = 'News';
}

// 3. Test every stream
const allUrls = [...new Set([...channels.values()].flatMap((c) => [...c.urls]))];
console.log(`checking ${allUrls.length} streams in ${channels.size} channels...`);
const status = new Map();
let done = 0;
await pool(allUrls, 64, async (url) => {
  status.set(url, await checkStream(url));
  if (++done % 100 === 0) console.log(`  ${done}/${allUrls.length}`);
});

// 4. Decide what to keep
const now = new Date().toISOString();
const result = [];
for (const ch of channels.values()) {
  const streams = [];
  for (const url of ch.urls) {
    const ok = status.get(url);
    const old = prevStream.get(url) || {};
    const fails = ok ? 0 : (old.fails || 0) + 1;
    const lastOk = ok ? now : old.lastOk || null;
    const keep = ok || keepUnverified.has(ch.country) || (lastOk && fails < dropAfter);
    if (keep) streams.push({ url, ok, fails, lastOk });
  }
  if (!streams.length) continue;
  streams.sort((a, b) => (b.ok - a.ok) || (/^https/.test(b.url) - /^https/.test(a.url)));
  result.push({ name: ch.name, country: ch.country, group: ch.group, logo: ch.logo, live: streams.some((s) => s.ok), streams });
}
result.sort((a, b) => countries.indexOf(a.country) - countries.indexOf(b.country) || (b.live - a.live) || a.name.localeCompare(b.name));

const out = {
  updated: now,
  countries: countries.map((c) => ({ code: c, name: regionName.of(c) || c })),
  total: result.length,
  live: result.filter((c) => c.live).length,
  channels: result,
};
await fs.mkdir('public', { recursive: true });
await fs.writeFile(OUT, JSON.stringify(out, null, 1));
const m3u = ['#EXTM3U', ...result.flatMap((c) => [
  `#EXTINF:-1 tvg-logo="${c.logo}" tvg-country="${c.country}" group-title="${regionName.of(c.country)}",${c.name}`,
  c.streams[0].url,
])];
await fs.writeFile('public/liztv.m3u', m3u.join('\n') + '\n');
console.log(`done: ${out.live}/${out.total} channels live`);
