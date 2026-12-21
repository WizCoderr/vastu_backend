import { createHash, randomBytes, randomInt } from 'crypto';
import { prisma } from "../core/prisma";
import { signToken, signRefreshToken, createRefreshTokenRecord } from '../core/jwt';
import { hashPassword, verifyPassword, needsRehash } from '../core/password';
import { getLoginLockSeconds, recordLoginFailure, clearLoginFailures } from '../core/login-lockout';
import { config } from '../core/config';
import { EmailService } from '../notification/email.service';
import logger from '../utils/logger';
import {
    RegisterDto,
    LoginDto,
    ForgotPasswordDto,
    ResetPasswordDto,
    VerifyResetOtpDto,
    AuthResponse,
    AuthMessageResponse,
    VerifyResetOtpResponse,
    UserDto,
    AuthFailure,
} from './auth.dto';
import { Result } from '../core/result';
import {
    claimDeviceSlot,
    isDeviceLimitedRole,
    isDeviceSessionActive,
    type DeviceMeta,
} from '../device/device.service';
import { DEVICE_MESSAGES, type AuthErrorCode, type DeviceInfoDto } from '../device/device.dto';

type AuthResult<T> = Result<T, string> | AuthFailure;

const authFail = (error: string, code?: AuthErrorCode, requestId?: string): AuthFailure => ({
    success: false,
    error,
    ...(code ? { code } : {}),
    ...(requestId ? { requestId } : {}),
});

type AuthUserRecord = {
    id: string;
    email: string;
    name: string | null;
    role: string;
    phoneNumber: string;
    enrolledCourseIds: string[];
};

const toUserDto = (user: AuthUserRecord): UserDto => ({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    phoneNumber: user.phoneNumber,
    enrolledCourseIds: user.enrolledCourseIds,
});

async function issueTokens(user: AuthUserRecord, sid?: string): Promise<AuthResponse> {
    const payload = { userId: user.id, role: user.role, ...(sid ? { sid } : {}) };
    const token = signToken(payload);
    const refreshToken = signRefreshToken(payload);
    await createRefreshTokenRecord(user.id, refreshToken, sid);
    return { token, refreshToken, user: toUserDto(user) };
}

/** Gives a student's device its platform slot, or explains why it can't log in yet. */
async function resolveDeviceSession(
    user: AuthUserRecord,
    device: DeviceInfoDto | undefined,
    meta: DeviceMeta,
): Promise<{ sid?: string } | AuthFailure> {
    if (!isDeviceLimitedRole(user.role)) return {};
    if (!device) return authFail(DEVICE_MESSAGES.updateRequired, 'APP_UPDATE_REQUIRED');

    const claim = await claimDeviceSlot(user.id, device, meta);
    if (claim.status === 'active') return { sid: claim.device.id };
    if (claim.status === 'pending') {
        return authFail(
            DEVICE_MESSAGES.approvalRequired(claim.request.platform),
            'DEVICE_APPROVAL_REQUIRED',
            claim.request.id,
        );
    }
    return authFail('Please try again in a moment.');
}

const isFailure = (value: object): value is AuthFailure =>
    'success' in value && (value as AuthFailure).success === false;

export class AuthReducer {
    private static readonly forgotPasswordMessage = 'If the account exists, a reset code has been sent.';
    private static readonly invalidResetTokenMessage = 'Invalid or expired reset token';
    private static readonly invalidOtpMessage = 'Invalid or expired code';

    static async register(dto: RegisterDto, meta: DeviceMeta = {}): Promise<AuthResult<AuthResponse>> {
        // Self-registered users are always students, so device info is required up front.
        if (!dto.device) {
            return authFail(DEVICE_MESSAGES.updateRequired, 'APP_UPDATE_REQUIRED');
        }

        const existingUser = await prisma.user.findUnique({ where: { email: dto.email } });

        if (existingUser) {
            return Result.fail('User already exists');
        }

        const hashedPassword = await hashPassword(dto.password);

        const user = await prisma.user.create({
            data: {
                email: dto.email,
                password: hashedPassword,
                name: dto.name,
                role: 'student', // never trust a client-supplied role
                phoneNumber: dto.phoneNumber,
            },
        });

        const session = await resolveDeviceSession(user, dto.device, meta);
        if (isFailure(session)) return session;

        return Result.ok(await issueTokens(user, session.sid));
    }

