import type { Express, Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import https from 'node:https';
import net from 'node:net';

const ANIME_BASE = 'https://anime-sama.to';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SLUG_RE = /^[a-z0-9-]+$/i;
const SEASON_RE = /^[a-z0-9-]+$/i;
const LANG_RE = /^(vf|vostfr)$/i;
const HEX_ID_RE = /^[a-f0-9]{16,40}$/i;

const CACHE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 40;
const MAX_ASSETS_PER_SESSION = 800;

export interface AnimeCatalogItem {
  slug: string;
  title: string;
  poster: string;
  hasVf: boolean;
  hasVostfr: boolean;
  kind: 'Anime' | 'Film' | 'OAV';
}

export interface AnimeSeasonItem {
  id: string;
  label: string;
}

interface EpisodeReaderData {
  languesDispo: string[];
  epsJeton: string;
  cookie: string;
  pageUrl: string;
  readers: Array<{
    readerIndex: number;
    label: string;
    items: string[];
  }>;
}

interface AnimeStreamSession {
  sid: string;
  referer: string;
  masterUrl: string;
  masterAid: string;
  expiresAt: number;
  assetToUrl: Map<string, string>;
  urlToAsset: Map<string, string>;
  assetOrder: string[];
}

const catalogCache = new Map<
  string,
  { expiresAt: number; items: AnimeCatalogItem[]; hasNext: boolean; totalPages: number }
>();
const animeDetailCache = new Map<
  string,
  {
    expiresAt: number;
    data: {
      slug: string;
      title: string;
      synopsis: string;
      poster: string;
      seasons: AnimeSeasonItem[];
    };
  }
>();
const episodePageCache = new Map<string, { expiresAt: number; data: EpisodeReaderData }>();
const streamSessions = new Map<string, AnimeStreamSession>();

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const [a, b] = lower.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  } else if (ipVersion === 6) {
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateOrDisallowedHost(mapped);
    }
  }
  return false;
}

function isSafeHttpsUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    return !isPrivateOrDisallowedHost(u.hostname);
  } catch {
    return false;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function cleanupSessions(): void {
  const now = Date.now();
  for (const [sid, sess] of streamSessions.entries()) {
    if (sess.expiresAt <= now) streamSessions.delete(sid);
  }
  while (streamSessions.size >= MAX_SESSIONS) {
    const oldest = streamSessions.keys().next().value;
    if (!oldest) break;
    streamSessions.delete(oldest);
  }
}

function registerAsset(session: AnimeStreamSession, targetUrl: string): string {
  const existing = session.urlToAsset.get(targetUrl);
  if (existing) return existing;

  const aid = randomBytes(10).toString('hex');
  session.assetToUrl.set(aid, targetUrl);
  session.urlToAsset.set(targetUrl, aid);
  session.assetOrder.push(aid);

  while (session.assetOrder.length > MAX_ASSETS_PER_SESSION) {
    const oldestAid = session.assetOrder.shift();
    if (!oldestAid) break;
    const oldUrl = session.assetToUrl.get(oldestAid);
    if (oldUrl && oldUrl !== session.masterUrl) {
      session.assetToUrl.delete(oldestAid);
      session.urlToAsset.delete(oldUrl);
    }
  }

  return aid;
}

function buildAssetUrl(sid: string, aid: string): string {
  return `/api/anime-lab/asset?sid=${encodeURIComponent(sid)}&aid=${encodeURIComponent(aid)}`;
}

function rewritePlaylist(session: AnimeStreamSession, basePlaylistUrl: string, content: string): string {
  const rewriteUri = (rawUri: string): string => {
    const trimmed = rawUri.trim();
    if (!trimmed || trimmed.startsWith('data:')) return rawUri;
    try {
      const resolved = new URL(trimmed, basePlaylistUrl).toString();
      if (!isSafeHttpsUrl(resolved)) return rawUri;
      const aid = registerAsset(session, resolved);
      return buildAssetUrl(session.sid, aid);
    } catch {
      return rawUri;
    }
  };

  return content
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        if (/URI="([^"]+)"/i.test(line)) {
          return line.replace(/URI="([^"]+)"/gi, (_m, uri: string) => `URI="${rewriteUri(uri)}"`);
        }
        return line;
      }
      return rewriteUri(trimmed);
    })
    .join('\n');
}

