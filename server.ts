import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { registerAnimeLabRoutes } from './server/animeLab.ts';
import { registerHlsTestRoutes } from './server/hlsTestProxy.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_SLUG = 'canal-sport-fhd-b';

const STREAMFLIX_BASES = ['https://stream-flix.sbs', 'https://stream-flix.mom'] as const;
const ALLOWED_STREAMFLIX_HOSTS = new Set([
  'stream-flix.sbs',
  'www.stream-flix.sbs',
  'stream-flix.mom',
  'www.stream-flix.mom',
]);

const SLUG_REGEX = /^[a-z0-9-]+$/i;
const LOGO_PATH_REGEX = /^\/tv-logos\/[a-z0-9_.-]+\.(svg|png|webp|jpg)(\?v=\d+)?$/i;

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface StreamFlixChannel {
  slug: string;
  name: string;
  country?: string;
  categoryId?: string;
  categoryLabel?: string;
  logo?: string;
  accent?: string;
  shortName?: string;
  playerUrl?: string;
}

interface RawVariant {
  slug?: string;
  label?: string;
  active?: boolean;
}

interface ServerVariant {
  slug: string;
  label: string;
  qualityTag: string;
  active: boolean;
}

function isAllowedNorthliveUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && /(^|\.)northlive\.lol$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

function normalizePlayerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!isAllowedNorthliveUrl(trimmed)) return '';
  try {
    const u = new URL(trimmed);
    const match = u.pathname.match(/^\/api\/v1\/tv\/([^/]+)\/player\/?$/i);
    if (match?.[1]) {
      const normalized = new URL('https://northlive.lol/api/v1/index.php');
      normalized.search = u.search;
      normalized.searchParams.set('route', `tv/${decodeURIComponent(match[1])}/player`);
      return normalized.toString();
    }
    return u.toString();
  } catch {
    return '';
  }
}

function extractSlugFromInput(rawUrl?: string, rawSlug?: string): { slug: string; error?: string } {
  if (rawUrl && rawUrl.trim().length > 0) {
    const trimmed = rawUrl.trim();
    if (SLUG_REGEX.test(trimmed)) {
      return { slug: trimmed.toLowerCase() };
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { slug: '', error: 'Protocole invalide : utilisez une URL HTTPS.' };
      }
      if (!ALLOWED_STREAMFLIX_HOSTS.has(parsed.hostname.toLowerCase())) {
        return {
          slug: '',
          error: 'Domaine non autorisé. Utilisez une URL stream-flix.sbs/tv/regarder/<chaine>.',
        };
      }
      const match = parsed.pathname.match(/^\/tv\/regarder\/([a-z0-9-]+)\/?$/i);
      if (!match?.[1] || !SLUG_REGEX.test(match[1])) {
        return {
          slug: '',
          error: 'Format d’URL invalide. Exemple attendu : https://stream-flix.sbs/tv/regarder/canal-sport-fhd-b',
        };
      }
      return { slug: match[1].toLowerCase() };
    } catch {
      return { slug: '', error: 'URL invalide.' };
    }
  }

  const candidate = (rawSlug || DEFAULT_SLUG).trim();
  if (!candidate || candidate.length > 100 || !SLUG_REGEX.test(candidate)) {
    return { slug: '', error: 'Identifiant de chaîne invalide.' };
  }
  return { slug: candidate.toLowerCase() };
}

function deriveQualityTag(slug: string): string {
  const s = slug.toLowerCase();
  if (s.includes('-4k') || s.includes('uhd')) return '4K UHD';
  if (s.includes('-fhd')) return 'FHD 1080p';
  if (s.includes('-hd')) return 'HD 720p';
  if (s.includes('-sd')) return 'SD';
  return 'Auto';
}

function formatVariantLabel(slug: string, rawLabel: string | undefined, index: number): string {
  const quality = deriveQualityTag(slug);
  const backup = slug.includes('backup') ? ' · Secours' : slug.endsWith('-2') ? ' · Alt' : '';
  const server = rawLabel?.trim() || `Serveur ${index + 1}`;
  if (quality === 'Auto') return `${server}${backup}`;
  return `${server} · ${quality}${backup}`;
}

