'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';

export type SmartVideoType = 'iframe' | 'hls' | 'video';

export type BlockedNavigationInfo = {
  url: string;
  host: string;
  reason: string;
};

export type SmartVideoPlayerProps = {
  src: string;
  title?: string;
  poster?: string;
  className?: string;
  autoPlay?: boolean;
  muted?: boolean;
  controls?: boolean;
  whitelistKeywords?: readonly string[];
  /**
   * When true (default), iframe sources are routed through
   * `/api/video-proxy?url=…`. The proxy fetches the embed HTML server-side,
   * strips ad/popunder scripts, injects a defensive script that
   * non-configurably overrides `window.open`, and returns the cleaned HTML
   * from our own origin. This lets the page play in-page even though
   * providers normally refuse the strict sandbox.
   */
  proxyIframe?: boolean;
  /**
   * When true, a global popup / popunder blocker is installed while this
   * player is mounted. Best-effort supplement to the proxy.
   */
  enableAdBlocker?: boolean;
};

type SharedPlayerProps = {
  src: string;
  title: string;
  poster?: string;
  autoPlay: boolean;
  muted: boolean;
  controls: boolean;
};

type IframePlayerProps = {
  src: string;
  title: string;
  whitelistKeywords: readonly string[];
  proxyIframe: boolean;
  enableAdBlocker: boolean;
};

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mkv', '.avi', '.mov', '.flv'];

export const IFRAME_WHITELIST_KEYWORDS: readonly string[] = [
  'videasy',
  '2embed',
  'vidsrc',
  'multiembed',
  'superembed',
  'embed',
  'player',
  'vidplay',
  'cloud',
  'stream',
  'hls',
  'm3u8',
] as const;

const IFRAME_ALLOW = 'autoplay; encrypted-media; fullscreen; picture-in-picture; accelerometer; gyroscope';

function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ');
}

function getUrlPathname(url: string) {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return url.toLowerCase().split('?')[0].split('#')[0];
  }
}

function getHost(url: string) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Route an iframe embed URL through our server-side proxy. The proxy
 * fetches the upstream HTML, strips popunder scripts, injects a defensive
 * script that non-configurably overrides `window.open`, and returns the
 * cleaned HTML — so the iframe ends up running on our own origin.
 */
export function proxyEmbedUrl(src: string): string {
  if (!src) return src;
  if (src.startsWith('/api/video-proxy')) return src;
  if (src.startsWith('data:') || src.startsWith('blob:')) return src;
  return `/api/video-proxy?url=${encodeURIComponent(src)}`;
}

export function detectType(url: string): SmartVideoType {
  const pathname = getUrlPathname(url);
  const normalizedUrl = url.toLowerCase();

  if (pathname.endsWith('.m3u8')) {
    return 'hls';
  }

  if (VIDEO_EXTENSIONS.some((extension) => pathname.endsWith(extension))) {
    return 'video';
  }

  if (normalizedUrl.includes('/embed/') || normalizedUrl.includes('/player/')) {
    return 'iframe';
  }

  return 'iframe';
}

export function isAllowedIframeUrl(
  url: string,
  whitelistKeywords: readonly string[] = IFRAME_WHITELIST_KEYWORDS
) {
  const host = getHost(url);

  if (!host) {
    return false;
  }

  return whitelistKeywords.some((keyword) => host.includes(keyword.toLowerCase()));
}

async function tryAutoPlay(video: HTMLVideoElement | null) {
  if (!video) return;

  try {
    await video.play();
  } catch (error) {
    console.debug('[SmartVideoPlayer] Autoplay was blocked by the browser.', error);
  }
}

function LoadingOverlay({ label }: { label: string }) {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/70">
      <div className="flex flex-col items-center gap-3 text-center text-white">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-white/25 border-t-white" />
        <p className="text-sm font-medium text-white/90">{label}</p>
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex h-full min-h-[280px] items-center justify-center rounded-2xl border border-white/10 bg-neutral-950 text-center text-sm text-white/70">
      Video source is missing.
    </div>
  );
}

