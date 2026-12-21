import { prisma } from '../core/prisma';
import { acquireRedisLock, releaseRedisLock } from '../core/redis';
import { config } from '../core/config';
import { TelegramService } from '../notification/telegram.service';
import { TelegramMessages } from '../notification/telegram.messages';
import logger from '../utils/logger';
import type { DeviceInfoDto } from './device.dto';
import type { DevicePlatform, UserDevice } from '../generated/prisma/client';

/**
 * Device limit: a student may be logged in on one website browser and one app
 * install at a time. A new device on a platform whose slot is taken becomes a
 * PENDING request; an admin approving it replaces (logs out) the old device.
 * Logging out does NOT free the slot — only an admin can.
 */

/** Roles that are never device-limited (staff use the admin panel). */
const UNLIMITED_ROLES = new Set(['admin', 'instructor']);

export const isDeviceLimitedRole = (role: string) => !UNLIMITED_ROLES.has(role);

export const toPlatform = (platform: DeviceInfoDto['platform']): DevicePlatform =>
    platform === 'web' ? 'WEB' : 'APP';

export interface DeviceMeta {
    ipAddress?: string;
    userAgent?: string;
}

export type ClaimResult =
    | { status: 'active'; device: UserDevice }
    | { status: 'pending'; request: UserDevice }
    | { status: 'busy' };

const slotLockKey = (userId: string, platform: DevicePlatform) =>
    `device-slot:${userId}:${platform}`;

async function withSlotLock<T>(
    userId: string,
    platform: DevicePlatform,
    fn: () => Promise<T>,
): Promise<T | null> {
    const key = slotLockKey(userId, platform);
    // acquireRedisLock returns true when Redis is disabled (single instance).
    for (let attempt = 0; attempt < 5; attempt++) {
        if (await acquireRedisLock(key, 10)) {
            try {
                return await fn();
            } finally {
                await releaseRedisLock(key);
            }
        }
        await new Promise((r) => setTimeout(r, 150));
    }
    return null;
}

const trimmed = (value: string | undefined, max: number) =>
    value ? value.slice(0, max) : undefined;

/**
 * Called after a student's password is verified (or on register).
 * Gives the device the platform slot if it is free or already this device's,
 * otherwise records a pending request for an admin.
 */
export async function claimDeviceSlot(
    userId: string,
    info: DeviceInfoDto,
    meta: DeviceMeta = {},
): Promise<ClaimResult> {
    const platform = toPlatform(info.platform);
    const now = new Date();
    const details = {
        deviceName: trimmed(info.deviceName, 120),
        userAgent: trimmed(meta.userAgent, 500),
        ipAddress: trimmed(meta.ipAddress, 64),
        lastSeenAt: now,
    };

    const result = await withSlotLock(userId, platform, async (): Promise<ClaimResult> => {
        const active = await prisma.userDevice.findFirst({
            where: { userId, platform, status: 'ACTIVE' },
            orderBy: { createdAt: 'desc' },
        });

        if (active && active.deviceId === info.deviceId) {
            const device = await prisma.userDevice.update({
                where: { id: active.id },
                data: details,
            });
            return { status: 'active', device };
        }

        const existingRequest = await prisma.userDevice.findFirst({
            where: { userId, platform, deviceId: info.deviceId, status: 'PENDING' },
            orderBy: { createdAt: 'desc' },
        });

        if (!active) {
            // Slot is free (first login, or an admin removed the old device).
            const device = existingRequest
                ? await prisma.userDevice.update({
                      where: { id: existingRequest.id },
                      data: { ...details, status: 'ACTIVE' },
                  })
                : await prisma.userDevice.create({
                      data: { userId, platform, deviceId: info.deviceId, status: 'ACTIVE', ...details },
                  });
            invalidateDeviceSession(device.id);
            return { status: 'active', device };
        }

        const request = existingRequest
            ? await prisma.userDevice.update({ where: { id: existingRequest.id }, data: details })
            : await prisma.userDevice.create({
                  data: { userId, platform, deviceId: info.deviceId, status: 'PENDING', ...details },
              });

        if (!existingRequest) {
            logger.info('Device approval requested', { userId, platform, requestId: request.id });
            // Alert once per request (retries reuse it); never block or fail the login on it.
            void notifyAdminOfDeviceRequest(request, active).catch((error) =>
                logger.error('Device request Telegram alert failed', { error, requestId: request.id }),
            );
        }
        return { status: 'pending', request };
    });

    return result ?? { status: 'busy' };
}

