import { defineConfig, type Plugin } from 'vite';
import os from 'node:os';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { attachMultiplayerRelay } from './server/ws-relay.mjs';

function multiplayerDevPlugin(): Plugin {
  const register = (server: { httpServer: import('node:http').Server | null; middlewares: { use: (fn: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => void) => void } }) => {
    const relay = server.httpServer ? attachMultiplayerRelay(server.httpServer, '/mp') : null;
    server.middlewares.use((req, res, next) => {
      const reqPath = (req.url || '').split('?')[0];
      if (reqPath !== '/api/rooms') {
        next();
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: true,
          service: 'ar-apex-drive-multiplayer',
          hostName: os.hostname(),
          port: Number(process.env.PORT || 5173),
          useSameOrigin: true,
          rooms: relay ? relay.getRoomsSummary() : [],
        })
      );
    });
  };

  return {
    name: 'ar-apex-multiplayer-ws',
    configureServer(server) {
      register(server);
    },
    configurePreviewServer(server) {
      register(server as never);
    },
  };
}

export default defineConfig({
  plugins: [basicSsl(), multiplayerDevPlugin()],
  server: {
    host: true,
    port: 5173,
    https: true,
  },
  preview: {
    host: true,
    port: 4173,
    https: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
