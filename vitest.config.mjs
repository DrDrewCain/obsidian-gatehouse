import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    GATEHOUSE_LAUNCHER_SOURCE: JSON.stringify('launcher stand-in'),
    GATEHOUSE_VERSION: JSON.stringify('0.0.0'),
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    globalSetup: 'tests/buildOnce.ts',
    testTimeout: 30000,
    hookTimeout: 30000,
    alias: [{ find: /^obsidian$/u, replacement: fileURLToPath(new URL('./tests/fakes/obsidian.ts', import.meta.url)) }],
  },
});
