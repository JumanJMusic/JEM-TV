import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Play,
  Radio,
  RefreshCw,
  Search,
  Server,
  SkipForward,
} from 'lucide-react';
import { AnimeLabPage } from './components/AnimeLabPage';
import { ChannelLogo } from './components/ChannelLogo';
import { FireTvMode } from './components/FireTvMode';
import { HlsLabPlayer } from './components/HlsLabPlayer';
import { StreamPlayer } from './components/StreamPlayer';
import type { ResolvedStream, ServerVariant, TvCatalogResponse, TvChannel } from './types/tv';

const TARGET_STREAM_URL = 'https://stream-flix.sbs/tv/regarder/canal-sport-fhd-b';
const DEFAULT_SLUG = 'canal-sport-fhd-b';
const SELECTED_STORAGE_KEY = 'jemflix_selected_slugs_v1';

type CatalogFilter = 'sport' | 'featured' | 'all';

function isHlsLabMode(): boolean {
  if (typeof window === 'undefined') return false;
  const sp = new URLSearchParams(window.location.search);
  return sp.get('lab') === 'hls' || window.location.pathname.replace(/\/+$/, '') === '/test-hls';
}

function isAnimeShareMode(): boolean {
  if (typeof window === 'undefined') return false;
  const sp = new URLSearchParams(window.location.search);
  const path = window.location.pathname.replace(/\/+$/, '');
  return (
    path === '/animes' ||
    path === '/anime' ||
    sp.get('view') === 'animes' ||
    sp.get('share') === 'animes'
  );
}

function isAnimeLabMode(): boolean {
  if (typeof window === 'undefined') return false;
  const sp = new URLSearchParams(window.location.search);
  return sp.get('lab') === 'anime' || window.location.pathname.replace(/\/+$/, '') === '/test-anime';
}

