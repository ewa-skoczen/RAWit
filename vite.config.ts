import { defineConfig } from 'vite';

export default defineConfig({
  // libraw-wasm starts its own worker and loads a .wasm file next to itself. Vite's dependency
  // pre-bundling would move the JavaScript and leave those files behind.
  optimizeDeps: { exclude: ['libraw-wasm'] },
  worker: { format: 'es' },
});
