import RAPIER, { type RigidBody, type World } from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { bounded, canSelectGear, engineTorque, FINAL_DRIVE, GEAR_RATIO, LOW_RANGE_RATIO, type AutoGear, type Gear, type TerrainId, TERRAIN } from "./driveline";

const WHEEL_RADIUS = 0.39;
const SUSPENSION_REST = 0.5;
const SUSPENSION_TRAVEL = 0.7;
const SPRING_RATE = 22_000;
const DAMPER_RATE = 3_800;
const WHEEL_INERTIA = 2.2;
const vec = (v: THREE.Vector3) => ({ x: v.x, y: v.y, z: v.z });

export interface VehicleControls {
  throttle: number;
  brake: number;
  clutch: number;
  steering: number;
}

export interface DrivelineState {
  automatic: boolean;
  gear: Gear;
  autoGear: AutoGear;
  fourWheelDrive: boolean;
  frontLock: boolean;
  rearLock: boolean;
  centerLock: boolean;
  lowRange: boolean;
}

interface WheelState {
  name: string;
  offset: THREE.Vector3;
  front: boolean;
  left: boolean;
  spin: number;
  steer: number;
  compression: number;
  normalLoad: number;
  friction: number;
  contact: boolean;
  wheelMesh: THREE.Group;
  tyre: THREE.Mesh;
  hub: THREE.Mesh;
  suspensionMesh: THREE.Mesh;
  mountMesh: THREE.Mesh;
}

interface ContactState {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  forwardSpeed: number;
  lateralSpeed: number;
  normalLoad: number;
  friction: number;
  rollingResistance: number;
  torqueCapacity: number;
  wheel: WheelState;
}

export interface VehicleTelemetry {
  speedKph: number;
  rpm: number;
  gear: string;
  pitch: number;
  roll: number;
  suspension: number[];
  groundedWheels: number;
  stuck: boolean;
  engineStalled: boolean;
  slip: number;
  height: number;
  verticalSpeed: number;
}

export class OffRoadVehicle {
  readonly body: RigidBody;
  readonly visual = new THREE.Group();
  readonly wheels: WheelState[] = [];
  readonly driveline: DrivelineState = {
    automatic: false,
    gear: "N",
    autoGear: "P",
    fourWheelDrive: false,
    frontLock: false,
    rearLock: false,
    centerLock: false,
    lowRange: false,
  };
  readonly controls: VehicleControls = { throttle: 0, brake: 0, clutch: 0, steering: 0 };
  terrainId: TerrainId = "rock";
  rpm = 900;
  engineStalled = false;
  private readonly ray: RAPIER.Ray;
  private readonly chassis: THREE.Group;
  private readonly suspensionMaterial = new THREE.MeshStandardMaterial({ color: "#b1b8a4", metalness: 0.72, roughness: 0.34 });
  private readonly darkMaterial = new THREE.MeshStandardMaterial({ color: "#18201b", metalness: 0.36, roughness: 0.48 });
  private readonly tyreMaterial = new THREE.MeshStandardMaterial({ color: "#171916", roughness: 0.86 });
  private readonly bodyMaterial = new THREE.MeshStandardMaterial({ color: "#83945e", metalness: 0.38, roughness: 0.42 });
  private readonly groundDirection = new THREE.Vector3(0, -1, 0);
  private readonly up = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly mount = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly hitNormal = new THREE.Vector3();
  private readonly worldVelocity = new THREE.Vector3();
  private readonly localVelocity = new THREE.Vector3();
  private readonly chassisQuat = new THREE.Quaternion();
  private readonly tempQuat = new THREE.Quaternion();
  private readonly angularVelocity = new THREE.Vector3();
  private readonly chassisBox: THREE.Mesh;
  private readonly suspensionCompression: number[] = [0, 0, 0, 0];
  private lastSlip = 0;
  private readonly engineAudio = new EngineAudio();

