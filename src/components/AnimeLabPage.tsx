import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls, { type ErrorData } from 'hls.js';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Share2,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';

interface AnimeCatalogItem {
  slug: string;
  title: string;
  poster: string;
  hasVf: boolean;
  hasVostfr: boolean;
  kind?: 'Anime' | 'Film' | 'OAV';
}

const ANIME_GENRES = [
  'Action',
  'Aventure',
  'Comédie',
  'Drame',
  'Fantaisie',
  'Isekai',
  'Mystère',
  'Romance',
  'Sci-Fi',
  'Shônen',
  'Sport',
  'Surnaturel',
  'Thriller',
] as const;

interface AnimeSeasonItem {
  id: string;
  label: string;
}

interface AnimeDetail {
  slug: string;
  title: string;
  synopsis: string;
  poster: string;
  seasons: AnimeSeasonItem[];
}

interface ReaderSummary {
  readerIndex: number;
  label: string;
  count: number;
}

interface QualityOption {
  index: number;
  label: string;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function AnimeLabPage({ standalone = false }: { standalone?: boolean }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [shareCopied, setShareCopied] = useState<boolean>(false);

  useEffect(() => {
    if (!standalone) return;
    const prevTitle = document.title;
    document.title = 'JEMFLiX — Animés & Mangas';
    return () => {
      document.title = prevTitle;
    };
  }, [standalone]);

  const handleCopyShareLink = useCallback(async () => {
    const shareUrl = `${window.location.origin}/animes`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2500);
    } catch {
      setShareCopied(false);
    }
  }, []);

  // Catalog state
  const [searchInput, setSearchInput] = useState<string>('');
  const [activeQuery, setActiveQuery] = useState<string>('');
  const [catalogType, setCatalogType] = useState<'all' | 'Anime' | 'Film' | 'Autres'>('all');
  const [catalogLang, setCatalogLang] = useState<'vf' | 'all'>('vf');
  const [catalogGenre, setCatalogGenre] = useState<string>('');
  const [catalogPage, setCatalogPage] = useState<number>(1);
  const [catalogTotalPages, setCatalogTotalPages] = useState<number>(1);
  const [catalogItems, setCatalogItems] = useState<AnimeCatalogItem[]>([]);
  const [catalogHasNext, setCatalogHasNext] = useState<boolean>(false);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // Selected anime + season + episode state (preloaded on One Piece S11 VF)
  const [animeDetail, setAnimeDetail] = useState<AnimeDetail | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string>('one-piece');
  const [selectedSeason, setSelectedSeason] = useState<string>('saison11');
  const [selectedLang, setSelectedLang] = useState<'vf' | 'vostfr'>('vf');
  const [languesDispo, setLanguesDispo] = useState<string[]>(['vf', 'vostfr']);
  const [episodeCount, setEpisodeCount] = useState<number>(0);
  const [readers, setReaders] = useState<ReaderSummary[]>([]);
  const [selectedReader, setSelectedReader] = useState<number>(1);
  const [selectedEp, setSelectedEp] = useState<number>(0);

  // Playback state
  const [streamMode, setStreamMode] = useState<'hls' | 'embed'>('hls');
  const [playlistUrl, setPlaylistUrl] = useState<string>('');
  const [embedUrl, setEmbedUrl] = useState<string>('');
  const [loadingStream, setLoadingStream] = useState<boolean>(true);
  const [streamError, setStreamError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(1);
  const [needsUnmuteTap, setNeedsUnmuteTap] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedLevel, setSelectedLevel] = useState<number>(-1);

  const loadCatalog = useCallback(
    async (
      q: string,
      page: number,
      typeFilter: 'all' | 'Anime' | 'Film' | 'Autres',
      langFilter: 'vf' | 'all',
      genreFilter: string
    ) => {
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const qs = new URLSearchParams();
        if (q.trim()) qs.set('q', q.trim());
        qs.set('page', String(page));
        qs.set('type', typeFilter);
        qs.set('lang', langFilter);
        if (genreFilter) qs.set('genre', genreFilter);

        const res = await fetch(`/api/anime-lab/catalog?${qs.toString()}`);
        const json = (await res.json()) as {
          success?: boolean;
          items?: AnimeCatalogItem[];
          hasNext?: boolean;
          totalPages?: number;
          error?: string;
        };
        if (!res.ok || !json.success) {
          setCatalogError(json.error || 'Catalogue indisponible.');
          return;
        }
        setCatalogItems(json.items || []);
        setCatalogHasNext(Boolean(json.hasNext));
        setCatalogTotalPages(Math.max(page, Number(json.totalPages) || 1));
      } catch {
        setCatalogError('Erreur réseau lors du chargement du catalogue.');
      } finally {
        setCatalogLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadCatalog(activeQuery, catalogPage, catalogType, catalogLang, catalogGenre);
  }, [activeQuery, catalogPage, catalogType, catalogLang, catalogGenre, loadCatalog]);

  const playEpisode = useCallback(
    async (slug: string, season: string, lang: 'vf' | 'vostfr', ep: number, reader: number) => {
      setLoadingStream(true);
      setStreamError(null);
      setPlaylistUrl('');
      setEmbedUrl('');
      setQualities([]);
      setSelectedLevel(-1);
      setCurrentTime(0);
      setDuration(0);

      try {
        const qs = new URLSearchParams({
          slug,
          season,
          lang,
          ep: String(ep),
          reader: String(reader),
        });
        const res = await fetch(`/api/anime-lab/play?${qs.toString()}`);
        const json = (await res.json()) as {
          success?: boolean;
          mode?: 'hls' | 'embed';
          playlistUrl?: string;
          embedUrl?: string;
          error?: string;
        };

        if (!res.ok || !json.success) {
          setStreamError(json.error || 'Épisode indisponible sur ce lecteur.');
          return;
        }

        if (json.mode === 'hls' && json.playlistUrl) {
          setStreamMode('hls');
          setPlaylistUrl(json.playlistUrl);
          setEmbedUrl(json.embedUrl || '');
        } else if (json.embedUrl) {
          setStreamMode('embed');
          setEmbedUrl(json.embedUrl);
        } else {
          setStreamError('Source vidéo introuvable.');
        }
      } catch {
        setStreamError('Erreur réseau lors du chargement de la vidéo.');
      } finally {
        setLoadingStream(false);
      }
    },
    []
  );

  const openSeason = useCallback(
    async (
      slug: string,
      season: string,
      preferredLang: 'vf' | 'vostfr',
      preferredEp = 0,
      preferredReader = 1
    ) => {
      setLoadingStream(true);
      setStreamError(null);

      const tryLoad = async (langToTry: 'vf' | 'vostfr') => {
        const qs = new URLSearchParams({ slug, season, lang: langToTry });
        const res = await fetch(`/api/anime-lab/episodes?${qs.toString()}`);
        const json = (await res.json()) as {
          success?: boolean;
          languesDispo?: string[];
          episodeCount?: number;
          readers?: ReaderSummary[];
          error?: string;
        };
        return { ok: res.ok && json.success, json };
      };

      let result = await tryLoad(preferredLang);
      let finalLang = preferredLang;
      if (!result.ok) {
        const fallbackLang = preferredLang === 'vf' ? 'vostfr' : 'vf';
        const fallbackRes = await tryLoad(fallbackLang);
        if (fallbackRes.ok) {
          result = fallbackRes;
          finalLang = fallbackLang;
        }
      }

      if (!result.ok) {
        setEpisodeCount(0);
        setReaders([]);
        setLoadingStream(false);
        setStreamError(result.json.error || 'Aucun épisode trouvé pour cette saison.');
        return;
      }

      const count = result.json.episodeCount || 0;
      const listReaders = result.json.readers || [];
      const epIdx = Math.max(0, Math.min(preferredEp, Math.max(0, count - 1)));
      const readerIdx =
        listReaders.find((r) => r.readerIndex === preferredReader)?.readerIndex ||
        listReaders[0]?.readerIndex ||
        1;

      setSelectedSlug(slug);
      setSelectedSeason(season);
      setSelectedLang(finalLang);
      setLanguesDispo(result.json.languesDispo || [finalLang]);
      setEpisodeCount(count);
      setReaders(listReaders);
      setSelectedEp(epIdx);
      setSelectedReader(readerIdx);

      if (count > 0) {
        await playEpisode(slug, season, finalLang, epIdx, readerIdx);
      } else {
        setLoadingStream(false);
        setStreamError('Aucun épisode listé.');
      }
    },
    [playEpisode]
  );

  const openAnime = useCallback(
    async (
      slug: string,
      opts?: { season?: string; lang?: 'vf' | 'vostfr'; epIndex?: number }
    ) => {
      setLoadingStream(true);
      setStreamError(null);
      try {
        const res = await fetch(`/api/anime-lab/anime?slug=${encodeURIComponent(slug)}`);
        const json = (await res.json()) as AnimeDetail & { success?: boolean; error?: string };
        if (!res.ok || !json.success) {
          setLoadingStream(false);
          setStreamError(json.error || 'Impossible d’ouvrir cet anime.');
          return;
        }

        setAnimeDetail({
          slug: json.slug,
          title: json.title,
          synopsis: json.synopsis,
          poster: json.poster,
          seasons: json.seasons || [],
        });

        const targetSeason =
          (opts?.season && json.seasons.find((s) => s.id === opts.season)?.id) ||
          opts?.season ||
          json.seasons[0]?.id ||
          'saison1';

        await openSeason(
          json.slug,
          targetSeason,
          opts?.lang || 'vf',
          opts?.epIndex ?? 0,
          1
        );
      } catch {
        setLoadingStream(false);
        setStreamError('Erreur réseau lors du chargement de la fiche anime.');
      }
    },
    [openSeason]
  );

  useEffect(() => {
    void openAnime('one-piece', { season: 'saison11', lang: 'vf', epIndex: 0 });
  }, [openAnime]);

  // Attach hls.js player whenever playlistUrl updates
  useEffect(() => {
    const video = videoRef.current;
    if (!video || streamMode !== 'hls' || !playlistUrl) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const startPlayback = async () => {
      try {
        video.muted = isMuted;
        video.volume = volume;
        await video.play();
        setNeedsUnmuteTap(false);
      } catch {
        video.muted = true;
        setIsMuted(true);
        setNeedsUnmuteTap(true);
        try {
          await video.play();
        } catch {
          // wait for user gesture
        }
      }
    };

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        progressive: true,
        maxBufferLength: 45,
        maxMaxBufferLength: 90,
        backBufferLength: 30,
        maxBufferHole: 0.5,
      });

      hlsRef.current = hls;
      hls.loadSource(playlistUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        setQualities(
          data.levels.map((lvl, idx) => ({
            index: idx,
            label: lvl.height ? `${lvl.height}p` : `Flux ${idx + 1}`,
          }))
        );
        void startPlayback();
      });

      hls.on(Hls.Events.ERROR, (_e, data: ErrorData) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          setStreamError('Lecture interrompue sur ce serveur. Essayez le Lecteur 2.');
        }
      });

      return () => {
        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
      };
    }

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = playlistUrl;
      void startPlayback();
      return () => {
        video.removeAttribute('src');
        video.load();
      };
    }

    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistUrl, streamMode]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onTime = () => {
      setCurrentTime(video.currentTime || 0);
      setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    };
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('loadedmetadata', onTime);
    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('loadedmetadata', onTime);
    };
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setCatalogPage(1);
    setActiveQuery(searchInput.trim());
  };

  const handleTogglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  };

  const handleToggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    const next = !isMuted;
    v.muted = next;
    if (!next && v.volume === 0) {
      v.volume = 1;
      setVolume(1);
    }
    setIsMuted(next);
    setNeedsUnmuteTap(false);
  };

  const handleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (el.requestFullscreen) await el.requestFullscreen();
  };

  const episodesArray = useMemo(() => Array.from({ length: episodeCount }, (_, i) => i), [episodeCount]);

  return (
    <div className="min-h-screen bg-[#090A0F] text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#090A0F]/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-4 min-w-0">
            {!standalone && (
              <a
                href="/"
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Version production</span>
              </a>
            )}
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src="/assets/aistudio/image_7e01d770.png"
                alt="JEMFLiX"
                className="h-8 w-auto object-contain select-none mix-blend-lighten shrink-0"
              />
              <span className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-rose-300 whitespace-nowrap shrink-0">
                {standalone ? 'Animés & Mangas' : 'Lab Animes'}
              </span>
            </div>
          </div>

          {!standalone && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleCopyShareLink()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/25 whitespace-nowrap shrink-0"
              >
                {shareCopied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Lien copié</span>
                  </>
                ) : (
                  <>
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Partager /animes</span>
                  </>
                )}
              </button>
              <a
                href="/?lab=hls"
                className="inline-flex h-9 items-center rounded-lg border border-white/10 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap shrink-0"
              >
                Lab HLS TV
              </a>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 space-y-8">
        {/* Top Player + Season / Episodes Panel */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-5">
            <div
              ref={containerRef}
              className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-black shadow-2xl"
            >
              <div className="relative aspect-video w-full bg-black">
                {streamMode === 'hls' ? (
                  <video
                    ref={videoRef}
                    playsInline
                    onClick={handleTogglePlay}
                    className="h-full w-full cursor-pointer object-contain"
                  />
                ) : embedUrl ? (
                  <iframe
                    src={embedUrl}
                    title={`${animeDetail?.title || selectedSlug} Episode ${selectedEp + 1}`}
                    allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                    allowFullScreen
                    className="h-full w-full border-0"
                  />
                ) : null}

                {loadingStream && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090A0F]/90 p-6 text-center">
                    <div className="h-9 w-9 animate-spin rounded-full border-2 border-zinc-700 border-t-rose-500" />
                    <p className="mt-3 text-sm font-medium text-zinc-200">
                      Chargement de l’épisode {selectedEp + 1}…
                    </p>
                  </div>
                )}

                {!loadingStream && streamError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090A0F]/95 p-6 text-center">
                    <p className="max-w-md text-sm font-medium text-zinc-200">{streamError}</p>
                    <button
                      type="button"
                      onClick={() =>
                        void playEpisode(selectedSlug, selectedSeason, selectedLang, selectedEp, selectedReader)
                      }
                      className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Réessayer</span>
                    </button>
                  </div>
                )}

                {needsUnmuteTap && streamMode === 'hls' && !loadingStream && !streamError && (
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    className="absolute right-4 top-4 inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-3.5 text-xs font-semibold text-white shadow-lg hover:bg-rose-500 whitespace-nowrap shrink-0"
                  >
                    <VolumeX className="h-4 w-4" />
                    <span>Activer le son</span>
                  </button>
                )}
              </div>

              {/* Player Controls */}
              <div className="border-t border-white/[0.08] bg-[#101218] px-4 py-2.5 space-y-2">
                {streamMode === 'hls' && duration > 0 && (
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-[11px] text-zinc-400 tabular-nums shrink-0">
                      {formatClock(currentTime)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={duration}
                      step={1}
                      value={Math.min(currentTime, duration)}
                      onChange={(e) => {
                        const t = Number(e.target.value);
                        if (videoRef.current) videoRef.current.currentTime = t;
                        setCurrentTime(t);
                      }}
                      aria-label="Position de lecture"
                      className="h-1.5 flex-1 cursor-pointer accent-rose-600"
                    />
                    <span className="font-mono text-[11px] text-zinc-400 tabular-nums shrink-0">
                      {formatClock(duration)}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {streamMode === 'hls' && (
                      <>
                        <button
                          type="button"
                          onClick={handleTogglePlay}
                          aria-label={isPlaying ? 'Pause' : 'Lecture'}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#090A0F] text-zinc-100 hover:bg-zinc-800 shrink-0"
                        >
                          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                        </button>
                        <button
                          type="button"
                          onClick={handleToggleMute}
                          aria-label={isMuted ? 'Activer le son' : 'Couper le son'}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#090A0F] text-zinc-100 hover:bg-zinc-800 shrink-0"
                        >
                          {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={isMuted ? 0 : volume}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setVolume(val);
                            if (videoRef.current) {
                              videoRef.current.volume = val;
                              videoRef.current.muted = val === 0;
                            }
                            setIsMuted(val === 0);
                          }}
                          aria-label="Volume"
                          className="hidden sm:block h-1.5 w-20 cursor-pointer accent-rose-600"
                        />
                      </>
                    )}

                    <button
                      type="button"
                      disabled={selectedEp <= 0 || loadingStream}
                      onClick={() => {
                        const prev = Math.max(0, selectedEp - 1);
                        setSelectedEp(prev);
                        void playEpisode(selectedSlug, selectedSeason, selectedLang, prev, selectedReader);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#090A0F] px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <SkipBack className="h-3.5 w-3.5" />
                      <span>Précédent</span>
                    </button>

                    <button
                      type="button"
                      disabled={selectedEp >= episodeCount - 1 || loadingStream}
                      onClick={() => {
                        const next = Math.min(episodeCount - 1, selectedEp + 1);
                        setSelectedEp(next);
                        void playEpisode(selectedSlug, selectedSeason, selectedLang, next, selectedReader);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <span>Épisode suivant</span>
                      <SkipForward className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    {qualities.length > 1 && streamMode === 'hls' && (
                      <select
                        aria-label="Qualité vidéo"
                        value={selectedLevel}
                        onChange={(e) => {
                          const lvl = Number(e.target.value);
                          setSelectedLevel(lvl);
                          if (hlsRef.current) hlsRef.current.nextLevel = lvl;
                        }}
                        className="h-9 rounded-lg border border-white/10 bg-[#090A0F] px-2.5 text-xs text-zinc-200 focus:border-rose-500 focus:outline-none"
                      >
                        <option value={-1}>Qualité Auto</option>
                        {qualities.map((q) => (
                          <option key={q.index} value={q.index}>
                            {q.label}
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={handleFullscreen}
                      aria-label={isFullscreen ? 'Quitter plein écran' : 'Plein écran'}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#090A0F] text-zinc-100 hover:bg-zinc-800 shrink-0"
                    >
                      {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Anime Metadata */}
            <section className="rounded-xl border border-white/[0.08] bg-[#101218] p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                {animeDetail?.poster && (
                  <img
                    src={animeDetail.poster}
                    alt={animeDetail.title}
                    className="h-28 w-20 rounded-lg border border-white/10 object-cover shrink-0 bg-[#090A0F]"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-display text-xl font-bold text-white">
                      {animeDetail?.title || selectedSlug}
                    </h1>
                    <span className="font-mono text-xs text-rose-400">
                      {selectedSeason.toUpperCase()} · ÉP {selectedEp + 1} · {selectedLang.toUpperCase()}
                    </span>
                  </div>
                  {animeDetail?.synopsis && (
                    <p className="line-clamp-3 text-xs leading-relaxed text-zinc-400">
                      {animeDetail.synopsis}
                    </p>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* Right Panel: Seasons, Language, Readers, Episodes */}
          <aside className="flex flex-col rounded-xl border border-white/[0.08] bg-[#101218] overflow-hidden lg:max-h-[760px]">
            <div className="border-b border-white/[0.08] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-white">Saison & Épisodes</h2>
                <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#090A0F] p-0.5">
                  {(['vf', 'vostfr'] as const).map((lng) => {
                    const available = languesDispo.includes(lng);
                    const active = selectedLang === lng;
                    return (
                      <button
                        key={lng}
                        type="button"
                        disabled={!available}
                        onClick={() => void openSeason(selectedSlug, selectedSeason, lng, selectedEp, selectedReader)}
                        className={`h-7 rounded px-2.5 text-[11px] font-semibold uppercase transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-rose-600 text-white'
                            : available
                              ? 'text-zinc-400 hover:text-white'
                              : 'text-zinc-700 cursor-not-allowed'
                        }`}
                      >
                        {lng}
                      </button>
                    );
                  })}
                </div>
              </div>

              {animeDetail && animeDetail.seasons.length > 0 && (
                <select
                  aria-label="Choisir une saison"
                  value={selectedSeason}
                  onChange={(e) => void openSeason(selectedSlug, e.target.value, selectedLang, 0, 1)}
                  className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090A0F] px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                >
                  {animeDetail.seasons.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              )}

              {readers.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {readers.map((r) => {
                    const active = r.readerIndex === selectedReader;
                    return (
                      <button
                        key={r.readerIndex}
                        type="button"
                        onClick={() => {
                          setSelectedReader(r.readerIndex);
                          void playEpisode(selectedSlug, selectedSeason, selectedLang, selectedEp, r.readerIndex);
                        }}
                        className={`h-8 rounded-md border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          active
                            ? 'border-rose-500/60 bg-rose-500/15 text-white'
                            : 'border-white/[0.08] bg-[#090A0F] text-zinc-400 hover:text-white'
                        }`}
                      >
                        {r.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {episodesArray.length === 0 ? (
                <p className="p-4 text-center text-xs text-zinc-500">Aucun épisode chargé.</p>
              ) : (
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-5 lg:grid-cols-4">
                  {episodesArray.map((epIdx) => {
                    const active = epIdx === selectedEp;
                    return (
                      <button
                        key={epIdx}
                        type="button"
                        onClick={() => {
                          setSelectedEp(epIdx);
                          void playEpisode(selectedSlug, selectedSeason, selectedLang, epIdx, selectedReader);
                        }}
                        className={`h-10 rounded-lg border font-mono text-xs font-semibold tabular-nums transition-colors ${
                          active
                            ? 'border-rose-500 bg-rose-600 text-white'
                            : 'border-white/[0.08] bg-[#090A0F] text-zinc-300 hover:border-white/25 hover:text-white'
                        }`}
                      >
                        Ép {epIdx + 1}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        </div>

        {/* Full Browseable Anime Catalog */}
        <section className="rounded-xl border border-white/[0.08] bg-[#101218] p-5 space-y-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Catalogue Animes, Films &amp; OAV
              </h2>
              <p className="text-xs text-zinc-400">
                Séries, films d’animation et OAV dédoublonnés · {catalogItems.length} titres affichés sur cette page
              </p>
            </div>

            <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 lg:w-96">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Rechercher un anime, film, OAV..."
                  className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#090A0F] pl-9 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="inline-flex h-10 items-center rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
              >
                Chercher
              </button>
            </form>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#090A0F] p-1">
                {(
                  [
                    { id: 'vf', label: 'VF uniquement' },
                    { id: 'all', label: 'VF + VOSTFR' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setCatalogPage(1);
                      setCatalogLang(item.id);
                    }}
                    className={`h-8 rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      catalogLang === item.id
                        ? 'bg-rose-600 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/[0.08] bg-[#090A0F] p-1">
                {(
                  [
                    { id: 'all', label: 'Tout (sans doublons)' },
                    { id: 'Anime', label: 'Animes' },
                    { id: 'Film', label: 'Films' },
                    { id: 'Autres', label: 'OAV / Spéciaux' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setCatalogPage(1);
                      setCatalogType(tab.id);
                    }}
                    className={`h-8 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      catalogType === tab.id
                        ? 'bg-zinc-800 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <select
              aria-label="Filtrer par genre"
              value={catalogGenre}
              onChange={(e) => {
                setCatalogPage(1);
                setCatalogGenre(e.target.value);
              }}
              className="h-10 rounded-lg border border-white/[0.08] bg-[#090A0F] px-3 text-xs text-zinc-200 focus:border-rose-500 focus:outline-none"
            >
              <option value="">Tous les genres</option>
              {ANIME_GENRES.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-[#090A0F] px-4 py-3 shadow-inner">
            <button
              type="button"
              disabled={catalogPage <= 1 || catalogLoading}
              onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-white/15 bg-zinc-900 px-4 text-xs font-semibold text-white transition-colors hover:border-rose-500/50 hover:bg-zinc-800 disabled:opacity-35 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Page précédente</span>
            </button>

            <div className="inline-flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-600/15 px-4 py-2 font-mono text-sm font-bold text-white tabular-nums">
              <span className="text-xs font-medium uppercase tracking-wider text-rose-300">Page</span>
              <span>
                {catalogPage} / {catalogTotalPages}
              </span>
            </div>

            <button
              type="button"
              disabled={!catalogHasNext || catalogLoading}
              onClick={() => setCatalogPage((p) => p + 1)}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:bg-zinc-900 disabled:text-zinc-500 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              <span>Page suivante</span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {catalogError && <p className="text-xs text-rose-400">{catalogError}</p>}

          {catalogLoading ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
              {Array.from({ length: 16 }).map((_, idx) => (
                <div key={idx} className="aspect-[2/3] animate-pulse rounded-lg bg-zinc-900" />
              ))}
            </div>
          ) : catalogItems.length === 0 ? (
            <p className="py-8 text-center text-sm text-zinc-400">
              Aucun anime trouvé pour cette recherche.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
              {catalogItems.map((item) => {
                const isSelected = item.slug === selectedSlug;
                return (
                  <button
                    key={item.slug}
                    type="button"
                    onClick={() => {
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                      void openAnime(item.slug, {
                        lang: catalogLang === 'vf' || item.hasVf ? 'vf' : 'vostfr',
                      });
                    }}
                    className={`group flex flex-col overflow-hidden rounded-lg border text-left transition-colors ${
                      isSelected
                        ? 'border-rose-500 bg-rose-500/10'
                        : 'border-white/[0.08] bg-[#090A0F] hover:border-white/25'
                    }`}
                  >
                    <div className="relative aspect-[2/3] w-full overflow-hidden bg-zinc-900">
                      {item.poster ? (
                        <img
                          src={item.poster}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center p-2 text-center text-xs text-zinc-500">
                          {item.title}
                        </div>
                      )}
                      {item.kind && item.kind !== 'Anime' && (
                        <span className="absolute right-1.5 top-1.5 rounded bg-black/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                          {item.kind}
                        </span>
                      )}
                      <div className="absolute bottom-1.5 left-1.5 flex gap-1">
                        {item.hasVf && (
                          <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-400">
                            VF
                          </span>
                        )}
                        {item.hasVostfr && (
                          <span className="rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-zinc-200">
                            VOSTFR
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="p-2">
                      <p className="line-clamp-2 text-xs font-semibold text-zinc-100">{item.title}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
