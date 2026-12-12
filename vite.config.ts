import { defineConfig } from 'vite-plus';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderArticles } from './src/article-plugin.mjs';

export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
  },
    build: {
    cssCodeSplit: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        docs: resolve(import.meta.dirname, 'docs.html'),
      },
      output: {
        manualChunks: undefined,
      },
    },
  },
  plugins: [
    {
      name: 'inline-critical-css',
      apply: 'build',
      async closeBundle() {
        const dist = resolve(process.cwd(), 'dist');
        for (const page of ['index.html', 'docs.html']) {
          const htmlPath = resolve(dist, page);
          let html = readFileSync(htmlPath, 'utf8');
          const cssMatch = html.match(/<link rel="stylesheet"[^>]+href="([^"]+\.css)"/);
          if (!cssMatch) {
            html = html.replace('<!-- __CSS__ -->', '');
            writeFileSync(htmlPath, html);
            continue;
          }
          const cssFile = cssMatch[1].replace(/^\.\//, '');
          try {
            const css = readFileSync(resolve(dist, cssFile), 'utf8');
            html = html.replace('<!-- __CSS__ -->', `<style>${css}</style>`);
            html = html.replace(cssMatch[0], `<link rel="preload" as="style" href="${cssMatch[1]}" onload="this.rel='stylesheet'">`);
            writeFileSync(htmlPath, html);
          } catch {
            html = html.replace('<!-- __CSS__ -->', '');
            writeFileSync(htmlPath, html);
          }
        }
      },
    },
    {
      name: 'emit-sitemap',
      apply: 'build',
      async closeBundle() {
        const { writeFileSync: write } = await import('node:fs');
        const today = new Date().toISOString().slice(0, 10);
        const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://bbylw.github.io/claude-cookbooks-cn/</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>1.0</priority></url>
  <url><loc>https://bbylw.github.io/claude-cookbooks-cn/docs.html</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>
</urlset>
`;
        write(resolve(process.cwd(), 'dist/sitemap.xml'), sitemap);
      },
    },
    renderArticles(),
  ],
});

void execSync;
