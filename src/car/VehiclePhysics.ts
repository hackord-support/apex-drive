import * as THREE from 'three';
import type { ControlInput, SurfaceSample, VehicleCollider, VehicleTelemetry } from '../types/ar';
import type { CarVisualRig } from './CarRigTypes';

/**
 * Enhanced AR vehicle physics with:
 * - Responsive acceleration, progressive braking, explicit Reverse gear
 * - 4-wheel surface slope alignment & suspension spring-damper
 * - Physical boundary crash/stop AND open surface Edge Stop Guard
 * - Real working headlight beams & horn state passthrough
 */
export class VehiclePhysics {
  public position = new THREE.Vector3(0, 0, -1.35);
  public yaw = 0; // Radians; 0 faces -Z
  public speed = 0; // Signed forward speed in m/s

  private steerAngle = 0;
  private wheelSpin = 0;
  private pitch = 0;
  private roll = 0;
  private suspensionY = 0;
  private surfaceNormal = new THREE.Vector3(0, 1, 0);
  private wasBlockedFront = false;
  private wasBlockedRear = false;

  private readonly maxForwardSpeed = 3.5;
  private readonly maxReverseSpeed = 1.45;
  private readonly accelRate = 3.6;
  private readonly reverseAccelRate = 2.6;
  private readonly brakeDecel = 7.2;
  private readonly coastDrag = 1.35;
  private readonly maxSteerRad = 0.54;
  private readonly wheelbase = 0.29;

  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly slopeQuat = new THREE.Quaternion();
  private readonly yawQuat = new THREE.Quaternion();
  private readonly bodyTiltEuler = new THREE.Euler();

  public resetAt(pos: THREE.Vector3, yaw = 0): void {
    this.position.copy(pos);
    this.yaw = yaw;
    this.speed = 0;
    this.steerAngle = 0;
    this.pitch = 0;
    this.roll = 0;
    this.suspensionY = pos.y;
    this.wasBlockedFront = false;
    this.wasBlockedRear = false;
  }

