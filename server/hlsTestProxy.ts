import type { Express, Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { Readable } from 'node:stream';

const STREAMFLIX_BASES = ['https://stream-flix.sbs', 'https://stream-flix.mom'] as const;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SLUG_REGEX = /^[a-z0-9-]+$/i;
const HEX_ID_REGEX = /^[a-f0-9]{16,40}$/i;

const SESSION_TTL_MS = 30 * 60 * 1000;
const STREAM_AUTH_REFRESH_MS = 220 * 1000;
const MAX_SESSIONS = 40;
const MAX_ASSETS_PER_SESSION = 600;

interface HlsSession {
  sid: string;
  slug: string;
  playerUrl: string;
  apiKey: string;
  playToken: string;
  cookie: string;
  streamAuth: string;
  authRefreshedAt: number;
  masterUrl: string;
  masterAid: string;
  expiresAt: number;
  assetToUrl: Map<string, string>;
  urlToAsset: Map<string, string>;
  assetOrder: string[];
}

const sessions = new Map<string, HlsSession>();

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
    const parts = lower.split('.').map(Number);
    const [a, b] = parts;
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

function isNorthliveHost(hostname: string): boolean {
  return /(^|\.)northlive\.lol$/i.test(hostname);
}

function isAllowedUpstreamUrl(rawUrl: string, allowHttpCdn = false): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && !(allowHttpCdn && u.protocol === 'http:')) {
      return false;
    }
    return !isPrivateOrDisallowedHost(u.hostname);
  } catch {
    return false;
  }
}

function normalizePlayerUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:' || !isNorthliveHost(u.hostname)) return '';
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

function cleanupExpiredSessions(): void {
  const now = Date.now();
  for (const [sid, session] of sessions.entries()) {
    if (session.expiresAt <= now) {
      sessions.delete(sid);
    }
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (!oldest) break;
    sessions.delete(oldest);
  }
}

function registerAsset(session: HlsSession, targetUrl: string): string {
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

function buildProxyAssetPath(sid: string, aid: string): string {
  return `/api/hls-test/asset?sid=${encodeURIComponent(sid)}&aid=${encodeURIComponent(aid)}`;
}

async function fetchPlayerUrlForSlug(slug: string): Promise<string> {
  for (const base of STREAMFLIX_BASES) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(`${base}/api/live-tv/player/${encodeURIComponent(slug)}`, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = (await res.json()) as { success?: boolean; playerUrl?: string };
      if (data?.success && typeof data.playerUrl === 'string') {
        const normalized = normalizePlayerUrl(data.playerUrl);
        if (normalized) return normalized;
      }
    } catch {
      // Try next mirror
    }
  }
  return '';
}