async function notifyAdminOfDeviceRequest(request: UserDevice, current: UserDevice) {
    const user = await prisma.user.findUnique({
        where: { id: request.userId },
        select: { name: true, email: true, phoneNumber: true },
    });
    if (!user) return;

    await TelegramService.queueAdminNotification({
        type: 'DEVICE_REQUEST',
        referenceId: request.id,
        message: TelegramMessages.deviceRequest({
            studentName: user.name,
            studentEmail: user.email,
            studentPhone: user.phoneNumber,
            platform: request.platform,
            newDeviceName: request.deviceName,
            currentDeviceName: current.deviceName,
            ipAddress: request.ipAddress,
            reviewUrl: `${config.telegram.adminPanelUrl}/#/device-requests`,
        }),
    });
}

// ---------------------------------------------------------------------------
// Session check used by the auth middleware on every request
// ---------------------------------------------------------------------------

const SESSION_CACHE_TTL_MS = 30_000;
const SESSION_CACHE_MAX = 20_000;
const LAST_SEEN_WRITE_INTERVAL_MS = 5 * 60_000;

const sessionCache = new Map<string, { userId: string; active: boolean; expiresAt: number }>();

export function invalidateDeviceSession(deviceSessionId: string) {
    sessionCache.delete(deviceSessionId);
}

/**
 * True when the token's device session is still the active one for its user.
 * Cached per process for 30s, so a replaced device is logged out within ~30s
 * (immediately on the instance that handled the approval).
 */
export async function isDeviceSessionActive(deviceSessionId: string, userId: string): Promise<boolean> {
    const now = Date.now();
    const cached = sessionCache.get(deviceSessionId);
    if (cached && cached.expiresAt > now) {
        return cached.active && cached.userId === userId;
    }

    const device = await prisma.userDevice.findUnique({
        where: { id: deviceSessionId },
        select: { userId: true, status: true, lastSeenAt: true },
    });

    const active = !!device && device.status === 'ACTIVE';
    if (sessionCache.size >= SESSION_CACHE_MAX) sessionCache.clear();
    sessionCache.set(deviceSessionId, {
        userId: device?.userId ?? '',
        active,
        expiresAt: now + SESSION_CACHE_TTL_MS,
    });

    if (active && device && now - device.lastSeenAt.getTime() > LAST_SEEN_WRITE_INTERVAL_MS) {
        prisma.userDevice
            .update({ where: { id: deviceSessionId }, data: { lastSeenAt: new Date() } })
            .catch((error) => logger.warn('Failed to update device lastSeenAt', { error }));
    }

    return active && device!.userId === userId;
}

// ---------------------------------------------------------------------------
// Admin actions
// ---------------------------------------------------------------------------

async function revokeDevices(ids: string[], adminId: string | undefined, now: Date) {
    if (ids.length === 0) return;
    await prisma.userDevice.updateMany({
        where: { id: { in: ids }, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: now, revokedById: adminId ?? null },
    });
    await prisma.refreshToken.updateMany({
        where: { deviceSessionId: { in: ids }, revokedAt: null },
        data: { revokedAt: now },
    });
    ids.forEach(invalidateDeviceSession);
}

export type AdminDeviceResult =
    | { ok: true; device: UserDevice }
    | { ok: false; status: number; error: string };

