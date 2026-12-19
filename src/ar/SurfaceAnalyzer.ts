import * as THREE from 'three';
import type { EnvironmentAnalysis } from '../types/ar';

/**
 * High-precision Real-Time Computer Vision analyzer for smartphone camera feeds.
 * - Aspect-adaptive frame buffer (e.g. 160x90 in landscape)
 * - 24x18 grid combining Sobel edge density + adaptive floor-color segmentation
 * - 2-stage coarse-to-fine sub-pixel optical flow with MAD outlier rejection
 * - Live 64x32 environment reflection canvas for realistic metallic/glass AR reflections
 */
export class SurfaceAnalyzer {
  private width = 160;
  private height = 90;
  private readonly cols = 24;
  private readonly rows = 18;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  public readonly envCanvas: HTMLCanvasElement;
  private readonly envCtx: CanvasRenderingContext2D;
  private lastEnvUpdate = 0;

  private luma: Float32Array;
  private prevLuma: Float32Array | null = null;
  private rBuf: Uint8Array;
  private gBuf: Uint8Array;
  private bBuf: Uint8Array;
  private flatGrid: Float32Array;
  private groundTint = new THREE.Color(0x555b66);

  private floorMeanR = 110;
  private floorMeanG = 110;
  private floorMeanB = 110;
  private floorCalibrationFrames = 0;

  private lastAnalysisTime = 0;
  private readonly minIntervalMs = 33; // ~30 Hz real-time analysis

