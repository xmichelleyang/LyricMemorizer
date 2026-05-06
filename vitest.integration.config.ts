import { defineConfig } from 'vitest/config';
import path from 'node:path';

// Opt-in integration suite. Excluded from the default `npm test` run
// because it spawns ffmpeg + the Python Whisper sidecar and feeds real
// audio at wall-clock speed (~40 s of audio plus model load).
//
// Run with: npm run test:integration
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    environment: 'node',
    testTimeout: 300_000,
    hookTimeout: 300_000
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'shared')
    }
  }
});
