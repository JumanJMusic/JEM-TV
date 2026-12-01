import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls, { type ErrorData } from 'hls.js';
import {
  ArrowLeft,
  FastForward,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Server,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ChannelLogo } from './ChannelLogo';
import type { ResolvedStream, ServerVariant, TvCatalogResponse, TvChannel } from '../types/tv';

const DEFAULT_SLUG = 'canal-sport-fhd-b';

type LatencyPresetId = 'ultra' | 'balanced' | 'standard' | 'antiCut';

interface LatencyPreset {
  id: LatencyPresetId;
  label: string;
  description: string;
  config: {
    lowLatencyMode: boolean;
    liveSyncDurationCount: number;
    liveMaxLatencyDurationCount: number;
    maxBufferLength: number;
    maxMaxBufferLength: number;
    backBufferLength: number;
    maxLiveSyncPlaybackRate: number;
  };
}

const LATENCY_PRESETS: Record<LatencyPresetId, LatencyPreset> = {
  ultra: {
    id: 'ultra',
    label: 'Ultra-faible',
    description: '1 segment devant le direct (latence minimale)',
    config: {
      lowLatencyMode: true,
      liveSyncDurationCount: 1,
      liveMaxLatencyDurationCount: 3,
      maxBufferLength: 10,
      maxMaxBufferLength: 20,
      backBufferLength: 5,
      maxLiveSyncPlaybackRate: 1.15,
    },
  },
  balanced: {
    id: 'balanced',
    label: 'Équilibré',
    description: '2 segments de marge (fluide et réactif)',
    config: {
      lowLatencyMode: true,
      liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 5,
      maxBufferLength: 20,
      maxMaxBufferLength: 45,
      backBufferLength: 12,
      maxLiveSyncPlaybackRate: 1.08,
    },
  },
  standard: {
    id: 'standard',
    label: 'Standard Northlive',
    description: '4 segments de marge (profil lecteur d’origine)',
    config: {
      lowLatencyMode: false,
      liveSyncDurationCount: 4,
      liveMaxLatencyDurationCount: Infinity,
      maxBufferLength: 40,
      maxMaxBufferLength: 90,
      backBufferLength: 30,
      maxLiveSyncPlaybackRate: 1.0,
    },
  },
  antiCut: {
    id: 'antiCut',
    label: 'Anti-coupure max',
    description: 'Tampon étendu (60s) + tolérance maximale aux trous réseau',
    config: {
      lowLatencyMode: false,
      liveSyncDurationCount: 5,
      liveMaxLatencyDurationCount: Infinity,
      maxBufferLength: 60,
      maxMaxBufferLength: 120,
      backBufferLength: 30,
      maxLiveSyncPlaybackRate: 1.0,
    },
  },
};

interface StreamMetrics {
  latencySec: number | null;
  bufferAheadSec: number | null;
  targetDurationSec: number | null;
  resolution: string;
}

interface QualityOption {
  index: number;
  label: string;
}

