import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const ARC_IDE_SRC = path.resolve(__dirname, '../arc-ide/src');
const STANDALONE_SERVER_CONFIG = path.resolve(__dirname, 'src/standaloneServerConfig.ts');
const STUDIO_CHAT_MODEL_CONTENT = path.resolve(__dirname, 'src/components/StudioChatModelContent.tsx');

/**
 * Forces all live-sourced arc-ide modules to:
 * 1) Route AI backend calls through ARC Circuit's Cloud-Run-only serverConfig.
 * 2) Enhance ChatNode's ChatModelContent with the animated KiCad CDN schematic
 *    component placement showcase — with ZERO edits to arc-ide itself.
 */
function standaloneCloudOverridePlugin(): Plugin {
  return {
    name: 'arc-pcb-studio-cloud-override',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer) return null;
      const normalizedImporter = importer.replace(/\\/g, '/');

      if (
        source.endsWith('/serverConfig') ||
        source.endsWith('/serverConfig.ts') ||
        source === './serverConfig' ||
        source === '../serverConfig' ||
        source === '../../serverConfig'
      ) {
        return STANDALONE_SERVER_CONFIG;
      }

      if (
        (source === './node/ChatModelContent' || source === './node/ChatModelContent.tsx') &&
        normalizedImporter.endsWith('/components/Chat/ChatNode.tsx')
      ) {
        return STUDIO_CHAT_MODEL_CONTENT;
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
    dedupe: [
      'react',
      'react-dom',
      'zustand',
      'three',
      'framer-motion',
      'lucide-react',
      'firebase',
      'sonner',
    ],
    alias: {
      '@arc-ide-direct': ARC_IDE_SRC,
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
