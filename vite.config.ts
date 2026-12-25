import { resolve } from 'node:path'
import { crx } from '@crxjs/vite-plugin'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import IconsResolver from 'unplugin-icons/resolver'
import Icons from 'unplugin-icons/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import Components from 'unplugin-vue-components/vite'
import { defineConfig } from 'vite'
import manifest from './manifest.json' with { type: 'json' }

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/(.+)/, replacement: resolve(__dirname, 'src/$1') },
    ],
  },
  // 内容脚本按需加载时，避免向宿主页面插入指向站点 /assets 的预加载链接。
  build: { modulePreload: false },
  server: {
    cors: true,
    host: '0.0.0.0',
    origin: 'http://127.0.0.1:5173',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/api/, ''),
      },
    },
  },
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isCustomElement: tag => tag === 'crx-content',
        },
      },
    }),
    crx({ manifest }),
    Icons({ autoInstall: true }),
    // 两个入口共享 JS 分块。组件自动引入的 CSS 会被 CRX 一并注入宿主页面，
    // 所以两个 resolver 都只引入 JS，样式由 popup.scss 和 content.ce.scss 单独管理。
    AutoImport({
      imports: ['vue'],
      resolvers: [
        ElementPlusResolver({ importStyle: false }),
        IconsResolver({ prefix: 'Icon' }),
      ],
      dts: resolve(__dirname, 'src', 'types/auto-imports.d.ts'),
    }),
    Components({
      resolvers: [
        IconsResolver({ enabledCollections: ['ep'] }),
        ElementPlusResolver({ importStyle: false }),
      ],
      dts: resolve(__dirname, 'src', 'types/components.d.ts'),
    }),
  ],
})