export function HlsLabPlayer() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const userPausedRef = useRef<boolean>(false);
  const lastTimeRef = useRef<number>(-1);
  const stuckSinceRef = useRef<number>(0);
  const healStageRef = useRef<number>(0);
  const healingRef = useRef<boolean>(false);
  const lastSilentRefreshRef = useRef<number>(0);

  const [activeSlug, setActiveSlug] = useState<string>(DEFAULT_SLUG);
  const [presetId, setPresetId] = useState<LatencyPresetId>('antiCut');
  const [playlistUrl, setPlaylistUrl] = useState<string>('');
  const [channelMeta, setChannelMeta] = useState<ResolvedStream | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(1);
  const [needsUnmuteTap, setNeedsUnmuteTap] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedLevel, setSelectedLevel] = useState<number>(-1);
  const [metrics, setMetrics] = useState<StreamMetrics>({
    latencySec: null,
    bufferAheadSec: null,
    targetDurationSec: null,
    resolution: '—',
  });

  const [catalog, setCatalog] = useState<TvCatalogResponse | null>(null);
  const [catalogFilter, setCatalogFilter] = useState<'sport' | 'featured' | 'all'>('sport');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const loadStream = useCallback(async (slug: string, options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    if (!silent) {
      setLoading(true);
      setError(null);
      setPlaylistUrl('');
      setQualities([]);
      setSelectedLevel(-1);
    }

    userPausedRef.current = false;
    stuckSinceRef.current = 0;
    healStageRef.current = 0;

    try {
      const [streamRes, resolveRes] = await Promise.all([
        fetch(`/api/hls-test/stream?slug=${encodeURIComponent(slug)}`),
        silent ? Promise.resolve(null) : fetch(`/api/tv/resolve?slug=${encodeURIComponent(slug)}`).catch(() => null),
      ]);

      const streamJson = (await streamRes.json()) as {
        success?: boolean;
        playlistUrl?: string;
        slug?: string;
        error?: string;
      };

      if (resolveRes && resolveRes.ok) {
        const metaJson = (await resolveRes.json()) as ResolvedStream;
        if (metaJson?.success) {
          setChannelMeta(metaJson);
        }
      }

      if (!streamRes.ok || !streamJson.success || !streamJson.playlistUrl) {
        if (!silent) {
          setError(streamJson.error || 'Impossible de préparer le flux HLS direct.');
        }
        return false;
      }

      setActiveSlug(streamJson.slug || slug);
      setPlaylistUrl(streamJson.playlistUrl);
      return true;
    } catch {
      if (!silent) {
        setError('Erreur réseau lors de la récupération du flux HLS.');
      }
      return false;
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadStream(activeSlug);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadNonce]);

  useEffect(() => {
    let mounted = true;
    fetch('/api/tv/catalog')
      .then((r) => r.json())
      .then((data: TvCatalogResponse) => {
        if (mounted && data?.success) setCatalog(data);
      })
      .catch(() => {
        // Optional sidebar guide
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playlistUrl) return;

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
        // Fallback to muted autoplay if browser blocks unmuted playback
        video.muted = true;
        setIsMuted(true);
        setNeedsUnmuteTap(true);
        try {
          await video.play();
        } catch {
          // User can click Play manually
        }
      }
    };

    if (Hls.isSupported()) {
      const preset = LATENCY_PRESETS[presetId].config;
      const hls = new Hls({
        enableWorker: true,
        progressive: true,
        lowLatencyMode: preset.lowLatencyMode,
        liveSyncDurationCount: preset.liveSyncDurationCount,
        liveMaxLatencyDurationCount: preset.liveMaxLatencyDurationCount,
        maxBufferLength: preset.maxBufferLength,
        maxMaxBufferLength: preset.maxMaxBufferLength,
        backBufferLength: preset.backBufferLength,
        maxLiveSyncPlaybackRate: preset.maxLiveSyncPlaybackRate,
        maxBufferHole: 0.5,
        highBufferWatchdogPeriod: 2,
        nudgeOffset: 0.15,
        nudgeMaxRetry: 10,
        appendErrorMaxRetry: 6,
        abrBandWidthFactor: 0.85,
        abrBandWidthUpFactor: 0.6,
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 10000,
            maxLoadTimeMs: 30000,
            timeoutRetry: { maxNumRetry: 4, retryDelayMs: 250, maxRetryDelayMs: 2000 },
            errorRetry: {
              maxNumRetry: 6,
              retryDelayMs: 600,
              maxRetryDelayMs: 6000,
              backoff: 'exponential',
            },
          },
        },
        playlistLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 12000,
            maxLoadTimeMs: 22000,
            timeoutRetry: { maxNumRetry: 3, retryDelayMs: 250, maxRetryDelayMs: 2000 },
            errorRetry: {
              maxNumRetry: 5,
              retryDelayMs: 800,
              maxRetryDelayMs: 6000,
              backoff: 'exponential',
            },
          },
        },
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 15000,
            maxLoadTimeMs: 25000,
            timeoutRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 },
            errorRetry: {
              maxNumRetry: 3,
              retryDelayMs: 1000,
              maxRetryDelayMs: 6000,
              backoff: 'exponential',
            },
          },
        },
      });

      hlsRef.current = hls;
      hls.loadSource(playlistUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const opts: QualityOption[] = data.levels.map((lvl, idx) => ({
          index: idx,
          label: lvl.height ? `${lvl.height}p` : `Flux ${idx + 1}`,
        }));
        setQualities(opts);
        void startPlayback();
      });

      hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
        const td = data.details?.targetduration;
        if (typeof td === 'number' && Number.isFinite(td)) {
          setMetrics((prev) => ({ ...prev, targetDurationSec: td }));
        }
      });

      let mediaRecoveries = 0;
      let netRecoveries = 0;
      hls.on(Hls.Events.ERROR, (_event, data: ErrorData) => {
        const code = data.response?.code ?? 0;
        if (!data.fatal) {
          if (code === 401 || code === 403 || code === 410) {
            const now = Date.now();
            if (!healingRef.current && now - lastSilentRefreshRef.current > 12000) {
              lastSilentRefreshRef.current = now;
              healingRef.current = true;
              void loadStream(activeSlug, { silent: true }).finally(() => {
                healingRef.current = false;
              });
            }
          }
          return;
        }

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          mediaRecoveries += 1;
          if (mediaRecoveries === 1) {
            hls.recoverMediaError();
            return;
          }
          if (mediaRecoveries === 2) {
            hls.swapAudioCodec();
            hls.recoverMediaError();
            return;
          }
        }

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRecoveries < 2 && code !== 403 && code !== 404) {
          netRecoveries += 1;
          hls.startLoad();
          return;
        }

        if (!healingRef.current) {
          healingRef.current = true;
          void loadStream(activeSlug, { silent: true }).then((ok) => {
            healingRef.current = false;
            if (!ok) {
              setError('Flux interrompu pendant la lecture HLS. Essayez de recharger ou changer de serveur.');
            }
          });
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

    setError('Ce navigateur ne prend pas en charge la lecture HLS.');
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistUrl, presetId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);

    const timer = window.setInterval(() => {
      const hls = hlsRef.current;
      let bufferAhead: number | null = null;
      if (video.buffered.length > 0) {
        const end = video.buffered.end(video.buffered.length - 1);
        bufferAhead = Math.max(0, end - video.currentTime);
      }

      const latency =
        hls && typeof hls.latency === 'number' && Number.isFinite(hls.latency) && hls.latency > 0
          ? hls.latency
          : null;

      const resolution =
        video.videoWidth > 0 && video.videoHeight > 0
          ? `${video.videoWidth}×${video.videoHeight}`
          : '—';

      setMetrics((prev) => ({
        ...prev,
        latencySec: latency,
        bufferAheadSec: bufferAhead,
        resolution,
      }));

      // Self-healing stall watchdog (nudge buffer holes -> silent session refresh)
      if (!playlistUrl || loading || error || userPausedRef.current) {
        stuckSinceRef.current = 0;
        healStageRef.current = 0;
        return;
      }

      if (video.paused && !video.error) {
        void video.play().catch(() => {});
      }

      const t = video.currentTime;
      if (t !== lastTimeRef.current && !video.error) {
        lastTimeRef.current = t;
        stuckSinceRef.current = 0;
        healStageRef.current = 0;
        return;
      }

      if (healingRef.current) return;
      const now = Date.now();
      if (!stuckSinceRef.current) {
        stuckSinceRef.current = now;
        return;
      }

      const stuckMs = now - stuckSinceRef.current;
      if (healStageRef.current < 1 && stuckMs > 3500) {
        healStageRef.current = 1;
        // Try jumping over a micro buffer hole first
        for (let i = 0; i < video.buffered.length; i += 1) {
          const start = video.buffered.start(i);
          const end = video.buffered.end(i);
          if (start > t && end - start > 0.3) {
            video.currentTime = start + 0.1;
            break;
          }
        }
        hls?.startLoad();
      } else if (healStageRef.current < 2 && stuckMs > 9500) {
        healStageRef.current = 2;
        if (now - lastSilentRefreshRef.current > 10000) {
          lastSilentRefreshRef.current = now;
          healingRef.current = true;
          void loadStream(activeSlug, { silent: true }).finally(() => {
            healingRef.current = false;
            stuckSinceRef.current = 0;
            healStageRef.current = 0;
          });
        }
      }
    }, 500);

    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      window.clearInterval(timer);
    };
  }, [activeSlug, error, loadStream, loading, playlistUrl]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      userPausedRef.current = false;
      void video.play();
    } else {
      userPausedRef.current = true;
      video.pause();
    }
  };

  const handleToggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !isMuted;
    video.muted = nextMuted;
    if (!nextMuted && video.volume === 0) {
      video.volume = 1;
      setVolume(1);
    }
    setIsMuted(nextMuted);
    setNeedsUnmuteTap(false);
  };

  const handleVolumeChange = (nextVol: number) => {
    const video = videoRef.current;
    setVolume(nextVol);
    if (!video) return;
    video.volume = nextVol;
    const muted = nextVol === 0;
    video.muted = muted;
    setIsMuted(muted);
    if (!muted) setNeedsUnmuteTap(false);
  };

  const handleSyncLiveEdge = () => {
    const video = videoRef.current;
    const hls = hlsRef.current;
    if (!video) return;
    if (hls && typeof hls.liveSyncPosition === 'number' && Number.isFinite(hls.liveSyncPosition)) {
      video.currentTime = hls.liveSyncPosition;
      return;
    }
    if (video.seekable.length > 0) {
      const end = video.seekable.end(video.seekable.length - 1);
      video.currentTime = Math.max(0, end - 3);
    }
  };

  const handleLevelChange = (levelIndex: number) => {
    setSelectedLevel(levelIndex);
    if (hlsRef.current) {
      hlsRef.current.nextLevel = levelIndex;
    }
  };

  const handleToggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (el.requestFullscreen) {
      await el.requestFullscreen();
    }
  };

  const variants: ServerVariant[] = useMemo(() => {
    if (channelMeta?.variants && channelMeta.variants.length > 0) {
      return channelMeta.variants;
    }
    return [
      {
        slug: activeSlug,
        label: 'Serveur actif',
        qualityTag: 'Auto',
        active: true,
      },
    ];
  }, [channelMeta, activeSlug]);

  const displayedChannels: TvChannel[] = useMemo(() => {
    if (!catalog) return [];
    const base =
      catalogFilter === 'sport'
        ? catalog.sport
        : catalogFilter === 'featured'
          ? catalog.featured
          : catalog.all;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    const pool = catalogFilter === 'all' ? catalog.all : base;
    return pool.filter(
      (ch) =>
        ch.name.toLowerCase().includes(q) ||
        ch.slug.toLowerCase().includes(q) ||
        (ch.country && ch.country.toLowerCase().includes(q))
    );
  }, [catalog, catalogFilter, searchQuery]);

  return (
    <div className="min-h-screen bg-[#090A0F] text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#090A0F]/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-4 min-w-0">
            <a
              href="/"
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Version production</span>
            </a>
            <div className="flex items-center gap-2 min-w-0">
              <img
                src="/assets/aistudio/image_7e01d770.png"
                alt="JEMFLiX"
                className="h-8 w-auto object-contain select-none mix-blend-lighten shrink-0"
              />
              <span className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-rose-300 whitespace-nowrap shrink-0">
                Lab HLS
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setReloadNonce((n) => n + 1);
              loadStream(activeSlug);
            }}
            disabled={loading}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Recharger le flux</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-5">
            {/* Custom Direct HLS Video Viewport */}
            <div
              ref={containerRef}
              className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-black shadow-2xl"
            >
              <div className="relative aspect-video w-full bg-black">
                <video
                  ref={videoRef}
                  playsInline
                  onClick={handleTogglePlay}
                  className="h-full w-full cursor-pointer object-contain"
                />

                {loading && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090A0F]/90 p-6 text-center">
                    <div className="h-9 w-9 animate-spin rounded-full border-2 border-zinc-700 border-t-rose-500" />
                    <p className="mt-3 text-sm font-medium text-zinc-200">
                      Extraction du flux HLS en cours…
                    </p>
                  </div>
                )}

                {!loading && error && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090A0F]/95 p-6 text-center">
                    <p className="max-w-md text-sm font-medium text-zinc-200">{error}</p>
                    <button
                      type="button"
                      onClick={() => loadStream(activeSlug)}
                      className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Réessayer</span>
                    </button>
                  </div>
                )}

                {needsUnmuteTap && !loading && !error && (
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

              {/* Clean Custom Control Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#101218] px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    aria-label={isPlaying ? 'Mettre en pause' : 'Lire'}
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
                    onChange={(e) => handleVolumeChange(Number(e.target.value))}
                    aria-label="Volume"
                    className="hidden sm:block h-1.5 w-20 cursor-pointer accent-rose-600"
                  />

                  <button
                    type="button"
                    onClick={handleSyncLiveEdge}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#090A0F] px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap shrink-0"
                  >
                    <FastForward className="h-3.5 w-3.5 text-rose-400" />
                    <span>Recaler sur le direct</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {qualities.length > 1 && (
                    <select
                      aria-label="Qualité vidéo"
                      value={selectedLevel}
                      onChange={(e) => handleLevelChange(Number(e.target.value))}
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
                    onClick={handleToggleFullscreen}
                    aria-label={isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#090A0F] text-zinc-100 hover:bg-zinc-800 shrink-0"
                  >
                    {isFullscreen ? (
                      <Minimize2 className="h-4 w-4" />
                    ) : (
                      <Maximize2 className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Latency Profile Switcher & Playback Measurements */}
            <section className="rounded-xl border border-white/[0.08] bg-[#101218] p-5 space-y-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-12 w-16 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#090A0F] px-2">
                    <ChannelLogo
                      logo={channelMeta?.channel.logo}
                      name={channelMeta?.channel.name || activeSlug}
                      shortName={channelMeta?.channel.shortName}
                      className="h-8 w-12"
                    />
                  </div>
                  <div className="min-w-0">
                    <h1 className="truncate font-display text-lg font-bold text-white">
                      {channelMeta?.channel.name || activeSlug.toUpperCase()}
                    </h1>
                    <p className="font-mono text-xs text-zinc-400 tabular-nums">{activeSlug}</p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:flex sm:items-center sm:gap-5">
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-zinc-500">Retard live</p>
                    <p className="font-mono text-sm font-semibold text-white tabular-nums">
                      {metrics.latencySec !== null ? `${metrics.latencySec.toFixed(1)} s` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-zinc-500">Tampon</p>
                    <p className="font-mono text-sm font-semibold text-white tabular-nums">
                      {metrics.bufferAheadSec !== null ? `${metrics.bufferAheadSec.toFixed(1)} s` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-zinc-500">Segments</p>
                    <p className="font-mono text-sm font-semibold text-zinc-300 tabular-nums">
                      {metrics.targetDurationSec !== null ? `${metrics.targetDurationSec} s` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wider text-zinc-500">Image</p>
                    <p className="font-mono text-sm font-semibold text-zinc-300 tabular-nums">
                      {metrics.resolution}
                    </p>
                  </div>
                </div>
              </div>

              <div className="border-t border-white/[0.08] pt-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                    Profil de latence HLS.js
                  </h2>
                  <span className="text-xs text-zinc-400">
                    {LATENCY_PRESETS[presetId].description}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  {(Object.values(LATENCY_PRESETS) as LatencyPreset[]).map((preset) => {
                    const active = preset.id === presetId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setPresetId(preset.id)}
                        className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors ${
                          active
                            ? 'border-rose-500/60 bg-rose-500/15 text-white'
                            : 'border-white/[0.08] bg-[#090A0F] text-zinc-300 hover:border-white/20'
                        }`}
                      >
                        <p className="text-xs font-semibold">{preset.label}</p>
                        <p className="mt-0.5 text-[11px] text-zinc-400">
                          {preset.config.liveSyncDurationCount} segment
                          {preset.config.liveSyncDurationCount > 1 ? 's' : ''} · max{' '}
                          {preset.config.maxBufferLength}s
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="border-t border-white/[0.08] pt-4">
                <h2 className="mb-3 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  <Server className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Serveurs de la chaîne</span>
                </h2>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {variants.map((v) => {
                    const selected = v.slug === activeSlug;
                    return (
                      <button
                        key={v.slug}
                        type="button"
                        onClick={() => loadStream(v.slug)}
                        className={`flex h-10 items-center justify-between gap-2 rounded-lg border px-3 text-left text-xs transition-colors ${
                          selected
                            ? 'border-rose-500/60 bg-rose-500/15 text-white'
                            : 'border-white/[0.08] bg-[#090A0F] text-zinc-300 hover:border-white/20'
                        }`}
                      >
                        <span className="truncate font-medium">{v.label}</span>
                        <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                          {v.qualityTag}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>
          </div>

          {/* Right Sidebar: Channel Test Picker */}
          <aside className="flex flex-col rounded-xl border border-white/[0.08] bg-[#101218] overflow-hidden lg:max-h-[calc(100vh-7rem)] lg:sticky lg:top-22">
            <div className="border-b border-white/[0.08] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-white">
                  Tester une chaîne
                </h2>
                <span className="font-mono text-xs text-zinc-400 tabular-nums">
                  {displayedChannels.length}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/[0.06] bg-[#090A0F] p-1">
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
                    className={`h-8 rounded-md px-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      catalogFilter === tab.id
                        ? 'bg-zinc-800 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher une chaîne…"
                  className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#090A0F] pl-8 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-white/[0.05]">
              {displayedChannels.map((ch) => {
                const isCurrent = ch.slug === activeSlug;
                return (
                  <button
                    key={ch.slug}
                    type="button"
                    onClick={() => loadStream(ch.slug)}
                    className={`flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors ${
                      isCurrent
                        ? 'bg-rose-500/10 text-white'
                        : 'text-zinc-300 hover:bg-white/[0.03] hover:text-white'
                    }`}
                  >
                    <div className="flex h-9 w-12 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#090A0F] px-1">
                      <ChannelLogo
                        logo={ch.logo}
                        name={ch.name}
                        shortName={ch.shortName}
                        className="h-5 w-9"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold">{ch.name}</p>
                      <p className="truncate text-[11px] text-zinc-400">
                        {ch.country || 'France'} · {ch.categoryLabel || 'TV'}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
