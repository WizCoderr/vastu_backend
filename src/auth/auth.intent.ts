import { Request, Response } from 'express';
import { registerSchema, loginSchema, forgotPasswordSchema, resetPasswordSchema, verifyResetOtpSchema, updateProfileSchema } from './auth.dto';
import { AuthReducer } from "./auth.reducer";
import { Result } from '../core/result';
import logger from '../utils/logger';
import { blacklistToken } from '../core/jwt';
import { AuthRequest } from '../core/authMiddleware';
import type { AuthFailure } from './auth.dto';
import type { DeviceMeta } from '../device/device.service';

const requestMeta = (req: Request): DeviceMeta => ({
    ipAddress: req.ip,
    userAgent: req.get('user-agent') ?? undefined,
});

/** HTTP status for a failed login/register/refresh. */
const failureStatus = (result: AuthFailure, fallback: number) => {
    switch (result.code) {
        case 'DEVICE_APPROVAL_REQUIRED':
        case 'APP_UPDATE_REQUIRED':
            return 403;
        case 'SESSION_EXPIRED':
        case 'DEVICE_SESSION_REVOKED':
            return 401;
        default:
            return fallback;
    }
};

export class AuthIntent {
    static async register(req: Request, res: Response) {
        // Sanitize body for logging
        const { password, ...logBody } = req.body;
        logger.info('AuthIntent.register: Attempting registration', { body: logBody });

        const validation = registerSchema.safeParse(req.body);

        if (!validation.success) {
            logger.warn('AuthIntent.register: Validation failed', { error: validation.error });
            return res.status(400).json(Result.fail(validation.error));
        }

        const result = await AuthReducer.register(validation.data, requestMeta(req));

        if (result.success) {
            logger.info('AuthIntent.register: Registration successful', { userId: result.data.user.id });
            return res.status(201).json(result);
        } else {
            logger.error('AuthIntent.register: Registration failed', { error: result.error });
            return res.status(failureStatus(result, 400)).json(result);
        }
    }

    static async login(req: Request, res: Response) {
        const { password, ...logBody } = req.body;
        logger.info('AuthIntent.login: Attempting login', {
            body: logBody,
            hasPassword: Boolean(password),
        });

        const validation = loginSchema.safeParse(req.body);

        if (!validation.success) {
            logger.warn('AuthIntent.login: Validation failed', { error: validation.error });
            return res.status(400).json(Result.fail(validation.error));
        }

        const result = await AuthReducer.login(validation.data, requestMeta(req));

        if (result.success) {
            logger.info('AuthIntent.login: Login successful', { userId: result.data.user.id });
            return res.status(200).json(result);
        } else {
            logger.warn('AuthIntent.login: Login failed', { error: result.error, code: 'code' in result ? result.code : undefined });
            return res.status(failureStatus(result, 401)).json(result);
        }
    }

    static async forgotPassword(req: Request, res: Response) {
        logger.info('AuthIntent.forgotPassword: Password reset requested', { email: req.body?.email });

        const validation = forgotPasswordSchema.safeParse(req.body);

        if (!validation.success) {
            logger.warn('AuthIntent.forgotPassword: Validation failed', { error: validation.error });
            return res.status(400).json(Result.fail(validation.error));
        }

        const result = await AuthReducer.forgotPassword(validation.data);

        if (!result.success) {
            logger.warn('AuthIntent.forgotPassword: Failed to send reset email', { email: validation.data.email, error: result.error });
            return res.status(503).json(result);
        }

        logger.info('AuthIntent.forgotPassword: Password reset request processed', { email: validation.data.email });
        return res.status(200).json(result);
    }

    static async verifyResetOtp(req: Request, res: Response) {
        logger.info('AuthIntent.verifyResetOtp: OTP verification requested', { email: req.body?.email });

        const validation = verifyResetOtpSchema.safeParse(req.body);

        if (!validation.success) {
            logger.warn('AuthIntent.verifyResetOtp: Validation failed', { error: validation.error });
            return res.status(400).json(Result.fail(validation.error));
        }

        const result = await AuthReducer.verifyResetOtp(validation.data);

        if (!result.success) {
            logger.warn('AuthIntent.verifyResetOtp: OTP verification failed', { email: validation.data.email });
            return res.status(400).json(result);
        }

        logger.info('AuthIntent.verifyResetOtp: OTP verified', { email: validation.data.email });
        return res.status(200).json(result);
    }

    static async resetPassword(req: Request, res: Response) {
        const { password, token, ...logBody } = req.body;
        logger.info('AuthIntent.resetPassword: Attempting password reset', { body: logBody });

        const validation = resetPasswordSchema.safeParse(req.body);

        if (!validation.success) {
            logger.warn('AuthIntent.resetPassword: Validation failed', { error: validation.error });
            return res.status(400).json(Result.fail(validation.error));
        }

        const result = await AuthReducer.resetPassword(validation.data);

        if (result.success) {
            logger.info('AuthIntent.resetPassword: Password reset successful');
            return res.status(200).json(result);
        }

        logger.warn('AuthIntent.resetPassword: Password reset failed', { error: result.error });
        return res.status(400).json(result);
    }

    static logout(req: AuthRequest, res: Response) {
        logger.info('AuthIntent.logout: Attempting logout', { userId: req.user?.userId });
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith('Bearer ')) {
            const token = authHeader.split(' ')[1];
            blacklistToken(token);
            logger.info('AuthIntent.logout: Token blacklisted', { userId: req.user?.userId });
        }
        return res.status(200).json(Result.ok({ message: 'Logged out' }));
    }

    static async getUser(req: AuthRequest, res: Response) {
        if (!req.user) return res.status(401).json(Result.fail('Unauthorized'));

        const result = await AuthReducer.getUser(req.user.userId);

        if (result.success) {
            return res.json(result);
        } else {
            return res.status(404).json(result);
        }
    }

    static async refresh(req: Request, res: Response) {
        const refreshToken = req.body?.refreshToken ?? req.cookies?.refreshToken;
        if (!refreshToken) {
            return res.status(400).json(Result.fail('refreshToken is required'));
        }

        const result = await AuthReducer.refresh(refreshToken);
        if (!result.success) {
            return res.status(failureStatus(result, 401)).json(result);
        }

        return res.status(200).json(result);
    }
    static async updateProfile(req: AuthRequest, res: Response) {
        if (!req.user) return res.status(401).json(Result.fail('Unauthorized'));

        // Validate body
        const validation = updateProfileSchema.safeParse(req.body);
        if (!validation.success) {
            return res.status(400).json(Result.fail(validation.error));
        }

        const result = await AuthReducer.updateProfile(req.user.userId, validation.data);

        if (result.success) {
            logger.info('AuthIntent.updateProfile: Profile updated', { userId: req.user.userId });
            return res.json(result);
        } else {
            return res.status(400).json(result);
        }
    }
}
