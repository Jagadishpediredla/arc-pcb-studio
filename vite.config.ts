import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';

// 100% standalone — all required ARC Circuit core files live directly in ./vendor/arc-ide (zero dependency on ../arc-ide)
const ARC_IDE_ROOT = path.resolve(__dirname, 'vendor/arc-ide');
const ARC_IDE_SRC = path.resolve(__dirname, 'vendor/arc-ide/src');
const ARC_IDE_PUBLIC = path.resolve(__dirname, 'vendor/arc-ide/public');
const STUDIO_PUBLIC_PREVIEWS = path.resolve(__dirname, 'public/previews');
const STANDALONE_SERVER_CONFIG = path.resolve(__dirname, 'src/standaloneServerConfig.ts');
const STUDIO_CHAT_MODEL_CONTENT = path.resolve(__dirname, 'src/components/StudioChatModelContent.tsx');
const STUDIO_CLOUD_VOICE_CONFIG = path.resolve(__dirname, 'src/services/studioCloudVoiceConfig.ts');
const STUDIO_ATTACH_MENU = path.resolve(__dirname, 'src/components/chat/StudioChatInputAttachMenu.tsx');
const STUDIO_FOOTER_TOOLBAR = path.resolve(__dirname, 'src/components/chat/StudioChatInputFooterToolbar.tsx');
const STUDIO_DISABLED_POPUPS = path.resolve(__dirname, 'src/components/chat/StudioDisabledPopups.tsx');
const STUDIO_OFFICE_SUITE_STUB = path.resolve(__dirname, 'src/components/StudioOfficeSuiteStub.tsx');

/**
 * Serves ./public/previews/* in Vite dev server and copies them into dist/previews/*
 * during production builds even though publicDir points to vendor/arc-ide/public.
 */
function studioPublicPreviewsPlugin(): Plugin {
  return {
    name: 'arc-pcb-studio-public-previews',
    configureServer(server) {
      server.middlewares.use('/previews', (req, res, next) => {
        const cleanPath = (req.url || '').split('?')[0].replace(/^\/+/, '');
        if (!cleanPath || cleanPath.includes('..')) return next();
        const filePath = path.join(STUDIO_PUBLIC_PREVIEWS, cleanPath);
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          res.setHeader(
            'Content-Type',
            ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'application/octet-stream'
          );
          res.setHeader('Cache-Control', 'no-cache');
          fs.createReadStream(filePath).pipe(res);
          return;
        }
        next();
      });
    },
    closeBundle() {
      const distPreviews = path.resolve(__dirname, 'dist/previews');
      if (!fs.existsSync(STUDIO_PUBLIC_PREVIEWS)) return;
      fs.mkdirSync(distPreviews, { recursive: true });
      for (const file of fs.readdirSync(STUDIO_PUBLIC_PREVIEWS)) {
        const src = path.join(STUDIO_PUBLIC_PREVIEWS, file);
        const dst = path.join(distPreviews, file);
        if (fs.statSync(src).isFile()) {
          fs.copyFileSync(src, dst);
        }
      }
    },
  };
}

/**
 * Non-invasive ARC Circuit subsystem overrides applied over live-sourced arc-ide modules
 * without modifying a single file inside arc-ide:
 * 1. Cloud-Run-only serverConfig
 * 2. Cloud-only Voice (STT/TTS) — removes local/cloud voice settings & local model prompts
 * 3. Tailored Chat Input: Plus menu (Image & File only), no / Slash Commands, no @ Add Context
 * 4. Animated KiCad CDN Schematic Components showcase appended to ChatModelContent
 */
function standaloneCloudOverridePlugin(): Plugin {
  return {
    name: 'arc-pcb-studio-cloud-override',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer) return null;
      const normImporter = importer.replace(/\\/g, '/');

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
        normImporter.endsWith('/components/Chat/ChatNode.tsx')
      ) {
        return STUDIO_CHAT_MODEL_CONTENT;
      }

      if (
        (source === './moonshineEcosystem' ||
          source.endsWith('/voice/moonshineEcosystem') ||
          source.endsWith('/voice/moonshineEcosystem.ts')) &&
        !normImporter.endsWith('/studioCloudVoiceConfig.ts')
      ) {
        return STUDIO_CLOUD_VOICE_CONFIG;
      }

      if (
        (source === './ChatInputAttachMenu' || source === './input/ChatInputAttachMenu') &&
        normImporter.includes('/components/Chat/') &&
        !normImporter.endsWith('/StudioChatInputAttachMenu.tsx')
      ) {
        return STUDIO_ATTACH_MENU;
      }

      if (
        (source === './ChatInputFooterToolbar' || source === './input/ChatInputFooterToolbar') &&
        normImporter.includes('/components/Chat/') &&
        !normImporter.endsWith('/StudioChatInputFooterToolbar.tsx')
      ) {
        return STUDIO_FOOTER_TOOLBAR;
      }

      if (
        (source === './input/SlashMenuPopup' ||
          source === './SlashMenuPopup' ||
          source === './input/AtMenuPopup' ||
          source === './AtMenuPopup') &&
        normImporter.includes('/components/Chat/')
      ) {
        return STUDIO_DISABLED_POPUPS;
      }

      if (
        source.endsWith('/arc_office_suite') ||
        source.endsWith('/arc_office_suite/index') ||
        source.endsWith('/arc_office_suite/index.ts')
      ) {
        return STUDIO_OFFICE_SUITE_STUB;
      }

      return null;
    },
  };
}

export default defineConfig({
  publicDir: ARC_IDE_PUBLIC,
  plugins: [standaloneCloudOverridePlugin(), studioPublicPreviewsPlugin(), react()],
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
  optimizeDeps: {
    include: ['zustand', 'zustand/middleware', 'framer-motion', 'three', 'lucide-react'],
    exclude: [
      'jsdom',
      'cssstyle',
      '@google/adk',
      '@opentelemetry/api',
      '@opentelemetry/sdk-trace-node',
      '@opentelemetry/exporter-trace-otlp-http',
      '@google-cloud/opentelemetry-cloud-monitoring-exporter',
      '@google-cloud/opentelemetry-cloud-trace-exporter',
    ],
  },
  clearScreen: false,
  base: './',
  server: {
    port: 1425,
    strictPort: true,
    fs: {
      allow: ['.', ARC_IDE_ROOT],
    },
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome105',
    minify: 'esbuild',
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      maxParallelFileOps: 2,
      external: [/@opentelemetry/, /@google-cloud/, 'jsdom', 'cssstyle'],
    },
  },
});
