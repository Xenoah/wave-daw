import { defineConfig, Plugin } from 'vite';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Emits sw.js into dist with a precache list of all built assets. */
function swPlugin(): Plugin {
  let outDir = 'dist';
  let base = '/';
  return {
    name: 'wavedaw-sw',
    configResolved(cfg) { outDir = cfg.build.outDir; base = cfg.base; },
    closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const f of readdirSync(dir)) {
          const p = join(dir, f);
          if (statSync(p).isDirectory()) walk(p);
          else files.push(base + relative(outDir, p).replace(/\\/g, '/'));
        }
      };
      try { walk(outDir); } catch { return; }
      const precache = files.filter(f => !f.endsWith('sw.js'));
      precache.push(base);
      const sw = `// generated service worker
const CACHE = 'wavedaw-${Date.now()}';
const ASSETS = ${JSON.stringify(precache)};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => hit ||
      fetch(e.request).then(res => {
        if (res.ok && e.request.method === 'GET') {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      }).catch(() => caches.match('${base}'))
    )
  );
});
`;
      writeFileSync(join(outDir, 'sw.js'), sw);
    },
  };
}

export default defineConfig({
  base: process.env.WD_BASE ?? '/',
  build: { target: 'es2022', assetsInlineLimit: 0 },
  plugins: [swPlugin()],
  test: { environment: 'node' },
} as never);
