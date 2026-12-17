import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const htmlPages = [
  'index.html',
  ...['customer', 'barber'].flatMap((directory) =>
    readdirSync(resolve(projectRoot, directory))
      .filter((file) => file.endsWith('.html'))
      .map((file) => `${directory}/${file}`),
  ),
];

export default defineConfig({
  publicDir: false,
  build: {
    rollupOptions: {
      input: Object.fromEntries(
        htmlPages.map((page) => [
          page.replace(/[\\/]/g, '-').replace(/\.html$/, ''),
          resolve(projectRoot, page),
        ]),
      ),
    },
  },
});
