import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import "./styles.css";
import { bounded, canSelectGear, type AutoGear, type Gear, type TerrainId, TERRAIN } from "./driveline";
import { OffRoadVehicle, terrainHeight, type VehicleTelemetry } from "./vehicle";

const app = document.querySelector<HTMLElement>("#app")!;
const worldElement = document.querySelector<HTMLElement>("#world")!;
const menu = document.querySelector<HTMLElement>("#menu")!;
const toast = document.querySelector<HTMLElement>("#toast")!;
const terrainSelect = document.querySelector<HTMLSelectElement>("#terrain-select")!;
const menuTransmission = document.querySelector<HTMLSelectElement>("#menu-transmission")!;
const qualitySelect = document.querySelector<HTMLSelectElement>("#quality-select")!;
const ui = {
  speed: document.querySelector<HTMLElement>("#speed")!,
  rpm: document.querySelector<HTMLElement>("#rpm")!,
  rpmMeter: document.querySelector<HTMLElement>("#rpm-meter")!,
  gear: document.querySelector<HTMLElement>("#gear-display")!,
  angle: document.querySelector<HTMLElement>("#angle")!,
  driveMode: document.querySelector<HTMLElement>("#drive-mode")!,
  rangeMode: document.querySelector<HTMLElement>("#range-mode")!,
  stuck: document.querySelector<HTMLElement>("#stuck-state")!,
  surface: document.querySelector<HTMLElement>("#surface-label")!,
  throttle: document.querySelector<HTMLInputElement>("#throttle")!,
  brake: document.querySelector<HTMLInputElement>("#brake")!,
  clutch: document.querySelector<HTMLInputElement>("#clutch")!,
  steering: document.querySelector<HTMLInputElement>("#steering")!,
  throttleValue: document.querySelector<HTMLElement>("#throttle-value")!,
  brakeValue: document.querySelector<HTMLElement>("#brake-value")!,
  clutchValue: document.querySelector<HTMLElement>("#clutch-value")!,
  transmissionMode: document.querySelector<HTMLElement>("#transmission-mode")!,
  clutchControl: document.querySelector<HTMLElement>("#clutch-control")!,
  gearButtons: document.querySelector<HTMLElement>("#gear-buttons")!,
  autoButtons: document.querySelector<HTMLElement>("#auto-buttons")!,
  modeButton: document.querySelector<HTMLButtonElement>("#mode-button")!,
  toggles: {
    drive: document.querySelector<HTMLElement>("#fourwd-state")!,
    frontLock: document.querySelector<HTMLElement>("#front-lock-state")!,
    rearLock: document.querySelector<HTMLElement>("#rear-lock-state")!,
    centerLock: document.querySelector<HTMLElement>("#center-lock-state")!,
    lowRange: document.querySelector<HTMLElement>("#low-range-state")!,
  },
};

const scene = new THREE.Scene();
scene.background = new THREE.Color("#aebba8");
scene.fog = new THREE.Fog("#b1baa4", 40, 145);
const camera = new THREE.PerspectiveCamera(54, innerWidth / innerHeight, 0.1, 260);
camera.position.set(6, 4.1, 7);
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.7));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
worldElement.append(renderer.domElement);

scene.add(new THREE.HemisphereLight("#dce8d2", "#525447", 2.3));
const sun = new THREE.DirectionalLight("#fff1d2", 3.1);
sun.position.set(-24, 35, -18);
sun.castShadow = true;
sun.shadow.mapSize.set(1536, 1536);
sun.shadow.camera.left = -34;
sun.shadow.camera.right = 34;
sun.shadow.camera.top = 34;
sun.shadow.camera.bottom = -34;
sun.shadow.normalBias = 0.035;
scene.add(sun);

