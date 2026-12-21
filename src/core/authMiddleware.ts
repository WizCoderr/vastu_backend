import { Request, Response, NextFunction } from 'express';
import { verifyToken, TokenPayload } from './jwt';
import { isDeviceLimitedRole, isDeviceSessionActive } from '../device/device.service';
import { AuthErrorCode, DEVICE_MESSAGES } from '../device/device.dto';
import logger from '../utils/logger';

export interface AuthRequest extends Request {
    user?: {
        userId: string;
        role: string;
        sid?: string;
    };
}

type SessionCheck =
    | { ok: true; user: NonNullable<AuthRequest['user']> }
    | { ok: false; status: number; error: string; code?: AuthErrorCode };

function readBearer(req: Request): string | null {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    return authHeader.split(' ')[1] || null;
}

/**
 * Verifies the JWT and, for students, that it belongs to the device that
 * currently holds their slot (replaced devices are logged out here).
 */
async function checkSession(token: string): Promise<SessionCheck> {
    const payload: TokenPayload | null = verifyToken(token);
    if (!payload) {
        return { ok: false, status: 401, error: 'Unauthorized: Invalid token' };
    }

    const user = { userId: payload.userId, role: payload.role, sid: payload.sid };
    if (!isDeviceLimitedRole(payload.role)) return { ok: true, user };

    if (!payload.sid) {
        // Token issued before device limits existed.
        return { ok: false, status: 401, error: DEVICE_MESSAGES.sessionExpired, code: 'SESSION_EXPIRED' };
    }

    try {
        if (!(await isDeviceSessionActive(payload.sid, payload.userId))) {
            return {
                ok: false,
                status: 401,
                error: DEVICE_MESSAGES.sessionRevoked,
                code: 'DEVICE_SESSION_REVOKED',
            };
        }
    } catch (error) {
        logger.error('Device session check failed', { error });
        return { ok: false, status: 503, error: 'Service temporarily unavailable' };
    }

    return { ok: true, user };
}

const reject = (res: Response, check: Extract<SessionCheck, { ok: false }>) =>
    res.status(check.status).json({
        success: false,
        error: check.error,
        ...(check.code ? { code: check.code } : {}),
    });

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const token = readBearer(req);
    if (!token) {
        return res.status(401).json({ success: false, error: 'Unauthorized: No token provided' });
    }

    const check = await checkSession(token);
    if (!check.ok) return reject(res, check);

    req.user = check.user;
    next();
};

export const requireAdmin = async (req: AuthRequest, res: Response, next: NextFunction) => {
    // If req.user is not set (e.g., requireAuth not used), try to verify token here
    if (!req.user) {
        const token = readBearer(req);
        if (token) {
            const payload = verifyToken(token);
            // Admins are never device-limited, so no session lookup is needed.
            if (payload && payload.role === 'admin') {
                req.user = { userId: payload.userId, role: payload.role, sid: payload.sid };
            }
        }
    }

    if (!req.user || req.user.role !== 'admin') {
        return res.status(403).json({ success: false, error: 'Forbidden: Admin access required' });
    }
    next();
};

/** Optional auth: sets req.user only when the token and its device session are valid. */
export const extractUser = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const token = readBearer(req);
    if (token) {
        const check = await checkSession(token);
        if (check.ok) req.user = check.user;
    }
    next();
};