async function fetchTextIPv4(url: string, referer?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: 'GET',
        family: 4,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/json,*/*',
          ...(referer ? { Referer: referer } : {}),
        },
      },
      (upstream) => {
        const chunks: Buffer[] = [];
        upstream.on('data', (c: Buffer) => chunks.push(c));
        upstream.on('end', () => {
          resolve({
            status: upstream.statusCode || 500,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.setTimeout(12000, () => req.destroy(new Error('Request timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function fetchText(url: string, referer?: string, cookie?: string): Promise<{ status: number; text: string; cookie: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json,*/*',
        ...(referer ? { Referer: referer } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      signal: controller.signal,
    });
    const setCookie = (res.headers.get('set-cookie') || '').split(';')[0].trim();
    const text = await res.text();
    return { status: res.status, text, cookie: setCookie || cookie || '' };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeAnimeTitle(title: string): string {
  return String(title || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

type CatalogTypeFilter = 'all' | 'Anime' | 'Film' | 'Autres';
type CatalogLangFilter = 'all' | 'vf';

async function fetchSingleTypeCatalog(
  catalogType: 'Anime' | 'Film' | 'Autres',
  query: string,
  page: number,
  langFilter: CatalogLangFilter,
  genre: string
): Promise<{ items: AnimeCatalogItem[]; hasNext: boolean; totalPages: number }> {
  const url = new URL(`${ANIME_BASE}/catalogue/`);
  url.searchParams.append('type[]', catalogType);
  if (langFilter === 'vf') url.searchParams.append('langue[]', 'VF');
  if (genre) url.searchParams.append('genre[]', genre);
  if (page > 1) url.searchParams.set('page', String(page));
  if (query.trim()) url.searchParams.set('search', query.trim());

  const { status, text } = await fetchText(url.toString(), `${ANIME_BASE}/`);
  if (status < 200 || status >= 300) {
    throw new Error(`Catalogue indisponible (HTTP ${status})`);
  }

  const cards = text.split('<div class="as-carte as-carte-oeuvre"').slice(1);
  const seen = new Set<string>();
  const items: AnimeCatalogItem[] = [];
  const kind: AnimeCatalogItem['kind'] = catalogType === 'Film' ? 'Film' : catalogType === 'Autres' ? 'OAV' : 'Anime';

  for (const chunk of cards) {
    const slugMatch = chunk.match(/data-url="\/catalogue\/([a-z0-9-]+)\/?"/i);
    const titleMatch = chunk.match(/data-nom="([^"]+)"/i);
    const imgMatch =
      chunk.match(/data-img="(https:\/\/[^"]+)"/i) ||
      chunk.match(/<img[^>]+src="(https:\/\/cdn\.jsdelivr\.net\/[^"]+)"/i);

    const slug = slugMatch?.[1]?.toLowerCase() || '';
    if (!slug || !SLUG_RE.test(slug) || seen.has(slug)) continue;
    seen.add(slug);

    const title = decodeHtmlEntities(titleMatch?.[1] || slug);
    const poster = imgMatch?.[1] && isSafeHttpsUrl(imgMatch[1]) ? imgMatch[1] : '';
    const hasVf = /title="VF"|alt="VF"|flag_fr\.png/i.test(chunk);
    const hasVostfr = /title="VOSTFR"|alt="VOSTFR"|flag_jp\.png/i.test(chunk);

    items.push({ slug, title, poster, hasVf, hasVostfr, kind });
  }

  const pagBlock = text.match(/id="list_pagination"[\s\S]{0,6000}?<\/nav>/i)?.[0] || '';
  const pageNums = [
    ...Array.from(pagBlock.matchAll(/page=(\d+)/gi)).map((m) => Number(m[1])),
    ...Array.from(pagBlock.matchAll(/>(\d+)<\/(?:a|span)>/gi)).map((m) => Number(m[1])),
  ].filter((n) => Number.isFinite(n) && n >= 1);
  const totalPages = Math.max(items.length > 0 ? page : 1, ...pageNums);
  const hasNext = text.includes(`page=${page + 1}`) || page < totalPages;
  return { items, hasNext, totalPages };
}