let world: RAPIER.World;
let terrainBody: RAPIER.RigidBody | undefined;
let terrainMesh: THREE.Mesh | undefined;
let props: Array<{ body: RAPIER.RigidBody; mesh: THREE.Object3D }> = [];
let terrainId: TerrainId = "rock";
let vehicle!: OffRoadVehicle;
let lastTelemetry: VehicleTelemetry;
let accumulator = 0;
let lastFrame = 0;
let toastTimer = 0;
let cameraMode = 0;
let cameraYaw = Math.PI / 4;
let cameraDistance = 7.5;
let pointerStart: { x: number; y: number } | undefined;
let menuIsOpen = true;
let running = false;
let quality: "high" | "balanced" | "performance" = "balanced";
const pressedKeys = new Set<string>();
const cameraTarget = new THREE.Vector3();
const desiredCamera = new THREE.Vector3();
const cameraOffset = new THREE.Vector3();
const terrainMaterials: Record<TerrainId, THREE.MeshStandardMaterial> = {
  rock: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.03 }),
  mud: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }),
  sand: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }),
  forest: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 }),
  gravel: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.98, metalness: 0 }),
  ruts: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }),
  water: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 }),
  hill: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 }),
};

function createTerrain(id: TerrainId): void {
  if (terrainWater) {
    scene.remove(terrainWater);
    terrainWater.geometry.dispose();
    if (Array.isArray(terrainWater.material)) terrainWater.material.forEach((material) => material.dispose());
    else terrainWater.material.dispose();
    terrainWater = undefined;
  }
  if (terrainBody) world.removeRigidBody(terrainBody);
  if (terrainMesh) {
    scene.remove(terrainMesh);
    terrainMesh.geometry.dispose();
  }
  props.forEach(({ body, mesh }) => {
    world.removeRigidBody(body);
    scene.remove(mesh);
  });
  props = [];
  terrainId = id;

  const segments = quality === "performance" ? 64 : quality === "high" ? 112 : 84;
  const size = 112;
  const step = size / segments;
  const vertices = new Float32Array((segments + 1) * (segments + 1) * 3);
  const colors = new Float32Array(vertices.length);
  const indices = new Uint32Array(segments * segments * 6);
  const baseColor = new THREE.Color(TERRAIN[id].color);
  const highColor = new THREE.Color(id === "sand" ? "#d3b377" : id === "mud" ? "#776b4c" : "#979782");
  let vertex = 0;
  for (let z = 0; z <= segments; z++) {
    for (let x = 0; x <= segments; x++) {
      const worldX = x * step - size / 2;
      const worldZ = z * step - size / 2;
      const height = terrainHeight(id, worldX, worldZ);
      vertices[vertex] = worldX;
      vertices[vertex + 1] = height;
      vertices[vertex + 2] = worldZ;
      const variation = bounded((height + 1.2) / 8 + (Math.sin(worldX * 0.7) * Math.cos(worldZ * 0.41) + 1) * 0.045, 0, 0.54);
      const color = baseColor.clone().lerp(highColor, variation);
      colors[vertex] = color.r;
      colors[vertex + 1] = color.g;
      colors[vertex + 2] = color.b;
      vertex += 3;
    }
  }
  let face = 0;
  for (let z = 0; z < segments; z++) {
    for (let x = 0; x < segments; x++) {
      const a = z * (segments + 1) + x;
      const b = a + 1;
      const c = a + segments + 1;
      const d = c + 1;
      indices[face++] = a; indices[face++] = c; indices[face++] = b;
      indices[face++] = b; indices[face++] = c; indices[face++] = d;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  terrainMesh = new THREE.Mesh(geometry, terrainMaterials[id]);
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);
  terrainBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices).setFriction(0.8).setRestitution(0), terrainBody);

  if (id === "water") {
    const water = new THREE.Mesh(
      new THREE.CircleGeometry(13, 48),
      new THREE.MeshPhysicalMaterial({ color: "#607f7d", roughness: 0.24, metalness: 0.08, transparent: true, opacity: 0.65 }),
    );
    water.rotation.x = -Math.PI / 2;
    water.position.set(0, -0.02, -1.5);
    water.scale.set(1, 0.72, 1);
    scene.add(water);
    terrainWater = water;
  }
  addTerrainProps(id);
  vehicle.setTerrain(id);
  vehicle.reset(terrainHeight(id, 0, 0) + 1.35);
  ui.throttle.value = "0";
  ui.brake.value = "0";
  ui.clutch.value = vehicle.driveline.automatic ? "0" : "100";
  ui.steering.value = "0";
  ui.surface.textContent = TERRAIN[id].label;
}

