import { useState } from 'react';
import { Tv } from 'lucide-react';

interface ChannelLogoProps {
  logo?: string;
  name: string;
  shortName?: string;
  className?: string;
}

export function ChannelLogo({ logo, name, shortName, className = 'h-8 w-12' }: ChannelLogoProps) {
  const [failed, setFailed] = useState(false);

  const safeLogoUrl =
    logo && logo.startsWith('/tv-logos/') ? `/api/tv/logo?path=${encodeURIComponent(logo)}` : '';

  if (safeLogoUrl && !failed) {
    return (
      <img
        src={safeLogoUrl}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`object-contain select-none ${className}`}
      />
    );
  }

  return (
    <span className="inline-flex items-center justify-center gap-1 font-display text-xs font-semibold tracking-tight text-zinc-200">
      <Tv className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
      <span>{shortName || name.slice(0, 4)}</span>
    </span>
  );
}
