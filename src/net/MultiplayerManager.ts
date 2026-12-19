import * as THREE from 'three';
import { loadVehicleRigById } from '../car/CarLoader';
import type { CarVisualRig } from '../car/CarRigTypes';
import { getVehicleSpec } from '../car/VehicleCatalog';
import type { RemotePlayerState, VehicleCollider } from '../types/ar';

interface RemoteCarEntry {
  state: RemotePlayerState;
  vehicleId: string;
  targetPos: THREE.Vector3;
  targetYaw: number;
  currPos: THREE.Vector3;
  currYaw: number;
  wheelSpin: number;
  rig: CarVisualRig;
  labelSprite: THREE.Sprite;
}

export interface MultiplayerCallbacks {
  onPlayerJoined: (name: string) => void;
  onPlayerLeft: (name: string) => void;
  onDisconnected: (reason: string) => void;
}

export interface DiscoveredWiFiHost {
  wsUrl: string;
  hostName: string;
  ip: string;
  port: number;
  rooms: Array<{ code: string; count: number; players: string[] }>;
}

function createNameLabelSprite(name: string, colorHex: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 56;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = 'rgba(9, 13, 22, 0.78)';
    ctx.beginPath();
    const r = 18;
    const x = 16;
    const y = 8;
    const w = 224;
    const h = 40;
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = colorHex;
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 21px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 14), 128, 29);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(0.32, 0.07, 1);
  sprite.position.set(0, 0.23, 0);
  return sprite;
}

