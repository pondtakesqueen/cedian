// The app's cua-driver launch (vscode/contrib/cedian/common/computer.ts).
import { describe, expect, it } from "vitest";
import { computerSetting, driverLaunch } from "../vscode/contrib/cedian/common/computer";

describe("computer use setting", () => {
  it("is off unless desktop.computer.enabled is exactly true", () => {
    expect(computerSetting(undefined)).toEqual({ enabled: false });
    expect(computerSetting({ desktop: { computer: { enabled: "true" } } })).toEqual({ enabled: false });
    expect(computerSetting({ desktop: { computer: { enabled: true } } })).toEqual({ enabled: true });
  });
  it("takes a driver path only when it is absolute", () => {
    expect(computerSetting({ desktop: { computer: { enabled: true, driver: "/opt/cua-driver" } } }).driver).toBe("/opt/cua-driver");
    expect(computerSetting({ desktop: { computer: { enabled: true, driver: "cua-driver" } } }).driver).toBeUndefined();
  });
});

describe("driver launch", () => {
  it("serves embedded on the socket, with telemetry and update checks off and the app as its parent", () => {
    const { args, env } = driverLaunch("/s/cua-driver.sock", "/s", 42);
    expect(args).toEqual(["serve", "--embedded", "--socket", "/s/cua-driver.sock"]);
    expect(env).toMatchObject({
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
      CUA_DRIVER_RS_UPDATE_CHECK: "0",
      CUA_DRIVER_PARENT_LIVENESS_STDIN: "1",
      CUA_DRIVER_EMBEDDED_HOST_PID: "42",
    });
  });
});
