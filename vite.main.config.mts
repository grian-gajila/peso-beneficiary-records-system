import { defineConfig } from 'vite';
import { externalizeDepsPlugin } from 'electron-vite';

export default defineConfig({
  plugins: [externalizeDepsPlugin()],
});
