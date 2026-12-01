import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  // bundled with the app: the character rig (src/app/character.ts) and the hand model (src/core/hands/mediapipe.ts)
  assetsInclude: ['**/*.fbx', '**/*.task'],
  // fs.strict off: the dev-only ?tracin=/@fs/... loader reads sample takes that live outside the project
  server: { port: 5173, strictPort: true, fs: { strict: false } },
  build: { outDir: 'dist', target: 'es2022' },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
