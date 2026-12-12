import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const;

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.wasm':
      return 'application/wasm';
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.json':
    case '.properties':
      return 'application/json; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function pdfjsAssetsPlugin(): Plugin {
  const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
  let outDir = path.resolve(__dirname, 'dist');

  return {
    name: 'pdfjs-local-assets',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rawUrl = (req.url ?? '').split('?')[0];
        const parts = rawUrl.replace(/^\/+/, '').split('/');
        const subdir = parts[0];
        const relFile = parts.slice(1).join('/');

        if (
          !relFile ||
          !(PDFJS_ASSET_DIRS as readonly string[]).includes(subdir)
        ) {
          next();
          return;
        }

        const baseDir = path.resolve(pdfjsRoot, subdir);
        const target = path.resolve(baseDir, decodeURIComponent(relFile));
        if (!target.startsWith(baseDir + path.sep) || !fs.existsSync(target)) {
          next();
          return;
        }

        const stat = fs.statSync(target);
        if (!stat.isFile()) {
          next();
          return;
        }

        res.setHeader('Content-Type', getMimeType(target));
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        fs.createReadStream(target).pipe(res);
      });
    },
    writeBundle() {
      for (const subdir of PDFJS_ASSET_DIRS) {
        const src = path.resolve(pdfjsRoot, subdir);
        const dest = path.resolve(outDir, 'pdfjs', subdir);
        if (fs.existsSync(src)) {
          fs.cpSync(src, dest, { recursive: true, force: true });
        }
      }
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssetsPlugin()],
  server: {
    port: 5173,
    proxy: {
      // PPT 工作室接口目前只在 Python 服务实现（/api/...），而前端按 /api/v1/... 调用；
      // 开发环境直接转发到 8000 并去掉 v1。生产环境仍需在 Spring 网关补齐对应代理。
      '^/api/v1/(?:ppt/|papers/[^/]+/ppt/)': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/v1/, '/api'),
      },
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            const contentType = proxyRes.headers['content-type'] ?? '';
            if (contentType.includes('text/event-stream')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
              proxyRes.headers['x-accel-buffering'] = 'no';
            }
          });
        },
      },
    },
  },
});
