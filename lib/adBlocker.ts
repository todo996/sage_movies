'use client';

/**
 * Global popup / popunder / ad-network blocker.
 *
 * Cross-origin iframes cannot be sandboxed out of popunders on the web — the
 * providers we load (Videasy, 2Embed, etc.) actively detect the sandbox
 * attribute and refuse to play. The only place we still have a hook is the
 * top window, so this module overrides the surface area the iframe uses to
 * escape: `window.open`, `location.assign`, `location.replace`,
 * `target="_blank"` link clicks, and `beforeunload` navigation.
 *
 * Whitelist the embed hosts so the legitimate provider popups (e.g. opening
 * a fullscreen trailer in a new tab from inside the player) still work.
 */

export type AdBlockerOptions = {
  /** Hosts the iframe is allowed to open in a new tab without being blocked. */
  whitelistKeywords?: readonly string[];
  /** When true, the blocker also stops `beforeunload` navigation. */
  blockNavigation?: boolean;
  /** Called whenever a popup / nav attempt is blocked. */
  onBlocked?: (info: BlockedEvent) => void;
};

export type BlockedEvent = {
  type: 'window.open' | 'window.open.blank' | 'location.assign' | 'location.replace' | 'beforeunload' | 'visibility.popunder';
  url?: string;
  host?: string;
};

const DEFAULT_WHITELIST: readonly string[] = [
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
  'tmdb',
  'themoviedb',
  'image.tmdb',
  'youtube',
  'youtu.be',
  'google',
  'gstatic',
];

let installed = false;
let originalWindowOpen: typeof window.open | null = null;
let originalLocationAssign: typeof Location.prototype.assign | null = null;
let originalLocationReplace: typeof Location.prototype.replace | null = null;
let originalHrefSetter: ((url: string) => void) | null = null;
let originalHrefDescriptor: PropertyDescriptor | null = null;
let beforeUnloadHandler: ((event: BeforeUnloadEvent) => void) | null = null;
let visibilityHandler: (() => void) | null = null;
let navigationIntervalId: number | null = null;
let lastFocusLossAt = 0;
let lastVisibilityHiddenAt = 0;

function getHost(url: string): string {
  try {
    return new URL(url, window.location.href).host.toLowerCase();
  } catch {
    return '';
  }
}

function isWhitelisted(url: string, whitelist: readonly string[]): boolean {
  if (!url) {
    return true;
  }

  const host = getHost(url);

  if (!host) {
    return false;
  }

  return whitelist.some((keyword) => host.includes(keyword.toLowerCase()));
}

function resolveUrl(target: string | URL | undefined): string {
  if (!target) {
    return '';
  }

  return typeof target === 'string' ? target : target.toString();
}