function VideoPlayer({ src, title, poster, autoPlay, muted, controls }: SharedPlayerProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="relative h-full w-full">
      {isLoading && <LoadingOverlay label="Dang tai video..." />}
      {error && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 p-4">
          <p className="text-sm text-red-200">{error}</p>
        </div>
      )}

      <video
        className="h-full w-full"
        src={src}
        poster={poster}
        controls={controls}
        autoPlay={autoPlay}
        muted={muted}
        playsInline
        preload="metadata"
        onLoadedData={() => {
          setIsLoading(false);
          setError(null);
        }}
        onCanPlay={() => setIsLoading(false)}
        onWaiting={() => setIsLoading(true)}
        onPlaying={() => setIsLoading(false)}
        onError={() => {
          setIsLoading(false);
          setError('Video playback failed');
        }}
        aria-label={title}
      >
        Your browser does not support the video tag.
      </video>
    </div>
  );
}

function HlsPlayer({ src, title, poster, autoPlay, muted, controls }: SharedPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const video = videoRef.current;

    if (!video || !src) {
      setIsLoading(false);
      return undefined;
    }

    setIsLoading(true);
    setError(null);

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src;

      const handleLoadedMetadata = async () => {
        setIsLoading(false);
        if (autoPlay) {
          await tryAutoPlay(video);
        }
      };

      const handleError = () => {
        setIsLoading(false);
        setError('Native HLS playback failed.');
      };

      video.addEventListener('loadedmetadata', handleLoadedMetadata);
      video.addEventListener('error', handleError);

      return () => {
        video.removeEventListener('loadedmetadata', handleLoadedMetadata);
        video.removeEventListener('error', handleError);
      };
    }

    if (!Hls.isSupported()) {
      const unsupportedTimer = window.setTimeout(() => {
        setIsLoading(false);
        setError('This browser does not support HLS playback.');
      }, 0);

      return () => {
        window.clearTimeout(unsupportedTimer);
      };
    }

    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: true,
    });

    hlsRef.current = hls;
    hls.loadSource(src);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, async () => {
      setIsLoading(false);
      if (autoPlay) {
        await tryAutoPlay(video);
      }
    });

    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) {
        return;
      }

      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        hls.startLoad();
        return;
      }

      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
        return;
      }

      setIsLoading(false);
      setError('HLS stream failed to load.');
      hls.destroy();
      hlsRef.current = null;
    });

    return () => {
      hls.destroy();
      hlsRef.current = null;
    };
  }, [src, autoPlay]);

  return (
    <div className="relative h-full w-full">
      {isLoading && <LoadingOverlay label="Dang tai luong HLS..." />}
      {error && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 p-4">
          <p className="text-sm text-red-200">{error}</p>
        </div>
      )}

      <video
        ref={videoRef}
        className="h-full w-full"
        title={title}
        poster={poster}
        controls={controls}
        autoPlay={autoPlay}
        muted={muted}
        playsInline
        preload="metadata"
        onWaiting={() => setIsLoading(true)}
        onPlaying={() => setIsLoading(false)}
      />
    </div>
  );
}

/**
 * IframePlayer — best-effort in-page player.
 *
 * Why no `sandbox`? Every free embed provider we tested (Videasy, 2Embed,
 * Vidsrc.me, SuperEmbed) detects the strict sandbox and refuses to play.
 * We proxy the embed through our own origin and inject a defensive script
 * that non-configurably overrides `window.open`, which is the only
 * mechanism that actually blocks popunders at the source without breaking
 * playback. Cross-origin inner iframes the provider creates are not
 * covered, so the user-visible action bar offers "Open in new tab" as a
 * guaranteed-fallback that bypasses our limitations entirely.
 */
