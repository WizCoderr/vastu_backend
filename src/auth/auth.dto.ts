import { z } from 'zod';
import { deviceInfoSchema, type AuthErrorCode } from '../device/device.dto';

const emailField = z.string().max(254).email().transform((value) => value.trim().toLowerCase());
const passwordField = z.string().min(8).max(128);
const nameField = z.string().trim().min(2).max(100);
const phoneField = z.string().trim().regex(/^\+?[0-9 ()-]{10,20}$/, 'Invalid phone number');

export const registerSchema = z.object({
    email: emailField,
    password: passwordField,
    name: nameField,
    phoneNumber: phoneField,
    // Optional in the schema so older clients get a clear "please update" reply instead of a validation error.
    device: deviceInfoSchema.optional(),
});

export const updateProfileSchema = z.object({
    name: nameField.optional(),
    phoneNumber: phoneField.optional(),
});

export const loginSchema = z.object({
    email: emailField,
    password: z.string().min(1).max(128),
    device: deviceInfoSchema.optional(),
});

export const forgotPasswordSchema = z.object({
    email: emailField,
});

export const resetPasswordSchema = z.object({
    token: z.string().min(1).max(256),
    password: passwordField,
});

export const verifyResetOtpSchema = z.object({
    email: emailField,
    otp: z.string().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
});

export type RegisterDto = z.infer<typeof registerSchema>;
export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;
export type LoginDto = z.infer<typeof loginSchema>;
export type ForgotPasswordDto = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordDto = z.infer<typeof resetPasswordSchema>;
export type VerifyResetOtpDto = z.infer<typeof verifyResetOtpSchema>;

export interface UserDto {
    id: string;
    email: string;
    name: string | null;
    role: string;
    phoneNumber: string | null;
    enrolledCourseIds: string[];
}

export interface AuthResponse {
    token: string;
    refreshToken?: string;
    user: UserDto;
}

/** Failed auth result with a machine-readable code clients can branch on. */
export interface AuthFailure {
    success: false;
    error: string;
    code?: AuthErrorCode;
    /** Set with DEVICE_APPROVAL_REQUIRED. */
    requestId?: string;
}

export interface AuthMessageResponse {
    message: string;
    /** Present only when email could not be delivered in dev/log-only mode. */
    devOtp?: string;
}

export interface VerifyResetOtpResponse {
    message: string;
    resetToken: string;
}
