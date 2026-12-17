import { defineConfig } from 'astro/config';

// SITE and BASE are filled in by the GitHub Pages workflow
// (e.g. https://abdoelabassi.github.io and /opportunity-radar).
export default defineConfig({
  site: process.env.SITE || 'http://localhost:4321',
  base: process.env.BASE || '/',
  trailingSlash: 'ignore',
});
