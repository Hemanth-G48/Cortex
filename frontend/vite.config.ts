import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Route code-splitting (React.lazy in App.tsx) already gives every page its
// own chunk. Only the React runtime and the graph renderer get a fixed vendor
// chunk. recharts, jspdf, html2canvas and the rest are left to the bundler so
// they stay in lazy chunks: forcing them into named vendor chunks put React's
// CommonJS wrapper inside "vendor-charts", which the entry then imported
// statically, so every page downloaded ~1.1 MB of chart and PDF code up front
// (PERF-1, p7_heavy_libs_not_in_main_chunk).
function vendorChunks(id: string): string | undefined {
  if (!id.includes('node_modules')) return undefined
  // Knowledge-graph rendering (sigma + graphology) — only the graph page needs it.
  if (id.includes('/sigma') || id.includes('graphology')) {
    return 'vendor-graph'
  }
  // React runtime + router — shared by every route.
  if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/') || id.includes('/react-router') || id.includes('/history/') || id.includes('react-is') || id.includes('@remix-run')) {
    return 'vendor-react'
  }
  return undefined
}

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        // VITE_API_PROXY_TARGET lets a dev run point at an alternate backend
        // port (e.g. when :8000 is occupied by another local project).
        target: process.env.VITE_API_PROXY_TARGET || 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  build: {
    rolldownOptions: {
      output: {
        manualChunks: vendorChunks,
      },
    },
  },
})
