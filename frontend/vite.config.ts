import { defineConfig } from 'vite';
export default defineConfig({
  optimizeDeps: { exclude: ['@fhevm/sdk'] },
  build: { target: 'es2022' },
  worker: { format: 'es' },
});
