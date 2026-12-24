import { defineConfig } from 'vite'

/**
 * Relative asset URLs. The same `dist/` has to work at the root of a Cloudflare
 * Pages site and under /akko-webdriver/ on GitHub Pages, and an absolute "/"
 * base silently 404s on the latter: the page renders, the JS never loads.
 */
export default defineConfig({ base: './' })
