import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  licensesPlugin, SERVER_PACKAGES, SERVICE_WORKER_PACKAGES,
} from './scripts/licenses-plugin.ts';

/**
 * The build shown on the about page (#121): package.json's version and the commit, as NYORO-RIN's
 * vite.config.ts does (`0.0.1+a44dd3f`). Without git (a source archive), the version alone
 */
function appVersion(): string {
  const { version } = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
  try {
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
    return `${version}+${commit}`;
  } catch {
    return version;
  }
}

/**
 * The vars scripts/dev.mjs passes to the Worker under `vite`, as JSON in VEGTAB_DEV_VARS
 * (kan/game docs/GAME_GUIDE.md「ローカルの開発」): what `wrangler dev --var` used to give
 */
function devVars(): Record<string, string> {
  return JSON.parse(process.env.VEGTAB_DEV_VARS || '{}') as Record<string, string>;
}

/** Plugins that act on the screen's environment alone, not on the Worker's (@cloudflare/vite-plugin) */
function clientOnly(plugins: Plugin[]): Plugin[] {
  for (const plugin of plugins) plugin.applyToEnvironment = environment => environment.name === 'client';
  return plugins;
}

export default defineConfig(({ command }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion()),
  },
  plugins: [
    vue(),
    // The Worker (src/worker/) is built and served together with the screen. `CLOUDFLARE_ENV=dev|production`
    // picks wrangler.jsonc's env at build time; without it the top level (local) is used (README「デプロイ」)
    cloudflare({
      inspectorPort: process.env.VEGTAB_INSPECTOR_PORT ? Number(process.env.VEGTAB_INSPECTOR_PORT) : undefined,
      // Also called by `vite build`: the local values must not reach a deployed Worker
      config: command === 'serve'
        ? config => ({ vars: { ...config.vars, ...devVars() } })
        : undefined,
    }),
    licensesPlugin({
      serviceWorker: SERVICE_WORKER_PACKAGES,
      server: SERVER_PACKAGES,
    }),
    // The screen's build only: VitePWA also runs in the Worker's environment, whose output then gets
    // registerSW.js and manifest.webmanifest (registerSW.js is uploaded with the Worker as a module)
    ...clientOnly(VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Vege-Table',
        short_name: 'VegeTab',
        description: 'Daily 3-match puzzle game',
        theme_color: '#fff7ec',
        background_color: '#fff7ec',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // json: licenses.json, so the licences page opens offline too
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,json}'],
        importScripts: ['/push-sw.js'],
        // The Worker answers these, not the SPA: share pages (OGP, and the old host's redirect to
        // the new URL) and the API
        navigateFallbackDenylist: [/^\/s\//, /^\/api\//],
        // API の応答はキャッシュしない。/api/* はすべて認証付きでユーザーごとに内容が変わる（ランキングも
        // 自分の順位を含む）のに、キャッシュキーに Authorization が入らず、引き継ぎ後に旧アカウントの応答が返っていた
      },
    })),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/ui'),
    },
  },
  server: {
    port: 5173,
    allowedHosts: true,
  },
}));