let terrainWater: THREE.Mesh | undefined;

function addTerrainProps(id: TerrainId): void {
  let seed = 1347;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const rockMaterial = new THREE.MeshStandardMaterial({ color: id === "sand" ? "#967849" : id === "mud" ? "#494636" : "#626756", roughness: 0.96 });
  const treeMaterial = new THREE.MeshStandardMaterial({ color: "#334a32", roughness: 0.96 });
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: "#514535", roughness: 0.98 });
  for (let i = 0; i < 38; i++) {
    const x = (random() - 0.5) * 74;
    const z = (random() - 0.5) * 74;
    if (Math.abs(x) < 3.7 && Math.abs(z) < 8) continue;
    const groundY = terrainHeight(id, x, z);
    if (id === "forest" && i % 2 === 0) {
      const height = 3.4 + random() * 2.7;
      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.28, height, 7), trunkMaterial);
      trunk.position.y = height / 2;
      trunk.castShadow = true;
      tree.add(trunk);
      for (let layer = 0; layer < 3; layer++) {
        const crown = new THREE.Mesh(new THREE.ConeGeometry(1.05 - layer * 0.18, 1.55, 8), treeMaterial);
        crown.position.y = height * 0.5 + layer * 0.85 + 0.55;
        crown.castShadow = true;
        tree.add(crown);
      }
      tree.position.set(x, groundY, z);
      scene.add(tree);
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, groundY + height * 0.4, z));
      world.createCollider(RAPIER.ColliderDesc.cylinder(height * 0.4, 0.22).setFriction(0.9), body);
      props.push({ body, mesh: tree });
      continue;
    }
    if (id === "water" && Math.hypot(x, z + 1.5) < 13) continue;
    const radius = 0.36 + random() * (id === "rock" ? 1.25 : 0.75);
    const rock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(radius, 0),
      rockMaterial,
    );
    rock.scale.set(1 + random() * 0.7, 0.58 + random() * 0.35, 1 + random() * 0.8);
    rock.position.set(x, groundY + radius * 0.28, z);
    rock.rotation.set(random() * 0.2, random() * Math.PI, random() * 0.2);
    rock.castShadow = true;
    rock.receiveShadow = true;
    scene.add(rock);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, groundY + radius * 0.24, z));
    world.createCollider(RAPIER.ColliderDesc.ball(radius * 0.75).setFriction(0.85).setRestitution(0.02), body);
    props.push({ body, mesh: rock });
  }

  const markerMaterial = new THREE.MeshStandardMaterial({ color: "#c5e87a", emissive: "#738c36", emissiveIntensity: 0.7 });
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4;
    const distance = 17 + (i % 3) * 3;
    const x = Math.sin(angle) * distance;
    const z = Math.cos(angle) * distance;
    const beacon = new THREE.Group();
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.2, 6), markerMaterial);
    post.position.y = 0.6;
    const cap = new THREE.Mesh(new THREE.OctahedronGeometry(0.15), markerMaterial);
    cap.position.y = 1.25;
    beacon.add(post, cap);
    beacon.position.set(x, terrainHeight(id, x, z), z);
    scene.add(beacon);
    props.push({ body: world.createRigidBody(RAPIER.RigidBodyDesc.fixed()), mesh: beacon });
  }
}

function setupVehicle(): void {
  vehicle = new OffRoadVehicle(world, scene, 1.35);
  vehicle.driveline.gear = "1";
  createTerrain("rock");
  syncDrivelineUi();
}

