/// <reference types="vite/client" />

interface Window {
  viewerWindow?: {
    setInspectorMinimumHeight(height: number): void;
  };
}