  private latestAnalysis: EnvironmentAnalysis;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    const context = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('Could not initialize 2D context for SurfaceAnalyzer');
    }
    this.ctx = context;

    this.envCanvas = document.createElement('canvas');
    this.envCanvas.width = 64;
    this.envCanvas.height = 32;
    const eCtx = this.envCanvas.getContext('2d');
    if (!eCtx) {
      throw new Error('Could not initialize env reflection context');
    }
    this.envCtx = eCtx;
    this.envCtx.fillStyle = '#334155';
    this.envCtx.fillRect(0, 0, 64, 32);

    const len = this.width * this.height;
    this.luma = new Float32Array(len);
    this.rBuf = new Uint8Array(len);
    this.gBuf = new Uint8Array(len);
    this.bBuf = new Uint8Array(len);
    this.flatGrid = new Float32Array(this.cols * this.rows);
    this.flatGrid.fill(0.84);

    this.latestAnalysis = {
      ambientBrightness: 0.65,
      groundTint: this.groundTint,
      flatnessScore: 0.84,
      opticalFlowX: 0,
      opticalFlowY: 0,
      opticalScaleDelta: 0,
      flatGrid: this.flatGrid,
      gridCols: this.cols,
      gridRows: this.rows,
    };
  }

  public updateEnvReflection(video: HTMLVideoElement, nowMs: number): boolean {
    if (video.readyState < 2 || video.videoWidth === 0 || nowMs - this.lastEnvUpdate < 180) {
      return false;
    }
    this.lastEnvUpdate = nowMs;
    this.envCtx.filter = 'blur(2px)';
    this.envCtx.drawImage(video, 0, 0, 64, 32);
    this.envCtx.filter = 'none';
    return true;
  }

  private ensureAspectBuffer(video: HTMLVideoElement): void {
    const targetH = THREE.MathUtils.clamp(
      Math.round((160 * video.videoHeight) / Math.max(video.videoWidth, 1)),
      80,
      200
    );
    if (targetH !== this.height) {
      this.height = targetH;
      this.canvas.width = this.width;
      this.canvas.height = this.height;
      const len = this.width * this.height;
      this.luma = new Float32Array(len);
      this.rBuf = new Uint8Array(len);
      this.gBuf = new Uint8Array(len);
      this.bBuf = new Uint8Array(len);
      this.prevLuma = null;
    }
  }

  public resetFloorBaseline(): void {
    this.floorCalibrationFrames = 0;
    this.prevLuma = null;
  }

  public analyze(video: HTMLVideoElement, nowMs: number): EnvironmentAnalysis {
    if (
      video.readyState < 2 ||
      video.videoWidth === 0 ||
      nowMs - this.lastAnalysisTime < this.minIntervalMs
    ) {
      return this.latestAnalysis;
    }
    this.lastAnalysisTime = nowMs;
    this.ensureAspectBuffer(video);

    this.ctx.drawImage(video, 0, 0, this.width, this.height);
    const { data } = this.ctx.getImageData(0, 0, this.width, this.height);

    let totalLuma = 0;
    let groundR = 0;
    let groundG = 0;
    let groundB = 0;
    let groundSamples = 0;

    const refY0 = Math.floor(this.height * 0.62);
    const refY1 = Math.floor(this.height * 0.9);
    const refX0 = Math.floor(this.width * 0.28);
    const refX1 = Math.floor(this.width * 0.72);

    for (let y = 0; y < this.height; y++) {
      const rowOffset = y * this.width;
      for (let x = 0; x < this.width; x++) {
        const idx = rowOffset + x;
        const p = idx * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        this.rBuf[idx] = r;
        this.gBuf[idx] = g;
        this.bBuf[idx] = b;

        const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
        this.luma[idx] = yVal;
        totalLuma += yVal;

        if (y >= refY0 && y <= refY1 && x >= refX0 && x <= refX1 && (x & 1) === 0) {
          groundR += r;
          groundG += g;
          groundB += b;
          groundSamples++;
        }
      }
    }

    const ambientBrightness = THREE.MathUtils.clamp(
      totalLuma / (this.width * this.height * 255),
      0.08,
      1.0
    );

    if (groundSamples > 0) {
      const mr = groundR / groundSamples;
      const mg = groundG / groundSamples;
      const mb = groundB / groundSamples;
      const blend = this.floorCalibrationFrames === 0 ? 1.0 : 0.08;
      this.floorMeanR = THREE.MathUtils.lerp(this.floorMeanR, mr, blend);
      this.floorMeanG = THREE.MathUtils.lerp(this.floorMeanG, mg, blend);
      this.floorMeanB = THREE.MathUtils.lerp(this.floorMeanB, mb, blend);
      this.floorCalibrationFrames = 1;
      this.groundTint.setRGB(this.floorMeanR / 255, this.floorMeanG / 255, this.floorMeanB / 255);
    }

    const cellW = this.width / this.cols;
    const cellH = this.height / this.rows;
    let lowerFlatSum = 0;
    let lowerCount = 0;

    for (let cy = 0; cy < this.rows; cy++) {
      const y0 = Math.max(1, Math.floor(cy * cellH));
      const y1 = Math.min(this.height - 2, Math.floor((cy + 1) * cellH));

      for (let cx = 0; cx < this.cols; cx++) {
        const x0 = Math.max(1, Math.floor(cx * cellW));
        const x1 = Math.min(this.width - 2, Math.floor((cx + 1) * cellW));

        let edgeAccum = 0;
        let colorDistAccum = 0;
        let sampleCount = 0;

        for (let y = y0; y <= y1; y++) {
          const row = y * this.width;
          for (let x = x0; x <= x1; x++) {
            const i = row + x;
            const gx =
              -this.luma[i - this.width - 1] +
              this.luma[i - this.width + 1] -
              2 * this.luma[i - 1] +
              2 * this.luma[i + 1] -
              this.luma[i + this.width - 1] +
              this.luma[i + this.width + 1];

            const gy =
              -this.luma[i - this.width - 1] -
              2 * this.luma[i - this.width] -
              this.luma[i - this.width + 1] +
              this.luma[i + this.width - 1] +
              2 * this.luma[i + this.width] +
              this.luma[i + this.width + 1];

            edgeAccum += Math.abs(gx) + Math.abs(gy);

            const dr = this.rBuf[i] - this.floorMeanR;
            const dg = this.gBuf[i] - this.floorMeanG;
            const db = this.bBuf[i] - this.floorMeanB;
            colorDistAccum += Math.sqrt(dr * dr + dg * dg + db * db) / 441.67;
            sampleCount++;
          }
        }

        const avgEdge = sampleCount > 0 ? edgeAccum / (sampleCount * 255) : 0;
        const avgColorDist = sampleCount > 0 ? colorDistAccum / sampleCount : 0;

        const edgeFlat = THREE.MathUtils.clamp(1.16 - avgEdge * 1.08, 0, 1);
        const colorFlat = THREE.MathUtils.clamp(1.14 - avgColorDist * 1.38, 0, 1);
        const rawFlat = edgeFlat * 0.62 + colorFlat * 0.38;

        const cellIdx = cy * this.cols + cx;
        this.flatGrid[cellIdx] = THREE.MathUtils.lerp(this.flatGrid[cellIdx], rawFlat, 0.35);

        if (cy >= Math.floor(this.rows * 0.5) && cx >= 4 && cx <= this.cols - 5) {
          lowerFlatSum += this.flatGrid[cellIdx];
          lowerCount++;
        }
      }
    }

    const flatnessScore = lowerCount > 0 ? lowerFlatSum / lowerCount : 0.8;

    let flowX = 0;
    let flowY = 0;
    let scaleDelta = 0;
    if (this.prevLuma) {
      const flow = this.estimateCoarseToFineFlow(this.prevLuma, this.luma);
      flowX = flow.dx;
      flowY = flow.dy;
      scaleDelta = flow.scaleDelta;
    } else {
      this.prevLuma = new Float32Array(this.luma.length);
    }
    this.prevLuma.set(this.luma);

    this.latestAnalysis = {
      ambientBrightness,
      groundTint: this.groundTint,
      flatnessScore,
      opticalFlowX: flowX,
      opticalFlowY: flowY,
      opticalScaleDelta: scaleDelta,
      flatGrid: this.flatGrid,
      gridCols: this.cols,
      gridRows: this.rows,
    };

    return this.latestAnalysis;
  }

  /**
   * 12-patch 2-stage coarse-to-fine optical flow with MAD outlier rejection.
   * Covers ±8px displacement for fast camera pans while maintaining sub-pixel smoothness.
   */
  private estimateCoarseToFineFlow(
    prev: Float32Array,
    curr: Float32Array
  ): { dx: number; dy: number; scaleDelta: number } {
    const w = this.width;
    const h = this.height;
    const cxCenter = w * 0.5;
    const cyCenter = h * 0.68;

    const normPatches: [number, number][] = [
      [0.2, 0.52], [0.4, 0.52], [0.6, 0.52], [0.8, 0.52],
      [0.22, 0.68], [0.42, 0.68], [0.58, 0.68], [0.78, 0.68],
      [0.25, 0.82], [0.44, 0.82], [0.56, 0.82], [0.75, 0.82],
    ];

    const halfPatch = 4;
    const coarseRadius = 8;
    const margin = halfPatch + coarseRadius + 2;

    const dxs: number[] = [];
    const dys: number[] = [];
    const radialDots: number[] = [];

    const evalSad = (cx: number, cy: number, dx: number, dy: number): number => {
      let sad = 0;
      for (let py = -halfPatch; py <= halfPatch; py += 2) {
        const pRow = (cy + py) * w;
        const cRow = (cy + py + dy) * w;
        for (let px = -halfPatch; px <= halfPatch; px += 2) {
          sad += Math.abs(prev[pRow + cx + px] - curr[cRow + cx + px + dx]);
        }
      }
      return sad;
    };

    for (const [nu, nv] of normPatches) {
      const cx = Math.round(nu * w);
      const cy = Math.round(nv * h);
      if (cx < margin || cx > w - margin || cy < margin || cy > h - margin) continue;

      const zeroSad = evalSad(cx, cy, 0, 0);

      // Stage 1: Coarse search (step 2 over ±8px)
      let cDx = 0;
      let cDy = 0;
      let bestSad = Infinity;
      for (let dy = -coarseRadius; dy <= coarseRadius; dy += 2) {
        for (let dx = -coarseRadius; dx <= coarseRadius; dx += 2) {
          const s = evalSad(cx, cy, dx, dy);
          if (s < bestSad) {
            bestSad = s;
            cDx = dx;
            cDy = dy;
          }
        }
      }

      // Stage 2: Fine 1px refinement around coarse winner (±1px)
      let bestDx = cDx;
      let bestDy = cDy;
      for (let dy = cDy - 1; dy <= cDy + 1; dy++) {
        for (let dx = cDx - 1; dx <= cDx + 1; dx++) {
          if (Math.abs(dx) > coarseRadius || Math.abs(dy) > coarseRadius) continue;
          const s = evalSad(cx, cy, dx, dy);
          if (s < bestSad) {
            bestSad = s;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }

      // Sub-pixel parabolic X/Y refinement
      let subDx = bestDx;
      let subDy = bestDy;
      if (Math.abs(bestDx) < coarseRadius) {
        const sL = evalSad(cx, cy, bestDx - 1, bestDy);
        const sR = evalSad(cx, cy, bestDx + 1, bestDy);
        const denom = 2 * (sL - 2 * bestSad + sR);
        if (denom > 1) {
          subDx += THREE.MathUtils.clamp((sL - sR) / denom, -0.5, 0.5);
        }
      }
      if (Math.abs(bestDy) < coarseRadius) {
        const sU = evalSad(cx, cy, bestDx, bestDy - 1);
        const sD = evalSad(cx, cy, bestDx, bestDy + 1);
        const denom = 2 * (sU - 2 * bestSad + sD);
        if (denom > 1) {
          subDy += THREE.MathUtils.clamp((sU - sD) / denom, -0.5, 0.5);
        }
      }

      if (zeroSad - bestSad > 14) {
        dxs.push(subDx);
        dys.push(subDy);
        const rx = cx - cxCenter;
        const ry = cy - cyCenter;
        const rLen = Math.hypot(rx, ry) || 1;
        radialDots.push((subDx * rx + subDy * ry) / rLen);
      }
    }

    if (dxs.length < 3) {
      return { dx: 0, dy: 0, scaleDelta: 0 };
    }

    // MAD (Median Absolute Deviation) outlier filter
    const sortedX = [...dxs].sort((a, b) => a - b);
    const sortedY = [...dys].sort((a, b) => a - b);
    const medX = sortedX[Math.floor(sortedX.length / 2)];
    const medY = sortedY[Math.floor(sortedY.length / 2)];

    let sumX = 0;
    let sumY = 0;
    let sumR = 0;
    let inliers = 0;

    for (let i = 0; i < dxs.length; i++) {
      if (Math.abs(dxs[i] - medX) <= 2.2 && Math.abs(dys[i] - medY) <= 2.2) {
        sumX += dxs[i];
        sumY += dys[i];
        sumR += radialDots[i];
        inliers++;
      }
    }

    if (inliers === 0) {
      return { dx: 0, dy: 0, scaleDelta: 0 };
    }

    return {
      dx: sumX / (inliers * w),
      dy: sumY / (inliers * h),
      scaleDelta: sumR / (inliers * w),
    };
  }

  public sampleFlatnessAtScreen(u: number, v: number): number {
    const cx = THREE.MathUtils.clamp(Math.floor(u * this.cols), 0, this.cols - 1);
    const cy = THREE.MathUtils.clamp(Math.floor(v * this.rows), 0, this.rows - 1);
    return this.flatGrid[cy * this.cols + cx];
  }
}
