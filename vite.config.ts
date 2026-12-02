import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const ARC_IDE_SRC = path.resolve(__dirname, '../arc-ide/src');
const STANDALONE_SERVER_CONFIG = path.resolve(__dirname, 'src/standaloneServerConfig.ts');

/**
 * Forces all live-sourced arc-ide modules to use ARC PCB Studio's
 * Cloud-Run-only serverConfig without modifying arc-ide itself.
 */
function standaloneCloudOverridePlugin(): Plugin {
  return {
    name: 'arc-pcb-studio-cloud-override',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer) return null;
      if (
        source.endsWith('/serverConfig') ||
        source.endsWith('/serverConfig.ts') ||
        source === './serverConfig' ||
        source === '../serverConfig' ||
        source === '../../serverConfig'
      ) {
        return STANDALONE_SERVER_CONFIG;
      }
      return null;
    },
  };
}

export default defineConfig({
  publicDir: path.resolve(__dirname, '../arc-ide/public'),
  plugins: [standaloneCloudOverridePlugin(), react()],
  define: {
    global: 'globalThis',
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'zustand', 'three', 'framer-motion', 'lucide-react', 'firebase'],
    alias: {
      '@arc-ide': ARC_IDE_SRC,
      'motion/react': 'framer-motion',
      motion: 'framer-motion',
    },
  },
  clearScreen: false,
  base: './',
  server: {
    port: 1425,
    strictPort: true,
    fs: {
      allow: ['.', path.resolve(__dirname, '../arc-ide')],
    },
  },
});
