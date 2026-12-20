import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  server: { port: 5199, strictPort: false },
  build: {
    outDir: 'dist', emptyOutDir: true, target: 'esnext',
    modulePreload: { polyfill: false }, // polyfill 用到 document，Worker 里加载会报错
  },
})
