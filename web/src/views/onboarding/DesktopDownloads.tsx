const RELEASES = 'https://github.com/almyty-inc/memoar/releases';

/** The desktop builds a release ships, by the file names the release job gives them. */
const BUILDS = [
  { label: 'macOS', detail: 'Apple silicon', file: (version: string) => `memoar-desktop-${version}-macos-arm64.dmg` },
  { label: 'Windows', detail: 'x64', file: (version: string) => `memoar-desktop-${version}-windows-x64.zip` },
  { label: 'Linux', detail: 'x64', file: (version: string) => `memoar-desktop-${version}-linux-x64.tar.gz` },
];

/**
 * Download links for the desktop app. The archive's contract version is the
 * agent version, so the links name the build that matches this server. Until
 * the archive answers, they point at the latest release page.
 */
export function DesktopDownloads({ version }: { version: string | null }) {
  return (
    <section className="section">
      <h2 className="section-title">Desktop app</h2>
      <p className="meta">Signs in through the browser and captures in the background. Nothing to type.</p>
      <div className="actions">
        {BUILDS.map((build) => (
          <a
            key={build.label}
            className="button button-sm"
            href={version ? `${RELEASES}/download/v${version}/${build.file(version)}` : `${RELEASES}/latest`}
          >
            {build.label} <span className="meta">{build.detail}</span>
          </a>
        ))}
      </div>
    </section>
  );
}
