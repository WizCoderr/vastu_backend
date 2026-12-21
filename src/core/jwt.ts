import { createHash, randomBytes } from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from './prisma';
import { config } from './config';

export interface TokenPayload {
  userId: string;
  role: string;
  /** UserDevice.id of the student's device session (absent for admin/instructor). */
  sid?: string;
}

const tokenBlacklist = new Set<string>();

export const signToken = (payload: TokenPayload): string => {
  // jti keeps tokens unique, so a fresh login never matches a token blacklisted at logout in the same second.
  return jwt.sign({ ...payload, jti: randomBytes(8).toString('hex') }, config.jwtSecret, {
    expiresIn: `${config.jwt.accessTtlMinutes}m`,
  });
};

export const signRefreshToken = (payload: TokenPayload): string => {
  return jwt.sign(
    { ...payload, jti: randomBytes(16).toString('hex') },
    config.jwt.refreshSecret || config.jwtSecret,
    { expiresIn: `${config.jwt.refreshTtlDays}d` },
  );
};

export async function createRefreshTokenRecord(
  userId: string,
  rawToken: string,
  deviceSessionId?: string,
) {
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000);

  try {
    await prisma.refreshToken.create({
      data: { userId, tokenHash, expiresAt, deviceSessionId: deviceSessionId ?? null },
    });
  } catch (error: unknown) {
    const code = (error as { code?: string })?.code;
    if (code === 'P2002') {
      // Same token hash already stored (e.g. duplicate login/register in same second)
      return;
    }
    throw error;
  }
}

export async function revokeRefreshToken(rawToken: string) {
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Returns the payload (with `sid` taken from the stored record) if the refresh token is valid and unrevoked. */
export async function verifyRefreshToken(rawToken: string): Promise<TokenPayload | null> {
  try {
    const payload = jwt.verify(
      rawToken,
      config.jwt.refreshSecret || config.jwtSecret,
    ) as TokenPayload;

    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const record = await prisma.refreshToken.findFirst({
      where: {
        tokenHash,
        userId: payload.userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    if (!record) return null;
    return {
      userId: payload.userId,
      role: payload.role,
      sid: record.deviceSessionId ?? undefined,
    };
  } catch {
    return null;
  }
}

export const blacklistToken = (token: string) => {
  if (!token) return;
  tokenBlacklist.add(token);
};

export const isTokenBlacklisted = (token: string) => tokenBlacklist.has(token);

export const verifyToken = (token: string): TokenPayload | null => {
  try {
    if (isTokenBlacklisted(token)) return null;
    return jwt.verify(token, config.jwtSecret) as TokenPayload;
  } catch {
    return null;
  }
};

export default {
  blacklistToken,
  isTokenBlacklisted,
};