async function fetchAnimeCatalog(
  query: string,
  page: number,
  typeFilter: CatalogTypeFilter = 'all',
  langFilter: CatalogLangFilter = 'all',
  genre = ''
): Promise<{ items: AnimeCatalogItem[]; hasNext: boolean; totalPages: number }> {
  const key = `${query.toLowerCase()}::${page}::${typeFilter}::${langFilter}::${genre.toLowerCase()}`;
  const cached = catalogCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { items: cached.items, hasNext: cached.hasNext, totalPages: cached.totalPages };
  }

  const typesToFetch: Array<'Anime' | 'Film' | 'Autres'> =
    typeFilter === 'all' ? ['Anime', 'Film', 'Autres'] : [typeFilter];

  const results = await Promise.all(
    typesToFetch.map((t) =>
      fetchSingleTypeCatalog(t, query, page, langFilter, genre).catch(() => ({
        items: [] as AnimeCatalogItem[],
        hasNext: false,
        totalPages: 1,
      }))
    )
  );

  const bySlug = new Set<string>();
  const byNormTitle = new Set<string>();
  const merged: AnimeCatalogItem[] = [];
  let hasNext = false;
  let totalPages = 1;

  for (const res of results) {
    if (res.hasNext) hasNext = true;
    if (res.totalPages > totalPages) totalPages = res.totalPages;
    for (const item of res.items) {
      if (bySlug.has(item.slug)) continue;
      const norm = normalizeAnimeTitle(item.title);
      if (norm && byNormTitle.has(norm)) continue;
      bySlug.add(item.slug);
      if (norm) byNormTitle.add(norm);
      merged.push(item);
    }
  }

  if (merged.length === 0 && results.every((r) => r.items.length === 0) && !query && page === 1) {
    // Only throw if primary catalog failed completely without a search term
    const firstTry = await fetchSingleTypeCatalog('Anime', query, page, langFilter, genre);
    catalogCache.set(key, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      items: firstTry.items,
      hasNext: firstTry.hasNext,
      totalPages: firstTry.totalPages,
    });
    return firstTry;
  }

  if (merged.length > 0 && page > totalPages) {
    totalPages = page;
  }

  catalogCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, items: merged, hasNext, totalPages });
  return { items: merged, hasNext, totalPages };
}

