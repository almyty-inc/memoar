export type DesktopOs = 'macos' | 'windows' | 'linux';

/**
 * The desktop platform a browser runs on, from its user agent. Phones and
 * tablets get null: the app does not run there, so no build is put first.
 */
export function detectOs(userAgent: string): DesktopOs | null {
  if (/android|iphone|ipad|ipod/iu.test(userAgent)) return null;
  if (/windows/iu.test(userAgent)) return 'windows';
  if (/mac os x|macintosh/iu.test(userAgent)) return 'macos';
  if (/linux|x11|cros/iu.test(userAgent)) return 'linux';
  return null;
}

/** The visitor's platform, or null outside a browser. */
export function visitorOs(): DesktopOs | null {
  return typeof navigator === 'undefined' ? null : detectOs(navigator.userAgent);
}
