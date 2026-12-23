import winston from 'winston';
import path from 'path';
import { mkdirSync, existsSync } from 'fs';

const LOG_DIR = path.join(process.cwd(), 'logs');
if (!existsSync(LOG_DIR)) {
  mkdirSync(LOG_DIR, { recursive: true });
}

function createLogger(filename: string) {
  return winston.createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: winston.format.combine(
      winston.format.timestamp(),
      winston.format.json(),
    ),
    transports: [
      // Capped so the logs can't fill the disk: 5 files x 10 MB, oldest dropped.
      new winston.transports.File({
        filename: path.join(LOG_DIR, filename),
        maxsize: 10 * 1024 * 1024,
        maxFiles: 5,
        tailable: true,
      }),
      ...(process.env.NODE_ENV !== 'production'
        ? [new winston.transports.Console({ format: winston.format.simple() })]
        : []),
    ],
  });
}

export const paymentLogger = createLogger('payment.log');
export const auditLogger = createLogger('audit.log');
export const errorLogger = createLogger('error.log');
