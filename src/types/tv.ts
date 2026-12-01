export interface TvChannel {
  slug: string;
  name: string;
  country?: string;
  categoryId?: string;
  categoryLabel?: string;
  logo?: string;
  accent?: string;
  shortName?: string;
}

export interface ServerVariant {
  slug: string;
  label: string;
  qualityTag: string;
  active: boolean;
}

export interface ResolvedStream {
  success: boolean;
  channel: TvChannel;
  playerUrl: string;
  variants: ServerVariant[];
  sourceUrl: string;
  resolvedAt: string;
}

export interface TvCatalogResponse {
  success: boolean;
  sport: TvChannel[];
  featured: TvChannel[];
  all: TvChannel[];
  addedFrancophoneCount?: number;
}
