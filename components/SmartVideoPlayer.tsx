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
   * injects a defensive script that overrides `window.open`, and returns
   * the cleaned HTML from our own origin. This is the only way to keep
   * the player working AND block popunders — sandboxing the cross-origin
   * embed directly causes every provider to detect the sandbox and refuse
   * to play.
   */
  proxyIframe?: boolean;
  /**
   * When true, a global popup / popunder blocker is installed while this
   * player is mounted. The blocker hooks `window.open`, `location.assign`,
   * `location.replace`, and watches for top-frame navigation. It is a
   * best-effort supplement to the proxy.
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
  onBlockedNavigation?: (info: BlockedNavigationInfo) => void;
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

// We proxy iframe sources through /api/video-proxy, so the iframe is
// served from our own origin. That means we can sandbox strictly without
// the provider being able to detect the sandbox (it sees our own URL,
// not the upstream). With `allow-scripts allow-same-origin`, the page's
// defensive script (injected by the proxy) can run and override
// `window.open` non-configurably. We withhold `allow-popups` and
// `allow-top-navigation` for the belt-and-braces case where a provider
// tries to call window.open before the defensive script runs.
const SANDBOX_STRICT =
  'allow-scripts allow-same-origin allow-forms allow-presentation allow-popups-to-escape-sandbox allow-downloads';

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
 * cleaned HTML — so the iframe ends up running on our own origin and we
 * can sandbox it without the provider refusing to play.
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

function logBlockedNavigation(info: BlockedNavigationInfo) {
  console.warn('[SmartVideoPlayer] Blocked iframe navigation', info);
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

function ErrorOverlay({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 p-4">
      <div className="max-w-lg rounded-xl border border-red-500/40 bg-red-950/60 p-4 text-center text-white backdrop-blur">
        <p className="text-base font-semibold text-red-300">{title}</p>
        <p className="mt-2 text-sm leading-6 text-red-100/90">{message}</p>
      </div>
    </div>
  );
}

function BlockedNotice({
  count,
  onDismiss,
}: {
  count: number;
  onDismiss: () => void;
}) {
  if (count <= 0) {
    return null;
  }

  return (
    <div className="absolute bottom-3 right-3 z-30 flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-black/85 px-3 py-2 text-xs text-emerald-200 backdrop-blur">
      <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/30 text-emerald-100">
        ✓
      </span>
      <span>
        Đã chặn <strong>{count}</strong> pop-up / popunder quảng cáo
      </span>
      <button
        type="button"
        onClick={onDismiss}
        className="ml-1 rounded px-1 text-emerald-200/70 hover:text-emerald-100"
        aria-label="Đóng thông báo"
      >
        ✕
      </button>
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
        <ErrorOverlay
          title="Khong the phat video"
          message="Trinh duyet khong ho tro dinh dang nay hoac luong video gap loi."
        />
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
        <ErrorOverlay
          title="Khong the phat HLS"
          message="Manifest `.m3u8` khong tai duoc hoac trinh duyet khong ho tro luong nay."
        />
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

function IframePlayer({
  src,
  title,
  whitelistKeywords,
  proxyIframe,
  enableAdBlocker,
  onBlockedNavigation,
}: IframePlayerProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const lastPlayerInteractionRef = useRef(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showClickOverlay, setShowClickOverlay] = useState(true);
  const [blockedCount, setBlockedCount] = useState(0);
  const [showBlockedNotice, setShowBlockedNotice] = useState(false);

  // Route through the proxy. When `proxyIframe` is true the URL points to
  // our own origin, so the iframe can be sandboxed without the provider
  // detecting the sandbox attribute.
  const proxiedSrc = useMemo(() => (proxyIframe ? proxyEmbedUrl(src) : src), [src, proxyIframe]);

  const isTrustedSource = useMemo(
    () => isAllowedIframeUrl(src, whitelistKeywords),
    [src, whitelistKeywords]
  );

  useEffect(() => {
    const resetTimer = window.setTimeout(() => {
      setIsLoading(true);
      setError(null);
      setShowClickOverlay(true);
      setBlockedCount(0);
      setShowBlockedNotice(false);
    }, 0);

    return () => {
      window.clearTimeout(resetTimer);
    };
  }, [src]);

  // Install the global ad blocker for the lifetime of this player.
  useEffect(() => {
    if (!enableAdBlocker || typeof window === 'undefined') {
      return;
    }

    let dispose: (() => void) | null = null;

    void import('../lib/adBlocker').then((mod) => {
      dispose = mod.installAdBlocker({
        whitelistKeywords: whitelistKeywords,
        onBlocked: (info) => {
          setBlockedCount((c) => c + 1);
          setShowBlockedNotice(true);
          onBlockedNavigation?.({
            url: info.url ?? '',
            host: info.host ?? '',
            reason: `AdBlocker (${info.type})`,
          });
        },
      });
    });

    return () => {
      dispose?.();
    };
  }, [enableAdBlocker, whitelistKeywords, onBlockedNavigation]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const originHost = getHost(event.origin);

      if (originHost && !isAllowedIframeUrl(event.origin, whitelistKeywords)) {
        logBlockedNavigation({
          url: event.origin,
          host: originHost,
          reason: 'Received postMessage from a non-whitelisted origin.',
        });
        onBlockedNavigation?.({
          url: event.origin,
          host: originHost,
          reason: 'Received postMessage from a non-whitelisted origin.',
        });
        return;
      }

      console.debug('[SmartVideoPlayer] Received iframe message', {
        origin: event.origin,
        data: event.data,
      });
    };

    window.addEventListener('message', handleMessage);

    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [whitelistKeywords, onBlockedNavigation]);

  useEffect(() => {
    const originalWindowOpen = window.open.bind(window);

    window.open = ((url?: string | URL, target?: string, features?: string) => {
      const nextUrl = typeof url === 'string' ? url : url?.toString() ?? '';
      const withinPlayerGestureWindow = Date.now() - lastPlayerInteractionRef.current < 1500;

      if (withinPlayerGestureWindow && nextUrl && !isAllowedIframeUrl(nextUrl, whitelistKeywords)) {
        const info: BlockedNavigationInfo = {
          url: nextUrl,
          host: getHost(nextUrl),
          reason: 'Blocked top-window popup attempt during player interaction.',
        };
        logBlockedNavigation(info);
        onBlockedNavigation?.(info);
        setBlockedCount((c) => c + 1);
        setShowBlockedNotice(true);
        return null;
      }

      return originalWindowOpen(url as string | URL | undefined, target, features);
    }) as Window['open'];

    return () => {
      window.open = originalWindowOpen;
    };
  }, [whitelistKeywords, onBlockedNavigation]);

  return (
    <div
      ref={wrapperRef}
      className="relative h-full w-full"
      onPointerDownCapture={() => {
        lastPlayerInteractionRef.current = Date.now();
      }}
    >
      {isLoading && <LoadingOverlay label="Dang tai iframe..." />}
      {error && (
        <ErrorOverlay
          title="Canh bao"
          message={error}
        />
      )}

      {!isTrustedSource && !error && (
        <div className="absolute left-3 right-3 top-3 z-20 rounded-lg border border-amber-400/30 bg-black/70 px-3 py-2 text-xs text-amber-200 backdrop-blur">
          Nguon iframe nam ngoai whitelist tham khao. Trinh phat van cho phep phat qua proxy.
        </div>
      )}

      {showClickOverlay && (
        <button
          type="button"
          className="absolute inset-0 z-10 flex items-center justify-center bg-black/20 text-white transition hover:bg-black/10"
          onClick={() => {
            setShowClickOverlay(false);
          }}
          aria-label="Tap to start interacting with the iframe player"
        >
          <span className="rounded-full bg-black/70 px-4 py-2 text-sm font-medium backdrop-blur">
            Bam de bat dau tuong tac voi player
          </span>
        </button>
      )}

      <iframe
        ref={iframeRef}
        src={proxiedSrc}
        title={title}
        className="h-full w-full border-0"
        loading="lazy"
        allow={IFRAME_ALLOW}
        sandbox={SANDBOX_STRICT}
        allowFullScreen
        referrerPolicy="no-referrer"
        onLoad={() => {
          setIsLoading(false);
        }}
      />

      {showBlockedNotice && (
        <BlockedNotice
          count={blockedCount}
          onDismiss={() => setShowBlockedNotice(false)}
        />
      )}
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
