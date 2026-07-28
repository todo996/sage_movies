import { getServer, type MediaType, type VideoServer } from './videoServers';

export type DirectSourceType = 'hls' | 'dash' | 'video';

export type ResolvedPlaybackSource = {
  url: string;
  type: DirectSourceType;
  quality?: string;
  label?: string;
  provider?: string;
  isPreferred?: boolean;
};

export type ResolvedSubtitleTrack = {
  url: string;
  label: string;
  lang?: string;
  isDefault?: boolean;
};

export type ResolvedVideoSourcePayload = {
  embedURL: string;
  playbackMode: 'direct' | 'iframe';
  sources: ResolvedPlaybackSource[];
  subtitles: ResolvedSubtitleTrack[];
  resolutionError: string | null;
  resolvedServer: string | null;
};

type ResolverContext = {
  mediaType: MediaType;
  tmdbId: string;
  season?: number;
  episode?: number;
};

type MovieMetadata = {
  imdbId: string;
  title: string;
  year: number | null;
  totalSeasons?: number;
};

type VideasyApiSource = {
  file?: string;
  label?: string;
  language?: string;
  quality?: string;
  type?: string;
  url?: string;
};

type VideasyApiSubtitle = {
  file?: string;
  label?: string;
  lang?: string;
  language?: string;
};

const TMDB_API_BASE = 'https://api.themoviedb.org/3';
const VIDEASY_DB_BASE = 'https://db.speedracelight.com/3';
const VIDEASY_API_BASE = 'https://api.speedracelight.com';
const VIDEASY_REFERER = 'https://player.videasy.to/';
const VIDEASY_XOR_MASK = '8c465aa8af6cbfd4c1f91bf0c8d678ba';
const VIDEASY_XOR_SUFFIX = 'd486ae1ce6fdbe63b60bd1704541fcf0';
const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mkv', '.avi', '.mov', '.flv'];

const VIDEASY_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  Origin: 'https://player.videasy.to',
  Referer: VIDEASY_REFERER,
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-site',
  'User-Agent': 'Mozilla/5.0',
} as const;

function getSourcePathname(url: string) {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return url.toLowerCase().split('?')[0].split('#')[0];
  }
}

function inferDirectSourceType(url: string, explicitType?: string): DirectSourceType | null {
  const normalizedType = explicitType?.toLowerCase();
  const pathname = getSourcePathname(url);

  if (normalizedType === 'dash' || normalizedType === 'mpd' || pathname.endsWith('.mpd')) {
    return 'dash';
  }

  if (normalizedType === 'm3u8' || normalizedType === 'hls' || pathname.endsWith('.m3u8')) {
    return 'hls';
  }

  if (VIDEO_EXTENSIONS.some((extension) => pathname.endsWith(extension))) {
    return 'video';
  }

  return normalizedType === 'video' || normalizedType === 'mp4' ? 'video' : null;
}

function getQualityRank(value?: string) {
  if (!value) return -1;
  const match = value.match(/(\d{3,4})p/i);
  return match ? Number(match[1]) : -1;
}

function sortPreferredSources(sources: ResolvedPlaybackSource[]) {
  return [...sources].sort((left, right) => {
    const rightQuality = getQualityRank(right.quality || right.label);
    const leftQuality = getQualityRank(left.quality || left.label);

    if (rightQuality !== leftQuality) {
      return rightQuality - leftQuality;
    }

    const typePriority = { hls: 3, dash: 2, video: 1 };
    return typePriority[right.type] - typePriority[left.type];
  });
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);

  if (!response.ok) {
    throw new Error(`Upstream request failed: ${response.status}`);
  }

  return (await response.json()) as T;
}