function updateCamera(dt: number): void {
  const bodyPosition = vehicle.body.translation();
  const bodyRotation = vehicle.body.rotation();
  cameraTarget.set(bodyPosition.x, bodyPosition.y + 0.45, bodyPosition.z);
  const rotation = new THREE.Quaternion(bodyRotation.x, bodyRotation.y, bodyRotation.z, bodyRotation.w);
  if (cameraMode === 1) {
    const local = new THREE.Vector3(0, 1.18, -0.08).applyQuaternion(rotation);
    desiredCamera.copy(cameraTarget).add(local);
    const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(rotation);
    camera.position.lerp(desiredCamera, 1 - Math.exp(-dt * 9));
    camera.lookAt(desiredCamera.clone().add(direction.multiplyScalar(12)));
    return;
  }
  if (cameraMode === 2) {
    cameraOffset.set(6.6, 2.4, 0).applyQuaternion(rotation);
    desiredCamera.copy(cameraTarget).add(cameraOffset);
  } else {
    cameraOffset.set(Math.sin(cameraYaw) * cameraDistance, 2.55 + cameraDistance * 0.13, Math.cos(cameraYaw) * cameraDistance);
    desiredCamera.copy(cameraTarget).add(cameraOffset);
  }
  camera.position.lerp(desiredCamera, 1 - Math.exp(-dt * 4.5));
  camera.lookAt(cameraTarget);
}

function applyKeyboardControls(): void {
  const forward = pressedKeys.has("w") || pressedKeys.has("arrowup");
  const backward = pressedKeys.has("s") || pressedKeys.has("arrowdown");
  const left = pressedKeys.has("a") || pressedKeys.has("arrowleft");
  const right = pressedKeys.has("d") || pressedKeys.has("arrowright");
  const steering = (right ? 1 : 0) - (left ? 1 : 0);
  vehicle.controls.throttle = forward ? 1 : Number(ui.throttle.value) / 100;
  vehicle.controls.brake = backward ? 0.85 : Number(ui.brake.value) / 100;
  vehicle.controls.clutch = pressedKeys.has("shift") ? 1 : Number(ui.clutch.value) / 100;
  vehicle.controls.steering = left || right ? steering : Number(ui.steering.value) / 100;
  ui.throttleValue.textContent = `${Math.round(vehicle.controls.throttle * 100)}%`;
  ui.brakeValue.textContent = `${Math.round(vehicle.controls.brake * 100)}%`;
  ui.clutchValue.textContent = `${Math.round(vehicle.controls.clutch * 100)}%`;
}

function updateTelemetry(telemetry: VehicleTelemetry): void {
  ui.speed.textContent = String(telemetry.speedKph);
  ui.rpm.textContent = String(telemetry.rpm);
  ui.rpmMeter.style.width = `${bounded(telemetry.rpm / 5_800 * 100, 8, 100)}%`;
  ui.gear.textContent = telemetry.gear;
  ui.angle.textContent = `${Math.round(telemetry.pitch)}° / ${Math.round(telemetry.roll)}°`;
  ui.stuck.textContent = telemetry.engineStalled ? "STALLED" : telemetry.stuck ? "WHEELSPIN" : `${telemetry.groundedWheels}/4 WHEELS`;
  ui.stuck.style.color = telemetry.engineStalled || telemetry.stuck ? "#ef846e" : "";
  ui.stuck.title = `Высота кузова ${telemetry.height.toFixed(2)} м · вертикальная скорость ${telemetry.verticalSpeed.toFixed(1)} м/с`;
  ui.rpmMeter.style.background = telemetry.rpm > 4_900 ? "#ef846e" : "";
  const wheels = [...document.querySelectorAll<HTMLElement>(".suspension-indicator")];
  wheels.forEach((element, index) => {
    element.style.width = `${Math.max(5, telemetry.suspension[index] ?? 0)}%`;
    element.title = `${["FL", "FR", "RL", "RR"][index]}: ${telemetry.suspension[index] ?? 0}%`;
  });
}

