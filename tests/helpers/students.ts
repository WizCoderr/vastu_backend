import { randomBytes } from "node:crypto";
import type { TestHttpClient } from "./http";

export type TestDevice = { platform: "web" | "app"; deviceId: string; deviceName?: string };

export function newDevice(platform: "web" | "app", deviceName?: string): TestDevice {
  return { platform, deviceId: randomBytes(16).toString("hex"), deviceName };
}

/** Registers a fresh student on the given device and returns its tokens. */
export async function registerStudent(client: TestHttpClient, device = newDevice("web", "Test browser")) {
  const email = `device-test-${Date.now()}-${randomBytes(3).toString("hex")}@example.com`;
  const password = "secret123";
  const res = await client.request("POST", "/auth/register", {
    body: { email, password, name: "Device Test", phoneNumber: "9876543210", device },
  });
  if (res.status !== 201) {
    throw new Error(`register failed: ${res.status} ${await res.text()}`);
  }
  const body = (await res.json()) as {
    data: { token: string; refreshToken: string; user: { id: string } };
  };
  return { email, password, device, ...body.data };
}
