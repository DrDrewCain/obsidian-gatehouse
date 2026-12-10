import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 30000,
    alias: [{ find: /^obsidian$/u, replacement: fileURLToPath(new URL('./tests/fakes/obsidian.ts', import.meta.url)) }],
  },
});
