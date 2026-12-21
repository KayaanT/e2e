import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { PAYLOAD_PLACEHOLDER } from './src/payload.ts';

const PIXEL_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const INNER_HTML_BOOT =
  "var r=document.getElementById('root'),a=document.getElementById('e2e-app');" +
  "if(r&&!r.hasChildNodes()&&a){var s=document.createElement('script');s.textContent=a.textContent;document.body.appendChild(s);}";

function classicSingleFile(): Plugin {
  return {
    name: 'e2e-classic-singlefile',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const asset of Object.values(bundle)) {
          if (asset.type !== 'asset' || !asset.fileName.endsWith('.html') || typeof asset.source !== 'string') continue;
          let scriptBody = '';
          const withoutScripts = asset.source.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gu, (_match, body: string) => {
            if (body.trim() !== '') scriptBody += `${body};\n`;
            return '';
          });
          if (scriptBody === '') throw new Error('expected vite-plugin-singlefile to inline the app script before rewriting');
          const cleanedStyles = withoutScripts.replace(/<style\b[^>]*>/gu, '<style>');
          const inlineScript = `<script id="e2e-app">window.e2eReportPayload=${PAYLOAD_PLACEHOLDER};\n${scriptBody}</script>`;
          const bootImg = `<img src="${PIXEL_GIF}" alt="" style="display:none" onload="${INNER_HTML_BOOT}" />`;
          asset.source = cleanedStyles.replace('</body>', () => `${inlineScript}\n    ${bootImg}\n  </body>`);
        }
      },
    },
  };
}

export default defineConfig({
  root: 'app',
  plugins: [react(), tailwindcss(), viteSingleFile(), classicSingleFile()],
  build: {
    outDir: '../dist/app',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        format: 'iife',
      },
    },
  },
});