function lerpAngleShortest(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/**
 * Low-latency same-Wi-Fi WebSocket multiplayer manager.
 * Supports each player choosing their own car/bike from VEHICLE_CATALOG
 * with lazy GLB loading, caching, and safe async disconnect handling.
 */
export class MultiplayerManager {
  private scene: THREE.Scene;
  private callbacks: MultiplayerCallbacks;

  private ws: WebSocket | null = null;
  private connected = false;
  private remotes = new Map<string, RemoteCarEntry>();
  private pendingIds = new Set<string>();
  private latestPendingState = new Map<string, RemotePlayerState>();
  private localVehicleId = 'mclaren-senna';
  private lastSendMs = 0;
  private readonly sendIntervalMs = 40;

  private pingTimer: number | null = null;
  public rttMs = 0;
  private readonly upVec = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene, callbacks: MultiplayerCallbacks) {
    this.scene = scene;
    this.callbacks = callbacks;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getRemoteColliders(): VehicleCollider[] {
    const out: VehicleCollider[] = [];
    for (const entry of this.remotes.values()) {
      const spec = getVehicleSpec(entry.vehicleId);
      out.push({
        x: entry.currPos.x,
        z: entry.currPos.z,
        yaw: entry.currYaw,
        radius: spec.collisionRadiusM,
        halfOffset: spec.collisionHalfOffsetM,
      });
    }
    return out;
  }

  public findClearSpawnPosition(desired: THREE.Vector3, localVehicleId: string): THREE.Vector3 {
    const colliders = this.getRemoteColliders();
    if (colliders.length === 0) return desired.clone();

    const localSpec = getVehicleSpec(localVehicleId);
    const isClear = (cx: number, cz: number): boolean => {
      for (const other of colliders) {
        const minDist = localSpec.collisionRadiusM + localSpec.collisionHalfOffsetM + other.radius + other.halfOffset;
        const dx = cx - other.x;
        const dz = cz - other.z;
        if (dx * dx + dz * dz < minDist * minDist) return false;
      }
      return true;
    };

    if (isClear(desired.x, desired.z)) return desired.clone();

    // Try tidy side-by-side grid offsets around desired spawn point
    const offsets = [
      [0.42, 0],
      [-0.42, 0],
      [0.84, 0],
      [-0.84, 0],
      [0, 0.62],
      [0.42, 0.62],
      [-0.42, 0.62],
      [0, -0.62],
    ];
    for (const [ox, oz] of offsets) {
      if (isClear(desired.x + ox, desired.z + oz)) {
        return new THREE.Vector3(desired.x + ox, desired.y, desired.z + oz);
      }
    }
    return new THREE.Vector3(desired.x + 0.55 * (colliders.length % 2 === 0 ? 1 : -1), desired.y, desired.z);
  }

  public setLocalVehicle(vehicleId: string): void {
    this.localVehicleId = vehicleId;
  }

  public static buildDefaultServerAddress(): string {
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return `${host}`;
    }
    return '';
  }

  /**
   * Automatically discovers AR Apex Drive hosts & rooms on the phone's connected Wi-Fi.
   * Calls onHostFound immediately as each host responds so the UI populates instantly.
   */
  public static async discoverWiFiHosts(
    onHostFound: (host: DiscoveredWiFiHost) => void
  ): Promise<DiscoveredWiFiHost[]> {
    const found = new Map<string, DiscoveredWiFiHost>();

    const record = (host: DiscoveredWiFiHost) => {
      if (found.has(host.wsUrl)) return;
      found.set(host.wsUrl, host);
      onHostFound(host);
    };

    const probeUrl = async (apiUrl: string, wsUrl: string, timeoutMs = 600): Promise<boolean> => {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(apiUrl, { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) return false;
        const data = (await res.json()) as {
          ok?: boolean;
          service?: string;
          hostName?: string;
          ip?: string;
          port?: number;
          useSameOrigin?: boolean;
          rooms?: Array<{ code: string; count: number; players: string[] }>;
        };
        if (data?.service !== 'ar-apex-drive-multiplayer') return false;
        const resolvedWs = data.useSameOrigin
          ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/mp`
          : wsUrl;
        record({
          wsUrl: resolvedWs,
          hostName: data.hostName || 'Wi-Fi Host',
          ip: data.ip || window.location.hostname,
          port: data.port || 8765,
          rooms: Array.isArray(data.rooms) ? data.rooms : [],
        });
        return true;
      } catch {
        return false;
      } finally {
        window.clearTimeout(timer);
      }
    };

    // 0. Probe configured always-live cloud multiplayer server (if set via VITE_MP_SERVER_URL)
    const cloudUrl = (import.meta.env.VITE_MP_SERVER_URL as string | undefined)?.trim();
    if (cloudUrl) {
      const cleanHttp = cloudUrl.replace(/\/+$/, '').replace(/^ws(s?):\/\//i, 'http$1://');
      const cleanWs = cloudUrl.replace(/\/+$/, '').replace(/^http(s?):\/\//i, 'ws$1://');
      await probeUrl(`${cleanHttp}/api/rooms`, cleanWs, 6000);
    }

    // 1. Probe same origin (instant when loaded from Vite dev server on same Wi-Fi)
    const isLocalFileApp =
      window.location.hostname === 'localhost' && window.location.port === '';
    if (!isLocalFileApp) {
      await probeUrl(
        `${window.location.origin}/api/rooms`,
        `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/mp`,
        700
      );
    }

    // 2. Probe last successfully connected host
    const lastHost = localStorage.getItem('ar_apex_mp_host')?.trim();
    if (lastHost && !lastHost.includes('://')) {
      const hostOnly = lastHost.split(':')[0];
      const port = lastHost.includes(':') ? lastHost.split(':')[1] : '8765';
      await probeUrl(`http://${hostOnly}:${port}/api/rooms`, `ws://${hostOnly}:${port}`, 650);
    }

    // 3. Determine exact Wi-Fi /24 subnet prefix via Android bridge (APK) or fallback list
    const prefixes: string[] = [];
    const androidWifi = (
      window as unknown as {
        AndroidWiFi?: { getLocalSubnetInfo: () => string };
      }
    ).AndroidWiFi;

    if (androidWifi && typeof androidWifi.getLocalSubnetInfo === 'function') {
      try {
        const info = JSON.parse(androidWifi.getLocalSubnetInfo()) as { prefix?: string };
        if (info?.prefix) prefixes.push(info.prefix);
      } catch {
        // ignore
      }
    }

    // If same-origin already answered and no APK subnet needed, finish immediately
    if (found.size > 0 && prefixes.length === 0) {
      return Array.from(found.values());
    }

    if (prefixes.length === 0) {
      const currentHost = window.location.hostname;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(currentHost)) {
        const p = currentHost.slice(0, currentHost.lastIndexOf('.') + 1);
        prefixes.push(p);
      } else {
        prefixes.push('192.168.1.', '192.168.0.', '192.168.29.', '192.168.43.', '10.0.0.');
      }
    }

    // Fast batched scan of port 8765 across Wi-Fi /24 subnet(s)
    for (const prefix of prefixes) {
      const targets: number[] = [];
      for (let i = 1; i <= 254; i++) targets.push(i);
      const batchSize = 32;
      for (let b = 0; b < targets.length; b += batchSize) {
        const slice = targets.slice(b, b + batchSize);
        await Promise.all(
          slice.map((n) =>
            probeUrl(`http://${prefix}${n}:8765/api/rooms`, `ws://${prefix}${n}:8765`, 420)
          )
        );
        if (found.size > 0 && prefixes.length > 1) break;
      }
    }

    return Array.from(found.values());
  }

  private resolveWebSocketUrl(hostInput: string): string {
    const trimmed = hostInput.trim();
    if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
      return trimmed;
    }

    if (!trimmed) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/mp`;
    }

    const currentHost = window.location.hostname;
    if (
      trimmed === currentHost &&
      window.location.port &&
      window.location.port !== '80' &&
      window.location.port !== '443'
    ) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/mp`;
    }

    if (trimmed.includes(':')) {
      return `ws://${trimmed}`;
    }
    return `ws://${trimmed}:8765`;
  }

  public connect(
    serverInput: string,
    playerName: string,
    roomCode: string,
    vehicleId: string
  ): Promise<void> {
    this.disconnect();
    this.localVehicleId = vehicleId || 'mclaren-senna';
    const url = this.resolveWebSocketUrl(serverInput);

    return new Promise((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        reject(new Error(`Invalid server address: ${url}`));
        return;
      }

      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(
            new Error(
              `Could not connect to ${url}. Make sure both phones are on the same Wi-Fi and server is running.`
            )
          );
        }
      }, 6000);

      ws.addEventListener('open', () => {
        this.ws = ws;
        ws.send(
          JSON.stringify({
            type: 'join',
            name: playerName.trim() || 'Driver',
            room: roomCode.trim() || 'AR1',
            vehicle: this.localVehicleId,
          })
        );
      });

      ws.addEventListener('message', (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }

        if (msg.type === 'welcome') {
          this.connected = true;
          const players = Array.isArray(msg.players) ? (msg.players as RemotePlayerState[]) : [];
          for (const p of players) {
            void this.upsertRemote(p, false);
          }

          this.pingTimer = window.setInterval(() => {
            if (this.ws?.readyState === WebSocket.OPEN) {
              this.ws.send(JSON.stringify({ type: 'ping', t: performance.now() }));
            }
          }, 3000);

          if (!settled) {
            settled = true;
            window.clearTimeout(timeout);
            resolve();
          }
        } else if (msg.type === 'player_joined' && msg.player) {
          void this.upsertRemote(msg.player as RemotePlayerState, true);
        } else if (msg.type === 'player_left') {
          this.removeRemote(String(msg.id || ''), String(msg.name || 'Player'));
        } else if (msg.type === 'state') {
          this.applyRemoteState(msg as unknown as RemotePlayerState & { v?: string });
        } else if (msg.type === 'pong' && typeof msg.t === 'number') {
          this.rttMs = Math.round(performance.now() - msg.t);
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error(`Connection failed (${url}). Check Wi-Fi IP and server status.`));
        }
      });

      ws.addEventListener('close', () => {
        const wasConnected = this.connected;
        this.cleanupSocketState();
        if (wasConnected) {
          this.callbacks.onDisconnected('Disconnected from multiplayer host');
        } else if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error(`Connection closed by server (${url}).`));
        }
      });
    });
  }

  public sendLocalState(
    nowMs: number,
    pos: THREE.Vector3,
    yaw: number,
    speed: number,
    steer: number,
    brake: boolean,
    rev: boolean,
    hl: boolean,
    horn: boolean
  ): void {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (nowMs - this.lastSendMs < this.sendIntervalMs) return;
    this.lastSendMs = nowMs;

    this.ws.send(
      JSON.stringify({
        type: 'state',
        v: this.localVehicleId,
        x: Math.round(pos.x * 1000) / 1000,
        y: Math.round(pos.y * 1000) / 1000,
        z: Math.round(pos.z * 1000) / 1000,
        yaw: Math.round(yaw * 1000) / 1000,
        speed: Math.round(speed * 100) / 100,
        steer: Math.round(steer * 100) / 100,
        brake,
        rev,
        hl,
        horn,
      })
    );
  }

  public update(dt: number, localPos: THREE.Vector3): { anyHonking: boolean; minHornDist: number } {
    const clampedDt = Math.min(dt, 0.05);
    const interp = 1 - Math.exp(-clampedDt * 14);
    let anyHonking = false;
    let minHornDist = Infinity;

    for (const entry of this.remotes.values()) {
      const fwdX = -Math.sin(entry.targetYaw);
      const fwdZ = -Math.cos(entry.targetYaw);
      entry.targetPos.x += fwdX * entry.state.speed * clampedDt * 0.35;
      entry.targetPos.z += fwdZ * entry.state.speed * clampedDt * 0.35;

      entry.currPos.lerp(entry.targetPos, interp);
      entry.currYaw = lerpAngleShortest(entry.currYaw, entry.targetYaw, interp);

      entry.rig.root.position.copy(entry.currPos);
      entry.rig.root.quaternion.setFromAxisAngle(this.upVec, entry.currYaw);

      if (entry.rig.frontLeftPivot) entry.rig.frontLeftPivot.rotation.y = entry.state.steer;
      if (entry.rig.frontRightPivot) entry.rig.frontRightPivot.rotation.y = entry.state.steer;

      entry.wheelSpin -= (entry.state.speed * clampedDt) / entry.rig.wheelRadius;
      for (const w of entry.rig.wheels) {
        if (w) w.rotation.x = entry.wheelSpin;
      }

      for (const m of entry.rig.brakeLightsMats) {
        m.emissiveIntensity = entry.state.brake ? 3.2 : 0.45;
      }
      for (const m of entry.rig.headlightsMats) {
        m.emissiveIntensity = entry.state.hl ? 3.8 : 0.2;
      }
      entry.rig.headlightGroup.visible = entry.state.hl;

      if (entry.state.horn) {
        anyHonking = true;
        const d = entry.currPos.distanceTo(localPos);
        if (d < minHornDist) minHornDist = d;
      }
    }

    return { anyHonking, minHornDist: Number.isFinite(minHornDist) ? minHornDist : 2.0 };
  }

  public disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
    this.cleanupSocketState();
  }

  private async upsertRemote(player: RemotePlayerState, notify: boolean): Promise<void> {
    if (this.remotes.has(player.id) || this.pendingIds.has(player.id)) return;

    if (notify) {
      this.callbacks.onPlayerJoined(player.name);
    }

    const vehicleId = player.vehicle || 'mclaren-senna';
    this.pendingIds.add(player.id);
    this.latestPendingState.set(player.id, { ...player });

    let rig: CarVisualRig;
    try {
      rig = await loadVehicleRigById(vehicleId, player.color || '#38bdf8');
    } catch {
      // Fallback to default McLaren Senna if a custom vehicle GLB isn't available yet
      rig = await loadVehicleRigById('mclaren-senna', player.color || '#38bdf8');
    }

    // Abort if player disconnected or we disconnected while GLB was loading
    if (!this.connected || !this.pendingIds.has(player.id)) {
      this.pendingIds.delete(player.id);
      this.latestPendingState.delete(player.id);
      return;
    }

    const latest = this.latestPendingState.get(player.id) ?? player;
    this.pendingIds.delete(player.id);
    this.latestPendingState.delete(player.id);

    const labelSprite = createNameLabelSprite(latest.name, latest.color || '#38bdf8');
    rig.root.add(labelSprite);
    rig.root.position.set(latest.x || 0, latest.y || 0, latest.z ?? -1.35);
    rig.root.visible = true;
    this.scene.add(rig.root);

    this.remotes.set(latest.id, {
      state: { ...latest },
      vehicleId,
      targetPos: new THREE.Vector3(latest.x || 0, latest.y || 0, latest.z ?? -1.35),
      targetYaw: latest.yaw || 0,
      currPos: new THREE.Vector3(latest.x || 0, latest.y || 0, latest.z ?? -1.35),
      currYaw: latest.yaw || 0,
      wheelSpin: 0,
      rig,
      labelSprite,
    });
  }

  private applyRemoteState(s: RemotePlayerState & { v?: string }): void {
    const incomingVehicle = s.v || s.vehicle;
    const entry = this.remotes.get(s.id);
    if (!entry) {
      const pending = this.latestPendingState.get(s.id);
      if (pending) {
        pending.x = s.x;
        pending.y = s.y;
        pending.z = s.z;
        pending.yaw = s.yaw;
        pending.speed = s.speed;
        pending.steer = s.steer;
        pending.brake = s.brake;
        pending.rev = s.rev;
        pending.hl = s.hl;
        pending.horn = s.horn;
        if (incomingVehicle) pending.vehicle = incomingVehicle;
      }
      return;
    }

    entry.state.x = s.x;
    entry.state.y = s.y;
    entry.state.z = s.z;
    entry.state.yaw = s.yaw;
    entry.state.speed = s.speed;
    entry.state.steer = s.steer;
    entry.state.brake = s.brake;
    entry.state.rev = s.rev;
    entry.state.hl = s.hl;
    entry.state.horn = s.horn;
    entry.targetPos.set(s.x, s.y, s.z);
    entry.targetYaw = s.yaw;

    // Hot-swap vehicle rig if remote player changed car
    if (incomingVehicle && incomingVehicle !== entry.vehicleId) {
      entry.vehicleId = incomingVehicle;
      const snapshot = { ...entry.state, vehicle: incomingVehicle };
      this.scene.remove(entry.rig.root);
      (entry.labelSprite.material as THREE.SpriteMaterial).map?.dispose();
      entry.labelSprite.material.dispose();
      this.remotes.delete(s.id);
      void this.upsertRemote(snapshot, false);
    }
  }

  private removeRemote(id: string, fallbackName: string): void {
    if (this.pendingIds.has(id)) {
      const pending = this.latestPendingState.get(id);
      this.pendingIds.delete(id);
      this.latestPendingState.delete(id);
      this.callbacks.onPlayerLeft(pending?.name || fallbackName);
      return;
    }
    const entry = this.remotes.get(id);
    if (!entry) return;
    const name = entry.state.name || fallbackName;
    this.scene.remove(entry.rig.root);
    (entry.labelSprite.material as THREE.SpriteMaterial).map?.dispose();
    entry.labelSprite.material.dispose();
    this.remotes.delete(id);
    this.callbacks.onPlayerLeft(name);
  }

  private cleanupSocketState(): void {
    this.connected = false;
    this.ws = null;
    this.pendingIds.clear();
    this.latestPendingState.clear();
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const entry of this.remotes.values()) {
      this.scene.remove(entry.rig.root);
      (entry.labelSprite.material as THREE.SpriteMaterial).map?.dispose();
      entry.labelSprite.material.dispose();
    }
    this.remotes.clear();
  }
}
