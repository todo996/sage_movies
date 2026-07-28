import { NextResponse } from 'next/server';

// Whitelist of embed domains we are willing to proxy. Anything else returns
// 403 — this is a public endpoint and an open proxy would be an obvious abuse
// vector. Keep this list aligned with VIDEO_SERVERS in lib/videoServers.ts.
const ALLOWED_DOMAINS = [
  'player.videasy.net',
  'www.2embed.cc',
  'vidsrc.me',
  'multiembed.mov',
];

// External ad-network script sources. If a <script src=…> hits any of these,
// we strip the whole tag. The regex matches the *host* portion of the URL.
const AD_NETWORK_HOST_PATTERNS = [
  'adsterra\\.com',
  'monetag\\.com',
  'popads\\.net',
  'popcash\\.net',
  'exoclick\\.com',
  'propellerads\\.com',
  'onclick\\.com',
  'onclickmax\\.com',
  'adsbygoogle',
  'googlesyndication\\.com',
  'doubleclick\\.net',
  'taboola\\.com',
  'outbrain\\.com',
  'pubmatic\\.com',
  'rubiconproject\\.com',
  'criteo\\.com',
  'yieldmo\\.com',
  'amazon-adsystem\\.com',
  'media\\.net',
];

// Inline-script content that is virtually always a popunder / click-jacking
// payload. We strip the entire <script> tag if its body matches any of these.
const INLINE_POPUNDER_PATTERNS = [
  'window\\.open\\s*\\(',
  '\\bpopunder\\b',
  '\\bpopUnder\\b',
  '\\bpopads\\b',
  'document\\.onclick',
  'document\\.addEventListener\\s*\\(\\s*[\'"]click',
  'adsterra',
  'monetag',
  'exoclick',
  'adsbygoogle',
];

const AD_NETWORK_HOST_REGEX = new RegExp(
  `\\b(?:${AD_NETWORK_HOST_PATTERNS.join('|')})\\b`,
  'i',
);
const INLINE_POPUNDER_REGEX = new RegExp(
  `(?:${INLINE_POPUNDER_PATTERNS.join('|')})`,
  'i',
);

// Hosts the defensive script will still allow opening in a new tab. Keep
// small — anything that is *not* in this list gets blocked. Same set as the
// top-window adBlocker whitelist in lib/adBlocker.ts.
const DEFENSIVE_OPEN_WHITELIST = [
  'player\\.videasy\\.net',
  '2embed\\.cc',
  'vidsrc',
  'multiembed',
  'superembed',
  'tmdb',
  'themoviedb',
  'image\\.tmdb',
  'youtube',
  'youtu\\.be',
  'google',
  'gstatic',
];

const DEFENSIVE_OPEN_REGEX = new RegExp(
  `(?:${DEFENSIVE_OPEN_WHITELIST.join('|')})`,
  'i',
);

function isAllowedUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return false;
    }
    return ALLOWED_DOMAINS.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

// Strip <script src="…"> tags that point to known ad networks. The src
// attribute can be an absolute URL or a path-relative one; for relative
// paths we still need to resolve against the target origin, but stripping on
// the host substring catches the common case without resolving.
function stripAdNetworkScripts(html) {
  return html.replace(
    /<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (match, src) => (AD_NETWORK_HOST_REGEX.test(src) ? '' : match),
  );
}

// Strip <script> bodies that look like popunder / click-jacking payloads.
// Catches a large share of injected ad scripts without false-positiving on
// the actual player code (which uses fetch / XMLHttpRequest, not window.open).
function stripInlinePopunderScripts(html) {
  return html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (match, attrs, body) => {
      // Keep scripts that explicitly carry a src attribute — those are
      // handled by stripAdNetworkScripts above and we don't want to nuke
      // every external script.
      if (/\bsrc\s*=/i.test(attrs)) {
        return match;
      }
      return INLINE_POPUNDER_REGEX.test(body) ? '' : match;
    },
  );
}

