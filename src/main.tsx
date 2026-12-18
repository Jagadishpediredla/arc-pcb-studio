if (typeof window !== 'undefined') {
  (window as any).process = (window as any).process || {
    env: {
      NODE_ENV: import.meta.env.MODE || 'development',
      API_KEY: localStorage.getItem('GOOGLE_API_KEY') || '',
    },
  };
}

import { bootstrapArcCircuitAuth } from './services/studioAuthBootstrap';
bootstrapArcCircuitAuth();

if (typeof document !== 'undefined' && (document as any).fonts) {
  (document as any).fonts.load('16px "Material Symbols Outlined"').catch(() => {});
  (document as any).fonts.load('13px "SpaceX"').catch(() => {});
}

import React from 'react';
import ReactDOM from 'react-dom/client';
import { MotionConfig } from 'framer-motion';
import { RootErrorBoundary } from '@arc-ide/components/RootErrorBoundary';
import { AuthProvider } from '@arc-ide/contexts/AuthContext';
import { StorefrontProvider } from '@arc-ide/components/ArcWorld/storefront/StorefrontContext';
import { ZenModeProvider } from '@arc-ide/contexts/ZenModeContext';
import App from './App';
import './index.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <MotionConfig reducedMotion="user">
      <RootErrorBoundary>
        <AuthProvider>
          <StorefrontProvider>
            <ZenModeProvider>
              <App />
            </ZenModeProvider>
          </StorefrontProvider>
        </AuthProvider>
      </RootErrorBoundary>
    </MotionConfig>
  </React.StrictMode>
);