/** Approve a pending device: it takes the slot and the old device is logged out. */
export async function approveDeviceRequest(requestId: string, adminId?: string): Promise<AdminDeviceResult> {
    const request = await prisma.userDevice.findUnique({ where: { id: requestId } });
    if (!request) return { ok: false, status: 404, error: 'Request not found' };
    if (request.status !== 'PENDING') {
        return { ok: false, status: 409, error: `Request is already ${request.status.toLowerCase()}` };
    }

    const outcome = await withSlotLock(request.userId, request.platform, async (): Promise<AdminDeviceResult> => {
        const fresh = await prisma.userDevice.findUnique({ where: { id: requestId } });
        if (!fresh || fresh.status !== 'PENDING') {
            return { ok: false, status: 409, error: 'Request was already handled' };
        }

        const now = new Date();
        const current = await prisma.userDevice.findMany({
            where: { userId: fresh.userId, platform: fresh.platform, status: 'ACTIVE' },
            select: { id: true },
        });
        await revokeDevices(current.map((d) => d.id), adminId, now);

        const device = await prisma.userDevice.update({
            where: { id: requestId },
            data: { status: 'ACTIVE', approvedAt: now, approvedById: adminId ?? null },
        });
        invalidateDeviceSession(device.id);
        return { ok: true, device };
    });

    if (!outcome) return { ok: false, status: 503, error: 'Device is busy, please try again' };
    if (outcome.ok) {
        logger.info('Device request approved', { requestId, userId: request.userId, adminId });
    }
    return outcome;
}

export async function rejectDeviceRequest(requestId: string, adminId?: string): Promise<AdminDeviceResult> {
    const request = await prisma.userDevice.findUnique({ where: { id: requestId } });
    if (!request) return { ok: false, status: 404, error: 'Request not found' };
    if (request.status !== 'PENDING') {
        return { ok: false, status: 409, error: `Request is already ${request.status.toLowerCase()}` };
    }

    const device = await prisma.userDevice.update({
        where: { id: requestId },
        data: { status: 'REJECTED', revokedAt: new Date(), revokedById: adminId ?? null },
    });
    logger.info('Device request rejected', { requestId, userId: request.userId, adminId });
    return { ok: true, device };
}

/** Log a device out and free its slot, so the student's next login on that platform is allowed. */
export async function removeDevice(deviceRecordId: string, adminId?: string): Promise<AdminDeviceResult> {
    const device = await prisma.userDevice.findUnique({ where: { id: deviceRecordId } });
    if (!device) return { ok: false, status: 404, error: 'Device not found' };
    if (device.status !== 'ACTIVE') {
        return { ok: false, status: 409, error: 'Device is not active' };
    }

    await revokeDevices([device.id], adminId, new Date());
    logger.info('Device removed by admin', { deviceRecordId, userId: device.userId, adminId });
    const updated = await prisma.userDevice.findUniqueOrThrow({ where: { id: deviceRecordId } });
    return { ok: true, device: updated };
}

const userSummary = { id: true, name: true, email: true, phoneNumber: true } as const;

export async function listDeviceRequests(status: UserDevice['status']) {
    const requests = await prisma.userDevice.findMany({
        where: { status },
        orderBy: { updatedAt: 'desc' },
        take: 200,
        include: { user: { select: userSummary } },
    });

    if (status !== 'PENDING' || requests.length === 0) return requests.map(toAdminView);

    // Show admins which device each request would replace.
    const current = await prisma.userDevice.findMany({
        where: { status: 'ACTIVE', userId: { in: [...new Set(requests.map((r) => r.userId))] } },
    });
    return requests.map((request) => ({
        ...toAdminView(request),
        currentDevice:
            toAdminViewOrNull(
                current.find((d) => d.userId === request.userId && d.platform === request.platform),
            ),
    }));
}

export async function countPendingDeviceRequests() {
    return prisma.userDevice.count({ where: { status: 'PENDING' } });
}

export async function listUserDevices(userId: string) {
    const devices = await prisma.userDevice.findMany({
        where: { userId },
        orderBy: [{ updatedAt: 'desc' }],
        take: 50,
    });
    return devices.map(toAdminView);
}

/** Never expose the raw client device ID: together with a request ID it identifies the device. */
function toAdminView<T extends UserDevice>(device: T) {
    const { deviceId, ...rest } = device;
    return { ...rest, deviceIdSuffix: deviceId.slice(-6) };
}

function toAdminViewOrNull(device: UserDevice | undefined) {
    return device ? toAdminView(device) : null;
}
