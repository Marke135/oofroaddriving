export type TerrainId = "rock" | "mud" | "sand" | "forest" | "gravel" | "ruts" | "water" | "hill";
export type Gear = "R" | "N" | "1" | "2" | "3" | "4" | "5";
export type AutoGear = "P" | "R" | "N" | "D";

export interface TerrainProfile {
  label: string;
  friction: number;
  rollingResistance: number;
  sink: number;
  roughness: number;
  slope: number;
  color: string;
}

export const TERRAIN: Record<TerrainId, TerrainProfile> = {
  rock: { label: "КАМЕНЬ / ГРЕБЕНЬ", friction: 0.88, rollingResistance: 0.11, sink: 0, roughness: 0.5, slope: 0.12, color: "#686d5c" },
  mud: { label: "ГРЯЗЬ / БОЛОТО", friction: 0.36, rollingResistance: 0.14, sink: 0.16, roughness: 0.24, slope: 0.07, color: "#4b4937" },
  sand: { label: "ПЕСОК / ДЮНЫ", friction: 0.58, rollingResistance: 0.18, sink: 0.22, roughness: 0.36, slope: 0.15, color: "#aa8954" },
  forest: { label: "ЛЕСНАЯ ТРАССА", friction: 0.72, rollingResistance: 0.07, sink: 0.03, roughness: 0.5, slope: 0.1, color: "#485842" },
  gravel: { label: "ГРАВИЙ / СКЛОН", friction: 0.62, rollingResistance: 0.1, sink: 0.01, roughness: 0.42, slope: 0.18, color: "#767467" },
  ruts: { label: "ГЛУБОКИЕ КОЛЕИ", friction: 0.56, rollingResistance: 0.14, sink: 0.08, roughness: 0.72, slope: 0.08, color: "#574d3c" },
  water: { label: "ВОДНЫЙ БРОД", friction: 0.44, rollingResistance: 0.09, sink: 0.02, roughness: 0.2, slope: 0.04, color: "#465b4d" },
  hill: { label: "КРУТОЙ ПОДЪЁМ", friction: 0.75, rollingResistance: 0.14, sink: 0, roughness: 0.32, slope: 0.34, color: "#66705a" },
};

export const GEAR_RATIO: Record<Gear, number> = {
  R: -3.2,
  N: 0,
  "1": 3.45,
  "2": 2.18,
  "3": 1.48,
  "4": 1.0,
  "5": 0.78,
};

export const FINAL_DRIVE = 4.1;
export const LOW_RANGE_RATIO = 2.65;

export function engineTorque(rpm: number, throttle: number): number {
  const normalizedRpm = Math.max(0, Math.min(1, (rpm - 800) / (5600 - 800)));
  const curve = 0.5 + 0.58 * Math.sin(normalizedRpm * Math.PI) - 0.2 * normalizedRpm;
  return Math.max(0, 360 * curve * throttle);
}

export function gearForSpeed(speedMps: number): Gear {
  const speedKph = Math.abs(speedMps) * 3.6;
  if (speedKph < 13) return "1";
  if (speedKph < 25) return "2";
  if (speedKph < 42) return "3";
  if (speedKph < 62) return "4";
  return "5";
}

export function canSelectGear(speedMps: number, requested: Gear, clutch: number, rpm: number): boolean {
  if (requested === "N") return true;
  const speedKph = Math.abs(speedMps) * 3.6;
  if (requested === "R" && speedKph > 3) return false;
  if (clutch < 0.3 && rpm > 700) return false;
  if (requested !== "R" && speedKph > 4 && clutch < 0.35 && rpm > 1_800) return false;
  return true;
}

export function bounded(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
