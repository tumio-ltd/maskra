import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      'tests/unit/**/*.test.ts',
      'tests/e2e/**/*.test.ts',
      'tests/stress/**/*.test.ts',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      reportsDirectory: './coverage-gate',
      include: ['src/core/**/*.ts', 'src/cli/http-server.ts'],
      exclude: [
        'src/**/*.d.ts',
        'src/**/*.interface.ts',
        'src/**/index.ts',
        'src/core/types/**',
        'src/core/licensing/**',
      ],
      thresholds: {
        lines: 90,
        branches: 80,
      },
    },
  },
});