function syncDrivelineUi(): void {
  const state = vehicle.driveline;
  setToggle("drive", state.fourWheelDrive, state.fourWheelDrive ? "ON" : "OFF");
  setToggle("frontLock", state.frontLock, state.frontLock ? "LOCKED" : "OPEN");
  setToggle("rearLock", state.rearLock, state.rearLock ? "LOCKED" : "OPEN");
  setToggle("centerLock", state.centerLock, state.centerLock ? "LOCKED" : "OPEN");
  setToggle("lowRange", state.lowRange, state.lowRange ? "4L" : "OFF");
  ui.driveMode.textContent = state.fourWheelDrive || state.centerLock ? "4WD" : "2WD";
  ui.rangeMode.textContent = state.lowRange ? "LOW" : "HIGH";
  ui.transmissionMode.textContent = state.automatic ? "AUTOMATIC" : "MANUAL";
  ui.clutchControl.classList.toggle("hidden", state.automatic);
  ui.gearButtons.classList.toggle("hidden", state.automatic);
  ui.autoButtons.classList.toggle("hidden", !state.automatic);
  ui.modeButton.textContent = `SWITCH TO ${state.automatic ? "MANUAL" : "AUTO"}`;
  document.querySelectorAll<HTMLButtonElement>("[data-gear]").forEach((button) => {
    button.classList.toggle("active", button.dataset.gear === state.gear);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-auto]").forEach((button) => {
    button.classList.toggle("active", button.dataset.auto === state.autoGear);
  });
}

function setToggle(name: keyof typeof ui.toggles, active: boolean, text: string): void {
  ui.toggles[name].textContent = text;
  ui.toggles[name].closest(".toggle-control")?.classList.toggle("active", active);
}

function showToast(message: string): void {
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 1_800);
}

function setMenu(open: boolean): void {
  menuIsOpen = open;
  menu.classList.toggle("hidden", !open);
}

function setTransmission(automatic: boolean): void {
  vehicle.driveline.automatic = automatic;
  if (automatic) {
    vehicle.driveline.autoGear = "D";
    vehicle.controls.clutch = 0;
    ui.clutch.value = "0";
  } else {
    vehicle.driveline.gear = "1";
    vehicle.controls.clutch = 1;
    ui.clutch.value = "100";
  }
  syncDrivelineUi();
}

function setQualitySetting(value: string): void {
  quality = value === "high" || value === "performance" ? value : "balanced";
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality === "high" ? 2 : quality === "performance" ? 1 : 1.5));
  renderer.shadowMap.enabled = quality !== "performance";
  renderer.shadowMap.type = quality === "high" ? THREE.PCFSoftShadowMap : THREE.BasicShadowMap;
  renderer.setSize(innerWidth, innerHeight);
  if (terrainBody) createTerrain(terrainId);
}

document.querySelector("#menu-button")?.addEventListener("click", () => setMenu(true));
document.querySelector("#close-menu")?.addEventListener("click", () => setMenu(false));
document.querySelector("#start-button")?.addEventListener("click", () => {
  setTransmission(menuTransmission.value === "automatic");
  setQualitySetting(qualitySelect.value);
  const selected = terrainSelect.value as TerrainId;
  if (selected !== terrainId) createTerrain(selected);
  setMenu(false);
  if (!running) startLoop();
  vehicle.driveline.automatic ? vehicle.driveline.autoGear = "D" : vehicle.driveline.gear = "1";
  syncDrivelineUi();
});
document.querySelector("#reset-button")?.addEventListener("click", () => {
  resetVehicle();
  setMenu(false);
  showToast("АВТОМОБИЛЬ ВОЗВРАЩЁН НА ТРАССУ");
});
ui.modeButton.addEventListener("click", () => setTransmission(!vehicle.driveline.automatic));
terrainSelect.addEventListener("change", () => createTerrain(terrainSelect.value as TerrainId));
menuTransmission.addEventListener("change", () => setTransmission(menuTransmission.value === "automatic"));
qualitySelect.addEventListener("change", () => setQualitySetting(qualitySelect.value));