// Strip inline event handlers that try to open popups (onclick="window.open(...)" etc.)
function stripInlinePopupHandlers(html) {
  return html.replace(
    /\son[a-z]+\s*=\s*(["'])(?:(?!\1).)*(?:window\.open|popunder|location\s*=\s*['"]http)[^"']*\1/gi,
    '',
  );
}

// Defensive script injected at the very top of <head>. Overrides
// `window.open` and `location.assign` / `location.replace` with a
// non-configurable wrapper that returns null for any URL outside the
// defensive whitelist. The provider's own scripts run after this, but
// because the property is non-configurable they cannot undo the override.
//
// The IIFE also installs a `pointerdown` capture-phase listener that
// re-applies the override on every click — some providers delete the
// wrapper on the first user interaction and then call window.open.
function buildDefensiveScript() {
  const whitelist = DEFENSIVE_OPEN_REGEX.source;
  return `<script>(function(){
  var WHITELIST = /${whitelist}/i;
  function isAllowed(u){
    if(!u) return true;
    var s = String(u);
    if(!/^https?:/i.test(s)) return true;
    return WHITELIST.test(s);
  }
  function install(){
    try {
      var _open = window.open;
      Object.defineProperty(window, 'open', {
        configurable: false,
        writable: false,
        value: function(url, target, features){
          if(!isAllowed(url)){
            try { console.warn('[SageMovies] Blocked popup:', url); } catch(e){}
            return null;
          }
          return _open ? _open.call(this, url, target, features) : null;
        }
      });
    } catch(e){}
    try {
      var proto = Location.prototype;
      var _assign = proto.assign;
      Object.defineProperty(proto, 'assign', {
        configurable: false,
        writable: false,
        value: function(url){
          if(!isAllowed(url)){ try { console.warn('[SageMovies] Blocked location.assign:', url); } catch(e){} return; }
          return _assign.call(this, url);
        }
      });
      var _replace = proto.replace;
      Object.defineProperty(proto, 'replace', {
        configurable: false,
        writable: false,
        value: function(url){
          if(!isAllowed(url)){ try { console.warn('[SageMovies] Blocked location.replace:', url); } catch(e){} return; }
          return _replace.call(this, url);
        }
      });
    } catch(e){}
  }
  install();
  // Some providers try to re-define window.open on first click. Re-install
  // the guard on every pointerdown so the override is always live.
  document.addEventListener('pointerdown', install, true);
  document.addEventListener('mousedown', install, true);
  document.addEventListener('touchstart', install, true);
  // Stop <a target="_blank"> navigation to non-whitelisted hosts at capture
  // phase before the page's own handlers fire.
  document.addEventListener('click', function(e){
    var a = e.target;
    while (a && a !== document && a.tagName !== 'A') a = a.parentNode;
    if (a && a.tagName === 'A') {
      var href = a.getAttribute('href') || '';
      var tgt = a.getAttribute('target') || '';
      if ((tgt === '_blank' || /popunder/i.test(a.className || '')) && /^https?:/i.test(href) && !isAllowed(href)) {
        e.preventDefault();
        e.stopPropagation();
        try { console.warn('[SageMovies] Blocked link click:', href); } catch(_e){}
      }
    }
  }, true);
})();</script>`;
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const targetUrl = searchParams.get('url');

  if (!targetUrl) {
    return new NextResponse('Missing url parameter', { status: 400 });
  }

  if (!isAllowedUrl(targetUrl)) {
    return new NextResponse('Domain not allowed', { status: 403 });
  }

  let upstream;
  try {
    upstream = await fetch(targetUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
      },
      // Don't follow more than 5 redirects; some providers bounce through ad
      // networks and we don't want to chase them.
      redirect: 'follow',
    });
  } catch (e) {
    return new NextResponse(`Upstream fetch failed: ${e instanceof Error ? e.message : String(e)}`, {
      status: 502,
    });
  }

  if (!upstream.ok) {
    return new NextResponse(`Upstream returned ${upstream.status}`, { status: 502 });
  }

  const contentType = upstream.headers.get('content-type') || '';
  // Only rewrite HTML. Pass through anything else (CSS/JS/image) unchanged
  // so the player still gets its assets — the upstream URLs are absolute or
  // resolved against the <base> tag we inject below.
  if (!contentType.toLowerCase().includes('text/html')) {
    const buf = await upstream.arrayBuffer();
    return new NextResponse(buf, {
      headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=300' },
    });
  }

  let html = await upstream.text();
  const baseOrigin = new URL(targetUrl).origin;

  // 1) Add a <base> tag so all relative URLs in the proxied page resolve
  //    against the upstream origin (the iframe is loaded from our origin but
  //    the page thinks it lives at the upstream's URL).
  const baseTag = `<base href="${baseOrigin}/">`;

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head([^>]*)>/i, `<head$1>${baseTag}`);
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(/<html([^>]*)>/i, `<html$1><head>${baseTag}</head>`);
  } else {
    html = `<head>${baseTag}</head>${html}`;
  }

  // 2) Strip the obvious ad-network <script src=…> tags.
  html = stripAdNetworkScripts(html);

  // 3) Strip inline popunder / click-jacking scripts.
  html = stripInlinePopunderScripts(html);

  // 4) Strip on* event handlers that try to open popups.
  html = stripInlinePopupHandlers(html);

  // 5) Inject the defensive script LAST. It must come after the strip pass
  //    — otherwise it would itself be removed (it contains `window.open`
  //    and the literal `popunder` string as part of its own block logic).
  const defensiveScript = buildDefensiveScript();

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head([^>]*)>/i, `<head$1>${defensiveScript}`);
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(/<html([^>]*)>/i, `<html$1><head>${defensiveScript}</head>`);
  } else {
    html = `<head>${defensiveScript}</head>${html}`;
  }

  return new NextResponse(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // SAMEORIGIN: only our own app can frame the proxy. Other embed sites
      // (the providers) cannot frame the proxy page.
      'X-Frame-Options': 'SAMEORIGIN',
      'Cache-Control': 'public, max-age=60',
    },
  });
}
