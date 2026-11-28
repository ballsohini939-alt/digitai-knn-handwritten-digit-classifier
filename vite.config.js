import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    allowedHosts: [
      '.ngrok-free.app',
      '4dce-2409-40e1-442-4fe8-8989-5e06-78b2-3bed.ngrok-free.app',
    ],
  },
})
