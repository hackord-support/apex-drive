import http from 'node:http';
import os from 'node:os';
import { attachMultiplayerRelay } from './ws-relay.mjs';

const PORT = Number(process.env.PORT || process.env.MP_PORT || 8765);

let relay = null;

const getLocalIPs = () => {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
};

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqPath = (req.url || '/').split('?')[0];
  if (reqPath === '/api/rooms' || reqPath === '/') {
    const ips = getLocalIPs();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'ar-apex-drive-multiplayer',
        hostName: os.hostname(),
        port: PORT,
        ip: ips[0] || 'localhost',
        rooms: relay ? relay.getRoomsSummary() : [],
      })
    );
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
});

relay = attachMultiplayerRelay(server);

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalIPs();
  console.log(`\nAR Apex Drive — Multiplayer Relay Server running on port ${PORT}`);
  if (ips.length > 0) {
    console.log('Phones on the same Wi-Fi will auto-discover this host:');
    for (const ip of ips) {
      console.log(`  -> ${ip}   (ws://${ip}:${PORT})`);
    }
  } else {
    console.log(`  -> ws://localhost:${PORT}`);
  }
  console.log('');
});
