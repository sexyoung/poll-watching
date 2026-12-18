import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { evalPlugin } from './tools/eval-plugin.ts'
import { offlineBuild } from './tools/offline-build.ts'

export default defineConfig({
  plugins: [react(), evalPlugin(), offlineBuild()],
  // The report polls progress and offers a refresh when another film is
  // ready. A dev-server reload here would interrupt the camera or a replay.
  server: { watch: { ignored: ['**/ballot-media/web/**', '**/ballot-report.html'] } },
})
