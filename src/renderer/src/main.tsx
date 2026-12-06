import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles.css';
import './styles/shell.css';
import './styles/surfaces.css';
import './styles/search.css';
import './styles/content.css';
import './styles/tailwind.css';
import './styles/markdown.css';
import './styles/chat.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
