import dotenv from 'dotenv';

dotenv.config();

export const config = {
    port: process.env.PORT || 3000,
    /** Interface to bind; unset = all interfaces (local dev). */
    host: process.env.HOST || undefined,
    env: process.env.NODE_ENV || 'development',
};
