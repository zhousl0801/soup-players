import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    fs: {
      deny: [
        '.env', '.env.*', '*.crt', '*.pem',
        '**/.git/**',
        '**/secrets/**', '**/.secrets/**',
        '**/data/**', '**/backups/**',
      ],
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
  },
});
