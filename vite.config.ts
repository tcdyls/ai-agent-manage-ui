import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 后端精确校验 Origin，端口被占用时不能自动换端口。
const local = { host: '127.0.0.1', port: 5173, strictPort: true }
export default defineConfig({ plugins: [vue()], server: local, preview: local })