  constructor(private readonly world: World, private readonly scene: THREE.Scene, startY: number) {
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, startY, 0)
        .setLinearDamping(0.055)
        .setAngularDamping(1.05)
        .setCanSleep(false),
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.98, 0.38, 1.72).setMass(1_260).setFriction(0.1).setRestitution(0.02),
      this.body,
    );
    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.visual.position.y = startY;

    this.chassis = new THREE.Group();
    this.chassisBox = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.62, 3.35), this.bodyMaterial);
    this.chassisBox.position.y = 0.08;
    this.chassisBox.castShadow = true;
    this.chassisBox.receiveShadow = true;
    this.chassis.add(this.chassisBox);
    this.addCabin();
    this.addBumpers();
    this.addWheelArches();
    this.visual.add(this.chassis);
    this.scene.add(this.visual);
    this.addWheels();
  }

  setTerrain(id: TerrainId): void {
    this.terrainId = id;
  }

  reset(y: number): void {
    this.body.setTranslation({ x: 0, y, z: 0 }, true);
    this.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.controls.throttle = 0;
    this.controls.brake = 0;
    this.controls.clutch = this.driveline.automatic ? 0 : 1;
    this.controls.steering = 0;
    this.driveline.gear = "N";
    this.driveline.autoGear = "P";
    this.rpm = 900;
    this.engineStalled = false;
    this.wheels.forEach((wheel) => {
      wheel.spin = 0;
      wheel.compression = 0;
      wheel.normalLoad = 0;
      wheel.contact = false;
    });
  }

  shiftTo(gear: Gear): boolean {
    const speed = this.body.linvel();
    const speedMps = Math.hypot(speed.x, speed.y, speed.z);
    if (!canSelectGear(speedMps, gear, this.controls.clutch, this.rpm)) return false;
    this.driveline.gear = gear;
    return true;
  }

  update(dt: number): VehicleTelemetry {
    this.world.updateSceneQueries();
    const pose = this.body.translation();
    const rotation = this.body.rotation();
    this.chassisQuat.set(rotation.x, rotation.y, rotation.z, rotation.w);
    this.up.set(0, 1, 0).applyQuaternion(this.chassisQuat).normalize();
    this.forward.set(0, 0, -1).applyQuaternion(this.chassisQuat).normalize();
    this.worldVelocity.set(this.body.linvel().x, this.body.linvel().y, this.body.linvel().z);
    this.localVelocity.copy(this.worldVelocity).applyQuaternion(this.chassisQuat.clone().invert());
    this.angularVelocity.set(this.body.angvel().x, this.body.angvel().y, this.body.angvel().z);

    const gear = this.currentGear();
    const ratio = gear === "N" || gear === "P" ? 0 : GEAR_RATIO[gear];
    const rangeRatio = this.driveline.lowRange ? LOW_RANGE_RATIO : 1;
    const coupledOmega = this.drivenWheels().reduce((sum, wheel) => sum + wheel.spin, 0) / Math.max(1, this.drivenWheels().length);
    const coupledRpm = Math.abs(coupledOmega * ratio * FINAL_DRIVE * rangeRatio * 60 / (Math.PI * 2));
    const clutchEngagement = this.driveline.automatic ? 1 : 1 - this.controls.clutch;
    const freeRevTarget = 900 + this.controls.throttle * 4_700;
    const targetRpm = this.driveline.automatic
      ? Math.max(freeRevTarget, bounded(coupledRpm, 900, 5_800))
      : ratio === 0 || clutchEngagement < 0.02
        ? freeRevTarget
        : THREE.MathUtils.lerp(freeRevTarget, bounded(coupledRpm, 0, 5_800), clutchEngagement * 0.92);
    this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * (clutchEngagement > 0.6 && ratio !== 0 ? 8 : 3.2));

    const stallRisk = !this.driveline.automatic && ratio !== 0 && clutchEngagement > 0.7 && coupledRpm < 600 && this.rpm < 650 && this.controls.throttle < 0.25;
    if (stallRisk) {
      this.engineStalled = true;
      this.rpm = 0;
    }
    if (this.engineStalled && (this.controls.throttle > 0.25 || this.controls.clutch > 0.8)) {
      this.engineStalled = false;
      this.rpm = Math.max(900, this.rpm);
    }

    const powered = !this.engineStalled && ratio !== 0 && this.rpm > 600;
    const totalDriveTorque = powered
      ? engineTorque(this.rpm, this.controls.throttle) * ratio * FINAL_DRIVE * rangeRatio * 0.82 * clutchEngagement
      : 0;

    const contacts = this.wheels.map((wheel) => this.updateSuspension(wheel, dt));
    const driveTorques = this.distributeDriveTorque(totalDriveTorque, contacts);
    let grounded = 0;
    let slipSum = 0;
    let activeSlip = 0;

    for (let i = 0; i < this.wheels.length; i++) {
      const wheel = this.wheels[i];
      const contact = contacts[i];
      wheel.steer = wheel.front ? this.controls.steering * 0.48 : 0;
      if (contact) {
        grounded++;
        const tireForward = this.forward.clone().applyAxisAngle(this.up, wheel.steer).projectOnPlane(contact.normal).normalize();
        const tireSide = tireForward.clone().cross(contact.normal).normalize();
        const velocityAtPoint = this.body.velocityAtPoint(vec(contact.point));
        const velocity = new THREE.Vector3(velocityAtPoint.x, velocityAtPoint.y, velocityAtPoint.z);
        const forwardSpeed = velocity.dot(tireForward);
        const lateralSpeed = velocity.dot(tireSide);
        const circumferenceSpeed = wheel.spin * WHEEL_RADIUS;
        const slipRatio = (circumferenceSpeed - forwardSpeed) / Math.max(Math.abs(forwardSpeed), 1.7);
        const longitudinalForce = bounded(
          slipRatio * contact.normalLoad * 1.7,
          -contact.friction * contact.normalLoad,
          contact.friction * contact.normalLoad,
        );
        const lateralForce = bounded(
          -lateralSpeed * 4_800,
          -contact.friction * contact.normalLoad * 0.86,
          contact.friction * contact.normalLoad * 0.86,
        );
        const tireForce = tireForward.multiplyScalar(longitudinalForce).add(tireSide.multiplyScalar(lateralForce));
        this.body.addForceAtPoint(vec(tireForce), vec(contact.point), true);

        const brakeTorque = (this.controls.brake + (this.driveline.automatic && this.driveline.autoGear === "P" ? 1 : 0)) * 3_900;
        const brakeDirection = Math.sign(wheel.spin || forwardSpeed);
        const rollingTorque = Math.sign(wheel.spin || 1) * (contact.rollingResistance * contact.normalLoad + contact.friction * contact.normalLoad * this.terrainSinkAt(contact.point)) * WHEEL_RADIUS;
        const angularAcceleration = (driveTorques[i] - longitudinalForce * WHEEL_RADIUS - rollingTorque - brakeDirection * brakeTorque) / WHEEL_INERTIA;
        wheel.spin += angularAcceleration * dt;
        if (this.controls.brake > 0.01 && Math.abs(wheel.spin) < 0.45) wheel.spin = 0;
        slipSum += Math.abs(slipRatio);
        activeSlip++;
      } else {
        const brakeTorque = this.controls.brake * 3_900;
        const drag = Math.sign(wheel.spin) * 0.3;
        wheel.spin += (driveTorques[i] - brakeTorque * Math.sign(wheel.spin) - drag) / WHEEL_INERTIA * dt;
      }
    }
    this.world.step();
    this.body.resetForces(true);
    this.body.resetTorques(true);
    this.syncVisuals(pose, rotation);

    const linear = this.body.linvel();
    const velocityKph = Math.hypot(linear.x, linear.z) * 3.6;
    const bodyHeight = this.body.translation().y;
    const orientation = new THREE.Euler(rotation.x, rotation.y, rotation.z, "YXZ");
    const pitchDegrees = THREE.MathUtils.radToDeg(orientation.x);
    const rollDegrees = THREE.MathUtils.radToDeg(orientation.z);
    const slip = activeSlip ? slipSum / activeSlip : 0;
    this.lastSlip = slip;
    this.engineAudio.update(this.rpm, this.controls.throttle, slip, this.terrainId);
    return {
      speedKph: Math.round(velocityKph),
      rpm: Math.round(this.rpm),
      gear: this.driveline.automatic ? this.driveline.autoGear : this.driveline.gear,
      pitch: pitchDegrees,
      roll: rollDegrees,
      suspension: this.wheels.map((wheel) => Math.round(wheel.compression * 100)),
      groundedWheels: grounded,
      stuck: velocityKph < 0.6 && this.controls.throttle > 0.35 && slip > 0.75,
      engineStalled: this.engineStalled,
      slip: this.lastSlip,
      height: bodyHeight,
      verticalSpeed: linear.y,
    };
  }

  dispose(): void {
    this.engineAudio.dispose();
    this.world.removeRigidBody(this.body);
    this.scene.remove(this.visual);
  }

  private currentGear(): Gear | "P" {
    if (!this.driveline.automatic) return this.driveline.gear;
    if (this.driveline.autoGear === "P") return "P";
    if (this.driveline.autoGear === "N") return "N";
    if (this.driveline.autoGear === "R") return "R";
    const speed = this.body.linvel();
    const automatic = speed.z < -1 ? this.downshiftGear(gearForAbsoluteSpeed(Math.hypot(speed.x, speed.z))) : gearForAbsoluteSpeed(Math.hypot(speed.x, speed.z));
    return automatic;
  }

  private downshiftGear(gear: Gear): Gear {
    const order: Gear[] = ["1", "2", "3", "4", "5"];
    return order[Math.max(0, order.indexOf(gear) - 1)];
  }

  private drivenWheels(): WheelState[] {
    if (this.driveline.fourWheelDrive || this.driveline.centerLock) return this.wheels;
    return this.wheels.filter((wheel) => !wheel.front);
  }

  private updateSuspension(wheel: WheelState, dt: number): ContactState | null {
    const mountLocal = wheel.offset;
    this.mount.copy(mountLocal).applyQuaternion(this.chassisQuat).add(this.bodyPosition());
    this.groundDirection.copy(this.up).negate();
    const maxLength = SUSPENSION_REST + SUSPENSION_TRAVEL;
    const maxRayLength = maxLength + WHEEL_RADIUS;
    this.ray.origin = vec(this.mount);
    this.ray.dir = vec(this.groundDirection);
    const hit = this.world.castRayAndGetNormal(this.ray, maxRayLength, true, undefined, undefined, undefined, this.body);

    if (!hit) {
      wheel.contact = false;
      wheel.normalLoad = 0;
      wheel.compression = 0;
      this.suspensionCompression[this.wheels.indexOf(wheel)] = 0;
      return null;
    }

    const suspensionLength = bounded(hit.timeOfImpact - WHEEL_RADIUS, 0.08, maxLength);
    const compression = bounded((SUSPENSION_REST - suspensionLength) / SUSPENSION_TRAVEL, 0, 1);
    const previousCompression = wheel.compression;
    wheel.compression = compression;
    wheel.contact = true;
    const rayDirection = this.groundDirection.clone();
    this.point.copy(this.mount).addScaledVector(rayDirection, hit.timeOfImpact);
    this.hitNormal.set(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
    const contactOffset = this.point.clone().sub(this.bodyPosition());
    const velocity = this.body.velocityAtPoint(vec(this.point));
    const suspensionVelocity = new THREE.Vector3(velocity.x, velocity.y, velocity.z).dot(this.up);
    const suspensionForce = bounded(
      (SUSPENSION_REST - suspensionLength) * SPRING_RATE - suspensionVelocity * DAMPER_RATE,
      0,
      10_000,
    );
    this.body.addForceAtPoint(vec(this.up.clone().multiplyScalar(suspensionForce)), vec(this.point), true);
    wheel.normalLoad = suspensionForce;
    this.suspensionCompression[this.wheels.indexOf(wheel)] = compression;
    const profile = TERRAIN[this.terrainId];
    const sample = this.sampleSurface(this.point.x, this.point.z);
    const friction = profile.friction * sample;
    const rollingResistance = profile.rollingResistance;
    const maxGripTorque = friction * suspensionForce * WHEEL_RADIUS;
    wheel.mountMesh.position.copy(wheel.offset).setY(wheel.offset.y + 0.14);
    wheel.suspensionMesh.position.copy(wheel.offset).lerp(new THREE.Vector3(wheel.offset.x, wheel.offset.y - compression * 0.2, wheel.offset.z), 0.5);
    void previousCompression;
    void contactOffset;
    void dt;
    return {
      point: this.point.clone(),
      normal: this.hitNormal.clone(),
      forwardSpeed: 0,
      lateralSpeed: 0,
      normalLoad: suspensionForce,
      friction,
      rollingResistance,
      torqueCapacity: maxGripTorque,
      wheel,
    };
  }

  private distributeDriveTorque(totalTorque: number, contacts: (ContactState | null)[]): number[] {
    const result = [0, 0, 0, 0];
    const frontIndices = [0, 1];
    const rearIndices = [2, 3];
    const isFourWheel = this.driveline.fourWheelDrive || this.driveline.centerLock;
    const driven = isFourWheel ? [...frontIndices, ...rearIndices] : rearIndices;
    const axleCapacity = (indices: number[]) =>
      indices.reduce((sum, index) => sum + (contacts[index]?.torqueCapacity ?? 0), 0);

    const assignAxle = (indices: number[], torque: number, locked: boolean) => {
      const capacity = indices.map((index) => contacts[index]?.torqueCapacity ?? 0);
      if (locked) {
        const sum = capacity.reduce((total, value) => total + value, 0);
        if (sum <= 0) return;
        indices.forEach((index, i) => { result[index] = torque * capacity[i] / sum; });
        return;
      }
      const openCapacity = Math.min(...capacity);
      indices.forEach((index) => { result[index] = Math.sign(totalTorque) * Math.min(Math.abs(torque) / 2, openCapacity); });
    };

    if (!isFourWheel) {
      assignAxle(rearIndices, totalTorque, this.driveline.rearLock);
      return result;
    }
    if (this.driveline.centerLock) {
      assignAxle(frontIndices, totalTorque / 2, this.driveline.frontLock);
      assignAxle(rearIndices, totalTorque / 2, this.driveline.rearLock);
    } else {
      const frontCapacity = axleCapacity(frontIndices);
      const rearCapacity = axleCapacity(rearIndices);
      const weakestAxle = Math.min(frontCapacity, rearCapacity);
      assignAxle(frontIndices, totalTorque / 2, this.driveline.frontLock);
      assignAxle(rearIndices, totalTorque / 2, this.driveline.rearLock);
      if (weakestAxle <= 0) {
        result.fill(0);
      } else {
        for (const index of driven) result[index] = Math.sign(totalTorque) * Math.min(Math.abs(result[index]), weakestAxle / 2);
      }
    }
    return result;
  }

  private terrainSinkAt(point: THREE.Vector3): number {
    const profile = TERRAIN[this.terrainId];
    return profile.sink * (0.62 + this.sampleSurface(point.x, point.z) * 0.38);
  }

  private sampleSurface(x: number, z: number): number {
    const grain = Math.sin(x * 2.2 + Math.sin(z * 0.77)) * Math.cos(z * 1.6 + x * 0.31);
    let multiplier = 0.86 + (grain + 1) * 0.08;
    if (this.terrainId === "mud" && Math.sin(x * 0.23) * Math.cos(z * 0.17) > 0.35) multiplier *= 0.72;
    if (this.terrainId === "water" && Math.hypot(x, z) < 8) multiplier *= 0.78;
    return multiplier;
  }

  private bodyPosition(): THREE.Vector3 {
    const p = this.body.translation();
    return new THREE.Vector3(p.x, p.y, p.z);
  }

  private syncVisuals(_pose: RAPIER.Vector, _rotation: RAPIER.Rotation): void {
    const position = this.body.translation();
    const rotation = this.body.rotation();
    this.visual.position.set(position.x, position.y, position.z);
    this.chassis.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
    this.wheels.forEach((wheel) => {
      const mountPosition = wheel.offset.clone().applyQuaternion(this.chassis.quaternion);
      const direction = new THREE.Vector3(0, -1, 0).applyQuaternion(this.chassis.quaternion);
      const hit = this.world.castRayAndGetNormal(
        new RAPIER.Ray(
          { x: position.x + mountPosition.x, y: position.y + mountPosition.y, z: position.z + mountPosition.z },
          vec(direction),
        ),
        SUSPENSION_REST + SUSPENSION_TRAVEL + WHEEL_RADIUS,
        true,
        undefined,
        undefined,
        undefined,
        this.body,
      );
      let center: THREE.Vector3;
      if (hit) {
        const suspensionLength = bounded(hit.timeOfImpact - WHEEL_RADIUS, 0.08, SUSPENSION_REST + SUSPENSION_TRAVEL);
        center = new THREE.Vector3(position.x, position.y, position.z).add(mountPosition).addScaledVector(direction, suspensionLength);
      } else {
        center = new THREE.Vector3(position.x, position.y, position.z).add(mountPosition).addScaledVector(direction, SUSPENSION_REST + SUSPENSION_TRAVEL);
      }
      wheel.wheelMesh.position.copy(center);
      this.tempQuat.setFromAxisAngle(this.up, wheel.steer);
      const spinQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), wheel.spin * 0.016);
      const axleQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
      wheel.wheelMesh.quaternion.copy(this.chassis.quaternion).multiply(this.tempQuat).multiply(spinQuat).multiply(axleQuat);
      const arm = wheel.suspensionMesh;
      arm.position.copy(wheel.offset);
      arm.position.y -= wheel.compression * 0.18;
      const mount = wheel.mountMesh;
      mount.position.copy(wheel.offset);
      mount.position.y += 0.13;
    });
  }

  private addCabin(): void {
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.72, 1.45), this.darkMaterial);
    cabin.position.set(0, 0.56, 0.17);
    cabin.castShadow = true;
    this.chassis.add(cabin);
    const glass = new THREE.MeshPhysicalMaterial({ color: "#93a799", metalness: 0.24, roughness: 0.16, transparent: true, opacity: 0.68 });
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.48, 0.035), glass);
    windshield.position.set(0, 0.58, -0.57);
    windshield.rotation.x = -0.2;
    this.chassis.add(windshield);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.12, 1.52), this.bodyMaterial);
    roof.position.set(0, 0.96, 0.15);
    roof.castShadow = true;
    this.chassis.add(roof);
    const lightMaterial = new THREE.MeshStandardMaterial({ color: "#e5e3bd", emissive: "#c5bd88", emissiveIntensity: 1.5 });
    for (const x of [-0.66, 0.66]) {
      const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.06), lightMaterial);
      headlight.position.set(x, 0.11, -1.7);
      this.chassis.add(headlight);
    }
  }

  private addBumpers(): void {
    const bumperMaterial = new THREE.MeshStandardMaterial({ color: "#282e27", metalness: 0.8, roughness: 0.33 });
    for (const z of [-1.77, 1.77]) {
      const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.12, 0.17, 0.22), bumperMaterial);
      bumper.position.set(0, -0.13, z);
      bumper.castShadow = true;
      this.chassis.add(bumper);
      for (const x of [-0.72, 0.72]) {
        const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.34, 8), bumperMaterial);
        bar.position.set(x, 0.01, z);
        bar.rotation.z = Math.PI / 2;
        this.chassis.add(bar);
      }
    }
  }

  private addWheelArches(): void {
    const archMaterial = new THREE.MeshStandardMaterial({ color: "#313b2c", roughness: 0.72 });
    for (const x of [-0.96, 0.96]) {
      for (const z of [-1.14, 1.14]) {
        const arch = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.48, 0.9), archMaterial);
        arch.position.set(x, -0.12, z);
        this.chassis.add(arch);
      }
    }
  }

  private addWheels(): void {
    const wheelPositions = [
      { x: -0.99, y: -0.22, z: -1.13, front: true, left: true },
      { x: 0.99, y: -0.22, z: -1.13, front: true, left: false },
      { x: -0.99, y: -0.22, z: 1.13, front: false, left: true },
      { x: 0.99, y: -0.22, z: 1.13, front: false, left: false },
    ];
    wheelPositions.forEach((position, index) => {
      const wheelGroup = new THREE.Group();
      const tyre = new THREE.Mesh(new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.3, 24), this.tyreMaterial);
      tyre.castShadow = true;
      tyre.receiveShadow = true;
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.32, 12), this.suspensionMaterial);
      hub.castShadow = true;
      const treadMaterial = new THREE.MeshStandardMaterial({ color: "#272b25", roughness: 0.95 });
      for (let tread = 0; tread < 10; tread++) {
        const block = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.07, 0.08), treadMaterial);
        block.position.set(0, Math.sin(tread * Math.PI / 5) * 0.34, Math.cos(tread * Math.PI / 5) * 0.34);
        wheelGroup.add(block);
      }
      wheelGroup.add(tyre, hub);
      this.scene.add(wheelGroup);
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.45, 10), this.suspensionMaterial);
      const mount = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.09, 10), this.darkMaterial);
      this.chassis.add(strut, mount);
      this.wheels.push({
        name: `wheel-${index}`,
        offset: new THREE.Vector3(position.x, position.y, position.z),
        front: position.front,
        left: position.left,
        spin: 0,
        steer: 0,
        compression: 0,
        normalLoad: 0,
        friction: 0,
        contact: false,
        wheelMesh: wheelGroup,
        tyre,
        hub,
        suspensionMesh: strut,
        mountMesh: mount,
      });
    });
  }
}

