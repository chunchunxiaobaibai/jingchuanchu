import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    conditions: ['source', 'browser', 'import', 'default'],
  },
  server: {
    fs: {
      allow: ['../..'],
    },
  },
});