async function fetchAnimeDetail(slug: string) {
  const cached = animeDetailCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const { status, text } = await fetchText(`${ANIME_BASE}/catalogue/${encodeURIComponent(slug)}/`, `${ANIME_BASE}/catalogue/`);
  if (status < 200 || status >= 300) {
    throw new Error(`Fiche anime introuvable (${slug})`);
  }

  const titleMatch = text.match(/id="titreOeuvre"[^>]*>([^<]+)</i);
  const synMatch = text.match(/id="synopsisText"[^>]*>([\s\S]*?)<\/p>/i);
  const posterMatch =
    text.match(/id="coverOeuvre"[^>]*src="(https:\/\/[^"]+)"/i) ||
    text.match(/(https:\/\/cdn\.jsdelivr\.net\/gh\/Anime-Sama\/IMG@img\/contenu\/[^"'\s<>]+)/i);

  const seasons: AnimeSeasonItem[] = [];
  const seenSeasons = new Set<string>();
  const panelRe = /panneauAnime\(\s*["']([^"']+)["']\s*,\s*["']([^"']+)["']\s*\)/g;
  for (const m of text.matchAll(panelRe)) {
    const label = decodeHtmlEntities(m[1] || '');
    const rawPath = (m[2] || '').trim();
    if (!label || !rawPath || rawPath === 'url' || rawPath.includes('scan') || label.toLowerCase() === 'nom') {
      continue;
    }
    const seasonId = rawPath.split('/')[0]?.toLowerCase() || '';
    if (!seasonId || !SEASON_RE.test(seasonId) || seenSeasons.has(seasonId)) continue;
    seenSeasons.add(seasonId);
    seasons.push({ id: seasonId, label });
  }

  const data = {
    slug,
    title: decodeHtmlEntities(titleMatch?.[1] || slug),
    synopsis: decodeHtmlEntities((synMatch?.[1] || '').replace(/<[^>]+>/g, ' ')),
    poster: posterMatch?.[1] && isSafeHttpsUrl(posterMatch[1]) ? posterMatch[1] : '',
    seasons,
  };

  animeDetailCache.set(slug, { expiresAt: Date.now() + CACHE_TTL_MS, data });
  return data;
}

async function fetchEpisodePage(slug: string, season: string, lang: string): Promise<EpisodeReaderData> {
  const key = `${slug}::${season}::${lang}`;
  const cached = episodePageCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const pageUrl = `${ANIME_BASE}/catalogue/${encodeURIComponent(slug)}/${encodeURIComponent(season)}/${encodeURIComponent(lang)}/`;
  const { status, text, cookie } = await fetchText(pageUrl, `${ANIME_BASE}/catalogue/${encodeURIComponent(slug)}/`);
  if (status < 200 || status >= 300) {
    throw new Error(`Aucun épisode trouvé pour ${season.toUpperCase()} (${lang.toUpperCase()})`);
  }

  const jeton = text.match(/epsJeton\s*=\s*["']([^"']+)["']/)?.[1] || '';
  const languesMatch = text.match(/var\s+languesDispo\s*=\s*(\[[^\]]*\])/);
  let languesDispo: string[] = [lang];
  if (languesMatch?.[1]) {
    try {
      const parsed = JSON.parse(languesMatch[1]) as string[];
      if (Array.isArray(parsed) && parsed.length > 0) languesDispo = parsed;
    } catch {
      // ignore
    }
  }

  const readers: EpisodeReaderData['readers'] = [];
  const epsRe = /var\s+eps(\d+)\s*=\s*(\[[^\]]*\])/g;
  for (const m of text.matchAll(epsRe)) {
    const readerNum = Number(m[1]);
    try {
      const items = JSON.parse(m[2]) as string[];
      if (Array.isArray(items) && items.length > 0) {
        readers.push({
          readerIndex: readerNum,
          label: `Lecteur ${readerNum}`,
          items,
        });
      }
    } catch {
      // ignore malformed array
    }
  }

  readers.sort((a, b) => a.readerIndex - b.readerIndex);
  if (readers.length === 0) {
    throw new Error(`Aucun lecteur disponible en ${lang.toUpperCase()} pour cette saison.`);
  }

  const data: EpisodeReaderData = {
    languesDispo,
    epsJeton: jeton,
    cookie,
    pageUrl,
    readers,
  };

  episodePageCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
  return data;
}

async function resolveEmbedUrlForEpisode(
  pageData: EpisodeReaderData,
  readerIdx: number,
  episodeIndex: number
): Promise<string> {
  const reader = pageData.readers.find((r) => r.readerIndex === readerIdx) || pageData.readers[0];
  if (!reader) throw new Error('Lecteur introuvable.');
  const rawEntry = reader.items[episodeIndex];
  if (!rawEntry) throw new Error('Épisode introuvable.');

  if (rawEntry.startsWith('http://') || rawEntry.startsWith('https://')) {
    return rawEntry;
  }

  if (!rawEntry.startsWith('lien:') || !pageData.epsJeton) {
    throw new Error('Format de lien épisode non pris en charge.');
  }

  const lienId = rawEntry.slice(5).trim();
  const apiUrl = `${ANIME_BASE}/api/lien.php?j=${encodeURIComponent(pageData.epsJeton)}&l=${encodeURIComponent(lienId)}`;
  const { status, text } = await fetchText(apiUrl, pageData.pageUrl, pageData.cookie);
  if (status < 200 || status >= 300) {
    throw new Error(`Impossible de résoudre le lecteur (HTTP ${status}).`);
  }

  const json = JSON.parse(text) as { u?: string; erreur?: string };
  if (!json?.u) {
    throw new Error(json?.erreur || 'Lien vidéo introuvable.');
  }

  return json.u;
}

function isVidmolyLikeUrl(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return (
      h === 'ansembed.net' ||
      h.endsWith('.ansembed.net') ||
      /^vidmoly\./.test(h) ||
      h.includes('.vidmoly.')
    );
  } catch {
    return false;
  }
}

