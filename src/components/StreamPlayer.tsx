import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  SkipForward,
  Tv,
} from 'lucide-react';

interface StreamPlayerProps {
  channelName: string;
  activeSlug: string;
  playerUrl: string;
  loading: boolean;
  error: string | null;
  theaterMode: boolean;
  hasNextServer: boolean;
  onToggleTheater: () => void;
  onToggleTvMode: () => void;
  onReload: () => void;
  onNextServer: () => void;
}

export function StreamPlayer({
  channelName,
  activeSlug,
  playerUrl,
  loading,
  error,
  theaterMode,
  hasNextServer,
  onToggleTheater,
  onToggleTvMode,
  onReload,
  onNextServer,
}: StreamPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [antiPopupMode, setAntiPopupMode] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    setIframeLoaded(false);
  }, [playerUrl, activeSlug, antiPopupMode, reloadNonce]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // Fullscreen may be restricted by parent iframe policy
    }
  };

  const handleLocalReload = () => {
    setReloadNonce((n) => n + 1);
    onReload();
  };

  const showSpinner = loading || (Boolean(playerUrl) && !iframeLoaded && !error);

  return (
    <section id="lecteur" aria-label="Lecteur vidéo en direct" className="w-full">
      <div
        ref={containerRef}
        className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/[0.08] bg-black"
      >
        {playerUrl && !error ? (
          <iframe
            key={`${activeSlug}-${antiPopupMode ? 'safe' : 'std'}-${reloadNonce}`}
            src={playerUrl}
            title={`${channelName} — Lecteur en direct`}
            className="absolute inset-0 h-full w-full border-0 bg-black"
            sandbox={
              antiPopupMode
                ? 'allow-scripts allow-same-origin allow-presentation'
                : undefined
            }
            allow="autoplay *; encrypted-media *; picture-in-picture *; fullscreen *"
            allowFullScreen
            referrerPolicy="origin"
            onLoad={() => setIframeLoaded(true)}
          />
        ) : null}

        {showSpinner && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#090A0F]/95 px-6 text-center">
            <div className="h-9 w-9 animate-spin rounded-full border-2 border-zinc-800 border-t-rose-500" />
            <div className="space-y-1">
              <p className="font-display text-sm font-semibold text-zinc-100">
                Connexion au flux {channelName}
              </p>
              <p className="font-mono text-xs text-zinc-400 tabular-nums">{activeSlug}</p>
            </div>
          </div>
        )}

        {error && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-[#090A0F]/95 px-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="max-w-md space-y-1">
              <p className="font-display text-base font-semibold text-zinc-100">
                Flux momentanément indisponible
              </p>
              <p className="text-sm text-zinc-400">{error}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={handleLocalReload}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-rose-600 px-4 text-sm font-medium text-white transition-colors hover:bg-rose-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-4 w-4" />
                Réessayer
              </button>
              {hasNextServer && (
                <button
                  type="button"
                  onClick={onNextServer}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-white/10 bg-zinc-900 px-4 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0"
                >
                  <span>Serveur suivant</span>
                  <SkipForward className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#101218] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setAntiPopupMode((v) => !v)}
            className={`inline-flex h-10 items-center gap-2 rounded-md border px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              antiPopupMode
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                : 'border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
            title="Bloque les popups et redirections publicitaires dans le lecteur"
          >
            {antiPopupMode ? (
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
            ) : (
              <ShieldOff className="h-4 w-4 text-zinc-400" />
            )}
            <span>{antiPopupMode ? 'Anti-popups actif' : 'Mode standard'}</span>
          </button>

          <span className="hidden text-xs text-zinc-400 sm:inline">
            {antiPopupMode
              ? 'Sandbox activée : redirections publicitaires bloquées'
              : 'Mode non restreint activé'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleLocalReload}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-white/10 bg-zinc-900 px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Recharger</span>
          </button>

          <button
            type="button"
            onClick={onToggleTvMode}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-white/10 bg-zinc-900 px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 whitespace-nowrap shrink-0"
          >
            <Tv className="h-3.5 w-3.5 text-rose-400" />
            <span>Mode TV</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheater}
            className="hidden h-10 items-center gap-2 rounded-md border border-white/10 bg-zinc-900 px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 lg:inline-flex whitespace-nowrap shrink-0"
          >
            {theaterMode ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span>{theaterMode ? 'Vue standard' : 'Mode cinéma'}</span>
          </button>

          <button
            type="button"
            onClick={handleFullscreen}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-zinc-100 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-white whitespace-nowrap shrink-0"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span>{isFullscreen ? 'Quitter' : 'Plein écran'}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
