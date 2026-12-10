import { describe, expect, it } from "vitest";
import { canSelectGear, engineTorque, gearForSpeed } from "./driveline";

describe("driveline behavior", () => {
  it("uses safe low-gear ratios and downshifts automatically with speed", () => {
    expect(gearForSpeed(3)).toBe("1");
    expect(gearForSpeed(6)).toBe("2");
    expect(gearForSpeed(8)).toBe("3");
    expect(gearForSpeed(12)).toBe("4");
    expect(gearForSpeed(18)).toBe("5");
  });

  it("rejects reverse at road speed and protects high-rpm shifts without clutch", () => {
    expect(canSelectGear(2, "R", 1, 900)).toBe(false);
    expect(canSelectGear(8, "2", 0, 4200)).toBe(false);
    expect(canSelectGear(8, "2", 0.8, 4200)).toBe(true);
    expect(canSelectGear(8, "N", 0, 4200)).toBe(true);
    expect(canSelectGear(0, "1", 0, 900)).toBe(false);
    expect(canSelectGear(0, "1", 1, 900)).toBe(true);
  });

  it("delivers no engine torque without throttle and a torque curve through the rev band", () => {
    expect(engineTorque(2200, 0)).toBe(0);
    expect(engineTorque(800, 1)).toBeGreaterThan(0);
    expect(engineTorque(3200, 1)).toBeGreaterThan(engineTorque(5600, 1));
  });
});