async function fetchMovieMetadata(
  mediaType: MediaType,
  tmdbId: string,
  tmdbApiKey: string,
  season = 1
): Promise<MovieMetadata> {
  const language = 'en-US';
  const detailQuery =
    mediaType === 'movie'
      ? 'append_to_response=external_ids'
      : 'append_to_response=external_ids';
  const detailUrl = `${TMDB_API_BASE}/${mediaType}/${tmdbId}?api_key=${tmdbApiKey}&${detailQuery}&language=${language}`;
  const detailData = await fetchJson<any>(detailUrl, {
    headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
    next: { revalidate: 1800 },
  });

  const title =
    mediaType === 'movie'
      ? detailData.title || detailData.original_title || ''
      : detailData.name || detailData.original_name || '';
  const releaseDate =
    mediaType === 'movie' ? detailData.release_date : detailData.first_air_date;

  let imdbId = detailData.imdb_id || detailData.external_ids?.imdb_id || '';

  if (!imdbId && mediaType === 'tv') {
    const externalIds = await fetchJson<any>(
      `${TMDB_API_BASE}/tv/${tmdbId}/external_ids?api_key=${tmdbApiKey}`,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        next: { revalidate: 1800 },
      }
    );
    imdbId = externalIds.imdb_id || '';
  }

  return {
    imdbId,
    title,
    totalSeasons: mediaType === 'tv' ? Number(detailData.number_of_seasons || season || 1) : 1,
    year: releaseDate ? Number(String(releaseDate).slice(0, 4)) : null,
  };
}

function createVideasyPayloadKey(mediaId: string) {
  const maskXor = [...VIDEASY_XOR_MASK].reduce(
    (total, character) => total ^ character.charCodeAt(0),
    0
  );
  const raw = `${mediaId}${VIDEASY_XOR_SUFFIX}`;
  const encodedHex = [...raw]
    .map((character) => (character.charCodeAt(0) ^ maskXor).toString(16).padStart(2, '0'))
    .join('');

  return new TextEncoder().encode(encodedHex);
}

function shouldUseRc4KeySchedule(seedKey: Uint8Array) {
  return (seedKey.length * (seedKey.length + 1) & 1) === 1;
}

function avalancheHash(input: number) {
  let value = input >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 2246822507) >>> 0;
  value ^= value >>> 13;
  value = Math.imul(value, 3266489909) >>> 0;
  value ^= value >>> 16;
  return value >>> 0;
}

function rotateBits(value: number, shift: number) {
  const normalizedShift = shift & 31;
  const normalizedValue = value >>> 0;
  if (normalizedShift === 0) return normalizedValue;
  return ((normalizedValue << normalizedShift) | (normalizedValue >>> (32 - normalizedShift))) >>> 0;
}

function fnvHash(bytes: Uint8Array) {
  let hash = 2166136261;

  for (const byte of bytes) {
    hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  }

  return avalancheHash(hash);
}

function buildPseudoKeyStreamState(seedKey: Uint8Array, mediaId: number) {
  if (shouldUseRc4KeySchedule(seedKey)) {
    const state = Array.from({ length: 256 }, (_, index) => index);
    let cursor = 0;

    for (let index = 0; index < 256; index += 1) {
      cursor = (cursor + state[index] + seedKey[index % seedKey.length]) & 255;
      [state[index], state[cursor]] = [state[cursor], state[index]];
    }

    let accumulator = 1732584193;
    const fallbackConstants = [
      1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748,
      2870763221, 3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206,
      2614888103, 3248222580,
    ];

    for (let index = 0; index < seedKey.length; index += 1) {
      accumulator = rotateBits(
        (accumulator ^ Math.imul(seedKey[index], fallbackConstants[index & 15])) >>> 0,
        5
      );
    }

    return {
      accumulator: avalancheHash(accumulator),
      state,
    };
  }

  const state = Array<number>(61);
  let mixedSeed = avalancheHash(fnvHash(seedKey) ^ avalancheHash((mediaId >>> 0) ^ 2654435769));
  const fallbackConstants = [
    1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748,
    2870763221, 3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206,
    2614888103, 3248222580,
  ];

  for (let index = 0; index < 8; index += 1) {
    if (((index * (index + 1)) & 1) === 0) {
      const slot = mixedSeed % 61;
      mixedSeed = rotateBits((mixedSeed + 2654435769) >>> 0, 7 + (index & 7));
      state[slot] = (mixedSeed ^ avalancheHash(mixedSeed)) >>> 0;
      mixedSeed = avalancheHash((mixedSeed + slot) >>> 0);
    } else {
      state[index] = fallbackConstants[index & 15];
    }
  }

  return {
    accumulator: avalancheHash(2779096485 ^ mixedSeed),
    state,
  };
}

