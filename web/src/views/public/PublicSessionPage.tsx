import { useEffect, useState } from 'react';
import { ThreadMark } from '../../components/MemoarMark';
import { formatDate, formatNumber, plural } from '../../components/ui';
import type { PublicSessionView } from '../../lib/public-share';
import { sourceLabel } from '../../lib/source-labels';
import { fetchPublicSession } from './fetch-public';
import { PublicTranscript } from './PublicTranscript';

/** Sets one `<meta>` in the head, adding it when it is not there. */
function setMeta(attribute: 'name' | 'property', key: string, content: string): void {
  let tag = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute(attribute, key);
    document.head.append(tag);
  }
  tag.content = content;
}

/**
 * The head of a public page. A crawler that runs scripts reads these. One that
 * does not reads the card the API serves at `/public/sessions/<slug>/card`.
 * Search engines are told to stay away unless the owner allowed them.
 */
function describePage(view: PublicSessionView): void {
  const description = `A ${sourceLabel(view.agent)} session${view.project ? ` in ${view.project}` : ''}, ${plural(view.turnCount, 'turn')}. Shared with memoar.`;
  document.title = `${view.title} · memoar`;
  setMeta('name', 'robots', view.allowIndexing ? 'index, follow' : 'noindex, nofollow');
  setMeta('name', 'description', description);
  setMeta('property', 'og:title', view.title);
  setMeta('property', 'og:description', description);
  setMeta('name', 'twitter:title', view.title);
  setMeta('name', 'twitter:description', description);
}

/** The facts line under the title. */
export function PublicFacts({ view }: { view: PublicSessionView }) {
  const facts = [
    sourceLabel(view.agent),
    view.project,
    formatDate(view.createdAt),
    plural(view.turnCount, 'turn'),
    `${formatNumber(view.tokens.input + view.tokens.output)} tokens`,
    view.models.length ? view.models.join(', ') : null,
  ].filter((fact): fact is string => Boolean(fact));
  return <p className="public-facts">{facts.map((fact) => <span key={fact}>{fact}</span>)}</p>;
}

/**
 * A session somebody published, read signed out at `/s/<slug>`.
 *
 * Rendered outside the app shell: no sign-in, no archive, and nothing of the
 * visitor's own account if they happen to have one.
 */
export function PublicSessionPage({ slug, apiBase }: { slug: string; apiBase: string }) {
  const [view, setView] = useState<PublicSessionView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Until the page says otherwise, it is not for search engines.
    setMeta('name', 'robots', 'noindex, nofollow');
    let active = true;
    fetchPublicSession(apiBase, slug)
      .then((loaded) => { if (active) { setView(loaded); describePage(loaded); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : 'This page could not be loaded.'); });
    return () => { active = false; };
  }, [apiBase, slug]);

  return (
    <div className="public-page">
      <main className="public-main">
        {error ? (
          <section className="public-missing" role="alert">
            <h1>Page not available</h1>
            <p>{error}</p>
          </section>
        ) : view === null ? (
          <p className="meta" aria-live="polite">Loading the session</p>
        ) : (
          <>
            <header className="public-head">
              <h1>{view.title}</h1>
              <PublicFacts view={view} />
            </header>
            <PublicTranscript turns={view.turns} />
          </>
        )}
      </main>
      <footer className="public-footer">
        <a href="https://memoar.dev" target="_blank" rel="noreferrer noopener"><ThreadMark size={18} /> Shared with memoar</a>
      </footer>
    </div>
  );
}