    static async login(dto: LoginDto, meta: DeviceMeta = {}): Promise<AuthResult<AuthResponse>> {
        const lockedFor = await getLoginLockSeconds(dto.email);
        if (lockedFor > 0) {
            const minutes = Math.ceil(lockedFor / 60);
            return Result.fail(`Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
        }

        const user = await prisma.user.findUnique({ where: { email: dto.email } });

        if (!user) {
            await recordLoginFailure(dto.email);
            return Result.fail('Invalid credentials');
        }

        const isMatch = await verifyPassword(dto.password, user.password);

        if (!isMatch) {
            await recordLoginFailure(dto.email);
            return Result.fail('Invalid credentials');
        }

        await clearLoginFailures(dto.email);

        if (await needsRehash(user.password)) {
            const newHash = await hashPassword(dto.password);
            await prisma.user.update({
                where: { id: user.id },
                data: { password: newHash },
            });
        }

        const session = await resolveDeviceSession(user, dto.device, meta);
        if (isFailure(session)) return session;

        return Result.ok(await issueTokens(user, session.sid));
    }

    static async getUser(userId: string): Promise<Result<UserDto>> {
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) return Result.fail('User not found');

        return Result.ok({
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            phoneNumber: user.phoneNumber,
            enrolledCourseIds: user.enrolledCourseIds
        });
    }

    static async updateProfile(userId: string, data: { name?: string, phoneNumber?: string }): Promise<Result<UserDto>> {
        try {
            const user = await prisma.user.update({
                where: { id: userId },
                data: {
                    ...data
                }
            });

            return Result.ok({
                id: user.id,
                email: user.email,
                name: user.name,
                role: user.role,
                phoneNumber: user.phoneNumber,
                enrolledCourseIds: user.enrolledCourseIds
            });
        } catch (error) {
            return Result.fail('Failed to update profile');
        }
    }

    static async forgotPassword(dto: ForgotPasswordDto): Promise<Result<AuthMessageResponse>> {
        let tokenHash: string | null = null;
        let otp: string | null = null;

        try {
            const user = await prisma.user.findUnique({ where: { email: dto.email } });

            if (!user) {
                return Result.ok({ message: this.forgotPasswordMessage });
            }

            otp = this.generateOtp();
            const otpHash = this.hashResetToken(otp);
            tokenHash = otpHash;
            const now = new Date();
            const expiresMinutes = config.passwordResetOtpTtlMinutes;
            const expiresAt = new Date(now.getTime() + expiresMinutes * 60 * 1000);

            await prisma.$transaction(async (tx) => {
                await tx.passwordResetToken.updateMany({
                    where: { userId: user.id, usedAt: null },
                    data: { usedAt: now },
                });

                await tx.passwordResetToken.create({
                    data: {
                        userId: user.id,
                        tokenHash: otpHash,
                        expiresAt,
                    },
                });
            });

            let delivered = false;

            try {
                delivered = await EmailService.sendPasswordResetOtp({
                    userEmail: user.email,
                    otp,
                    expiresMinutes,
                });
            } catch (emailError) {
                if (config.env === 'development') {
                    logger.warn('AuthReducer.forgotPassword: SMTP failed, logging OTP instead', {
                        email: dto.email,
                        error: emailError,
                    });
                    return Result.ok({
                        message: this.forgotPasswordMessage,
                        devOtp: otp,
                    });
                }

                throw emailError;
            }

            const response: AuthMessageResponse = { message: this.forgotPasswordMessage };
            // The OTP must never be returned by the API outside local development:
            // anyone could request a reset for any email and read the code back.
            if (config.env === 'development') {
                if (!delivered) response.devOtp = otp;
            } else if (!delivered) {
                throw new Error('Password reset email was not delivered');
            }

            return Result.ok(response);
        } catch (error) {
            if (tokenHash) {
                await prisma.passwordResetToken.deleteMany({
                    where: { tokenHash, usedAt: null },
                }).catch((cleanupError) => {
                    logger.error('AuthReducer.forgotPassword: Failed to roll back reset OTP', {
                        cleanupError,
                        email: dto.email,
                    });
                });
            }

            logger.error('AuthReducer.forgotPassword: Failed to send reset OTP email', { error, email: dto.email });
            return Result.fail('Unable to send reset email. Please try again later.');
        }
    }

    static async verifyResetOtp(dto: VerifyResetOtpDto): Promise<Result<VerifyResetOtpResponse>> {
        const user = await prisma.user.findUnique({ where: { email: dto.email } });
        if (!user) {
            return Result.fail(this.invalidOtpMessage);
        }

        const otpHash = this.hashResetToken(dto.otp);
        const now = new Date();

        const otpRecord = await prisma.passwordResetToken.findFirst({
            where: {
                userId: user.id,
                tokenHash: otpHash,
                usedAt: null,
                expiresAt: { gt: now },
            },
        });

        if (!otpRecord) {
            return Result.fail(this.invalidOtpMessage);
        }

        const resetToken = randomBytes(32).toString('hex');
        const resetTokenHash = this.hashResetToken(resetToken);
        const expiresAt = new Date(now.getTime() + config.passwordResetOtpTtlMinutes * 60 * 1000);

        await prisma.$transaction(async (tx) => {
            await tx.passwordResetToken.update({
                where: { id: otpRecord.id },
                data: { usedAt: now },
            });

            await tx.passwordResetToken.create({
                data: {
                    userId: user.id,
                    tokenHash: resetTokenHash,
                    expiresAt,
                },
            });
        });

        return Result.ok({
            message: 'Code verified. You can now set a new password.',
            resetToken,
        });
    }

    static async resetPassword(dto: ResetPasswordDto): Promise<Result<AuthMessageResponse>> {
        const tokenHash = this.hashResetToken(dto.token);
        const passwordHash = await hashPassword(dto.password);
        const now = new Date();

        const result = await prisma.$transaction(async (tx) => {
            const claimedToken = await tx.passwordResetToken.updateMany({
                where: {
                    tokenHash,
                    usedAt: null,
                    expiresAt: { gt: now },
                },
                data: { usedAt: now },
            });

            if (claimedToken.count === 0) {
                return Result.fail(this.invalidResetTokenMessage);
            }

            const resetToken = await tx.passwordResetToken.findUnique({
                where: { tokenHash },
            });

            if (!resetToken) {
                return Result.fail(this.invalidResetTokenMessage);
            }

            await tx.user.update({
                where: { id: resetToken.userId },
                data: { password: passwordHash },
            });

            await tx.passwordResetToken.updateMany({
                where: {
                    userId: resetToken.userId,
                    usedAt: null,
                },
                data: { usedAt: now },
            });

            return Result.ok({ message: 'Password reset successful' });
        });

        return result;
    }

    static async refresh(refreshToken: string): Promise<AuthResult<AuthResponse>> {
        const { verifyRefreshToken, revokeRefreshToken } = await import('../core/jwt');

        const payload = await verifyRefreshToken(refreshToken);
        if (!payload) return Result.fail('Invalid refresh token');

        const user = await prisma.user.findUnique({ where: { id: payload.userId } });
        if (!user) return Result.fail('User not found');

        if (isDeviceLimitedRole(user.role)) {
            if (!payload.sid) {
                await revokeRefreshToken(refreshToken);
                return authFail(DEVICE_MESSAGES.sessionExpired, 'SESSION_EXPIRED');
            }
            if (!(await isDeviceSessionActive(payload.sid, user.id))) {
                await revokeRefreshToken(refreshToken);
                return authFail(DEVICE_MESSAGES.sessionRevoked, 'DEVICE_SESSION_REVOKED');
            }
        }

        await revokeRefreshToken(refreshToken);
        return Result.ok(await issueTokens(user, payload.sid));
    }

    private static generateOtp(): string {
        return randomInt(100000, 1000000).toString();
    }

    private static hashResetToken(token: string): string {
        return createHash('sha256').update(token).digest('hex');
    }
}
