import type { DesktopOs } from './detect-os';

const RELEASES = 'https://github.com/almyty-inc/memoar/releases';

/** The desktop builds a release ships, by the file names the release job gives them. */
const BUILDS: ReadonlyArray<{ os: DesktopOs; label: string; detail: string; file: (version: string) => string }> = [
  { os: 'macos', label: 'macOS', detail: 'Apple silicon', file: (version) => `memoar-desktop-${version}-macos-arm64.dmg` },
  { os: 'windows', label: 'Windows', detail: 'x64', file: (version) => `memoar-desktop-${version}-windows-x64.zip` },
  { os: 'linux', label: 'Linux', detail: 'x64', file: (version) => `memoar-desktop-${version}-linux-x64.tar.gz` },
];

/**
 * Download links for the desktop app. The archive's contract version is the
 * agent version, so the links name the build that matches this server. Until
 * the archive answers, they point at the latest release page.
 *
 * The visitor's own platform, when known, comes first as the primary button.
 */
export function DesktopDownloads({ version, preferred = null }: { version: string | null; preferred?: DesktopOs | null }) {
  const ordered = preferred ? [...BUILDS].sort((a, b) => Number(b.os === preferred) - Number(a.os === preferred)) : BUILDS;
  return (
    <div className="actions">
      {ordered.map((build) => {
        const primary = build.os === preferred;
        return (
          <a
            key={build.os}
            className={primary ? 'button button-primary button-sm' : 'button button-sm'}
            href={version ? `${RELEASES}/download/v${version}/${build.file(version)}` : `${RELEASES}/latest`}
          >
            {primary ? `Download for ${build.label}` : build.label} <span className="meta">{build.detail}</span>
          </a>
        );
      })}
    </div>
  );
}
