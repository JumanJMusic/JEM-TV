import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Menu,
  RefreshCw,
  Server,
  ShieldCheck,
  ShieldOff,
  Tv,
  X,
} from 'lucide-react';
import { ChannelLogo } from './ChannelLogo';
import type { ServerVariant, TvChannel } from '../types/tv';

interface FireTvModeProps {
  channelName: string;
  channelLogo?: string;
  channelShortName?: string;
  activeSlug: string;
  playerUrl: string;
  loading: boolean;
  error: string | null;
  variants: ServerVariant[];
  channels: TvChannel[];
  onSelectChannel: (slug: string) => void;
  onSelectServer: (slug: string) => void;
  onReload: () => void;
  onExitTvMode: () => void;
}

type TvTab = 'channels' | 'servers' | 'options';

declare global {
  interface Window {
    __toggleFireTvMenu?: () => boolean;
  }
}

export function FireTvMode({
  channelName,
  channelLogo,
  channelShortName,
  activeSlug,
  playerUrl,
  loading,
  error,
  variants,
  channels,
  onSelectChannel,
  onSelectServer,
  onReload,
  onExitTvMode,
}: FireTvModeProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TvTab>('channels');
  const [selectedCategory, setSelectedCategory] = useState<string>('sport');
  const [antiPopupMode, setAntiPopupMode] = useState(true);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const categories = useMemo(() => {
    const counts = new Map<string, { id: string; label: string; count: number }>();
    for (const ch of channels) {
      const id = ch.categoryId || 'autres';
      const label = ch.categoryLabel || 'Autres chaînes';
      const prev = counts.get(id);
      if (prev) prev.count += 1;
      else counts.set(id, { id, label, count: 1 });
    }
    return [{ id: 'all', label: 'Toutes', count: channels.length }, ...counts.values()];
  }, [channels]);

  const filteredChannels = useMemo(() => {
    if (selectedCategory === 'all') return channels;
    const subset = channels.filter((ch) => (ch.categoryId || 'autres') === selectedCategory);
    return subset.length > 0 ? subset : channels;
  }, [channels, selectedCategory]);

  const menuPanelRef = useRef<HTMLDivElement>(null);
  const menuToggleBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setIframeLoaded(false);
  }, [playerUrl, activeSlug, antiPopupMode, reloadNonce]);

  useEffect(() => {
    window.__toggleFireTvMenu = () => {
      setMenuOpen((prev) => !prev);
      return true;
    };
    return () => {
      delete window.__toggleFireTvMenu;
    };
  }, []);

  useEffect(() => {
    if (menuOpen) {
      const firstBtn = menuPanelRef.current?.querySelector<HTMLButtonElement>(
        'button[data-tv-focus="true"]'
      );
      firstBtn?.focus();
    } else {
      menuToggleBtnRef.current?.focus();
    }
  }, [menuOpen, activeTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'ContextMenu') {
        e.preventDefault();
        setMenuOpen((prev) => !prev);
        return;
      }

      if (!menuOpen) {
        if (e.key === 'ArrowLeft' || e.key === 'm' || e.key === 'M') {
          e.preventDefault();
          setMenuOpen(true);
        }
        return;
      }

      if (e.key === 'ArrowRight' && e.target instanceof HTMLElement && e.target.dataset.tvTab) {
        const order: TvTab[] = ['channels', 'servers', 'options'];
        const next = order[(order.indexOf(activeTab) + 1) % order.length];
        setActiveTab(next);
        e.preventDefault();
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const items = Array.from(
          menuPanelRef.current?.querySelectorAll<HTMLButtonElement>('button[data-tv-item="true"]') || []
        );
        if (items.length === 0) return;
        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        if (e.key === 'ArrowDown') {
          const next = idx < 0 ? 0 : (idx + 1) % items.length;
          items[next]?.focus();
        } else {
          const prev = idx <= 0 ? items.length - 1 : idx - 1;
          items[prev]?.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen, activeTab]);

  const showSpinner = loading || (Boolean(playerUrl) && !iframeLoaded && !error);

  const handleTriggerReload = () => {
    setReloadNonce((n) => n + 1);
    onReload();
    setMenuOpen(false);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black text-zinc-100 select-none">
      {/* Fullscreen Video Layer */}
      {playerUrl && !error ? (
        <iframe
          key={`tv-${activeSlug}-${antiPopupMode ? 'safe' : 'std'}-${reloadNonce}`}
          src={playerUrl}
          title={`${channelName} — Mode TV`}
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

      {/* Loading Overlay */}
      {showSpinner && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-[#090A0F]/95 px-6 text-center">
          <div className="h-12 w-12 animate-spin rounded-full border-2 border-zinc-800 border-t-rose-500" />
          <p className="font-display text-lg font-semibold text-white">
            Chargement de {channelName}
          </p>
          <p className="font-mono text-xs text-zinc-400 tabular-nums">{activeSlug}</p>
        </div>
      )}

      {/* Error Overlay */}
      {error && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-[#090A0F]/95 px-6 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-400">
            <AlertTriangle className="h-7 w-7" />
          </div>
          <div className="max-w-md space-y-1.5">
            <h2 className="font-display text-xl font-bold text-white">
              Flux momentanément indisponible
            </h2>
            <p className="text-sm text-zinc-400">{error}</p>
          </div>
          <div className="flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={handleTriggerReload}
              className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-rose-600 px-6 text-sm font-semibold text-white transition-colors hover:bg-rose-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Réessayer</span>
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-6 text-sm font-semibold text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <Menu className="h-4 w-4" />
              <span>Ouvrir le menu</span>
            </button>
          </div>
        </div>
      )}

      {/* Floating Top-Left Menu Trigger (D-Pad / Touch Friendly) */}
      {!menuOpen && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center justify-between p-4 sm:p-6">
          <button
            ref={menuToggleBtnRef}
            type="button"
            onClick={() => setMenuOpen(true)}
            className="pointer-events-auto inline-flex min-h-12 items-center gap-3 rounded-xl border border-white/15 bg-[#090A0F]/80 px-4 text-sm font-semibold text-white backdrop-blur-md transition-colors hover:bg-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            <Menu className="h-5 w-5 text-rose-400" />
            <span>Menu TV</span>
            <span className="hidden text-xs font-normal text-zinc-400 sm:inline">
              · {channelName}
            </span>
          </button>
        </div>
      )}

      {/* Simple Responsive Firestick Overlay Menu */}
      {menuOpen && (
        <div className="absolute inset-0 z-40 flex bg-black/70 backdrop-blur-sm">
          <div
            ref={menuPanelRef}
            className="flex h-full w-full max-w-md flex-col border-r border-white/10 bg-[#0D0F16] shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#090A0F] px-1.5">
                  <ChannelLogo
                    logo={channelLogo}
                    name={channelName}
                    shortName={channelShortName}
                    className="h-6 w-10"
                  />
                </div>
                <div className="min-w-0">
                  <div className="mb-1 flex items-center gap-1.5">
                    <img
                      src="/assets/aistudio/image_7e01d770.png"
                      alt="JEMFLiX"
                      className="h-4 w-auto object-contain select-none mix-blend-lighten"
                    />
                    <span className="font-display text-[11px] font-bold tracking-wider text-zinc-300">
                      TV
                    </span>
                  </div>
                  <p className="truncate font-display text-base font-bold text-white">
                    {channelName}
                  </p>
                  <p className="truncate font-mono text-xs text-zinc-400 tabular-nums">
                    {activeSlug}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Fermer le menu"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-zinc-900 text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Simple 3-Tab Navigation */}
            <div className="grid grid-cols-3 gap-1.5 border-b border-white/[0.08] bg-[#090A0F] p-2">
              {(
                [
                  { id: 'channels', label: 'Chaînes' },
                  { id: 'servers', label: 'Serveurs' },
                  { id: 'options', label: 'Options' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-tv-tab={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-11 rounded-lg px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                    activeTab === tab.id
                      ? 'bg-rose-600 text-white'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Panel Body */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {activeTab === 'channels' && (
                <>
                  {categories.length > 2 && (
                    <div className="mb-2 flex flex-wrap gap-1.5 pb-1">
                      {categories.map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          data-tv-item="true"
                          onClick={() => setSelectedCategory(cat.id)}
                          className={`min-h-9 rounded-lg border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                            selectedCategory === cat.id
                              ? 'border-rose-500/70 bg-rose-600 text-white'
                              : 'border-white/10 bg-[#121520] text-zinc-300 hover:bg-zinc-800'
                          }`}
                        >
                          {cat.label} ({cat.count})
                        </button>
                      ))}
                    </div>
                  )}
                  {filteredChannels.map((ch, idx) => {
                    const isCurrent =
                      ch.slug === activeSlug ||
                      (activeSlug.startsWith('canal-sport') && ch.slug === 'canal-sport-fhd-b');
                    return (
                      <button
                        key={ch.slug}
                        type="button"
                        data-tv-item="true"
                        data-tv-focus={idx === 0 ? 'true' : undefined}
                        onClick={() => {
                          onSelectChannel(ch.slug);
                          setMenuOpen(false);
                        }}
                        className={`flex min-h-14 w-full items-center gap-3.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                          isCurrent
                            ? 'border-rose-500/60 bg-rose-500/15 text-white'
                            : 'border-white/[0.07] bg-[#121520] text-zinc-200 hover:bg-zinc-800/80'
                        }`}
                      >
                        <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#090A0F] px-1">
                          <ChannelLogo
                            logo={ch.logo}
                            name={ch.name}
                            shortName={ch.shortName}
                            className="h-6 w-10"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">{ch.name}</p>
                          <p className="truncate text-xs text-zinc-400">
                            {ch.categoryLabel || 'Sport'} · {ch.country || 'France'}
                          </p>
                        </div>
                        {isCurrent && <Check className="h-4 w-4 shrink-0 text-rose-400" />}
                      </button>
                    );
                  })}
                </>
              )}

              {activeTab === 'servers' && (
                <>
                  {variants.map((variant, idx) => {
                    const isCurrent = variant.slug === activeSlug;
                    return (
                      <button
                        key={variant.slug}
                        type="button"
                        data-tv-item="true"
                        data-tv-focus={idx === 0 ? 'true' : undefined}
                        onClick={() => {
                          onSelectServer(variant.slug);
                          setMenuOpen(false);
                        }}
                        className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                          isCurrent
                            ? 'border-rose-500/60 bg-rose-500/15 text-white'
                            : 'border-white/[0.07] bg-[#121520] text-zinc-200 hover:bg-zinc-800/80'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <Server className="h-4 w-4 shrink-0 text-zinc-400" />
                          <span className="truncate text-sm font-semibold">{variant.label}</span>
                        </div>
                        <span className="font-mono text-xs text-zinc-400 tabular-nums shrink-0">
                          {variant.qualityTag}
                        </span>
                      </button>
                    );
                  })}
                </>
              )}

              {activeTab === 'options' && (
                <div className="space-y-2.5">
                  <button
                    type="button"
                    data-tv-item="true"
                    data-tv-focus="true"
                    onClick={handleTriggerReload}
                    className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-white/[0.08] bg-[#121520] px-4 text-left text-sm font-semibold text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  >
                    <RefreshCw className="h-5 w-5 text-rose-400" />
                    <span>Actualiser le flux vidéo</span>
                  </button>

                  <button
                    type="button"
                    data-tv-item="true"
                    onClick={() => setAntiPopupMode((v) => !v)}
                    className="flex min-h-14 w-full items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#121520] px-4 text-left text-sm font-semibold text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  >
                    <span className="flex items-center gap-3">
                      {antiPopupMode ? (
                        <ShieldCheck className="h-5 w-5 text-emerald-400" />
                      ) : (
                        <ShieldOff className="h-5 w-5 text-zinc-400" />
                      )}
                      <span>Blocage anti-popups</span>
                    </span>
                    <span className="font-mono text-xs text-zinc-300">
                      {antiPopupMode ? 'ACTIF' : 'INACTIF'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-tv-item="true"
                    onClick={onExitTvMode}
                    className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-white/[0.08] bg-[#121520] px-4 text-left text-sm font-semibold text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                  >
                    <Tv className="h-5 w-5 text-zinc-400" />
                    <span>Revenir à l’interface standard</span>
                  </button>
                </div>
              )}
            </div>

            <div className="border-t border-white/[0.08] px-5 py-3 text-xs text-zinc-400">
              Télécommande : Flèches pour naviguer · OK pour valider · Retour pour masquer
            </div>
          </div>

          {/* Click outside backdrop closes menu */}
          <button
            type="button"
            aria-label="Fermer le menu en cliquant sur la vidéo"
            onClick={() => setMenuOpen(false)}
            className="flex-1 cursor-default bg-transparent"
          />
        </div>
      )}
    </div>
  );
}
