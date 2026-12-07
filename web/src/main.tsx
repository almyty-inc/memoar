import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import { memoarApi } from './lib/api';
import { applyTheme, readTheme, watchSystemTheme } from './lib/theme';
import { PublicSessionPage } from './views/public/PublicSessionPage';
import { publicSlug } from './views/public/public-route';
import './index.css';

applyTheme(readTheme());
watchSystemTheme();

const root = document.getElementById('root');

if (!root) {
  throw new Error('Memoar root element was not found');
}

// A public page is read signed out, outside the app and its sign-in.
const slug = publicSlug(window.location.pathname);

createRoot(root).render(
  <StrictMode>
    {slug ? <PublicSessionPage slug={slug} apiBase={memoarApi.endpoint} /> : <App />}
  </StrictMode>,
);