ui.gearButtons.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-gear]");
  if (!button) return;
  const requested = button.dataset.gear as Gear;
  const speed = vehicle.body.linvel();
  if (!canSelectGear(Math.hypot(speed.x, speed.y, speed.z), requested, vehicle.controls.clutch, vehicle.rpm)) {
    showToast(requested === "R" ? "ОСТАНОВИТЕСЬ ПЕРЕД ВКЛЮЧЕНИЕМ ЗАДНЕЙ" : "ДЛЯ ПЕРЕКЛЮЧЕНИЯ ВЫЖМИТЕ СЦЕПЛЕНИЕ");
    return;
  }
  if (vehicle.shiftTo(requested)) syncDrivelineUi();
  else showToast("НЕВОЗМОЖНО ВКЛЮЧИТЬ ПЕРЕДАЧУ НА ЭТОЙ СКОРОСТИ");
});
ui.autoButtons.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-auto]");
  if (!button) return;
  const requested = button.dataset.auto as AutoGear;
  const speed = vehicle.body.linvel();
  if ((requested === "P" || requested === "R") && Math.hypot(speed.x, speed.z) * 3.6 > 3) {
    showToast("СНАЧАЛА ПОЛНОСТЬЮ ОСТАНОВИТЕСЬ");
    return;
  }
  vehicle.driveline.autoGear = requested;
  syncDrivelineUi();
});

document.querySelector(".transmission-panel")?.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-toggle]");
  if (!button) return;
  const toggle = button.dataset.toggle as "drive" | "frontLock" | "rearLock" | "centerLock" | "lowRange";
  const state = vehicle.driveline;
  if (toggle === "lowRange" && !state.lowRange && Math.hypot(vehicle.body.linvel().x, vehicle.body.linvel().z) * 3.6 > 8) {
    showToast("ВКЛЮЧАЙТЕ ПОНИЖАЮЩУЮ ПЕРЕДАЧУ ПРИ СКОРОСТИ ДО 8 КМ/Ч");
    return;
  }
  switch (toggle) {
    case "drive": state.fourWheelDrive = !state.fourWheelDrive; break;
    case "frontLock": state.frontLock = !state.frontLock; break;
    case "rearLock": state.rearLock = !state.rearLock; break;
    case "centerLock":
      state.centerLock = !state.centerLock;
      if (state.centerLock) state.fourWheelDrive = true;
      break;
    case "lowRange": state.lowRange = !state.lowRange; break;
  }
  syncDrivelineUi();
});

for (const input of [ui.throttle, ui.brake, ui.clutch, ui.steering]) {
  input.addEventListener("input", () => applyKeyboardControls());
}

window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(key)) event.preventDefault();
  if (key === "escape") setMenu(!menuIsOpen);
  if (key === "v") {
    cameraMode = (cameraMode + 1) % 4;
    showToast(["КАМЕРА: СЛЕДОВАНИЕ", "КАМЕРА: КАБИНА", "КАМЕРА: СБОКУ", "КАМЕРА: СВОБОДНАЯ"][cameraMode]);
  }
  if (key === "r") {
    resetVehicle();
  }
  if (key === "q" && !vehicle.driveline.automatic) shiftBy(-1);
  if (key === "e" && !vehicle.driveline.automatic) shiftBy(1);
  if (key === "x" && !vehicle.driveline.automatic) {
    if (vehicle.shiftTo("R")) syncDrivelineUi();
    else showToast("ОСТАНОВИТЕСЬ ПЕРЕД ВКЛЮЧЕНИЕМ ЗАДНЕЙ");
  }
  if (key === "1") toggleDriveline("drive");
  if (key === "2") toggleDriveline("frontLock");
  if (key === "3") toggleDriveline("rearLock");
  if (key === "4") toggleDriveline("centerLock");
  if (key === "5") toggleDriveline("lowRange");
  pressedKeys.add(key);
});
window.addEventListener("keyup", (event) => pressedKeys.delete(event.key.toLowerCase()));
window.addEventListener("blur", () => pressedKeys.clear());
window.addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

