import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import compression from "compression";
import cookieParser from "cookie-parser";
import authRoutes from "./routes/auth.routes";
import studentRoutes from "./routes/student.routes";
import paymentRoutes from "./routes/payment.routes";
import instructorRoutes from "./routes/instructor.routes";
import adminRoutes from "./routes/admin.routes";
import publicRoutes from "./routes/public.routes";
import remidiesRoutes from "./routes/remidies.route";
import walletRoutes from "./wallet/wallet.routes";
import { config } from "./config";
import { auditLogMiddleware } from "./middleware/audit-log.middleware";
import { globalRateLimit } from "./middleware/rate-limit.middleware";
const app = express();

// Middleware
app.use(helmet());
const productionOrigins = [
  "https://admin.vastuarunsharma.com",
  "https://vastuarunsharma.com",
  "https://www.vastuarunsharma.com",
  "https://api.vastuarunsharma.com",
];
// Local dev servers are only trusted when running in development.
const devOrigins = [
  "http://127.0.0.1:3001",
  "http://localhost:3001",
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
];
const isDevelopment = process.env.NODE_ENV === "development";
const allowedOrigins = isDevelopment
  ? [...productionOrigins, ...devOrigins]
  : productionOrigins;

app.use(
  cors({
    origin: allowedOrigins,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Requested-With",
      "x-client-channel",
    ],
    credentials: true,
    exposedHeaders: ["Content-Range", "X-Content-Range", "Retry-After"],
  }),
);
app.set("trust proxy", 1);
app.use(globalRateLimit);
app.use(compression());
app.use(morgan(isDevelopment ? "dev" : "combined"));
app.use(cookieParser());
app.use(auditLogMiddleware);

// PayU callback/webhook — form-urlencoded body (hash over field values)
app.use(
  ["/api/payments/payu/callback", "/api/payments/payu/webhook"],
  express.urlencoded({ extended: false }),
);

// Invoices are NOT served statically: file names are sequential, so a public folder would
// expose every customer's invoice. Use the authenticated /api/payments/invoices/:id/download.

// For everything else using JSON (file uploads go through multer, not JSON)
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

// Routes
app.use("/api/public", publicRoutes); // /api/public/courses

app.use("/auth", authRoutes); // /auth/register, /auth/login
app.use("/api/student", studentRoutes); // /api/student/courses
app.use("/api/instructor", instructorRoutes); // /api/instructor/courses
app.use("/api/admin", adminRoutes); // /api/admin/enroll
app.use("/api/payments", paymentRoutes); // /api/payments/create-intent
app.use("/api/remidies", remidiesRoutes); // /api/remidies/user/* and /api/remidies/admin/*
app.use("/api/wallet", walletRoutes);

// Serve uploaded files
app.use("/uploads", express.static("uploads"));

// Health check (no configuration details)
app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    timestamp: new Date().toISOString(),
  });
});

// Root route
app.get("/", (req, res) => {
  res.json({ message: "Welcome to Vastu Backend API", version: "1.0.0" });
});

// Global error handler
import { NextFunction, Request, Response } from "express";
import logger from "./utils/logger";

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  const message =
    err?.message ||
    (typeof err === 'string' ? err : null) ||
    'Unknown Error';
  logger.error('Unhandled error', {
    message,
    name: err?.name,
    code: err?.code,
    stack: err?.stack,
  });

  const isClientError =
    typeof message === 'string' &&
    (message.startsWith('Cannot delete') ||
      message.startsWith('Only RESTOCK') ||
      message.startsWith('Stock movement not found') ||
      message.startsWith('At least one movement') ||
      message.startsWith('Product not found') ||
      message.startsWith('Insufficient stock') ||
      message.startsWith('Unit purchase cost') ||
      message.startsWith('Set opening unit cost') ||
      message.startsWith('Opening cost') ||
      message.startsWith('Coupon') ||
      message.startsWith('This coupon') ||
      message.startsWith('You have already used this coupon') ||
      message.startsWith('No registered user'));

  res.status(isClientError ? 400 : 500).json({
    success: false,
    error:
      isDevelopment || isClientError
        ? message
        : 'Internal Server Error',
  });
});

export default app;