export function installAdBlocker(options: AdBlockerOptions = {}): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  if (installed) {
    return uninstallAdBlocker;
  }

  installed = true;
  const whitelist = options.whitelistKeywords ?? DEFAULT_WHITELIST;
  const blockNavigation = options.blockNavigation ?? false;
  const onBlocked = options.onBlocked;

  // 1) window.open — the primary popunder vector. Providers call this with
  //    target="_blank" and a small delay after a click.
  originalWindowOpen = window.open.bind(window);

  window.open = function patchedWindowOpen(
    url?: string | URL,
    target?: string,
    features?: string
  ) {
    const nextUrl = resolveUrl(url);

    if (nextUrl && !isWhitelisted(nextUrl, whitelist)) {
      onBlocked?.({ type: 'window.open', url: nextUrl, host: getHost(nextUrl) });
      if (typeof console !== 'undefined') {
        console.warn('[adBlocker] Blocked window.open', nextUrl);
      }
      return null;
    }

    return originalWindowOpen
      ? (originalWindowOpen as (url?: string | URL, target?: string, features?: string) => Window | null)(
          url,
          target,
          features
        )
      : null;
  } as typeof window.open;

  // 2) Anchors with target="_blank" inside the iframe trigger the top-window
  //    window.open path — but if the iframe scripts rewrite the top location
  //    we still need a guard. Override the prototype methods so any cross-frame
  //    attempt to assign/replace the top location is filtered.
  originalLocationAssign = Location.prototype.assign;
  originalLocationReplace = Location.prototype.replace;

  Location.prototype.assign = function patchedAssign(this: Location, url: string | URL) {
    const nextUrl = resolveUrl(url);

    if (this.host && this.host !== window.location.host && !isWhitelisted(nextUrl, whitelist)) {
      onBlocked?.({ type: 'location.assign', url: nextUrl, host: getHost(nextUrl) });
      if (typeof console !== 'undefined') {
        console.warn('[adBlocker] Blocked location.assign', nextUrl);
      }
      return;
    }

    return originalLocationAssign?.call(this, url);
  } as Location['assign'];

  Location.prototype.replace = function patchedReplace(this: Location, url: string | URL) {
    const nextUrl = resolveUrl(url);

    if (this.host && this.host !== window.location.host && !isWhitelisted(nextUrl, whitelist)) {
      onBlocked?.({ type: 'location.replace', url: nextUrl, host: getHost(nextUrl) });
      if (typeof console !== 'undefined') {
        console.warn('[adBlocker] Blocked location.replace', nextUrl);
      }
      return;
    }

    return originalLocationReplace?.call(this, url);
  } as Location['replace'];

  // 2b) Hijack the `Location.prototype.href` setter. This is the vector
  //     the providers actually use to navigate the parent tab away to an
  //     ad: the iframe does `window.top.location.href = adUrl`. That
  //     goes through the setter on Location.prototype.href, which lives
  //     in the PARENT's JavaScript context. We override the setter here
  //     so any cross-frame `top.location.href = X` for a non-whitelisted
  //     URL is silently dropped. Legit in-app navigation is unaffected
  //     because Next.js uses `history.pushState`, not `location.href`.
  try {
    const descriptor = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
    if (descriptor && descriptor.set && descriptor.configurable !== false) {
      originalHrefDescriptor = descriptor;
      originalHrefSetter = descriptor.set;
      Object.defineProperty(Location.prototype, 'href', {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: descriptor.get,
        set: function patchedHrefSet(this: Location, url: string | URL) {
          const nextUrl = resolveUrl(url);
          const targetHost = this.host;
          const isCrossFrame = targetHost !== window.location.host;

          if (isCrossFrame && !isWhitelisted(nextUrl, whitelist)) {
            onBlocked?.({ type: 'location.assign', url: nextUrl, host: getHost(nextUrl) });
            if (typeof console !== 'undefined') {
              console.warn('[adBlocker] Blocked top-frame navigation via location.href =', nextUrl);
            }
            return;
          }

          return originalHrefSetter?.call(this, url as string);
        },
      });
    }
  } catch (hrefError) {
    console.info('[adBlocker] Could not override Location.prototype.href setter', hrefError);
  }

  // 3) Visibility / focus loss tracker. The most common popunder trick is:
  //    open a new tab (the user's "click" actually landed on the iframe's
  //    anchor), and the original page becomes hidden / loses focus. When we
  //    come back, watch for the tab state and reset it. We don't open
  //    anything here — we just record the event so the UI can show feedback.
  lastFocusLossAt = 0;
  lastVisibilityHiddenAt = 0;

  visibilityHandler = () => {
    if (document.visibilityState === 'hidden') {
      lastVisibilityHiddenAt = Date.now();
    }
  };

  window.addEventListener('visibilitychange', visibilityHandler);
  window.addEventListener('blur', () => {
    lastFocusLossAt = Date.now();
  });

  // 4) beforeunload: optional. We don't add the prompt by default because
  //    modern browsers ignore the return value and just show their own
  //    "Leave site?" dialog. Only register when the caller asks for it
  //    (e.g. from a settings toggle).
  if (blockNavigation) {
    beforeUnloadHandler = (event: BeforeUnloadEvent) => {
      onBlocked?.({ type: 'beforeunload' });
      event.preventDefault();
      event.returnValue = '';
      return '';
    };

    window.addEventListener('beforeunload', beforeUnloadHandler);
  }

  // 5) Watch for a top-window navigation that we didn't initiate ourselves.
  //    The poll is cheap (one boolean read per second) and catches the case
  //    where a same-origin iframe successfully calls `window.top.location = …`.
  //    CRITICAL: only flag CROSS-ORIGIN navigations. Next.js / the user
  //    navigating between routes on the same origin must never be reverted
  //    — that was the previous bug where every client-side push to
  //    `/movie/[id]/...` was sent back to `/` because the movie URL wasn't
  //    in the embed whitelist.
  if (navigationIntervalId === null) {
    const ownHost = window.location.host.toLowerCase();
    navigationIntervalId = window.setInterval(() => {
      const w = window as Window & { __sageGuardTopLocation?: string };
      const current = window.location.href;
      const currentHost = getHost(current);

      if (
        w.__sageGuardTopLocation &&
        w.__sageGuardTopLocation !== current &&
        currentHost &&
        currentHost !== ownHost &&
        !isWhitelisted(current, whitelist)
      ) {
        onBlocked?.({ type: 'visibility.popunder', url: current, host: currentHost });
        if (typeof console !== 'undefined') {
          console.warn('[adBlocker] Reverted cross-origin top-frame navigation', current);
        }
        try {
          window.history.back();
        } catch {
          window.location.href = w.__sageGuardTopLocation;
        }
      }

      w.__sageGuardTopLocation = current;
    }, 1000);
  }

  if (typeof console !== 'undefined') {
    console.info('[adBlocker] Installed');
  }

  return uninstallAdBlocker;
}

export function uninstallAdBlocker(): void {
  if (typeof window === 'undefined' || !installed) {
    return;
  }

  installed = false;

  if (originalWindowOpen) {
    window.open = originalWindowOpen;
    originalWindowOpen = null;
  }

  if (originalLocationAssign) {
    Location.prototype.assign = originalLocationAssign;
    originalLocationAssign = null;
  }

  if (originalLocationReplace) {
    Location.prototype.replace = originalLocationReplace;
    originalLocationReplace = null;
  }

  if (originalHrefSetter) {
    if (originalHrefDescriptor) {
      Object.defineProperty(Location.prototype, 'href', originalHrefDescriptor);
    }
    originalHrefSetter = null;
  }

  if (visibilityHandler) {
    window.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }

  if (beforeUnloadHandler) {
    window.removeEventListener('beforeunload', beforeUnloadHandler);
    beforeUnloadHandler = null;
  }

  if (navigationIntervalId !== null) {
    window.clearInterval(navigationIntervalId);
    navigationIntervalId = null;
  }
}

export function getLastFocusLossAt(): number {
  return lastFocusLossAt;
}

export function getLastVisibilityHiddenAt(): number {
  return lastVisibilityHiddenAt;
}
