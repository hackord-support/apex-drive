import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PLAYER_COLORS = ['#38bdf8', '#22c55e', '#f43f5e', '#a855f7', '#fb923c', '#eab308'];

function encodeTextFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeControlFrame(opcode, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(2);
  header[0] = 0x80 | opcode;
  header[1] = Math.min(payload.length, 125);
  return Buffer.concat([header, payload.subarray(0, 125)]);
}

/**
 * Attaches a zero-dependency RFC 6455 WebSocket room relay to an HTTP/HTTPS server.
 * Supports room-scoped low-latency (~2-5ms LAN) car state sync with TCP_NODELAY.
 */
export function attachMultiplayerRelay(server, pathFilter = null) {
  /** @type {Map<string, Map<string, any>>} */
  const rooms = new Map();
  let nextId = 1;
  let colorCursor = 0;

  const getRoom = (roomCode) => {
    const key = String(roomCode || 'AR1').trim().toUpperCase().slice(0, 12) || 'AR1';
    let r = rooms.get(key);
    if (!r) {
      r = new Map();
      rooms.set(key, r);
    }
    return { key, map: r };
  };

  const broadcastRoom = (roomKey, obj, excludeId = null) => {
    const map = rooms.get(roomKey);
    if (!map) return;
    const frame = encodeTextFrame(JSON.stringify(obj));
    for (const [id, client] of map.entries()) {
      if (id === excludeId || client.closed) continue;
      try {
        client.socket.write(frame);
      } catch {
        // cleanup handled by close/error listeners
      }
    }
  };

  const removeClient = (client) => {
    if (client.closed) return;
    client.closed = true;
    try {
      client.socket.destroy();
    } catch {
      // ignore
    }
    if (!client.roomKey) return;
    const map = rooms.get(client.roomKey);
    if (!map) return;
    map.delete(client.id);
    broadcastRoom(client.roomKey, {
      type: 'player_left',
      id: client.id,
      name: client.name,
    });
    if (map.size === 0) {
      rooms.delete(client.roomKey);
    }
  };

  // Sweep stale/dead connections every 5s
  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const map of rooms.values()) {
      for (const client of Array.from(map.values())) {
        if (now - client.lastSeen > 15000) {
          removeClient(client);
        }
      }
    }
  }, 5000);
  heartbeat.unref?.();

  server.on('upgrade', (req, socket) => {
    if (pathFilter) {
      const reqUrl = (req.url || '').split('?')[0];
      if (reqUrl !== pathFilter) return;
    }

    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.setNoDelay(true);

    const client = {
      id: `p${nextId++}`,
      name: 'Driver',
      color: PLAYER_COLORS[colorCursor++ % PLAYER_COLORS.length],
      roomKey: null,
      socket,
      closed: false,
      lastSeen: Date.now(),
      state: {
        vehicle: 'mclaren-senna',
        x: 0,
        y: 0,
        z: -1.35,
        yaw: 0,
        speed: 0,
        steer: 0,
        brake: false,
        rev: false,
        hl: false,
        horn: false,
      },
    };

    const sendJson = (obj) => {
      if (client.closed) return;
      try {
        socket.write(encodeTextFrame(JSON.stringify(obj)));
      } catch {
        removeClient(client);
      }
    };

    const handleMessage = (rawText) => {
      client.lastSeen = Date.now();
      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch {
        return;
      }

      if (msg.type === 'join') {
        if (client.roomKey) {
          removeClient(client);
          return;
        }
        client.name = String(msg.name || 'Driver').trim().slice(0, 18) || 'Driver';
        client.state.vehicle = String(msg.vehicle || 'mclaren-senna').trim().slice(0, 32) || 'mclaren-senna';
        const { key: roomKey, map } = getRoom(msg.room);
        client.roomKey = roomKey;

        const existingPlayers = [];
        for (const other of map.values()) {
          existingPlayers.push({
            id: other.id,
            name: other.name,
            color: other.color,
            ...other.state,
          });
        }

        map.set(client.id, client);

        sendJson({
          type: 'welcome',
          id: client.id,
          color: client.color,
          room: roomKey,
          players: existingPlayers,
        });

        broadcastRoom(
          roomKey,
          {
            type: 'player_joined',
            player: {
              id: client.id,
              name: client.name,
              color: client.color,
              ...client.state,
            },
          },
          client.id
        );
      } else if (msg.type === 'state' && client.roomKey) {
        const s = client.state;
        if (typeof msg.v === 'string' && msg.v.length > 0) {
          s.vehicle = msg.v.slice(0, 32);
        }
        if (Number.isFinite(msg.x)) s.x = msg.x;
        if (Number.isFinite(msg.y)) s.y = msg.y;
        if (Number.isFinite(msg.z)) s.z = msg.z;
        if (Number.isFinite(msg.yaw)) s.yaw = msg.yaw;
        if (Number.isFinite(msg.speed)) s.speed = msg.speed;
        if (Number.isFinite(msg.steer)) s.steer = msg.steer;
        s.brake = Boolean(msg.brake);
        s.rev = Boolean(msg.rev);
        s.hl = Boolean(msg.hl);
        s.horn = Boolean(msg.horn);

        broadcastRoom(
          client.roomKey,
          {
            type: 'state',
            id: client.id,
            v: s.vehicle,
            x: s.x,
            y: s.y,
            z: s.z,
            yaw: s.yaw,
            speed: s.speed,
            steer: s.steer,
            brake: s.brake,
            rev: s.rev,
            hl: s.hl,
            horn: s.horn,
          },
          client.id
        );
      } else if (msg.type === 'ping') {
        sendJson({ type: 'pong', t: msg.t });
      }
    };

    let buffer = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 2) {
        const byte0 = buffer[0];
        const byte1 = buffer[1];
        const opcode = byte0 & 0x0f;
        const masked = (byte1 & 0x80) !== 0;
        let payloadLen = byte1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) break;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) break;
          const bigLen = buffer.readBigUInt64BE(2);
          if (bigLen > 65536n) {
            removeClient(client);
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) break;

        let mask = null;
        if (masked) {
          mask = buffer.subarray(offset, offset + 4);
          offset += 4;
        }

        const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
        buffer = buffer.subarray(offset + payloadLen);

        if (mask) {
          for (let i = 0; i < payload.length; i++) {
            payload[i] ^= mask[i & 3];
          }
        }

        if (opcode === 0x08) {
          removeClient(client);
          return;
        } else if (opcode === 0x09) {
          client.lastSeen = Date.now();
          try {
            socket.write(encodeControlFrame(0x0a, payload));
          } catch {
            removeClient(client);
          }
        } else if (opcode === 0x0a) {
          client.lastSeen = Date.now();
        } else if (opcode === 0x01) {
          handleMessage(payload.toString('utf8'));
        }
      }
    });

    socket.on('close', () => removeClient(client));
    socket.on('end', () => removeClient(client));
    socket.on('error', () => removeClient(client));
  });

  server.on('close', () => clearInterval(heartbeat));

  return {
    getRoomsSummary: () => {
      const list = [];
      for (const [code, map] of rooms.entries()) {
        list.push({
          code,
          count: map.size,
          players: Array.from(map.values()).map((c) => c.name),
        });
      }
      return list;
    },
  };
}
