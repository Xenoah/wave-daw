import './styles.css';
import { App } from './ui/app';

const root = document.getElementById('app')!;
new App(root);

// PWA service worker
if ('serviceWorker' in navigator && !location.hostname.includes('localhost')) {
  addEventListener('load', () => {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => { /* offline install optional */ });
  });
}
