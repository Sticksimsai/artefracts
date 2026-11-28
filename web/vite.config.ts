import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  define: {
    // Several Solana packages still reach for `global`.
    global: 'globalThis',
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        // The wallet adapters are heavy and only needed once someone wants to
        // buy. Keeping them out of the entry chunk means the gallery and the
        // transparency page load fast for the many visitors who never connect.
        manualChunks: {
          solana: ['@solana/web3.js', '@solana/spl-token'],
          wallet: [
            '@solana/wallet-adapter-react',
            '@solana/wallet-adapter-react-ui',
            '@solana/wallet-adapter-wallets',
          ],
        },
      },
    },
  },
  server: { port: 5173 },
  preview: { port: Number(process.env.PORT ?? 4173), host: '0.0.0.0' },
});