export function terrainHeight(id: TerrainId, x: number, z: number): number {
  const profile = TERRAIN[id];
  const broad = Math.sin(x * 0.17 + z * 0.08) * Math.cos(z * 0.14 - x * 0.06);
  const fine = Math.sin(x * 0.71 + z * 0.35) * Math.cos(z * 0.57 - x * 0.32);
  const ridge = Math.sin((x + z * 0.28) * 0.38) * Math.sin((x - z * 0.2) * 0.27);
  let height = profile.roughness * (broad * 0.42 + fine * 0.14 + ridge * 0.18);
  height += Math.sin(x * 1.5 + z * 0.7) * Math.cos(z * 1.1) * profile.roughness * 0.05;

  switch (id) {
    case "rock":
      height += Math.max(0, Math.sin(x * 0.8 + z * 0.19) * Math.cos(z * 0.54 - x * 0.3)) * 0.48;
      height += Math.sin(x * 2.7 + z * 2.1) * 0.04;
      break;
    case "mud":
      height -= Math.max(0, Math.sin(x * 0.22 + 1) * Math.cos(z * 0.18 - 0.5)) * 0.38;
      break;
    case "sand":
      height += Math.sin(x * 0.25 + z * 0.19) * Math.cos(x * 0.17 - z * 0.24) * 1.25;
      break;
    case "forest":
      height += Math.max(0, Math.sin(x * 0.92 + z * 0.55) * Math.cos(z * 1.13)) * 0.24;
      height += Math.max(0, 1 - Math.abs(Math.sin(x * 0.52 + z * 0.28))) * 0.18;
      break;
    case "gravel":
      height += Math.max(-1, Math.min(1, -z / 40)) * 5.2;
      height += Math.sin(x * 0.19 + z * 0.1) * 0.85;
      break;
    case "ruts":
      height -= Math.exp(-((Math.abs(x) - 1.05) ** 2) / 0.16) * 0.48;
      height += Math.max(0, Math.cos(x * 1.5 + z * 0.24)) * 0.3;
      break;
    case "water":
      height *= 0.18;
      height -= Math.max(0, 1 - Math.hypot(x, z) / 14) * 0.16;
      break;
    case "hill":
      height += Math.max(0, Math.min(1, -z / 38)) * 12.5;
      height += Math.sin(x * 0.19 + z * 0.08) * 0.65;
      break;
  }
  const spawnBlend = bounded((Math.hypot(x, z) - 5) / 5, 0, 1);
  return height * spawnBlend;
}

