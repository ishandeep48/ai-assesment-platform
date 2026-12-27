import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
// Self-hosted fonts (local-first: no CDN). Latin subset only, weights we use.
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/landing.css';

// Theme: stored preference wins; otherwise dark-first (the product's default
// identity). Light remains a fully supported, polished alternative.
function initialTheme(): 'light' | 'dark' {
  const stored = localStorage.getItem('dap-theme');
  if (stored === 'light' || stored === 'dark') return stored;
  return 'dark';
}
document.documentElement.dataset.theme = initialTheme();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);