async function extractDirectHlsFromEmbed(embedUrl: string): Promise<{ masterUrl: string; referer: string } | null> {
  if (!isSafeHttpsUrl(embedUrl) || !isVidmolyLikeUrl(embedUrl)) {
    return null;
  }

  const { status, text } = await fetchTextIPv4(embedUrl, `${ANIME_BASE}/`);
  if (status < 200 || status >= 300) return null;

  const match =
    text.match(/sources:\s*\[\{\s*file:\s*["']([^"']+\.m3u8[^"']*)["']/i) ||
    text.match(/file:\s*["'](https:\/\/[^"']+\.m3u8[^"']*)["']/i);

  const candidate = match?.[1]?.trim() || '';
  if (!candidate || !isSafeHttpsUrl(candidate)) return null;

  const origin = `${new URL(embedUrl).origin}/`;
  return { masterUrl: candidate, referer: origin };
}

export function registerAnimeLabRoutes(app: Express): void {
  app.get('/api/anime-lab/catalog', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
    const rawPage = Number(req.query.page || '1');
    const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 50 ? rawPage : 1;
    const rawType = typeof req.query.type === 'string' ? req.query.type.trim() : 'all';
    const typeFilter: CatalogTypeFilter =
      rawType === 'Anime' || rawType === 'Film' || rawType === 'Autres' ? rawType : 'all';
    const rawLang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : 'all';
    const langFilter: CatalogLangFilter = rawLang === 'vf' ? 'vf' : 'all';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim().slice(0, 40) : '';

    try {
      const data = await fetchAnimeCatalog(q, page, typeFilter, langFilter, genre);
      res.json({ success: true, page, query: q, type: typeFilter, lang: langFilter, genre, ...data });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Erreur catalogue anime.',
      });
    }
  });

  app.get('/api/anime-lab/anime', async (req: Request, res: Response) => {
    const slug = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    if (!slug || slug.length > 100 || !SLUG_RE.test(slug)) {
      res.status(400).json({ success: false, error: 'Identifiant d’anime invalide.' });
      return;
    }

    try {
      const data = await fetchAnimeDetail(slug);
      res.json({ success: true, ...data });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Fiche anime indisponible.',
      });
    }
  });

  app.get('/api/anime-lab/episodes', async (req: Request, res: Response) => {
    const slug = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const season = typeof req.query.season === 'string' ? req.query.season.trim().toLowerCase() : 'saison1';
    const lang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : 'vf';

    if (!SLUG_RE.test(slug) || !SEASON_RE.test(season) || !LANG_RE.test(lang)) {
      res.status(400).json({ success: false, error: 'Paramètres d’épisodes invalides.' });
      return;
    }

    try {
      const data = await fetchEpisodePage(slug, season, lang);
      const episodeCount = data.readers[0]?.items.length || 0;
      res.json({
        success: true,
        slug,
        season,
        lang,
        languesDispo: data.languesDispo,
        episodeCount,
        readers: data.readers.map((r) => ({
          readerIndex: r.readerIndex,
          label: r.label,
          count: r.items.length,
        })),
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Épisodes indisponibles.',
      });
    }
  });

  app.get('/api/anime-lab/play', async (req: Request, res: Response) => {
    const slug = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const season = typeof req.query.season === 'string' ? req.query.season.trim().toLowerCase() : 'saison1';
    const lang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : 'vf';
    const epRaw = Number(req.query.ep ?? '0');
    const readerRaw = Number(req.query.reader ?? '1');

    if (
      !SLUG_RE.test(slug) ||
      !SEASON_RE.test(season) ||
      !LANG_RE.test(lang) ||
      !Number.isInteger(epRaw) ||
      epRaw < 0 ||
      epRaw > 5000 ||
      !Number.isInteger(readerRaw) ||
      readerRaw < 1 ||
      readerRaw > 20
    ) {
      res.status(400).json({ success: false, error: 'Paramètres de lecture invalides.' });
      return;
    }

    try {
      const pageData = await fetchEpisodePage(slug, season, lang);
      const embedUrl = await resolveEmbedUrlForEpisode(pageData, readerRaw, epRaw);
      if (!isSafeHttpsUrl(embedUrl)) {
        res.status(502).json({ success: false, error: 'Source vidéo non autorisée.' });
        return;
      }

      const hlsInfo = await extractDirectHlsFromEmbed(embedUrl);
      if (hlsInfo) {
        cleanupSessions();
        const sid = randomBytes(16).toString('hex');
        const session: AnimeStreamSession = {
          sid,
          referer: hlsInfo.referer,
          masterUrl: hlsInfo.masterUrl,
          masterAid: '',
          expiresAt: Date.now() + SESSION_TTL_MS,
          assetToUrl: new Map(),
          urlToAsset: new Map(),
          assetOrder: [],
        };
        session.masterAid = registerAsset(session, hlsInfo.masterUrl);
        streamSessions.set(sid, session);

        res.setHeader('Cache-Control', 'no-store');
        res.json({
          success: true,
          mode: 'hls',
          playlistUrl: buildAssetUrl(sid, session.masterAid),
          embedUrl,
        });
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        mode: 'embed',
        embedUrl,
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Erreur lors du chargement de l’épisode.',
      });
    }
  });

  app.get('/api/anime-lab/asset', async (req: Request, res: Response) => {
    const sid = typeof req.query.sid === 'string' ? req.query.sid.trim() : '';
    const aid = typeof req.query.aid === 'string' ? req.query.aid.trim() : '';

    if (!HEX_ID_RE.test(sid) || !HEX_ID_RE.test(aid)) {
      res.status(400).send('Invalid session parameters');
      return;
    }

    const session = streamSessions.get(sid);
    if (!session || session.expiresAt <= Date.now()) {
      streamSessions.delete(sid);
      res.status(404).send('Session expired');
      return;
    }

    const targetUrl = session.assetToUrl.get(aid);
    if (!targetUrl || !isSafeHttpsUrl(targetUrl)) {
      res.status(403).send('Asset not authorized');
      return;
    }

    session.expiresAt = Date.now() + SESSION_TTL_MS;
    const parsedTarget = new URL(targetUrl);
    const isPlaylistHint = parsedTarget.pathname.toLowerCase().includes('.m3u8') || aid === session.masterAid;
    const rawRange = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
    const safeRange = !isPlaylistHint && /^bytes=\d+-\d*$/i.test(rawRange) ? rawRange : '';

    const upReq = https.request(
      {
        hostname: parsedTarget.hostname,
        port: parsedTarget.port || 443,
        path: parsedTarget.pathname + parsedTarget.search,
        method: 'GET',
        family: 4,
        headers: {
          'User-Agent': USER_AGENT,
          Referer: session.referer,
          Accept: '*/*',
          ...(safeRange ? { Range: safeRange } : {}),
        },
      },
      (upstream) => {
        const status = upstream.statusCode || 502;
        if (status < 200 || status >= 300) {
          upstream.resume();
          if (!res.headersSent) res.status(status).send(`Upstream error ${status}`);
          return;
        }

        const ct = String(upstream.headers['content-type'] || '').toLowerCase();
        if (isPlaylistHint || ct.includes('mpegurl')) {
          const chunks: Buffer[] = [];
          upstream.on('data', (c: Buffer) => chunks.push(c));
          upstream.on('end', () => {
            if (res.headersSent) return;
            const text = Buffer.concat(chunks).toString('utf8');
            if (text.trimStart().startsWith('#EXTM3U')) {
              const rewritten = rewritePlaylist(session, targetUrl, text);
              res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
              res.setHeader('Cache-Control', 'no-store');
              res.send(rewritten);
              return;
            }
            res.setHeader('Content-Type', ct || 'application/octet-stream');
            res.send(text);
          });
          upstream.on('error', () => {
            if (!res.headersSent) res.status(502).send('Playlist proxy error');
          });
          return;
        }

        res.status(status);
        res.setHeader('Content-Type', ct || 'video/mp2t');
        res.setHeader('Cache-Control', 'no-store');
        const len = upstream.headers['content-length'];
        if (len) res.setHeader('Content-Length', len);
        const contentRange = upstream.headers['content-range'];
        if (contentRange) res.setHeader('Content-Range', contentRange);
        const acceptRanges = upstream.headers['accept-ranges'];
        if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

        upstream.on('error', () => {
          if (!res.headersSent) res.status(502).end();
          else res.end();
        });
        upstream.pipe(res);
      }
    );

    upReq.setTimeout(isPlaylistHint ? 15000 : 35000, () => {
      upReq.destroy(new Error('Upstream timeout'));
    });

    res.on('close', () => {
      if (!res.writableEnded) upReq.destroy();
    });

    upReq.on('error', () => {
      if (!res.headersSent) res.status(502).send('Anime stream proxy error');
    });

    upReq.end();
  });
}
