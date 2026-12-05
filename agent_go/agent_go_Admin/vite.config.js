import { defineConfig } from 'vite'
import { resolve } from 'path'

export default defineConfig({
    base: '/AgentGo/',
    build: {
        outDir: 'dist',
        rollupOptions: {
            input: {
                // Public marketing / download page (front page at /AgentGo/).
                main: resolve(__dirname, 'index.html'),
                // Admin dashboard (moved from the front page to /AgentGo/admin.html).
                admin: resolve(__dirname, 'admin.html'),
            },
        },
    },
})