renderer.domElement.addEventListener("pointerdown", (event) => {
  pointerStart = { x: event.clientX, y: event.clientY };
  renderer.domElement.setPointerCapture(event.pointerId);
});
renderer.domElement.addEventListener("pointermove", (event) => {
  if (!pointerStart || (cameraMode !== 3 && !event.buttons)) return;
  cameraYaw -= (event.clientX - pointerStart.x) * 0.006;
  cameraDistance = bounded(cameraDistance + (event.clientY - pointerStart.y) * 0.025, 3.5, 15);
  pointerStart = { x: event.clientX, y: event.clientY };
});
renderer.domElement.addEventListener("pointerup", () => { pointerStart = undefined; });

function toggleDriveline(toggle: "drive" | "frontLock" | "rearLock" | "centerLock" | "lowRange"): void {
  const state = vehicle.driveline;
  if (toggle === "lowRange" && !state.lowRange && Math.hypot(vehicle.body.linvel().x, vehicle.body.linvel().z) * 3.6 > 8) {
    showToast("ПОНИЖАЮЩАЯ ПЕРЕДАЧА: ОСТАНОВИТЕСЬ ИЛИ ЗАМЕДЛИТЕСЬ");
    return;
  }
  if (toggle === "drive") state.fourWheelDrive = !state.fourWheelDrive;
  if (toggle === "frontLock") state.frontLock = !state.frontLock;
  if (toggle === "rearLock") state.rearLock = !state.rearLock;
  if (toggle === "centerLock") {
    state.centerLock = !state.centerLock;
    if (state.centerLock) state.fourWheelDrive = true;
  }
  if (toggle === "lowRange") state.lowRange = !state.lowRange;
  syncDrivelineUi();
}

function shiftBy(direction: -1 | 1): void {
  const order: Gear[] = ["R", "N", "1", "2", "3", "4", "5"];
  const index = order.indexOf(vehicle.driveline.gear);
  const next = order[bounded(index + direction, 0, order.length - 1)];
  if (vehicle.shiftTo(next)) syncDrivelineUi();
  else showToast("НЕВОЗМОЖНО ПЕРЕКЛЮЧИТЬ ПЕРЕДАЧУ");
}

function resetVehicle(): void {
  vehicle.reset(terrainHeight(terrainId, 0, 0) + 1.35);
  vehicle.driveline.automatic ? vehicle.driveline.autoGear = "D" : vehicle.driveline.gear = "1";
  ui.throttle.value = "0";
  ui.brake.value = "0";
  ui.clutch.value = vehicle.driveline.automatic ? "0" : "100";
  ui.steering.value = "0";
  syncDrivelineUi();
}

function startLoop(): void {
  if (running) return;
  running = true;
  lastFrame = performance.now();
  requestAnimationFrame(animate);
}

function animate(now: number): void {
  const elapsed = Math.min((now - lastFrame) / 1000, 0.08);
  lastFrame = now;
  if (!menuIsOpen) {
    applyKeyboardControls();
    accumulator += elapsed;
    let steps = 0;
    while (accumulator >= 1 / 60 && steps < 5) {
      lastTelemetry = vehicle.update(1 / 60);
      accumulator -= 1 / 60;
      steps++;
    }
    if (lastTelemetry) updateTelemetry(lastTelemetry);
  }
  updateCamera(elapsed);
  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

async function initialize(): Promise<void> {
  await RAPIER.init();
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / 60;
  world.integrationParameters.numSolverIterations = 8;
  world.integrationParameters.numInternalPgsIterations = 2;
  setupVehicle();
  lastTelemetry = {
    speedKph: 0, rpm: 900, gear: "1", pitch: 0, roll: 0,
    suspension: [0, 0, 0, 0], groundedWheels: 0, stuck: false, engineStalled: false, slip: 0, height: 1.35, verticalSpeed: 0,
  };
  updateTelemetry(lastTelemetry);
  startLoop();
  app.dataset.ready = "true";
}

void initialize();