function gearForAbsoluteSpeed(speedMps: number): Gear {
  const speedKph = speedMps * 3.6;
  if (speedKph < 13) return "1";
  if (speedKph < 25) return "2";
  if (speedKph < 42) return "3";
  if (speedKph < 62) return "4";
  return "5";
}

class EngineAudio {
  private context?: AudioContext;
  private engine?: OscillatorNode;
  private engineGain?: GainNode;
  private tire?: OscillatorNode;
  private tireGain?: GainNode;

  update(rpm: number, throttle: number, slip: number, terrain: TerrainId): void {
    if (!this.context) {
      const AudioContextConstructor = window.AudioContext;
      if (!AudioContextConstructor) return;
      this.context = new AudioContextConstructor();
      this.engine = this.context.createOscillator();
      this.engine.type = "sawtooth";
      this.engineGain = this.context.createGain();
      this.engineGain.gain.value = 0;
      this.engine.connect(this.engineGain).connect(this.context.destination);
      this.engine.start();
      this.tire = this.context.createOscillator();
      this.tire.type = "triangle";
      this.tire.frequency.value = 230;
      this.tireGain = this.context.createGain();
      this.tireGain.gain.value = 0;
      this.tire.connect(this.tireGain).connect(this.context.destination);
      this.tire.start();
    }
    if (this.context.state === "suspended") void this.context.resume();
    if (this.engine && this.engineGain) {
      this.engine.frequency.setTargetAtTime(28 + rpm / 60 * 2, this.context.currentTime, 0.08);
      this.engineGain.gain.setTargetAtTime(0.008 + throttle * 0.025, this.context.currentTime, 0.1);
    }
    if (this.tire && this.tireGain) {
      const terrainNoise = terrain === "gravel" || terrain === "rock" ? 1 : 0.6;
      this.tireGain.gain.setTargetAtTime(bounded(slip - 0.18, 0, 1) * 0.018 * terrainNoise, this.context.currentTime, 0.08);
    }
  }

  dispose(): void {
    void this.context?.close();
  }
}
