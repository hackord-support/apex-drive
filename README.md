# AR Apex Drive — Installable Mobile AR Car Simulator (PWA)

A real-time mobile Augmented Reality (AR) car driving simulator featuring the **McLaren Senna** 3D model converted directly from `uploads_files_2815692_Mclaren+Senna.blend` (`public/models/mclaren_senna.glb`), built with **Three.js**, **TypeScript**, **WebXR**, **Computer Vision Surface Analysis**, and **PWA** installability.

## Key Features

- **Installable Horizontal PWA:**
  - Configured with `public/manifest.webmanifest` (`display: "fullscreen"`, `orientation: "landscape"`), `public/sw.js` offline service worker caching (`mclaren_senna.glb`, Draco decoders, and app shell), PNG app icons, and an in-app **DOWNLOAD / INSTALL APP** button.
  - Opens directly and locks automatically to horizontal landscape orientation on mobile without manual rotate prompts.
- **Pure Real-World AR Driving (No POV Toggle Clutter, No Desktop Simulation Mode):**
  - **Native WebXR (`immersive-ar`)** (`src/ar/WebXRManager.ts`): Continuous `hit-test`, invisible `plane-detection` colliders, 4-wheel multi-point downward raycast slope alignment, `depth-sensing` obstacle probing, and `light-estimation`.
  - **Universal Live Camera CV + Sensor Fusion** (`src/ar/CameraARManager.ts`, `src/ar/SurfaceAnalyzer.ts`, `src/ar/SensorFusion.ts`): 30 Hz aspect-adaptive `24×18` Sobel + floor-color segmentation, 12-patch 2-stage sub-pixel optical flow with MAD outlier rejection, IMU orientation + linear acceleration fusion, and live camera environment reflections (`scene.environment`).
- **Focused Driving Controls:**
  - Multi-touch **Steering Wheel**, **Accelerator (`GAS`)**, **Brake (`BRAKE`)**, **Reverse (`REV`)**, **Surface Re-Anchor**, and **Audio** mute toggle.

## Running on Mobile Devices (HTTPS Required)

```bash
npm install
npm run dev
```

Open the printed `https://<your-local-ip>:5173` URL on your smartphone over the same Wi-Fi network, accept the local self-signed certificate prompt, and tap **START AR CAMERA** (or **DOWNLOAD / INSTALL APP** to install as a fullscreen landscape PWA).