function resolveAbsoluteLogoUrl(logo?: string): string {
  if (!logo) return '';
  const trimmed = logo.trim();
  if (trimmed.startsWith('/')) return `https://stream-flix.sbs${trimmed}`;
  return trimmed;
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function App() {
  if (isAnimeShareMode()) {
    return <AnimeLabPage standalone />;
  }
  if (isAnimeLabMode()) {
    return <AnimeLabPage />;
  }
  if (isHlsLabMode()) {
    return <HlsLabPlayer />;
  }
  return <MainTvApp />;
}

function MainTvApp() {
  const [resolved, setResolved] = useState<ResolvedStream | null>(null);
  const [activeSlug, setActiveSlug] = useState<string>(DEFAULT_SLUG);
  const [loadingStream, setLoadingStream] = useState<boolean>(true);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [theaterMode, setTheaterMode] = useState<boolean>(false);
  const [tvMode, setTvMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('tv') === '1') return true;
    return /\b(AFT[A-Z0-9]*|FireTV|Android TV|GoogleTV)\b/i.test(navigator.userAgent);
  });

  const [urlInput, setUrlInput] = useState<string>(TARGET_STREAM_URL);
  const [urlError, setUrlError] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<TvCatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(true);
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('sport');
  const [categorySubFilter, setCategorySubFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedSlugs, setSelectedSlugs] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set();
    try {
      const raw = window.localStorage.getItem(SELECTED_STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed.filter((s) => typeof s === 'string')) : new Set();
    } catch {
      return new Set();
    }
  });
  const [exportStatus, setExportStatus] = useState<'idle' | 'downloaded' | 'copied'>('idle');

  const resolveChannel = useCallback(async (params: { slug?: string; url?: string }) => {
    setLoadingStream(true);
    setStreamError(null);
    setUrlError(null);

    try {
      const qs = new URLSearchParams();
      if (params.url) {
        qs.set('url', params.url);
      } else {
        qs.set('slug', params.slug || DEFAULT_SLUG);
      }

      const res = await fetch(`/api/tv/resolve?${qs.toString()}`);
      const data = (await res.json()) as ResolvedStream & { error?: string };

      if (!res.ok || !data.success) {
        const msg = data.error || 'Impossible de charger cette chaîne.';
        if (params.url) setUrlError(msg);
        setStreamError(msg);
        return;
      }

      setResolved(data);
      setActiveSlug(data.channel.slug);
      setUrlInput(data.sourceUrl);
    } catch {
      setStreamError('Erreur réseau lors de la résolution du flux.');
    } finally {
      setLoadingStream(false);
    }
  }, []);

  useEffect(() => {
    resolveChannel({ url: TARGET_STREAM_URL });
  }, [resolveChannel]);

  useEffect(() => {
    let active = true;
    setCatalogLoading(true);
    fetch('/api/tv/catalog')
      .then((r) => r.json())
      .then((data: TvCatalogResponse) => {
        if (active && data?.success) {
          setCatalog(data);
        }
      })
      .catch(() => {
        // Guide remains optional if catalog fails
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const variants: ServerVariant[] = useMemo(() => {
    if (resolved?.variants && resolved.variants.length > 0) {
      return resolved.variants;
    }
    return [
      {
        slug: activeSlug,
        label: 'Serveur principal · FHD',
        qualityTag: 'FHD 1080p',
        active: true,
      },
    ];
  }, [resolved, activeSlug]);

  const handleNextServer = () => {
    if (variants.length < 2) return;
    const idx = variants.findIndex((v) => v.slug === activeSlug);
    const next = variants[(idx + 1) % variants.length];
    if (next) {
      resolveChannel({ slug: next.slug });
    }
  };

  const handleUrlSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setUrlError('Veuillez saisir une URL stream-flix.sbs/tv/regarder/...');
      return;
    }
    resolveChannel({ url: trimmed });
  };

  const availableCategories = useMemo(() => {
    if (!catalog?.all) return [];
    const counts = new Map<string, { id: string; label: string; count: number }>();
    for (const ch of catalog.all) {
      const id = ch.categoryId || 'autres';
      const label = ch.categoryLabel || 'Autres chaînes';
      const prev = counts.get(id);
      if (prev) prev.count += 1;
      else counts.set(id, { id, label, count: 1 });
    }
    return Array.from(counts.values());
  }, [catalog]);

  const displayedChannels: TvChannel[] = useMemo(() => {
    if (!catalog) return [];
    const q = searchQuery.trim().toLowerCase();

    let base =
      catalogFilter === 'sport'
        ? catalog.sport
        : catalogFilter === 'featured'
          ? catalog.featured
          : catalog.all;

    if (catalogFilter === 'all' && categorySubFilter !== 'all') {
      base = base.filter((ch) => (ch.categoryId || 'autres') === categorySubFilter);
    }

    if (!q) return base;
    const searchPool = catalogFilter === 'sport' || catalogFilter === 'featured' ? base : catalog.all;
    return searchPool.filter(
      (ch) =>
        ch.name.toLowerCase().includes(q) ||
        ch.slug.toLowerCase().includes(q) ||
        (ch.shortName && ch.shortName.toLowerCase().includes(q)) ||
        (ch.country && ch.country.toLowerCase().includes(q)) ||
        (ch.categoryLabel && ch.categoryLabel.toLowerCase().includes(q))
    );
  }, [catalog, catalogFilter, categorySubFilter, searchQuery]);

  const currentChannel = resolved?.channel;

  useEffect(() => {
    try {
      window.localStorage.setItem(SELECTED_STORAGE_KEY, JSON.stringify(Array.from(selectedSlugs)));
    } catch {
      // Ignore storage quota issues
    }
  }, [selectedSlugs]);

  const channelMapBySlug = useMemo(() => {
    const map = new Map<string, TvChannel>();
    for (const ch of catalog?.all || []) {
      map.set(ch.slug, ch);
    }
    return map;
  }, [catalog]);

  const toggleSlugSelection = useCallback((slug: string) => {
    setSelectedSlugs((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }, []);

  const allDisplayedSelected = useMemo(() => {
    if (displayedChannels.length === 0) return false;
    return displayedChannels.every((ch) => selectedSlugs.has(ch.slug));
  }, [displayedChannels, selectedSlugs]);

  const handleToggleDisplayedSelection = () => {
    setSelectedSlugs((prev) => {
      const next = new Set(prev);
      if (allDisplayedSelected) {
        for (const ch of displayedChannels) next.delete(ch.slug);
      } else {
        for (const ch of displayedChannels) next.add(ch.slug);
      }
      return next;
    });
  };

  const selectedChannelsList = useMemo(() => {
    const ordered: TvChannel[] = [];
    for (const ch of catalog?.all || []) {
      if (selectedSlugs.has(ch.slug)) ordered.push(ch);
    }
    for (const slug of selectedSlugs) {
      if (!channelMapBySlug.has(slug)) {
        ordered.push({ slug, name: slug });
      }
    }
    return ordered;
  }, [catalog, selectedSlugs, channelMapBySlug]);

  const handleExportCsv = () => {
    if (selectedChannelsList.length === 0) return;
    const header = ['Nom de la chaine', 'Logo', 'Slug'].map(escapeCsvCell).join(';');
    const rows = selectedChannelsList.map((ch) =>
      [ch.name, resolveAbsoluteLogoUrl(ch.logo), ch.slug].map(escapeCsvCell).join(';')
    );
    const csvContent = '\uFEFF' + [header, ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'jemflix-chaines-selectionnees.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportStatus('downloaded');
    window.setTimeout(() => setExportStatus('idle'), 2500);
  };

  const handleCopyTable = async () => {
    if (selectedChannelsList.length === 0) return;
    const header = 'Nom de la chaine\tLogo\tSlug';
    const rows = selectedChannelsList.map(
      (ch) => `${ch.name.replace(/[\t\r\n]+/g, ' ')}\t${resolveAbsoluteLogoUrl(ch.logo)}\t${ch.slug}`
    );
    try {
      await navigator.clipboard.writeText([header, ...rows].join('\n'));
      setExportStatus('copied');
      window.setTimeout(() => setExportStatus('idle'), 2500);
    } catch {
      handleExportCsv();
    }
  };

  const tvMenuChannels: TvChannel[] = useMemo(() => {
    if (catalog?.all && catalog.all.length > 0) {
      return catalog.all;
    }
    return [
      {
        slug: DEFAULT_SLUG,
        name: 'CANAL+ SPORT FHD',
        country: 'France',
        categoryLabel: 'Sport',
        shortName: 'C+ Sport',
      },
    ];
  }, [catalog]);

  if (tvMode) {
    return (
      <FireTvMode
        channelName={currentChannel?.name || 'CANAL+ SPORT FHD'}
        channelLogo={currentChannel?.logo}
        channelShortName={currentChannel?.shortName || 'C+ Sport'}
        activeSlug={activeSlug}
        playerUrl={resolved?.playerUrl || ''}
        loading={loadingStream}
        error={streamError}
        variants={variants}
        channels={tvMenuChannels}
        onSelectChannel={(slug) => resolveChannel({ slug })}
        onSelectServer={(slug) => resolveChannel({ slug })}
        onReload={() => resolveChannel({ slug: activeSlug })}
        onExitTvMode={() => setTvMode(false)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#090A0F] text-zinc-100">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#090A0F]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          <a
            href="#lecteur"
            aria-label="JEMFLiX TV"
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <img
              src="/assets/aistudio/image_7e01d770.png"
              alt="JEMFLiX"
              className="h-9 w-auto object-contain select-none mix-blend-lighten"
            />
            <span className="font-display text-sm font-bold tracking-wider text-zinc-100">
              TV
            </span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-zinc-400">
            <a
              href="#lecteur"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Lecteur
            </a>
            <a
              href="#serveurs"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Serveurs
            </a>
            <a
              href="#chaines"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Chaînes
            </a>
            <a
              href={resolved?.sourceUrl || TARGET_STREAM_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <span>Source</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => resolveChannel({ slug: activeSlug })}
              disabled={loadingStream}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingStream ? 'animate-spin' : ''}`} />
              <span>Actualiser le flux</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
        <div
          className={`grid gap-6 ${
            theaterMode ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px]'
          }`}
        >
          {/* Main Broadcast Viewport */}
          <div className="min-w-0 space-y-6">
            <StreamPlayer
              channelName={currentChannel?.name || 'CANAL+ SPORT FHD'}
              activeSlug={activeSlug}
              playerUrl={resolved?.playerUrl || ''}
              loading={loadingStream}
              error={streamError}
              theaterMode={theaterMode}
              hasNextServer={variants.length > 1}
              onToggleTheater={() => setTheaterMode((v) => !v)}
              onToggleTvMode={() => setTvMode(true)}
              onReload={() => resolveChannel({ slug: activeSlug })}
              onNextServer={handleNextServer}
            />

            {/* Channel Identity & Unboxed Metadata */}
            <section className="rounded-xl border border-white/[0.08] bg-[#101218] p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-4">
                  <div className="flex h-14 w-20 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#090A0F] px-2">
                    <ChannelLogo
                      logo={currentChannel?.logo}
                      name={currentChannel?.name || 'CANAL+ SPORT FHD'}
                      shortName={currentChannel?.shortName || 'C+ Sport'}
                      className="h-9 w-14"
                    />
                  </div>
                  <div className="min-w-0">
                    <h1 className="truncate font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
                      {currentChannel?.name || 'CANAL+ SPORT FHD'}
                    </h1>
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                      <span className="inline-flex items-center gap-1.5 font-medium text-rose-400">
                        <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                        Direct
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{currentChannel?.country || 'France'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{currentChannel?.categoryLabel || 'Sport'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-zinc-300 tabular-nums">{activeSlug}</span>
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => resolveChannel({ url: TARGET_STREAM_URL })}
                    className="inline-flex h-10 items-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5 text-rose-400" />
                    <span>Canal+ Sport FHD</span>
                  </button>
                  {variants.length > 1 && (
                    <button
                      type="button"
                      onClick={handleNextServer}
                      className="inline-flex h-10 items-center gap-2 rounded-lg bg-zinc-100 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white whitespace-nowrap shrink-0"
                    >
                      <span>Serveur suivant</span>
                      <SkipForward className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Server Variants Switcher */}
              <div id="serveurs" className="mt-5 border-t border-white/[0.08] pt-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="inline-flex items-center gap-2 font-display text-sm font-semibold text-zinc-200">
                    <Server className="h-4 w-4 text-zinc-400" aria-hidden="true" />
                    <span>Serveurs disponibles</span>
                  </h2>
                  <span className="text-xs text-zinc-400 tabular-nums">
                    {variants.length} {variants.length > 1 ? 'sources actives' : 'source active'}
                  </span>
                </div>

                <div
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3"
                  role="radiogroup"
                  aria-label="Sélectionner un serveur de diffusion"
                >
                  {variants.map((variant) => {
                    const isSelected = variant.slug === activeSlug;
                    return (
                      <button
                        key={variant.slug}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => resolveChannel({ slug: variant.slug })}
                        className={`flex h-11 items-center justify-between gap-3 rounded-lg border px-3.5 text-left transition-colors ${
                          isSelected
                            ? 'border-rose-500/60 bg-rose-500/15 text-white'
                            : 'border-white/[0.08] bg-[#090A0F] text-zinc-300 hover:border-white/20 hover:bg-zinc-900'
                        }`}
                      >
                        <span className="truncate text-xs font-medium">{variant.label}</span>
                        <span
                          className={`font-mono text-[11px] tabular-nums shrink-0 ${
                            isSelected ? 'text-rose-300' : 'text-zinc-500'
                          }`}
                        >
                          {variant.qualityTag}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Custom StreamFlix URL Input */}
              <form
                onSubmit={handleUrlSubmit}
                className="mt-5 border-t border-white/[0.08] pt-5"
              >
                <label
                  htmlFor="streamflix-url"
                  className="block font-display text-sm font-semibold text-zinc-200"
                >
                  Charger une URL StreamFlix
                </label>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Collez un lien direct <span className="font-mono text-zinc-300">stream-flix.sbs/tv/regarder/...</span> pour l’ouvrir dans le lecteur.
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <Link2
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
                      aria-hidden="true"
                    />
                    <input
                      id="streamflix-url"
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://stream-flix.sbs/tv/regarder/canal-sport-fhd-b"
                      className="h-11 w-full rounded-lg border border-white/[0.1] bg-[#090A0F] pl-9 pr-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loadingStream}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-zinc-100 px-5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Lire la chaîne</span>
                  </button>
                </div>
                {urlError && (
                  <p className="mt-2 text-xs text-rose-400" role="alert">
                    {urlError}
                  </p>
                )}
              </form>
            </section>
          </div>

          {/* Right Sidebar: Channel Guide */}
          <aside
            id="chaines"
            className="flex flex-col rounded-xl border border-white/[0.08] bg-[#101218] overflow-hidden lg:max-h-[calc(100vh-7rem)] lg:sticky lg:top-22"
          >
            <div className="border-b border-white/[0.08] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold text-white">
                  Guide des chaînes
                </h2>
                <span className="font-mono text-xs text-zinc-400 tabular-nums">
                  {displayedChannels.length}
                </span>
              </div>

              {/* Functional Segmented Filter */}
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#090A0F] p-1 border border-white/[0.06]">
                {(
                  [
                    { id: 'sport', label: 'Sport' },
                    { id: 'featured', label: 'Populaires' },
                    { id: 'all', label: 'Francophones' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCatalogFilter(tab.id)}
                    className={`h-9 rounded-md px-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      catalogFilter === tab.id
                        ? 'bg-zinc-800 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {catalogFilter === 'all' && availableCategories.length > 1 && (
                <select
                  aria-label="Filtrer par catégorie francophone"
                  value={categorySubFilter}
                  onChange={(e) => setCategorySubFilter(e.target.value)}
                  className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#090A0F] px-3 text-xs text-zinc-200 focus:border-rose-500 focus:outline-none"
                >
                  <option value="all">
                    Toutes les catégories ({catalog?.all.length || 0})
                  </option>
                  {availableCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label} ({cat.count})
                    </option>
                  ))}
                </select>
              )}

              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher une chaîne, pays..."
                  aria-label="Rechercher une chaîne"
                  className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090A0F] pl-9 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                <span className="font-mono text-zinc-300 tabular-nums">
                  {selectedSlugs.size} cochée{selectedSlugs.size > 1 ? 's' : ''}
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleToggleDisplayedSelection}
                    disabled={displayedChannels.length === 0}
                    className="font-medium text-zinc-300 hover:text-white disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    {allDisplayedSelected ? 'Tout décocher' : 'Tout cocher'}
                  </button>
                  {selectedSlugs.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedSlugs(new Set())}
                      className="font-medium text-rose-400 hover:text-rose-300 whitespace-nowrap shrink-0"
                    >
                      Vider
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-white/[0.05]">
              {catalogLoading ? (
                <div className="space-y-2 p-4">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-12 animate-pulse rounded-lg bg-zinc-900/80"
                    />
                  ))}
                </div>
              ) : displayedChannels.length === 0 ? (
                <div className="p-6 text-center text-xs text-zinc-400">
                  Aucune chaîne ne correspond à votre recherche.
                </div>
              ) : (
                displayedChannels.map((ch) => {
                  const isCurrent =
                    ch.slug === activeSlug ||
                    (activeSlug.startsWith('canal-sport') && ch.slug === 'canal-sport-fhd-b');
                  const isChecked = selectedSlugs.has(ch.slug);
                  return (
                    <div
                      key={ch.slug}
                      className={`flex w-full items-center gap-2 px-3 py-2.5 transition-colors ${
                        isCurrent
                          ? 'bg-rose-500/10 text-white'
                          : isChecked
                            ? 'bg-white/[0.03] text-white'
                            : 'text-zinc-300 hover:bg-white/[0.03] hover:text-white'
                      }`}
                    >
                      <label className="flex h-10 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-white/[0.05]">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSlugSelection(ch.slug)}
                          aria-label={`Sélectionner ${ch.name}`}
                          className="h-4 w-4 cursor-pointer rounded border-zinc-600 bg-[#090A0F] accent-rose-600"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => resolveChannel({ slug: ch.slug })}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#090A0F] px-1.5">
                          <ChannelLogo
                            logo={ch.logo}
                            name={ch.name}
                            shortName={ch.shortName}
                            className="h-6 w-10"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold">{ch.name}</p>
                          <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                            {ch.country || 'France'} · {ch.categoryLabel || 'TV'}
                          </p>
                        </div>
                        {isCurrent && (
                          <span className="text-[11px] font-semibold text-rose-400 shrink-0">
                            En cours
                          </span>
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {selectedSlugs.size > 0 && (
              <div className="border-t border-white/[0.08] bg-[#0D0F16] p-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-rose-500 whitespace-nowrap shrink-0"
                >
                  {exportStatus === 'downloaded' ? (
                    <>
                      <Check className="h-4 w-4" />
                      <span>Fichier exporté ({selectedSlugs.size})</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" />
                      <span>Exporter CSV ({selectedSlugs.size})</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleCopyTable}
                  title="Copier les 3 colonnes (Nom, Logo, Slug)"
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0"
                >
                  {exportStatus === 'copied' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Copié</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copier</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}
