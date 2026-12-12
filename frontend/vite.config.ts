import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'support-cached-homepages',
      apply: 'build',
      generateBundle(_, bundle) {
        // Cached HTML may outlive the hashed entry file after deployment.
        const entry = Object.values(bundle).find(file => file.type === 'chunk' && file.isEntry)
        if (!entry) throw new Error('Missing application entry')
        for (const fileName of ['assets/index-BjoW98RJ.js', 'assets/index-C3JfZ2R8.js']) {
          if (!(fileName in bundle)) {
            this.emitFile({type:'asset', fileName, source:'import "/' + entry.fileName + '";\n'})
          }
        }
      },
    },
  ],
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
})