  public getForwardVector(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).normalize();
  }

  public update(
    dt: number,
    input: ControlInput,
    surface: SurfaceSample,
    rig: CarVisualRig,
    _ambientBrightness: number,
    otherCars?: VehicleCollider[],
    localColliderSpec?: { radius: number; halfOffset: number }
  ): VehicleTelemetry {
    const clampedDt = Math.min(dt, 0.05);

    const speedRatio = Math.min(Math.abs(this.speed) / this.maxForwardSpeed, 1);
    const maxSteerAtSpeed = this.maxSteerRad * (1 - speedRatio * 0.34);
    const targetSteer = THREE.MathUtils.clamp(-input.steer, -1, 1) * maxSteerAtSpeed;
    this.steerAngle = THREE.MathUtils.lerp(
      this.steerAngle,
      targetSteer,
      1 - Math.exp(-clampedDt * 12)
    );

    const isBraking = input.brake > 0.05;
    let accel = 0;

    if (input.reverseGear) {
      if (isBraking) {
        this.applyBrake(clampedDt, input.brake);
      } else if (input.throttle > 0.02) {
        accel = -input.throttle * this.reverseAccelRate;
      }
    } else {
      if (isBraking) {
        if (this.speed > 0.08) {
          this.applyBrake(clampedDt, input.brake);
        } else {
          this.speed = Math.max(
            this.speed - input.brake * this.reverseAccelRate * 0.7 * clampedDt,
            -this.maxReverseSpeed * 0.75
          );
        }
      } else if (input.throttle > 0.02) {
        accel = input.throttle * this.accelRate;
      }
    }

    if (accel !== 0) {
      this.speed += accel * clampedDt;
    } else if (!isBraking) {
      const drag = Math.sign(this.speed) * Math.min(Math.abs(this.speed), this.coastDrag * clampedDt);
      this.speed -= drag;
      if (Math.abs(this.speed) < 0.01) this.speed = 0;
    }

    this.speed = THREE.MathUtils.clamp(this.speed, -this.maxReverseSpeed, this.maxForwardSpeed);

    let justCrashed = false;
    let crashIntensity = 0;
    let stoppedAtEdge = false;

    const frontWall = Boolean(surface.obstacleAhead);
    const rearWall = Boolean(surface.obstacleBehind);
    const frontEdge = Boolean(surface.edgeAhead);
    const rearEdge = Boolean(surface.edgeBehind);

    const frontBlocked = frontWall || frontEdge;
    const rearBlocked = rearWall || rearEdge;

    if (frontBlocked && this.speed > 0) {
      const impactSpeed = this.speed;
      this.speed = 0;
      if (frontWall && !this.wasBlockedFront && impactSpeed > 0.25) {
        justCrashed = true;
        crashIntensity = THREE.MathUtils.clamp(impactSpeed / this.maxForwardSpeed, 0.2, 1.0);
      } else if (frontEdge && !this.wasBlockedFront) {
        stoppedAtEdge = true;
      }
    } else if (rearBlocked && this.speed < 0) {
      const impactSpeed = Math.abs(this.speed);
      this.speed = 0;
      if (rearWall && !this.wasBlockedRear && impactSpeed > 0.25) {
        justCrashed = true;
        crashIntensity = THREE.MathUtils.clamp(impactSpeed / this.maxReverseSpeed, 0.2, 1.0);
      } else if (rearEdge && !this.wasBlockedRear) {
        stoppedAtEdge = true;
      }
    } else if (frontEdge && !input.reverseGear && input.throttle > 0.02) {
      stoppedAtEdge = true;
    } else if (rearEdge && (input.reverseGear || (isBraking && this.speed <= 0))) {
      stoppedAtEdge = true;
    }

    this.wasBlockedFront = frontBlocked;
    this.wasBlockedRear = rearBlocked;

    let driftIntensity = 0;
    if (Math.abs(this.speed) > 0.015) {
      const angularVel = (this.speed / this.wheelbase) * Math.tan(this.steerAngle);
      this.yaw += angularVel * clampedDt;
      driftIntensity = THREE.MathUtils.clamp(
        (Math.abs(this.speed) / this.maxForwardSpeed) *
          (Math.abs(this.steerAngle) / this.maxSteerRad) *
          1.35 -
          0.35,
        0,
        1
      );
    }

    const forward = this.getForwardVector();
    this.position.addScaledVector(forward, this.speed * clampedDt);

    // Multiplayer car-to-car collision / overlap prevention (2-disc oriented capsule)
    if (otherCars && otherCars.length > 0) {
      const localR = localColliderSpec?.radius ?? 0.115;
      const localOff = localColliderSpec?.halfOffset ?? 0.125;
      const localFwdX = -Math.sin(this.yaw);
      const localFwdZ = -Math.cos(this.yaw);

      // Run 2 quick relaxation passes so sandwiching between two cars stays solid
      for (let pass = 0; pass < 2; pass++) {
        for (const other of otherCars) {
          const otherFwdX = -Math.sin(other.yaw);
          const otherFwdZ = -Math.cos(other.yaw);
          const minDist = localR + other.radius;
          const minDistSq = minDist * minDist;

          let deepestPen = 0;
          let pushX = 0;
          let pushZ = 0;

          for (const ls of [-1, 1]) {
            const lx = this.position.x + localFwdX * localOff * ls;
            const lz = this.position.z + localFwdZ * localOff * ls;

            for (const os of [-1, 1]) {
              const ox = other.x + otherFwdX * other.halfOffset * os;
              const oz = other.z + otherFwdZ * other.halfOffset * os;

              let dx = lx - ox;
              let dz = lz - oz;
              const distSq = dx * dx + dz * dz;

              if (distSq < minDistSq) {
                let dist = Math.sqrt(distSq);
                if (dist < 0.0001) {
                  // Degenerate exact-overlap fallback: push along local backward or +X
                  dx = localFwdX !== 0 || localFwdZ !== 0 ? -localFwdX : 1;
                  dz = localFwdX !== 0 || localFwdZ !== 0 ? -localFwdZ : 0;
                  dist = 1;
                }
                const pen = minDist - dist;
                if (pen > deepestPen) {
                  deepestPen = pen;
                  pushX = dx / dist;
                  pushZ = dz / dist;
                }
              }
            }
          }

          if (deepestPen > 0) {
            this.position.x += pushX * (deepestPen + 0.001);
            this.position.z += pushZ * (deepestPen + 0.001);

            if (pass === 0) {
              const impactNormalVel = -(localFwdX * this.speed * pushX + localFwdZ * this.speed * pushZ);
              if (impactNormalVel > 0) {
                const headOnFactor = Math.abs(localFwdX * pushX + localFwdZ * pushZ);
                if (headOnFactor > 0.42) {
                  // Solid bumper-to-bumper or T-bone stop
                  this.speed = 0;
                } else {
                  // Gentle side-swipe slide along the other vehicle
                  this.speed *= 0.85;
                }
                if (impactNormalVel > 0.25 && !justCrashed) {
                  justCrashed = true;
                  crashIntensity = THREE.MathUtils.clamp(
                    impactNormalVel / this.maxForwardSpeed,
                    0.22,
                    0.9
                  );
                }
              }
            }
          }
        }
      }
    }

    this.suspensionY = THREE.MathUtils.lerp(
      this.suspensionY,
      surface.height,
      1 - Math.exp(-clampedDt * 15)
    );
    this.position.y = this.suspensionY;
    this.surfaceNormal.lerp(surface.normal, 1 - Math.exp(-clampedDt * 10)).normalize();

    const targetPitch =
      (justCrashed || stoppedAtEdge ? -0.04 : accel * 0.016) -
      (isBraking && this.speed > 0.1 ? 0.042 : 0);
    const lateralG = this.speed * this.steerAngle * 0.06;
    this.pitch = THREE.MathUtils.lerp(
      this.pitch,
      THREE.MathUtils.clamp(targetPitch, -0.06, 0.06),
      clampedDt * 10
    );
    this.roll = THREE.MathUtils.lerp(
      this.roll,
      THREE.MathUtils.clamp(lateralG, -0.07, 0.07),
      clampedDt * 10
    );

    rig.root.position.copy(this.position);
    this.slopeQuat.setFromUnitVectors(this.upVec, this.surfaceNormal);
    this.yawQuat.setFromAxisAngle(this.upVec, this.yaw);
    rig.root.quaternion.multiplyQuaternions(this.slopeQuat, this.yawQuat);

    this.bodyTiltEuler.set(this.pitch, 0, this.roll);
    rig.bodyGroup.quaternion.setFromEuler(this.bodyTiltEuler);

    if (rig.frontLeftPivot) rig.frontLeftPivot.rotation.y = this.steerAngle;
    if (rig.frontRightPivot) rig.frontRightPivot.rotation.y = this.steerAngle;

    this.wheelSpin -= (this.speed * clampedDt) / rig.wheelRadius;
    for (const wheel of rig.wheels) {
      if (wheel) wheel.rotation.x = this.wheelSpin;
    }

    if (rig.cockpitWheel) {
      rig.cockpitWheel.rotation.z = this.steerAngle * 2.2;
    }

    // Dynamic lights & REAL headlight beams controlled explicitly by the Headlight button
    const reversing = input.reverseGear || this.speed < -0.05;
    for (const mat of rig.brakeLightsMats) {
      mat.emissiveIntensity = isBraking || stoppedAtEdge || justCrashed ? 3.2 : 0.45;
    }
    for (const mat of rig.reverseLightsMats) {
      mat.emissiveIntensity = reversing ? 2.6 : 0.0;
    }
    for (const mat of rig.headlightsMats) {
      mat.emissiveIntensity = input.headlightsOn ? 3.8 : 0.2;
    }
    rig.headlightGroup.visible = input.headlightsOn;

    const gear: 'D' | 'R' | 'N' = reversing
      ? 'R'
      : Math.abs(this.speed) < 0.02 && input.throttle < 0.02
      ? 'N'
      : 'D';
    const speedKmh = Math.round(Math.abs(this.speed) * 30);
    const rpmNormalized = THREE.MathUtils.clamp(
      0.16 + (Math.abs(this.speed) / this.maxForwardSpeed) * 0.78 + input.throttle * 0.14,
      0.15,
      1.0
    );

    return {
      speedKmh,
      signedSpeedMs: this.speed,
      gear,
      rpmNormalized,
      isBraking,
      isReversing: reversing,
      steerAngle: this.steerAngle,
      driftIntensity,
      justCrashed,
      crashIntensity,
      stoppedAtEdge,
      headlightsOn: input.headlightsOn,
      hornActive: input.hornActive,
    };
  }

  private applyBrake(dt: number, amount: number): void {
    const decel = this.brakeDecel * amount * dt;
    if (Math.abs(this.speed) <= decel) {
      this.speed = 0;
    } else {
      this.speed -= Math.sign(this.speed) * decel;
    }
  }
}
