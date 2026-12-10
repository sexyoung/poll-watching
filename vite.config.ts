import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { evalPlugin } from './tools/eval-plugin'

export default defineConfig({
  plugins: [react(), evalPlugin()],
})
