import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// 相对路径,构建产物可直接部署到任意子目录
export default defineConfig({
  base: './',
  plugins: [preact()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