function generateKeyStream(seedKey: Uint8Array, mediaId: number, length: number) {
  const pseudoState = buildPseudoKeyStreamState(seedKey, mediaId);
  const stream = new Uint8Array(length);
  let offset = 0;
  let counter = 0;

  while (offset < length) {
    const slot = pseudoState.accumulator % 61;
    const existsMask = 0 - Number(slot in pseudoState.state);
    const slotValue = (pseudoState.state[slot] ?? 0) >>> 0;
    const mixed =
      ((pseudoState.accumulator ^
        ((slotValue ^ Math.imul(2654435769, counter + 1)) >>> 0)) |
        ((pseudoState.accumulator & slotValue & existsMask) >>> 0)) >>>
      0;
    const rotated =
      (rotateBits((mixed + pseudoState.accumulator) >>> 0, slot & 31) ^
        rotateBits(pseudoState.accumulator, Math.imul(slot, 7) & 31)) >>>
      0;

    pseudoState.accumulator = avalancheHash((rotated + 2654435769) >>> 0);
    pseudoState.state[slot] = pseudoState.accumulator;
    counter += 1;

    stream[offset] = rotated & 255;
    offset += 1;
    if (offset < length) {
      stream[offset] = (rotated >>> 8) & 255;
      offset += 1;
    }
    if (offset < length) {
      stream[offset] = (rotated >>> 16) & 255;
      offset += 1;
    }
    if (offset < length) {
      stream[offset] = (rotated >>> 24) & 255;
      offset += 1;
    }
  }

  return stream;
}

function decodeBase64UrlPayload(payload: string) {
  return new Uint8Array(
    Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  );
}

function decryptVideasyPayload(
  encryptedPayload: string,
  seedKey: Uint8Array,
  mediaId: number
) {
  const cipherBytes = decodeBase64UrlPayload(encryptedPayload);
  const keyStream = generateKeyStream(seedKey, mediaId, cipherBytes.length);
  const decrypted = new Uint8Array(cipherBytes.length);

  for (let index = 0; index < cipherBytes.length; index += 1) {
    decrypted[index] = cipherBytes[index] ^ keyStream[index];
  }

  const magicHeader = [109, 118, 109, 49];

  for (let index = 0; index < magicHeader.length; index += 1) {
    if (decrypted[index] !== magicHeader[index]) {
      throw new Error('Videasy decrypt failed');
    }
  }

  return new TextDecoder().decode(decrypted.subarray(magicHeader.length));
}

async function fetchVideasyEncryptedPayload(
  metadata: MovieMetadata,
  mediaType: MediaType,
  tmdbId: string,
  season = 1,
  episode = 1
) {
  const seedResponse = await fetchJson<{ seed: string }>(
    `${VIDEASY_API_BASE}/seed?mediaId=${tmdbId}`,
    {
      headers: VIDEASY_HEADERS,
      next: { revalidate: 0 },
    }
  );

  const query = new URLSearchParams({
    enc: '2',
    episodeId: String(episode),
    imdbId: metadata.imdbId,
    mediaType,
    seasonId: String(season),
    seed: seedResponse.seed,
    title: encodeURIComponent(metadata.title),
    tmdbId,
    year: metadata.year ? String(metadata.year) : '',
  });

  if (mediaType === 'tv') {
    query.set('totalSeasons', String(metadata.totalSeasons || 1));
  }

  const response = await fetch(
    `${VIDEASY_API_BASE}/cdn/sources-with-title?${query.toString()}`,
    {
      headers: VIDEASY_HEADERS,
      next: { revalidate: 0 },
    }
  );

  if (!response.ok) {
    throw new Error(`Videasy sources request failed: ${response.status}`);
  }

  return await response.text();
}

