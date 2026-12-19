import * as THREE from 'three';
import './styles/hud.css';
import { WebXRManager } from './ar/WebXRManager';
import { CameraARManager } from './ar/CameraARManager';
import { loadCarVisualRig, loadVehicleRigById } from './car/CarLoader';
import { VEHICLE_CATALOG, getVehicleSpec, type VehicleId } from './car/VehicleCatalog';
import { VehiclePhysics } from './car/VehiclePhysics';
import { SkidMarks } from './car/SkidMarks';
import { EngineAudio } from './audio/EngineAudio';
import { HUDController } from './ui/HUDController';
import { MultiplayerManager, type DiscoveredWiFiHost } from './net/MultiplayerManager';
import type { ARBackendMode } from './types/ar';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

async function bootstrap() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service worker registration skipped:', err);
    });
  }

  const container = document.getElementById('ar-canvas-container') as HTMLElement;
  const videoEl = document.getElementById('camera-feed') as HTMLVideoElement;
  const hudRoot = document.getElementById('hud-overlay') as HTMLElement;
  const launchScreen = document.getElementById('launch-screen') as HTMLElement;
  const launchHomeCard = document.getElementById('launch-home-card') as HTMLElement;
  const launchMpCard = document.getElementById('launch-mp-card') as HTMLElement;
  const statusMsg = document.getElementById('ar-status-msg');
  const mpErrorMsg = document.getElementById('mp-error-msg');

  const btnStartAR = document.getElementById('btn-start-ar') as HTMLButtonElement;
  const btnOpenMP = document.getElementById('btn-open-mp') as HTMLButtonElement;
  const btnJoinMP = document.getElementById('btn-join-mp') as HTMLButtonElement;
  const btnBackMP = document.getElementById('btn-back-mp') as HTMLButtonElement;
  const btnScanWiFi = document.getElementById('btn-scan-wifi') as HTMLButtonElement;
  const btnInstallApp = document.getElementById('btn-install-app') as HTMLButtonElement;

  const mpNameInput = document.getElementById('mp-name-input') as HTMLInputElement;
  const mpRoomInput = document.getElementById('mp-room-input') as HTMLInputElement;
  const mpWiFiList = document.getElementById('mp-wifi-list') as HTMLElement;
  const mpVehiclePicker = document.getElementById('mp-vehicle-picker') as HTMLElement;

  let selectedWiFiWsUrl = localStorage.getItem('ar_apex_mp_ws') || '';
  let discoveredHosts: DiscoveredWiFiHost[] = [];
  let isScanningWiFi = false;

  const renderWiFiHosts = () => {
    mpWiFiList.innerHTML = '';
    if (discoveredHosts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mp-wifi-empty';
      empty.textContent = isScanningWiFi
        ? 'Scanning your Wi-Fi for available hosts...'
        : 'No Wi-Fi host found yet. Ensure multiplayer server is running on this Wi-Fi and tap Scan.';
      mpWiFiList.appendChild(empty);
      return;
    }

    for (const h of discoveredHosts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isSelected = h.wsUrl === selectedWiFiWsUrl;
      btn.className = `mp-wifi-item${isSelected ? ' selected' : ''}`;
      const totalPlayers = h.rooms.reduce((sum, r) => sum + r.count, 0);
      const roomSummary =
        h.rooms.length > 0
          ? `${h.rooms.map((r) => `${r.code} (${r.count})`).join(', ')}`
          : `${totalPlayers} online`;

      btn.innerHTML = `<span>${h.hostName}</span><span class="mp-wifi-meta">${roomSummary}</span>`;
      btn.addEventListener('click', () => {
        selectedWiFiWsUrl = h.wsUrl;
        localStorage.setItem('ar_apex_mp_ws', h.wsUrl);
        if (h.rooms.length > 0 && !mpRoomInput.value.trim()) {
          mpRoomInput.value = h.rooms[0].code;
        }
        renderWiFiHosts();
      });
      mpWiFiList.appendChild(btn);
    }
  };

  const scanWiFi = async () => {
    if (isScanningWiFi) return;
    isScanningWiFi = true;
    discoveredHosts = [];
    btnScanWiFi.disabled = true;
    btnScanWiFi.textContent = 'Scanning...';
    renderWiFiHosts();

    await MultiplayerManager.discoverWiFiHosts((host) => {
      discoveredHosts.push(host);
      if (!selectedWiFiWsUrl || !discoveredHosts.some((x) => x.wsUrl === selectedWiFiWsUrl)) {
        selectedWiFiWsUrl = host.wsUrl;
        localStorage.setItem('ar_apex_mp_ws', host.wsUrl);
      }
      renderWiFiHosts();
    });

    isScanningWiFi = false;
    btnScanWiFi.disabled = false;
    btnScanWiFi.textContent = 'Scan';
    renderWiFiHosts();
  };

  let selectedVehicleId: VehicleId =
    (localStorage.getItem('ar_apex_vehicle') as VehicleId) || 'mclaren-senna';
  if (!VEHICLE_CATALOG.some((v) => v.id === selectedVehicleId)) {
    selectedVehicleId = 'mclaren-senna';
  }

  const renderVehiclePicker = () => {
    mpVehiclePicker.innerHTML = '';
    for (const spec of VEHICLE_CATALOG) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mp-vehicle-btn${spec.id === selectedVehicleId ? ' selected' : ''}`;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(spec.id === selectedVehicleId));
      btn.innerHTML = `<span class="v-badge">${spec.badge}</span><span class="v-name">${spec.name}</span>`;
      btn.addEventListener('click', () => {
        selectedVehicleId = spec.id;
        localStorage.setItem('ar_apex_vehicle', selectedVehicleId);
        renderVehiclePicker();
      });
      mpVehiclePicker.appendChild(btn);
    }
  };
  renderVehiclePicker();

  // Restore saved multiplayer preferences
  mpNameInput.value =
    localStorage.getItem('ar_apex_name') || `Driver-${Math.floor(100 + Math.random() * 900)}`;
  mpRoomInput.value = localStorage.getItem('ar_apex_mp_room') || 'AR1';

  const lockHorizontalOrientation = async () => {
    const isTouchMobile =
      window.matchMedia('(pointer: coarse)').matches ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (!isTouchMobile) return;

    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => undefined);
      }
      const orient = screen.orientation as ScreenOrientation & {
        lock?: (o: 'landscape' | 'landscape-primary') => Promise<void>;
      };
      if (typeof orient?.lock === 'function') {
        await orient.lock('landscape').catch(() => undefined);
      }
    } catch {
      // Installed PWA / Android manifest enforces landscape
    }
  };

  window.addEventListener('orientationchange', () => {
    void lockHorizontalOrientation();
  });

  // PWA Install / Download prompt wiring
  let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (!isStandalone && isIOS) {
    btnInstallApp.classList.remove('hidden');
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    if (!isStandalone) btnInstallApp.classList.remove('hidden');
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    btnInstallApp.classList.add('hidden');
  });

  btnInstallApp.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === 'accepted') btnInstallApp.classList.add('hidden');
      deferredInstallPrompt = null;
    } else if (isIOS && statusMsg) {
      statusMsg.style.color = '#93c5fd';
      statusMsg.textContent = 'Tap Safari Share (↑) → "Add to Home Screen" to download the app.';
    }
  });

  // 1. Core Three.js Renderer, Scene & Lighting
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    68,
    window.innerWidth / window.innerHeight,
    0.02,
    120
  );
  camera.position.set(0, 0.72, 0);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  container.appendChild(renderer.domElement);

  const ambientLight = new THREE.HemisphereLight(0xeef6ff, 0x262c3a, 1.05);
  scene.add(ambientLight);

  const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
  dirLight.position.set(2.5, 4.5, 2.2);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(1024, 1024);
  dirLight.shadow.camera.near = 0.4;
  dirLight.shadow.camera.far = 16;
  dirLight.shadow.bias = -0.0004;
  const s = 0.85;
  dirLight.shadow.camera.left = -s;
  dirLight.shadow.camera.right = s;
  dirLight.shadow.camera.top = s;
  dirLight.shadow.camera.bottom = -s;
  scene.add(dirLight);
  scene.add(dirLight.target);

  const rimLight = new THREE.DirectionalLight(0xdbeafe, 0.55);
  rimLight.position.set(-2.5, 2.0, -2.5);
  scene.add(rimLight);

  // 2. Load User's McLaren Senna Model, Physics, SkidMarks & Audio
  btnStartAR.disabled = true;
  btnOpenMP.disabled = true;
  const origBtnLabel = btnStartAR.textContent;
  btnStartAR.textContent = 'LOADING CAR MODEL...';

  let rig = await loadCarVisualRig();
  let activeLocalVehicleId: VehicleId = 'mclaren-senna';
  rig.root.visible = false;
  scene.add(rig.root);

  const swapLocalVehicle = async (vehicleId: VehicleId) => {
    const newRig = await loadVehicleRigById(vehicleId);
    newRig.root.position.copy(rig.root.position);
    newRig.root.quaternion.copy(rig.root.quaternion);
    newRig.root.visible = rig.root.visible;
    scene.remove(rig.root);
    rig = newRig;
    activeLocalVehicleId = vehicleId;
    scene.add(rig.root);
  };

  btnStartAR.disabled = false;
  btnOpenMP.disabled = false;
  btnStartAR.textContent = origBtnLabel;

  const physics = new VehiclePhysics();
  const skidMarks = new SkidMarks(scene);
  const audio = new EngineAudio();

  let activeMode: ARBackendMode = 'camera-cv';
  let arStarted = false;

  // 3. Initialize HUD
  const hud = new HUDController({
    onBackHome: () => {
      arStarted = false;
      audio.setHornActive(false);
      audio.updateRemoteHorn(false, 2);
      hud.resetControls();
      hud.showScanHint(false);
      multiplayer.disconnect();
      if (activeMode === 'webxr') {
        webxr.endSession();
      } else {
        cameraAR.stopCameraAR();
      }
      skidMarks.clear();
      rig.root.visible = false;
      launchMpCard.classList.add('hidden');
      launchHomeCard.classList.remove('hidden');
      launchScreen.classList.remove('hidden');
      if (statusMsg) statusMsg.textContent = '';
    },
    onRescanOrPlace: () => {
      if (!arStarted) return;
      if (activeMode === 'webxr') {
        if (!webxr.isCarPlaced() && webxr.placeNowIfReady()) {
          hud.showScanHint(false);
        } else {
          webxr.requestRescan();
          skidMarks.clear();
          hud.showScanHint(true);
        }
      } else {
        cameraAR.recenterOnSurface(physics.position);
        skidMarks.clear();
      }
    },
    onToggleAudio: () => {
      audio.setMuted(!audio.isMuted());
      return audio.isMuted();
    },
    onFirstInteraction: () => {
      audio.init();
      void lockHorizontalOrientation();
    },
  });

  // 4. Initialize Multiplayer Manager (top-left join/leave toast ONLY)
  const multiplayer = new MultiplayerManager(scene, {
    onPlayerJoined: (name) => hud.showPlayerToast(name, 'joined'),
    onPlayerLeft: (name) => hud.showPlayerToast(name, 'left'),
    onDisconnected: (reason) => {
      hud.updateSurfaceStatus(reason.toUpperCase(), 0.4);
    },
  });

  // 5. Initialize WebXR & Universal Camera AR Managers
  const webxr = new WebXRManager(renderer, scene, ambientLight, dirLight, {
    onSessionEnd: () => {
      if (!arStarted) return; // User tapped Back to Home
      activeMode = 'camera-cv';
      rig.root.visible = true;
      hud.showScanHint(false);
      void cameraAR.startCameraAR();
    },
    onStatusChange: (label, conf) => hud.updateSurfaceStatus(label, conf),
    onCarAutoPlaced: (pos, quat) => {
      const euler = new THREE.Euler().setFromQuaternion(quat, 'YXZ');
      const clearSpawn = multiplayer.findClearSpawnPosition(pos, selectedVehicleId);
      physics.resetAt(clearSpawn, euler.y);
      skidMarks.clear();
      rig.root.visible = true;
      hud.showScanHint(false);
    },
  });

  const cameraAR = new CameraARManager(
    videoEl,
    camera,
    scene,
    ambientLight,
    dirLight,
    {
      onStatusChange: (label, conf) => hud.updateSurfaceStatus(label, conf),
    }
  );

  const webxrAvailable = await WebXRManager.isSupported();

  const startARSession = async (errorTarget: HTMLElement | null): Promise<boolean> => {
    audio.init();
    await lockHorizontalOrientation();
    if (errorTarget) errorTarget.textContent = '';

    if (webxrAvailable) {
      const startedXR = await webxr.start(hudRoot);
      if (startedXR) {
        activeMode = 'webxr';
        arStarted = true;
        launchScreen.classList.add('hidden');
        rig.root.visible = false;
        hud.showScanHint(true);
        return true;
      }
    }

    activeMode = 'camera-cv';
    const clearSpawn = multiplayer.findClearSpawnPosition(
      new THREE.Vector3(0, 0, -1.35),
      selectedVehicleId
    );
    physics.resetAt(clearSpawn, 0);
    const result = await cameraAR.startCameraAR();
    if (!result.ok) {
      if (errorTarget) {
        errorTarget.style.color = '#fca5a5';
        errorTarget.textContent = result.error ?? 'Camera permission is required to play in AR.';
      }
      return false;
    }

    arStarted = true;
    rig.root.visible = true;
    launchScreen.classList.add('hidden');
    return true;
  };

  btnStartAR.addEventListener('click', () => {
    void startARSession(statusMsg);
  });

  btnOpenMP.addEventListener('click', () => {
    launchHomeCard.classList.add('hidden');
    launchMpCard.classList.remove('hidden');
    if (mpErrorMsg) mpErrorMsg.textContent = '';
    void scanWiFi();
  });

  btnScanWiFi.addEventListener('click', () => {
    void scanWiFi();
  });

  btnBackMP.addEventListener('click', () => {
    launchMpCard.classList.add('hidden');
    launchHomeCard.classList.remove('hidden');
  });

  btnJoinMP.addEventListener('click', async () => {
    const name = mpNameInput.value.trim() || 'Driver';
    const room = mpRoomInput.value.trim() || 'AR1';
    const wsTarget = selectedWiFiWsUrl;

    if (!wsTarget) {
      if (mpErrorMsg) {
        mpErrorMsg.style.color = '#fca5a5';
        mpErrorMsg.textContent = 'Select a Wi-Fi host above (or tap Scan to find one).';
      }
      return;
    }

    localStorage.setItem('ar_apex_name', name);
    localStorage.setItem('ar_apex_mp_ws', wsTarget);
    localStorage.setItem('ar_apex_mp_room', room);

    if (mpErrorMsg) {
      mpErrorMsg.style.color = '#93c5fd';
      mpErrorMsg.textContent = 'Joining Wi-Fi room...';
    }
    btnJoinMP.disabled = true;

    try {
      await multiplayer.connect(wsTarget, name, room, selectedVehicleId);
      if (selectedVehicleId !== 'mclaren-senna') {
        if (mpErrorMsg) {
          mpErrorMsg.style.color = '#93c5fd';
          mpErrorMsg.textContent = 'Loading selected vehicle...';
        }
        try {
          await swapLocalVehicle(selectedVehicleId);
        } catch {
          multiplayer.setLocalVehicle('mclaren-senna');
        }
      }
      const ok = await startARSession(mpErrorMsg);
      if (!ok) {
        multiplayer.disconnect();
      }
    } catch (err) {
      if (mpErrorMsg) {
        mpErrorMsg.style.color = '#fca5a5';
        mpErrorMsg.textContent = err instanceof Error ? err.message : 'Unable to connect.';
      }
    } finally {
      btnJoinMP.disabled = false;
    }
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // 6. Main Real-Time Render, Physics, Audio & Multiplayer Loop
  let lastTime = performance.now();
  const forwardVec = new THREE.Vector3();

  renderer.setAnimationLoop((nowMs: number, frame?: XRFrame) => {
    const dt = Math.min((nowMs - lastTime) / 1000, 0.05) || 0.016;
    lastTime = nowMs;

    if (!arStarted) {
      renderer.render(scene, camera);
      return;
    }

    const input = hud.getInput();
    audio.setHornActive(input.hornActive);
    physics.getForwardVector(forwardVec);
    const localSpec = getVehicleSpec(activeLocalVehicleId);
    const localColliderSpec = {
      radius: localSpec.collisionRadiusM,
      halfOffset: localSpec.collisionHalfOffsetM,
    };
    const remoteColliders = multiplayer.getRemoteColliders();

    if (activeMode === 'webxr' && frame) {
      webxr.updateFrame(frame, camera, physics.position, physics.yaw);

      if (webxr.isCarPlaced()) {
        const surface = webxr.sampleSurfaceAt(physics.position, forwardVec);
        const telemetry = physics.update(
          dt,
          input,
          surface,
          rig,
          0.75,
          remoteColliders,
          localColliderSpec
        );
        skidMarks.update(
          physics.position,
          physics.yaw,
          telemetry.signedSpeedMs,
          telemetry.driftIntensity,
          telemetry.isBraking,
          nowMs
        );
        hud.updateTelemetry(telemetry);
        if (telemetry.justCrashed) {
          audio.playCrashThud(telemetry.crashIntensity);
          hud.notifyObstacleImpact();
        } else if (telemetry.stoppedAtEdge) {
          hud.notifyEdgeStop();
        }
        audio.update(
          telemetry.rpmNormalized,
          input.throttle,
          telemetry.isReversing,
          telemetry.driftIntensity,
          nowMs
        );

        multiplayer.sendLocalState(
          nowMs,
          physics.position,
          physics.yaw,
          telemetry.signedSpeedMs,
          telemetry.steerAngle,
          telemetry.isBraking,
          telemetry.isReversing,
          telemetry.headlightsOn,
          telemetry.hornActive
        );
      }
    } else {
      const surface = cameraAR.sampleSurfaceAt(physics.position, forwardVec);
      const telemetry = physics.update(
        dt,
        input,
        surface,
        rig,
        cameraAR.getAmbientBrightness(),
        remoteColliders,
        localColliderSpec
      );
      cameraAR.update(nowMs, dt, physics.position);
      skidMarks.update(
        physics.position,
        physics.yaw,
        telemetry.signedSpeedMs,
        telemetry.driftIntensity,
        telemetry.isBraking,
        nowMs
      );

      hud.updateTelemetry(telemetry);
      if (telemetry.justCrashed) {
        audio.playCrashThud(telemetry.crashIntensity);
        hud.notifyObstacleImpact();
      } else if (telemetry.stoppedAtEdge) {
        hud.notifyEdgeStop();
      }
      audio.update(
        telemetry.rpmNormalized,
        input.throttle,
        telemetry.isReversing,
        telemetry.driftIntensity,
        nowMs
      );

      multiplayer.sendLocalState(
        nowMs,
        physics.position,
        physics.yaw,
        telemetry.signedSpeedMs,
        telemetry.steerAngle,
        telemetry.isBraking,
        telemetry.isReversing,
        telemetry.headlightsOn,
        telemetry.hornActive
      );
    }

    // Update remote players & distance-attenuated horn audio
    const remoteHorn = multiplayer.update(dt, physics.position);
    audio.updateRemoteHorn(remoteHorn.anyHonking, remoteHorn.minHornDist);

    dirLight.position.set(
      physics.position.x + 2.2,
      physics.position.y + 4.2,
      physics.position.z + 2.0
    );
    dirLight.target.position.copy(physics.position);

    renderer.render(scene, camera);
  });
}

bootstrap().catch((err) => {
  console.error('AR Apex Drive failed to initialize:', err);
  const msg = document.getElementById('ar-status-msg');
  if (msg) {
    msg.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
});
