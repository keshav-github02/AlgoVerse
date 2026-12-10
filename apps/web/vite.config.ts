import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwind()],
  server: { port: 5173 },
  build: {
    rollupOptions: {
      output: {
        /*
         * Three chunks, not one.
         *
         * The shell statically imports all thirty-one plugins, because the
         * sidebar lists every structure before any of them is chosen, so a
         * single bundle meant half a megabyte arrived before the first paint
         * and Vite warned about it on every build. Splitting the catalogue and
         * the framework off the shell lets the three be fetched in parallel
         * and cached separately: a change to the interface no longer
         * invalidates the algorithms, which are the part that rarely moves.
         *
         * Making the plugins a genuine lazy import would be better still, and
         * is a real API change - `new Session(plugin)` and `Session.load`
         * would both have to become asynchronous - so it is not done here.
         */
        manualChunks: (id: string): string | undefined => {
          if (id.includes('/packages/plugins/')) return 'plugins';
          if (id.includes('/node_modules/')) return 'vendor';
          return undefined;
        },
      },
    },
  },
});
