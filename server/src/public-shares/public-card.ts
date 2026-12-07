import type { PublicSessionView } from "./public-share.records.js";

const escapeHtml = (text: string) => text.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);

/** One line about the page, for link previews. */
export function cardDescription(view: PublicSessionView): string {
  const where = view.project ? ` in ${view.project}` : "";
  return `A ${view.agent} session${where}, ${view.turnCount} turns. Shared with memoar.`;
}

/**
 * A small HTML page carrying the preview tags for one public session.
 *
 * The web app is a single-page app, so a crawler that does not run scripts
 * sees one set of tags for every address. This page is for those crawlers:
 * the web server can send `/s/<slug>` requests from link-preview agents here.
 * A person who lands on it is sent on to the app page.
 */
export function renderCard(view: PublicSessionView, pageUrl: string, allowIndexing: boolean): string {
  const title = escapeHtml(view.title);
  const description = escapeHtml(cardDescription(view));
  const url = escapeHtml(pageUrl);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="robots" content="${allowIndexing ? "index, follow" : "noindex, nofollow"}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="memoar">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${url}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:label1" content="Agent"><meta name="twitter:data1" content="${escapeHtml(view.agent)}">
<meta http-equiv="refresh" content="0; url=${url}">
<link rel="canonical" href="${url}">
</head><body><p><a href="${url}">${title}</a></p></body></html>`;
}