async function resolveVideasyDirectSources(
  context: ResolverContext,
  tmdbApiKey: string
): Promise<ResolvedVideoSourcePayload> {
  const metadata = await fetchMovieMetadata(
    context.mediaType,
    context.tmdbId,
    tmdbApiKey,
    context.season
  );

  if (!metadata.title || !metadata.imdbId) {
    throw new Error('Missing metadata required to resolve direct sources');
  }

  await fetch(
    `${VIDEASY_DB_BASE}/${context.mediaType}/${context.tmdbId}?append_to_response=credits,external_ids,videos,recommendations,translations,similar,images&language=en`,
    {
      headers: VIDEASY_HEADERS,
      next: { revalidate: 1800 },
    }
  ).catch(() => {
    // Warm the same upstream endpoint the provider page hits. Failing this should not block playback.
  });

  const encryptedPayload = await fetchVideasyEncryptedPayload(
    metadata,
    context.mediaType,
    context.tmdbId,
    context.season,
    context.episode
  );
  const decryptedPayload = decryptVideasyPayload(
    encryptedPayload,
    createVideasyPayloadKey(context.tmdbId),
    Number(context.tmdbId)
  );
  const parsedPayload = JSON.parse(decryptedPayload) as {
    sources?: VideasyApiSource[];
    subtitles?: VideasyApiSubtitle[];
  };

  const sources = sortPreferredSources(
    (parsedPayload.sources || [])
      .map((source) => {
        const url = source.url || source.file;
        if (!url) return null;

        const type = inferDirectSourceType(url, source.type);
        if (!type) return null;

        return {
          isPreferred: false,
          label: source.label || source.quality || source.language || undefined,
          provider: 'videasy-clean',
          quality: source.quality || source.label || undefined,
          type,
          url,
        } satisfies ResolvedPlaybackSource;
      })
      .filter((source): source is ResolvedPlaybackSource => Boolean(source))
  ).map((source, index) => ({
    ...source,
    isPreferred: index === 0,
  }));

  const subtitles = (parsedPayload.subtitles || [])
    .map((track, index) => {
      const url = track.file;
      if (!url) return null;

      return {
        isDefault: index === 0,
        label: track.label || track.language || track.lang || `Subtitle ${index + 1}`,
        lang: track.lang || undefined,
        url,
      } satisfies ResolvedSubtitleTrack;
    })
    .filter((track): track is ResolvedSubtitleTrack => Boolean(track));

  if (sources.length === 0) {
    throw new Error('Resolved payload did not include playable direct sources');
  }

  return {
    embedURL: sources[0].url,
    playbackMode: 'direct',
    resolutionError: null,
    resolvedServer: 'videasy-clean',
    sources,
    subtitles,
  };
}

export async function resolveVideoSourcePayload(options: {
  tmdbApiKey?: string;
  mediaType: MediaType;
  tmdbId: string;
  serverId?: string | null;
  season?: number;
  episode?: number;
  lang?: string;
}): Promise<ResolvedVideoSourcePayload> {
  const server = getServer(options.serverId);
  const embedURL = server.build(options.mediaType, options.tmdbId, {
    episode: options.episode,
    lang: options.lang,
    season: options.season,
  });

  if (!options.tmdbApiKey) {
    return {
      embedURL,
      playbackMode: 'iframe',
      resolvedServer: null,
      resolutionError: 'TMDB API key missing for direct-source resolver.',
      sources: [],
      subtitles: [],
    };
  }

  const shouldResolveVideasy =
    server.id === 'player.videasy.net' || server.id === '2embed';

  if (!shouldResolveVideasy) {
    return {
      embedURL,
      playbackMode: 'iframe',
      resolvedServer: null,
      resolutionError: null,
      sources: [],
      subtitles: [],
    };
  }

  try {
    return await resolveVideasyDirectSources(
      {
        episode: options.episode,
        mediaType: options.mediaType,
        season: options.season,
        tmdbId: options.tmdbId,
      },
      options.tmdbApiKey
    );
  } catch (error) {
    return {
      embedURL,
      playbackMode: 'iframe',
      resolvedServer: null,
      resolutionError: error instanceof Error ? error.message : 'Direct-source resolver failed.',
      sources: [],
      subtitles: [],
    };
  }
}

export function getVideoSourceEmbedURL(
  server: VideoServer,
  mediaType: MediaType,
  tmdbId: string,
  options: { season?: number; episode?: number; lang?: string }
) {
  return server.build(mediaType, tmdbId, options);
}