async function refreshStreamAuth(session: HlsSession): Promise<void> {
  if (!session.playToken) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch('https://northlive.lol/api/v1/index.php?route=stream_auth', {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
        Origin: 'https://northlive.lol',
        Referer: session.playerUrl,
        ...(session.cookie ? { Cookie: session.cookie } : {}),
      },
      body: JSON.stringify({ play_token: session.playToken }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return;
    const data = (await res.json()) as { success?: boolean; stream_auth?: string };
    if (data?.success && typeof data.stream_auth === 'string' && data.stream_auth) {
      session.streamAuth = data.stream_auth;
      session.authRefreshedAt = Date.now();
    }
  } catch {
    // Non-fatal if pt= query token is still valid
  }
}

async function createHlsSession(slug: string): Promise<HlsSession> {
  const playerUrl = await fetchPlayerUrlForSlug(slug);
  if (!playerUrl) {
    throw new Error(`Impossible de récupérer la source vidéo pour "${slug}".`);
  }

  const playerParsed = new URL(playerUrl);
  const apiKey = playerParsed.searchParams.get('api_key') || '';
  if (!apiKey) {
    throw new Error('Clé de session absente sur le lecteur source.');
  }

  const pageController = new AbortController();
  const pageTimer = setTimeout(() => pageController.abort(), 8000);
  const pageRes = await fetch(playerUrl, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: 'https://stream-flix.sbs/',
    },
    signal: pageController.signal,
  });
  clearTimeout(pageTimer);

  if (!pageRes.ok) {
    throw new Error(`Lecteur source indisponible (HTTP ${pageRes.status}).`);
  }

  const rawCookie = pageRes.headers.get('set-cookie') || '';
  const cookie = rawCookie ? rawCookie.split(';')[0].trim() : '';
  const html = await pageRes.text();

  const playToken =
    html.match(/PLAY_TOKEN\s*=\s*["']([^"']+)["']/)?.[1] ||
    html.match(/play_token["']?\s*[:=]\s*["']([^"']+)["']/)?.[1] ||
    '';

  if (!playToken) {
    throw new Error('Jeton de lecture introuvable sur le fournisseur.');
  }

  const playController = new AbortController();
  const playTimer = setTimeout(() => playController.abort(), 8000);
  const playRes = await fetch(
    `https://northlive.lol/api/v1/index.php?route=play_url&api_key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        Origin: 'https://northlive.lol',
        Referer: playerUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify({
        slug,
        api_key: apiKey,
        play_token: playToken,
      }),
      signal: playController.signal,
    }
  );
  clearTimeout(playTimer);

  if (!playRes.ok) {
    throw new Error(`Échec de résolution du flux HLS (HTTP ${playRes.status}).`);
  }

  const playData = (await playRes.json()) as { success?: boolean; url?: string; error?: string };
  if (!playData?.success || typeof playData.url !== 'string' || !isAllowedUpstreamUrl(playData.url, true)) {
    throw new Error(playData?.error || 'Flux HLS indisponible pour cette chaîne.');
  }

  cleanupExpiredSessions();
  const sid = randomBytes(16).toString('hex');
  const session: HlsSession = {
    sid,
    slug,
    playerUrl,
    apiKey,
    playToken,
    cookie,
    streamAuth: '',
    authRefreshedAt: 0,
    masterUrl: playData.url,
    masterAid: '',
    expiresAt: Date.now() + SESSION_TTL_MS,
    assetToUrl: new Map(),
    urlToAsset: new Map(),
    assetOrder: [],
  };

  await refreshStreamAuth(session);
  session.masterAid = registerAsset(session, session.masterUrl);
  sessions.set(sid, session);
  return session;
}

async function fetchUpstreamHls(session: HlsSession, targetUrl: string, signal: AbortSignal): Promise<globalThis.Response> {
  if (Date.now() - session.authRefreshedAt > STREAM_AUTH_REFRESH_MS) {
    await refreshStreamAuth(session);
  }

  const parsed = new URL(targetUrl);
  const northlive = isNorthliveHost(parsed.hostname);
  const sameOrigin = parsed.origin === 'https://northlive.lol';

  return fetch(targetUrl, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: session.playerUrl,
      Accept: '*/*',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': sameOrigin ? 'same-origin' : 'cross-site',
      ...(northlive && session.cookie ? { Cookie: session.cookie } : {}),
      ...(northlive && session.streamAuth ? { 'X-Nl-Stream-Auth': session.streamAuth } : {}),
    },
    signal,
  });
}

function rewritePlaylist(session: HlsSession, basePlaylistUrl: string, content: string): string {
  const rewriteUri = (rawUri: string): string => {
    const trimmed = rawUri.trim();
    if (!trimmed || trimmed.startsWith('data:')) return rawUri;
    try {
      const resolved = new URL(trimmed, basePlaylistUrl).toString();
      if (!isAllowedUpstreamUrl(resolved, true)) return rawUri;
      const aid = registerAsset(session, resolved);
      return buildProxyAssetPath(session.sid, aid);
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

export function registerHlsTestRoutes(app: Express): void {
  app.get('/api/hls-test/stream', async (req: Request, res: Response) => {
    const rawSlug = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : 'canal-sport-fhd-b';
    if (!rawSlug || rawSlug.length > 100 || !SLUG_REGEX.test(rawSlug)) {
      res.status(400).json({ success: false, error: 'Identifiant de chaîne invalide.' });
      return;
    }

    try {
      const session = await createHlsSession(rawSlug);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        slug: session.slug,
        sessionId: session.sid,
        playlistUrl: buildProxyAssetPath(session.sid, session.masterAid),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Impossible d’ouvrir le flux HLS.';
      res.status(502).json({ success: false, error: message });
    }
  });

  app.get('/api/hls-test/asset', async (req: Request, res: Response) => {
    const sid = typeof req.query.sid === 'string' ? req.query.sid.trim() : '';
    const aid = typeof req.query.aid === 'string' ? req.query.aid.trim() : '';

    if (!HEX_ID_REGEX.test(sid) || !HEX_ID_REGEX.test(aid)) {
      res.status(400).send('Invalid session parameters');
      return;
    }

    const session = sessions.get(sid);
    if (!session || session.expiresAt <= Date.now()) {
      sessions.delete(sid);
      res.status(404).send('Session expired');
      return;
    }

    const targetUrl = session.assetToUrl.get(aid);
    if (!targetUrl || !isAllowedUpstreamUrl(targetUrl, true)) {
      res.status(403).send('Asset not authorized');
      return;
    }

    session.expiresAt = Date.now() + SESSION_TTL_MS;

    const targetPathHint = new URL(targetUrl).pathname.toLowerCase();
    const targetWrappedHint = (new URL(targetUrl).searchParams.get('u') || '').toLowerCase();
    const isLikelyPlaylist =
      targetPathHint.endsWith('.m3u8') ||
      targetWrappedHint.includes('.m3u8') ||
      aid === session.masterAid;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), isLikelyPlaylist ? 18000 : 32000);
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      let upstream = await fetchUpstreamHls(session, targetUrl, controller.signal);
      if (upstream.status === 401 || upstream.status === 403 || upstream.status === 410) {
        await refreshStreamAuth(session);
        upstream = await fetchUpstreamHls(session, targetUrl, controller.signal);
      }
      clearTimeout(timer);

      if (!upstream.ok) {
        res.status(upstream.status).send(`Upstream error ${upstream.status}`);
        return;
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const targetPath = new URL(targetUrl).pathname.toLowerCase();
      const targetWrappedUrl = (new URL(targetUrl).searchParams.get('u') || '').toLowerCase();

      const looksLikePlaylist =
        contentType.includes('mpegurl') ||
        targetPath.endsWith('.m3u8') ||
        targetWrappedUrl.includes('.m3u8') ||
        aid === session.masterAid;

      if (looksLikePlaylist) {
        const rawText = await upstream.text();
        if (rawText.trimStart().startsWith('#EXTM3U')) {
          const rewritten = rewritePlaylist(session, upstream.url || targetUrl, rawText);
          res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.send(rewritten);
          return;
        }
        res.setHeader('Content-Type', contentType || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rawText);
        return;
      }

      res.setHeader('Content-Type', contentType || 'video/mp2t');
      res.setHeader('Cache-Control', 'no-store');
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) {
        res.setHeader('Content-Length', contentLength);
      }

      if (upstream.body) {
        const nodeStream = Readable.fromWeb(
          upstream.body as unknown as Parameters<typeof Readable.fromWeb>[0]
        );
        nodeStream.on('error', () => {
          if (!res.headersSent) res.status(502).end();
          else res.end();
        });
        nodeStream.pipe(res);
      } else {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.send(buf);
      }
    } catch {
      clearTimeout(timer);
      if (!res.headersSent) {
        res.status(502).send('Stream proxy error');
      }
    }
  });
}
