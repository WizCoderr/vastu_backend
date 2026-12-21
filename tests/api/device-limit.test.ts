import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { TelegramService } from "../../src/notification/telegram.service";
import { handleDeviceRequestAction } from "../../src/device/device.telegram";
import app from "../../src/app";
import { createTestClient, type TestHttpClient } from "../helpers/http";
import { adminToken, authHeader } from "../helpers/tokens";
import { newDevice, registerStudent } from "../helpers/students";

const TIMEOUT = 30_000; // many round trips to the dev database

type Body = {
  success?: boolean;
  error?: string;
  code?: string;
  requestId?: string;
  data?: any;
};

describe("Device limit: 1 website + 1 app per student", () => {
  let client: TestHttpClient;
  const admin = authHeader(adminToken());

  beforeAll(async () => {
    client = await createTestClient(app);
  });

  afterAll(async () => {
    await client.close();
  });

  const login = async (email: string, password: string, device?: ReturnType<typeof newDevice>) => {
    const res = await client.request("POST", "/auth/login", { body: { email, password, device } });
    return { status: res.status, body: (await res.json()) as Body };
  };

  const me = async (token: string) => {
    const res = await client.request("GET", "/auth/me", { headers: authHeader(token) });
    return { status: res.status, body: (await res.json()) as Body };
  };

  test("full flow: same device ok, second browser needs approval, approval replaces old browser", async () => {
    const student = await registerStudent(client, newDevice("web", "Chrome on Mac"));
    const { email, password } = student;

    // Same browser can log in again, even after logout.
    await client.request("POST", "/api/student/logout", { headers: authHeader(student.token) });
    const again = await login(email, password, student.device);
    expect(again.status).toBe(200);
    const webToken = again.body.data.token as string;
    const webRefresh = again.body.data.refreshToken as string;

    // The app slot is separate and free.
    const phone = newDevice("app", "Android 14");
    const appLogin = await login(email, password, phone);
    expect(appLogin.status).toBe(200);
    const appToken = appLogin.body.data.token as string;

    // A second browser is blocked and becomes a pending request.
    const telegram = spyOn(TelegramService, "queueAdminNotification").mockResolvedValue();
    const laptop = newDevice("web", "Firefox on Windows");
    const blocked = await login(email, password, laptop);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("DEVICE_APPROVAL_REQUIRED");
    expect(typeof blocked.body.requestId).toBe("string");
    const requestId = blocked.body.requestId!;

    // Retrying reuses the same request instead of piling up new ones.
    const retry = await login(email, password, laptop);
    expect(retry.body.requestId).toBe(requestId);

    // Admins get exactly one Telegram alert for the request, not one per retry.
    await new Promise((r) => setTimeout(r, 1500)); // alert is sent in the background
    const alerts = telegram.mock.calls.filter(([n]) => n.referenceId === requestId);
    telegram.mockRestore();
    expect(alerts).toHaveLength(1);
    expect(alerts[0][0].type).toBe("DEVICE_REQUEST");
    expect(alerts[0][0].message).toContain(email);
    expect(alerts[0][0].message).toContain("Firefox on Windows");
    expect(alerts[0][0].message).toContain("Chrome on Mac");
    expect(alerts[0][0].message).toContain("/#/device-requests");

    // Admin sees the request with the device it would replace.
    const list = await client.request("GET", "/api/admin/device-requests", { headers: admin });
    const pending = ((await list.json()) as Body).data as any[];
    const listed = pending.find((r) => r.id === requestId);
    expect(listed.user.email).toBe(email);
    expect(listed.currentDevice.deviceName).toBe("Chrome on Mac");
    expect(listed.deviceId).toBeUndefined();

    // Approve: the new browser takes the slot.
    const approve = await client.request("POST", `/api/admin/device-requests/${requestId}/approve`, {
      headers: admin,
    });
    expect(approve.status).toBe(200);

    // Old browser is logged out (access + refresh), the app is untouched.
    const oldMe = await me(webToken);
    expect(oldMe.status).toBe(401);
    expect(oldMe.body.code).toBe("DEVICE_SESSION_REVOKED");
    const oldRefresh = await client.request("POST", "/auth/refresh", { body: { refreshToken: webRefresh } });
    expect(oldRefresh.status).toBe(401);
    expect((await me(appToken)).status).toBe(200);

    // New browser can now log in; old browser now needs approval.
    expect((await login(email, password, laptop)).status).toBe(200);
    expect((await login(email, password, student.device)).body.code).toBe("DEVICE_APPROVAL_REQUIRED");

    // Approving twice is refused.
    const twice = await client.request("POST", `/api/admin/device-requests/${requestId}/approve`, {
      headers: admin,
    });
    expect(twice.status).toBe(409);
  }, TIMEOUT);

  test("admin can reject a request, and removing a device frees the slot", async () => {
    const student = await registerStudent(client, newDevice("app", "iPhone"));
    const { email, password } = student;

    const otherPhone = newDevice("app", "Second phone");
    const blocked = await login(email, password, otherPhone);
    const requestId = blocked.body.requestId!;

    const reject = await client.request("POST", `/api/admin/device-requests/${requestId}/reject`, {
      headers: admin,
    });
    expect(reject.status).toBe(200);
    expect((await me(student.token)).status).toBe(200);

    // Admin removes the current phone: it is logged out and the slot is free.
    const devicesRes = await client.request("GET", `/api/admin/students/${student.user.id}/devices`, {
      headers: admin,
    });
    const devices = ((await devicesRes.json()) as Body).data as any[];
    const active = devices.find((d) => d.status === "ACTIVE");
    const remove = await client.request("POST", `/api/admin/devices/${active.id}/remove`, { headers: admin });
    expect(remove.status).toBe(200);
    expect((await me(student.token)).status).toBe(401);

    expect((await login(email, password, otherPhone)).status).toBe(200);
  }, TIMEOUT);

  test("Telegram buttons: approve needs a confirm tap, then logs the old device out", async () => {
    const student = await registerStudent(client, newDevice("app", "Old phone"));
    const blocked = await login(student.email, student.password, newDevice("app", "New phone"));
    const requestId = blocked.body.requestId!;
    const actor = { telegramUserId: 42, displayName: "@vastu_admin" };
    const buttons = (r: Awaited<ReturnType<typeof handleDeviceRequestAction>>) =>
      r.keyboard && r.keyboard !== "remove"
        ? r.keyboard.inline_keyboard.flat().map((b) => ("callback_data" in b ? b.callback_data : ""))
        : r.keyboard;

    // First tap only asks for confirmation; nothing changes yet.
    const ask = await handleDeviceRequestAction(`devreq:approve?:${requestId}`, actor);
    expect(buttons(ask)).toEqual([`devreq:approve!:${requestId}`, `devreq:back:${requestId}`]);
    expect((await me(student.token)).status).toBe(200);

    // Back restores the original buttons.
    const back = await handleDeviceRequestAction(`devreq:back:${requestId}`, actor);
    expect(buttons(back)).toEqual([`devreq:approve?:${requestId}`, `devreq:reject:${requestId}`]);

    // Confirm approves: old phone logged out, buttons removed, decision recorded in the chat.
    const yes = await handleDeviceRequestAction(`devreq:approve!:${requestId}`, actor);
    expect(yes.keyboard).toBe("remove");
    expect(yes.reply).toContain("@vastu_admin");
    expect((await me(student.token)).status).toBe(401);

    // A stale button (already decided) just explains and clears itself.
    const again = await handleDeviceRequestAction(`devreq:reject:${requestId}`, actor);
    expect(again.alert).toBe(true);
    expect(again.toast).toBe("This request was already handled.");
    expect(again.keyboard).toBe("remove");

    // Garbage callback data is refused.
    expect((await handleDeviceRequestAction("devreq:approve!:../../x", actor)).toast).toBe("Unknown action");
  }, TIMEOUT);

  test("Telegram buttons: reject is a single tap", async () => {
    const student = await registerStudent(client, newDevice("web", "Browser A"));
    const blocked = await login(student.email, student.password, newDevice("web", "Browser B"));
    const res = await handleDeviceRequestAction(`devreq:reject:${blocked.body.requestId}`, {
      telegramUserId: 42,
      displayName: "Admin",
    });
    expect(res.toast).toBe("Rejected");
    expect(res.keyboard).toBe("remove");
    expect((await me(student.token)).status).toBe(200);
  }, TIMEOUT);

  test("clients that send no device info are told to update", async () => {
    const student = await registerStudent(client);
    const res = await login(student.email, student.password);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("APP_UPDATE_REQUIRED");

    const reg = await client.request("POST", "/auth/register", {
      body: { email: `old-app-${Date.now()}@example.com`, password: "secret123", name: "Old App", phoneNumber: "9876543210" },
    });
    expect(reg.status).toBe(403);
  }, TIMEOUT);

  test("admin tokens are not device-limited", async () => {
    const res = await client.request("GET", "/api/admin/device-requests/count", { headers: admin });
    expect(res.status).toBe(200);
  });
});
