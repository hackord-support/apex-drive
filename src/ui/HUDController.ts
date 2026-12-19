import type { ControlInput, SteerControlMode, VehicleTelemetry } from '../types/ar';

export interface HUDCallbacks {
  onBackHome: () => void;
  onRescanOrPlace: () => void;
  onToggleAudio: () => boolean;
  onFirstInteraction: () => void;
}

/**
 * Multi-touch mobile HUD controller + keyboard fallback.
 * Defaults to left/right Arrow steering controls with a toggle button
 * switching between ARROW and WHEEL modes.
 */
export class HUDController {
  private callbacks: HUDCallbacks;

  private arrowControlsEl = document.getElementById('arrow-controls') as HTMLElement;
  private btnSteerLeft = document.getElementById('btn-steer-left') as HTMLButtonElement;
  private btnSteerRight = document.getElementById('btn-steer-right') as HTMLButtonElement;
  private steeringWheelEl = document.getElementById('steering-wheel') as HTMLElement;
  private steeringZoneEl = document.getElementById('steering-zone') as HTMLElement;
  private btnSteerMode = document.getElementById('btn-steer-mode') as HTMLButtonElement;
  private steerModeLabelEl = document.getElementById('steer-mode-label') as HTMLElement;

  private btnAccel = document.getElementById('btn-accel') as HTMLButtonElement;
  private btnBrake = document.getElementById('btn-brake') as HTMLButtonElement;
  private btnHorn = document.getElementById('btn-horn') as HTMLButtonElement;
  private btnHeadlights = document.getElementById('btn-headlights') as HTMLButtonElement;
  private toastContainerEl = document.getElementById('mp-toast-container') as HTMLElement;
  private btnBackHome = document.getElementById('btn-back-home') as HTMLButtonElement;
  private btnRescan = document.getElementById('btn-rescan') as HTMLButtonElement;
  private btnAudio = document.getElementById('btn-audio') as HTMLButtonElement;
  private iconAudioOn = document.getElementById('icon-audio-on') as HTMLElement;
  private iconAudioOff = document.getElementById('icon-audio-off') as HTMLElement;

  private surfaceDotEl = document.getElementById('surface-dot') as HTMLElement;
  private surfaceLabelEl = document.getElementById('surface-label') as HTMLElement;
  private speedValueEl = document.getElementById('speed-value') as HTMLElement;
  private gearIndicatorEl = document.getElementById('gear-indicator') as HTMLElement;
  private scanHintEl = document.getElementById('scan-hint') as HTMLElement;

  private steerMode: SteerControlMode = 'arrows';
  private steerPointerId: number | null = null;
  private steerCenterX = 0;
  private wheelSteer = 0;
  private arrowLeftPressed = false;
  private arrowRightPressed = false;
  private touchThrottle = 0;
  private touchBrake = 0;
  private headlightsOn = false;
  private touchHorn = false;
  private impactFlashUntil = 0;

  private keys = new Set<string>();

  constructor(callbacks: HUDCallbacks) {
    this.callbacks = callbacks;
    this.applySteerModeUI();
    this.bindTouchControls();
    this.bindButtons();
    this.bindKeyboard();
  }

