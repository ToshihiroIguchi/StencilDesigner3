import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'jsdom',
    // vmThreads reuses one jsdom per worker instead of rebuilding it for every file,
    // while still isolating each test file's modules. Caveat: each file runs in its own VM
    // context, so built-ins such as ArrayBuffer can come from another realm and fail an
    // `instanceof` check. Switch to pool: 'threads' if a test fails only for that reason.
    pool: 'vmThreads',
    include: ['tests/unit/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'json', 'html'],
    },
  },
});