function IframePlayer({
  src,
  title,
  whitelistKeywords,
  proxyIframe,
  enableAdBlocker,
}: IframePlayerProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showCopied, setShowCopied] = useState(false);

  const proxiedSrc = useMemo(() => (proxyIframe ? proxyEmbedUrl(src) : src), [src, proxyIframe]);

  useEffect(() => {
    const resetTimer = window.setTimeout(() => {
      setIsLoading(true);
    }, 0);
    return () => window.clearTimeout(resetTimer);
  }, [src]);

  useEffect(() => {
    if (!enableAdBlocker || typeof window === 'undefined') {
      return;
    }

    let dispose: (() => void) | null = null;

    void import('../lib/adBlocker').then((mod) => {
      dispose = mod.installAdBlocker({
        whitelistKeywords: whitelistKeywords,
        onBlocked: (info) => {
          if (typeof console !== 'undefined') {
            console.info('[SmartVideoPlayer] Top-window block', info);
          }
        },
      });
    });

    return () => {
      dispose?.();
    };
  }, [enableAdBlocker, whitelistKeywords]);

  const openInNewTab = () => {
    if (typeof window === 'undefined') return;
    window.open(src, '_blank', 'noopener,noreferrer');
  };

  const copyLink = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(src);
      setShowCopied(true);
      window.setTimeout(() => setShowCopied(false), 1500);
    } catch (err) {
      console.debug('[SmartVideoPlayer] Clipboard write failed', err);
    }
  };

  return (
    <div className="relative h-full w-full">
      {isLoading && <LoadingOverlay label="Dang tai iframe..." />}

      <iframe
        ref={iframeRef}
        src={proxiedSrc}
        title={title}
        className="h-full w-full border-0"
        loading="lazy"
        allow={IFRAME_ALLOW}
        // NOTE: no `sandbox` attribute — providers detect it and refuse
        // to play. The defensive script in /api/video-proxy handles
        // popunder blocking at the source. The user-visible action bar
        // below offers "Open in new tab" as a guaranteed fallback.
        allowFullScreen
        referrerPolicy="no-referrer"
        onLoad={() => {
          setIsLoading(false);
        }}
      />

      {/* Floating action bar — guaranteed fallback for the user */}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
        <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-white/10 bg-black/80 px-2 py-1.5 text-xs text-white shadow-lg backdrop-blur">
          <button
            type="button"
            onClick={openInNewTab}
            className="flex items-center gap-1.5 rounded-full bg-emerald-500/90 px-3 py-1.5 font-semibold text-white transition hover:bg-emerald-500"
            title="Mở trình phát trong tab mới (đảm bảo hoạt động)"
          >
            <span aria-hidden>▶</span>
            <span>Mở tab mới</span>
          </button>
          <button
            type="button"
            onClick={copyLink}
            className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 font-medium text-white transition hover:bg-white/20"
            title="Sao chép liên kết embed"
          >
            <span aria-hidden>{showCopied ? '✓' : '🔗'}</span>
            <span>{showCopied ? 'Đã sao chép' : 'Sao chép link'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export default function SmartVideoPlayer({
  src,
  title = 'Smart Video Player',
  poster,
  className,
  autoPlay = true,
  muted = false,
  controls = true,
  whitelistKeywords = IFRAME_WHITELIST_KEYWORDS,
  proxyIframe = true,
  enableAdBlocker = true,
}: SmartVideoPlayerProps) {
  const type = useMemo(() => detectType(src), [src]);

  if (!src) {
    return <EmptyState />;
  }

  return (
    <div
      className={cn(
        'relative aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-white/10',
        className
      )}
      data-player-type={type}
    >
      {type === 'iframe' && (
        <IframePlayer
          src={src}
          title={title}
          whitelistKeywords={whitelistKeywords}
          proxyIframe={proxyIframe}
          enableAdBlocker={enableAdBlocker}
        />
      )}

      {type === 'hls' && (
        <HlsPlayer
          src={src}
          title={title}
          poster={poster}
          autoPlay={autoPlay}
          muted={muted}
          controls={controls}
        />
      )}

      {type === 'video' && (
        <VideoPlayer
          src={src}
          title={title}
          poster={poster}
          autoPlay={autoPlay}
          muted={muted}
          controls={controls}
        />
      )}
    </div>
  );
}