async function fetchJsonWithFallback(apiPath: string): Promise<Record<string, unknown> | null> {
  for (const base of STREAMFLIX_BASES) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(`${base}${apiPath}`, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = (await res.json()) as Record<string, unknown>;
      if (data && data.success) {
        return data;
      }
    } catch {
      // Try next base mirror
    }
  }
  return null;
}

async function extractVariantsFromPlayer(playerUrl: string, currentSlug: string): Promise<ServerVariant[]> {
  if (!isAllowedNorthliveUrl(playerUrl)) {
    return [
      {
        slug: currentSlug,
        label: formatVariantLabel(currentSlug, 'Serveur principal', 0),
        qualityTag: deriveQualityTag(currentSlug),
        active: true,
      },
    ];
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(playerUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        Referer: 'https://stream-flix.sbs/',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();

    const match = html.match(/const\s+VARIANTS\s*=\s*(\[[\s\S]*?\]);/);
    if (match?.[1]) {
      const parsed = JSON.parse(match[1]) as RawVariant[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const activeVariants = parsed
          .filter((v): v is RawVariant & { slug: string } => {
            return Boolean(v && v.slug && SLUG_REGEX.test(v.slug) && v.active !== false);
          })
          .map((v, idx) => ({
            slug: v.slug.toLowerCase(),
            label: formatVariantLabel(v.slug.toLowerCase(), v.label, idx),
            qualityTag: deriveQualityTag(v.slug),
            active: true,
          }));

        if (activeVariants.length > 0) {
          return activeVariants;
        }
      }
    }
  } catch {
    // Fallback to single active variant below
  }

  return [
    {
      slug: currentSlug,
      label: formatVariantLabel(currentSlug, 'Serveur principal', 0),
      qualityTag: deriveQualityTag(currentSlug),
      active: true,
    },
  ];
}

const FRANCOPHONE_COUNTRY_RE =
  /^(france(\s|$)|polyn[eé]sie|belgique|suisse|canada|monaco)/i;

const EXTRA_CATEGORY_ORDER = [
  'generalistes',
  'cinema',
  'info',
  'decouverte',
  'jeunesse',
  'musique',
  'international',
  'autres',
] as const;

function isFrancophoneChannel(ch: StreamFlixChannel): boolean {
  const country = String(ch.country || '').trim();
  return FRANCOPHONE_COUNTRY_RE.test(country);
}

function normalizeChannelName(name: string): string {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((event only|fhd|uhd|hd|4k|sd|fr|be|ch|ca|mc)\)/gi, ' ')
    .replace(/\b(fhd|uhd|hd|4k|sd|hevc|vip|live|during|events|only)\b/gi, ' ')
    .replace(/\+/g, 'plus')
    .replace(/[^a-z0-9]+/g, '');
}

function scoreChannelQuality(ch: StreamFlixChannel): number {
  const n = String(ch.name || '').toLowerCase();
  const s = String(ch.slug || '').toLowerCase();
  let score = 0;
  if (s === DEFAULT_SLUG) score += 1000;
  if (/\b(4k|uhd)\b/.test(n) || s.includes('-4k') || s.includes('uhd')) score += 40;
  else if (/\bfhd\b/.test(n) || s.includes('-fhd')) score += 30;
  else if (/\bhd\b/.test(n) || s.includes('-hd')) score += 20;
  else if (/\bsd\b/.test(n) || s.includes('-sd')) score -= 20;
  if (/event only|live during events/i.test(n)) score -= 50;
  if (ch.logo) score += 10;
  if (s.endsWith('-b')) score += 5;
  return score;
}