  public getInput(): ControlInput {
    let keySteer = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) keySteer -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) keySteer += 1;

    const keyThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const keyBrake =
      this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.keys.has('Space') ? 1 : 0;

    let touchSteer = 0;
    if (this.steerMode === 'arrows') {
      if (this.arrowLeftPressed) touchSteer -= 1;
      if (this.arrowRightPressed) touchSteer += 1;
    } else {
      touchSteer = this.wheelSteer;
    }

    const steer = Math.abs(touchSteer) > 0.01 ? touchSteer : keySteer;
    const throttle = Math.max(this.touchThrottle, keyThrottle);
    const brake = Math.max(this.touchBrake, keyBrake);
    const hornActive = this.touchHorn || this.keys.has('KeyH');

    if (this.steerMode === 'wheel') {
      const visualDeg = steer * 115;
      this.steeringWheelEl.style.transform = `rotate(${visualDeg.toFixed(1)}deg)`;
      this.steeringWheelEl.setAttribute('aria-valuenow', String(Math.round(steer * 100)));
    }

    return {
      steer,
      throttle,
      brake,
      reverseGear: false,
      headlightsOn: this.headlightsOn,
      hornActive,
    };
  }

  public updateTelemetry(t: VehicleTelemetry): void {
    this.speedValueEl.textContent = String(t.speedKmh);
    this.gearIndicatorEl.textContent = t.gear;
    this.gearIndicatorEl.classList.toggle('gear-r', t.gear === 'R');
    this.gearIndicatorEl.classList.toggle('gear-d', t.gear !== 'R');
  }

  public updateSurfaceStatus(label: string, confidence: number): void {
    if (performance.now() < this.impactFlashUntil) return;
    this.surfaceLabelEl.textContent = label;
    this.surfaceDotEl.classList.remove('good', 'warn');
    if (confidence >= 0.7) {
      this.surfaceDotEl.classList.add('good');
    } else if (confidence < 0.45) {
      this.surfaceDotEl.classList.add('warn');
    }
  }

  public notifyObstacleImpact(): void {
    this.impactFlashUntil = performance.now() + 700;
    this.surfaceLabelEl.textContent = 'OBJECT DETECTED — STOPPED';
    this.surfaceDotEl.classList.remove('good');
    this.surfaceDotEl.classList.add('warn');
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate([35, 20, 20]);
    }
  }

  public notifyEdgeStop(): void {
    this.impactFlashUntil = performance.now() + 650;
    this.surfaceLabelEl.textContent = 'EDGE DETECTED — STOPPED';
    this.surfaceDotEl.classList.remove('good');
    this.surfaceDotEl.classList.add('warn');
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate([20, 25, 20]);
    }
  }

  public showScanHint(show: boolean): void {
    this.scanHintEl.classList.toggle('hidden', !show);
  }

  public resetControls(): void {
    this.touchThrottle = 0;
    this.touchBrake = 0;
    this.touchHorn = false;
    this.wheelSteer = 0;
    this.arrowLeftPressed = false;
    this.arrowRightPressed = false;
    this.headlightsOn = false;
    this.btnHeadlights.classList.remove('active');
    this.btnHeadlights.setAttribute('aria-pressed', 'false');
    this.btnHorn.classList.remove('pressed');
    this.btnAccel.classList.remove('pressed');
    this.btnBrake.classList.remove('pressed');
    this.btnSteerLeft.classList.remove('pressed');
    this.btnSteerRight.classList.remove('pressed');
    this.toastContainerEl.innerHTML = '';
  }

  public toggleHeadlights(): void {
    this.headlightsOn = !this.headlightsOn;
    this.btnHeadlights.classList.toggle('active', this.headlightsOn);
    this.btnHeadlights.setAttribute('aria-pressed', String(this.headlightsOn));
    this.vibrate(14);
  }

  /**
   * Shows ONLY the top-left player_name joined / left toast.
   */
  public showPlayerToast(playerName: string, action: 'joined' | 'left'): void {
    if (!this.toastContainerEl) return;
    const el = document.createElement('div');
    el.className = `mp-toast ${action}`;
    const dot = document.createElement('span');
    dot.className = 'mp-toast-dot';
    const text = document.createElement('span');
    text.textContent = `${playerName} ${action}`;
    el.append(dot, text);
    this.toastContainerEl.appendChild(el);

    while (this.toastContainerEl.children.length > 3) {
      this.toastContainerEl.removeChild(this.toastContainerEl.firstChild!);
    }

    window.setTimeout(() => {
      el.classList.add('fade-out');
      window.setTimeout(() => el.remove(), 280);
    }, 3000);
  }

  public toggleSteerMode(): SteerControlMode {
    this.steerMode = this.steerMode === 'arrows' ? 'wheel' : 'arrows';
    this.wheelSteer = 0;
    this.arrowLeftPressed = false;
    this.arrowRightPressed = false;
    this.steerPointerId = null;
    this.btnSteerLeft.classList.remove('pressed');
    this.btnSteerRight.classList.remove('pressed');
    this.steeringWheelEl.classList.remove('active');
    this.applySteerModeUI();
    this.vibrate(14);
    return this.steerMode;
  }

  private applySteerModeUI(): void {
    const isArrows = this.steerMode === 'arrows';
    this.arrowControlsEl.classList.toggle('hidden', !isArrows);
    this.steeringWheelEl.classList.toggle('hidden', isArrows);
    // Button label shows the alternate mode: 'WHEEL' when on arrows, 'ARROW' when on wheel
    this.steerModeLabelEl.textContent = isArrows ? 'WHEEL' : 'ARROW';
  }

  private bindTouchControls(): void {
    // Arrow steering buttons
    this.bindHoldButton(this.btnSteerLeft, (pressed) => {
      this.arrowLeftPressed = pressed;
    });
    this.bindHoldButton(this.btnSteerRight, (pressed) => {
      this.arrowRightPressed = pressed;
    });

    // Steering Wheel drag
    this.steeringWheelEl.addEventListener('pointerdown', (e) => {
      if (this.steerMode !== 'wheel') return;
      e.preventDefault();
      this.callbacks.onFirstInteraction();
      this.steerPointerId = e.pointerId;
      this.steeringZoneEl.setPointerCapture(e.pointerId);
      const rect = this.steeringWheelEl.getBoundingClientRect();
      this.steerCenterX = rect.left + rect.width / 2;
      this.steeringWheelEl.classList.add('active');
      this.updateSteerFromPointer(e.clientX);
    });

    this.steeringZoneEl.addEventListener('pointermove', (e) => {
      if (this.steerMode !== 'wheel' || e.pointerId !== this.steerPointerId) return;
      this.updateSteerFromPointer(e.clientX);
    });

    const endSteer = (e: PointerEvent) => {
      if (e.pointerId !== this.steerPointerId) return;
      this.steerPointerId = null;
      this.wheelSteer = 0;
      this.steeringWheelEl.classList.remove('active');
    };
    this.steeringZoneEl.addEventListener('pointerup', endSteer);
    this.steeringZoneEl.addEventListener('pointercancel', endSteer);

    this.bindHoldButton(this.btnAccel, (pressed) => {
      this.touchThrottle = pressed ? 1 : 0;
    });

    this.bindHoldButton(this.btnBrake, (pressed) => {
      this.touchBrake = pressed ? 1 : 0;
    });

    this.bindHoldButton(this.btnHorn, (pressed) => {
      this.touchHorn = pressed;
    });
  }

  private bindHoldButton(el: HTMLButtonElement, onState: (pressed: boolean) => void): void {
    let activePointer: number | null = null;

    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onFirstInteraction();
      activePointer = e.pointerId;
      el.setPointerCapture(e.pointerId);
      el.classList.add('pressed');
      onState(true);
      this.vibrate(10);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== activePointer) return;
      activePointer = null;
      el.classList.remove('pressed');
      onState(false);
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
  }

  private updateSteerFromPointer(clientX: number): void {
    const dx = clientX - this.steerCenterX;
    const maxRadius = 56;
    this.wheelSteer = Math.max(-1, Math.min(1, dx / maxRadius));
  }

  private bindButtons(): void {
    this.btnSteerMode.addEventListener('click', () => {
      this.callbacks.onFirstInteraction();
      this.toggleSteerMode();
    });

    this.btnHeadlights.addEventListener('click', () => {
      this.callbacks.onFirstInteraction();
      this.toggleHeadlights();
    });

    this.btnBackHome.addEventListener('click', () => {
      this.callbacks.onFirstInteraction();
      this.callbacks.onBackHome();
      this.vibrate(14);
    });

    this.btnRescan.addEventListener('click', () => {
      this.callbacks.onFirstInteraction();
      this.callbacks.onRescanOrPlace();
      this.vibrate(15);
    });

    this.scanHintEl.addEventListener('click', () => {
      this.callbacks.onFirstInteraction();
      this.callbacks.onRescanOrPlace();
    });

    this.btnAudio.addEventListener('click', () => {
      this.callbacks.onFirstInteraction();
      const muted = this.callbacks.onToggleAudio();
      this.iconAudioOn.classList.toggle('hidden', muted);
      this.iconAudioOff.classList.toggle('hidden', !muted);
    });
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      this.callbacks.onFirstInteraction();
      this.keys.add(e.code);

      if (e.code === 'KeyL' && !e.repeat) {
        this.toggleHeadlights();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  private vibrate(ms: number): void {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  }
}
