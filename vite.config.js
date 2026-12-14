import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

// Only the PC management application is built for deployment.
export default defineConfig({plugins:[react()]});