function sanitizeLogo(rawLogo?: string | null): string {
  if (!rawLogo || typeof rawLogo !== 'string') return '';
  const trimmed = rawLogo.trim();
  if (LOGO_PATH_REGEX.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.toString();
    if (parsed.protocol === 'http:') {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

interface CachedCatalog {
  expiresAt: number;
  payload: {
    success: true;
    sport: StreamFlixChannel[];
    featured: StreamFlixChannel[];
    all: StreamFlixChannel[];
    addedFrancophoneCount: number;
  };
}

let catalogCache: CachedCatalog | null = null;
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;

function sanitizeChannel(ch: StreamFlixChannel): StreamFlixChannel {
  return {
    slug: ch.slug,
    name: ch.name,
    country: ch.country || 'France',
    categoryId: ch.categoryId || 'autres',
    categoryLabel: ch.categoryLabel || 'Autres chaînes',
    logo: sanitizeLogo(ch.logo),
    accent: ch.accent,
    shortName: ch.shortName,
  };
}

async function buildFrancophoneCatalog(): Promise<CachedCatalog['payload']> {
  const [catalogData, sportData] = await Promise.all([
    fetchJsonWithFallback('/api/live-tv/catalog'),
    fetchJsonWithFallback('/api/live-tv/categories/sport'),
  ]);

  const categoriesObj =
    catalogData?.categories && typeof catalogData.categories === 'object'
      ? (catalogData.categories as Record<string, StreamFlixChannel[]>)
      : {};

  const rawFeatured = Array.isArray(catalogData?.featured)
    ? (catalogData.featured as StreamFlixChannel[])
    : Array.isArray(categoriesObj.featured)
      ? categoriesObj.featured
      : [];

  const rawSport = Array.isArray(sportData?.channels)
    ? (sportData.channels as StreamFlixChannel[])
    : Array.isArray(categoriesObj.sport)
      ? categoriesObj.sport
      : [];

  const sport = rawSport
    .filter((ch) => Boolean(ch?.slug && SLUG_REGEX.test(ch.slug)))
    .map(sanitizeChannel);
  const featured = rawFeatured
    .filter((ch) => Boolean(ch?.slug && SLUG_REGEX.test(ch.slug)))
    .map(sanitizeChannel);

  const bySlug = new Map<string, StreamFlixChannel>();
  const byNorm = new Map<string, StreamFlixChannel>();

  for (const ch of [...sport, ...featured]) {
    if (!bySlug.has(ch.slug)) {
      bySlug.set(ch.slug, ch);
    }
    const norm = normalizeChannelName(ch.name);
    if (norm && !byNorm.has(norm)) {
      byNorm.set(norm, ch);
    }
  }

  const extraBestByNorm = new Map<string, StreamFlixChannel>();
  for (const catKey of EXTRA_CATEGORY_ORDER) {
    const list = categoriesObj[catKey];
    if (!Array.isArray(list)) continue;
    for (const rawCh of list) {
      if (!rawCh?.slug || !SLUG_REGEX.test(rawCh.slug)) continue;
      if (!isFrancophoneChannel(rawCh)) continue;
      if (bySlug.has(rawCh.slug)) continue;

      const ch = sanitizeChannel(rawCh);
      const norm = normalizeChannelName(ch.name);
      if (!norm || byNorm.has(norm)) continue;

      const existing = extraBestByNorm.get(norm);
      if (!existing || scoreChannelQuality(ch) > scoreChannelQuality(existing)) {
        extraBestByNorm.set(norm, ch);
      }
    }
  }

  const extraChannels = Array.from(extraBestByNorm.values());
  const all = [...bySlug.values(), ...extraChannels];

  return {
    success: true,
    sport,
    featured,
    all,
    addedFrancophoneCount: extraChannels.length,
  };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  registerHlsTestRoutes(app);
  registerAnimeLabRoutes(app);

  app.get('/api/tv/resolve', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : undefined;
    const rawSlug = typeof req.query.slug === 'string' ? req.query.slug : undefined;

    const { slug, error } = extractSlugFromInput(rawUrl, rawSlug);
    if (error || !slug) {
      res.status(400).json({ success: false, error: error || 'Requête invalide.' });
      return;
    }

    try {
      const [channelData, playerData] = await Promise.all([
        fetchJsonWithFallback(`/api/live-tv/channels/${encodeURIComponent(slug)}`),
        fetchJsonWithFallback(`/api/live-tv/player/${encodeURIComponent(slug)}`),
      ]);

      const rawChannel = (channelData?.channel as StreamFlixChannel | undefined) ?? undefined;
      const candidatePlayerUrl =
        (typeof playerData?.playerUrl === 'string' ? playerData.playerUrl : '') ||
        (typeof rawChannel?.playerUrl === 'string' ? rawChannel.playerUrl : '');

      const playerUrl = normalizePlayerUrl(candidatePlayerUrl);
      if (!playerUrl) {
        res.status(502).json({
          success: false,
          error: `Impossible de récupérer le flux pour "${slug}". Vérifiez que la chaîne existe sur StreamFlix.`,
        });
        return;
      }

      const variants = await extractVariantsFromPlayer(playerUrl, slug);

      const channel: StreamFlixChannel = {
        slug,
        name: rawChannel?.name || slug.toUpperCase().replace(/-/g, ' '),
        country: rawChannel?.country || 'France',
        categoryId: rawChannel?.categoryId || 'sport',
        categoryLabel: rawChannel?.categoryLabel || 'Sport',
        logo: sanitizeLogo(rawChannel?.logo),
        accent: rawChannel?.accent || '#E11D48',
        shortName: rawChannel?.shortName || 'TV',
      };

      res.json({
        success: true,
        channel,
        playerUrl,
        variants,
        sourceUrl: `https://stream-flix.sbs/tv/regarder/${encodeURIComponent(slug)}`,
        resolvedAt: new Date().toISOString(),
      });
    } catch {
      res.status(502).json({
        success: false,
        error: 'Erreur de connexion au fournisseur StreamFlix.',
      });
    }
  });

  app.get('/api/tv/catalog', async (_req, res) => {
    try {
      if (catalogCache && Date.now() < catalogCache.expiresAt && catalogCache.payload.all.length > 0) {
        res.json(catalogCache.payload);
        return;
      }

      const payload = await buildFrancophoneCatalog();
      if (payload.all.length > 0) {
        catalogCache = {
          expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
          payload,
        };
      }

      res.json(payload);
    } catch {
      res.status(502).json({
        success: false,
        error: 'Impossible de charger le guide des chaînes.',
      });
    }
  });

  app.get('/api/tv/logos', async (_req, res) => {
    try {
      const payload =
        catalogCache && Date.now() < catalogCache.expiresAt && catalogCache.payload.all.length > 0
          ? catalogCache.payload
          : await buildFrancophoneCatalog();

      if (payload.all.length > 0 && (!catalogCache || Date.now() >= catalogCache.expiresAt)) {
        catalogCache = {
          expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
          payload,
        };
      }

      const items = payload.all.map((ch) => ({
        slug: ch.slug,
        name: ch.name,
        categoryId: ch.categoryId || 'autres',
        categoryLabel: ch.categoryLabel || 'Autres chaînes',
        country: ch.country || 'France',
        logoUrl: ch.logo
          ? ch.logo.startsWith('/')
            ? `https://stream-flix.sbs${ch.logo}`
            : ch.logo
          : null,
      }));

      res.json({
        success: true,
        total: items.length,
        withLogoCount: items.filter((item) => Boolean(item.logoUrl)).length,
        items,
      });
    } catch {
      res.status(502).json({
        success: false,
        error: 'Impossible de récupérer la liste des logos.',
      });
    }
  });

  app.get('/api/tv/logo', async (req, res) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    if (!LOGO_PATH_REGEX.test(rawPath)) {
      res.status(400).send('Invalid logo path');
      return;
    }

    for (const base of STREAMFLIX_BASES) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const upstream = await fetch(`${base}${rawPath}`, {
          headers: { 'User-Agent': USER_AGENT },
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!upstream.ok) continue;
        const contentType = upstream.headers.get('content-type') || 'image/svg+xml';
        if (!contentType.startsWith('image/')) continue;

        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buffer);
        return;
      } catch {
        // Try next mirror
      }
    }

    res.status(404).send('Logo not found');
  });

  const distPath = path.resolve(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distPath);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JEMFLiX TV listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
