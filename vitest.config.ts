import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const srcPath = fileURLToPath(new URL('./src', import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '#': srcPath,
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/references/**', '**/node_modules/**', '**/.output/**', '**/dist/**'],
  },
})
