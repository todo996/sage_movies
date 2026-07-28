import { NextResponse } from 'next/server';
import { DEFAULT_LANG, SUBTITLE_LANGUAGES, getServer } from '../../../../../lib/videoServers';
import { resolveVideoSourcePayload } from '../../../../../lib/videoSourceResolver';

export async function GET(request, { params }) {
  const resolvedParams = await params;
  const { type, id } = resolvedParams;
  const { searchParams } = new URL(request.url);

  if (!type || !id || !['movie', 'tv'].includes(type)) {
    return NextResponse.json({ error: 'Invalid parameters' }, { status: 400 });
  }

  const serverId = searchParams.get('server');
  const server = getServer(serverId);

  const requestedLang = searchParams.get('lang') || DEFAULT_LANG;
  const lang = SUBTITLE_LANGUAGES.some((l) => l.code === requestedLang)
    ? requestedLang
    : DEFAULT_LANG;

  const season = parseInt(searchParams.get('season') || '1', 10) || 1;
  const episode = parseInt(searchParams.get('episode') || '1', 10) || 1;

  const resolvedPayload = await resolveVideoSourcePayload({
    episode,
    lang: server.supportsLang ? lang : undefined,
    mediaType: type,
    season,
    serverId,
    tmdbApiKey: process.env.TMDB_API_KEY,
    tmdbId: id,
  });

  return NextResponse.json({
    embedURL: resolvedPayload.embedURL,
    playbackMode: resolvedPayload.playbackMode,
    resolutionError: resolvedPayload.resolutionError,
    resolvedServer: resolvedPayload.resolvedServer,
    server: server.id,
    sources: resolvedPayload.sources,
    subtitles: resolvedPayload.subtitles,
    // The UI reads this to tell the user when the language picker has no effect
    // on the provider they selected.
    langApplied: server.supportsLang ? lang : null,
  });
}
