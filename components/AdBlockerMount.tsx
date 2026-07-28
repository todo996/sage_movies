'use client';

import { useEffect } from 'react';
import { installAdBlocker } from '../lib/adBlocker';

/**
 * Mounted once in the root layout. Installs the top-window popup / popunder
 * blocker for the lifetime of the page. The blocker is a best-effort
 * supplement to the iframe `sandbox` attribute in the SmartVideoPlayer —
 * `sandbox` blocks the popunder at the browser level, and the blocker here
 * catches anything that escapes (e.g. `location.assign` from a same-origin
 * iframe, or a click handler that calls `window.open` outside the
 * whitelist).
 */
export default function AdBlockerMount() {
  useEffect(() => {
    const dispose = installAdBlocker({
      onBlocked: (info) => {
        if (typeof console !== 'undefined') {
          console.info('[AdBlockerMount] Blocked', info);
        }
      },
    });

    return () => {
      dispose();
    };
  }, []);

  return null;
}
