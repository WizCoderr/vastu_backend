import { z } from 'zod';

/**
 * Device info every student login/register must send.
 * `deviceId` is a random ID the client generates once and keeps
 * (localStorage on the website, app storage on the phone).
 */
export const deviceInfoSchema = z.object({
    platform: z.enum(['web', 'app']),
    deviceId: z
        .string()
        .trim()
        .min(16)
        .max(128)
        .regex(/^[A-Za-z0-9_-]+$/, 'Invalid device id'),
    deviceName: z.string().trim().max(120).optional(),
});

export type DeviceInfoDto = z.infer<typeof deviceInfoSchema>;

export const deviceRequestListSchema = z.object({
    status: z.enum(['PENDING', 'ACTIVE', 'REVOKED', 'REJECTED']).default('PENDING'),
});

export type AuthErrorCode =
    | 'DEVICE_APPROVAL_REQUIRED'
    | 'APP_UPDATE_REQUIRED'
    | 'SESSION_EXPIRED'
    | 'DEVICE_SESSION_REVOKED';

export const DEVICE_MESSAGES = {
    approvalRequired: (platform: 'WEB' | 'APP') =>
        platform === 'WEB'
            ? 'Your account is already logged in on another browser. A request has been sent to the admin. Once it is approved, log in again here.'
            : 'Your account is already logged in on another phone. A request has been sent to the admin. Once it is approved, log in again here.',
    updateRequired:
        'Please update the app to the latest version (or refresh the website) to log in.',
    sessionExpired: 'Your session has expired. Please log in again.',
    sessionRevoked:
        'You have been logged out because your account was approved on another device.',
} as const;
