import dotenv from 'dotenv';
dotenv.config();

const parseInteger = (value: string | undefined, fallback: number, min = 1): number => {
    const parsed = Number.parseInt(value ?? '', 10);
    const result = Number.isNaN(parsed) ? fallback : parsed;
    return result < min ? fallback : result;
};

const trimEnv = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    return value.trim().replace(/^["']|["']$/g, '');
};

export const config = {
    port: process.env.PORT || 3000,
    env: process.env.NODE_ENV || 'development',
    jwtSecret: process.env.JWT_SECRET || (() => { throw new Error('JWT_SECRET environment variable is required'); })(),
    databaseUrl: process.env.DATABASE_URL,
    passwordResetBaseUrl: process.env.PASSWORD_RESET_BASE_URL || 'http://localhost:3001/reset-password',
    passwordResetTtlMinutes: parseInteger(process.env.PASSWORD_RESET_TTL_MINUTES, 30),
    passwordResetOtpTtlMinutes: parseInteger(process.env.PASSWORD_RESET_OTP_TTL_MINUTES, 10),

    // FCM Push Notifications (Direct HTTP API)
    fcm: {
        serverKey: process.env.FCM_SERVER_KEY,
        enabled: !!process.env.FCM_SERVER_KEY,
    },

    // Notification Worker
    notification: {
        // Interval in minutes for checking pending notifications
        workerIntervalMinutes: parseInteger(process.env.NOTIFICATION_WORKER_INTERVAL, 5),
        notifyBeforeMinutes: parseInteger(process.env.NOTIFY_BEFORE_MINUTES, 30),
        meetingUrlWindowMinutes: parseInteger(process.env.MEETING_URL_WINDOW_MINUTES, 15),
    },

    // Google Places API (public reviews on website)
    google: {
        placesApiKey: process.env.GOOGLE_PLACES_API_KEY,
        placeId: process.env.GOOGLE_PLACE_ID,
        placeSearchQuery: process.env.GOOGLE_PLACE_SEARCH_QUERY || 'Vastu Arun Sharma Delhi',
        reviewsUrl:
            process.env.GOOGLE_REVIEWS_URL ||
            'https://www.google.com/search?q=Vastu+Arun+Sharma+Delhi+reviews',
    },

    // SMTP Config for Nodemailer
    smtp: {
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: parseInteger(process.env.SMTP_PORT, 587),
        secure: process.env.SMTP_SECURE === 'true', // true for 465, false for other ports
        user: trimEnv(process.env.SMTP_USER),
        pass: trimEnv(process.env.SMTP_PASS),
        from: trimEnv(process.env.SMTP_FROM) || 'noreply@vastuarunsharma.com',
        logOnly: process.env.SMTP_LOG_ONLY === 'true',
    },

    whatsapp: {
        adminPhone: process.env.WHATSAPP_ADMIN_PHONE || '',
        sessionPath: process.env.WHATSAPP_SESSION_PATH || '.wwebjs_auth',
        enabled: process.env.WHATSAPP_ENABLED !== 'false',
        chromiumPath: process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium',
    },

    telegram: {
        botToken: trimEnv(process.env.TELEGRAM_BOT_TOKEN) || '',
        adminChatId: trimEnv(process.env.TELEGRAM_ADMIN_CHAT_ID) || '',
        /** Linked from admin alerts (e.g. device requests). */
        adminPanelUrl: (trimEnv(process.env.ADMIN_PANEL_URL) || 'https://admin.vastuarunsharma.com').replace(/\/$/, ''),
        get enabled() {
            return process.env.TELEGRAM_ENABLED !== 'false' && !!this.botToken;
        },
    },

    stock: {
        defaultLowStockThreshold: parseInteger(process.env.DEFAULT_LOW_STOCK_THRESHOLD, 5),
    },

    payu: {
        useTest: process.env.PAYU_USE_TEST !== 'false',
        get merchantKey() {
            const raw = this.useTest
                ? (process.env.PAYU_MERCHANT_KEY || process.env.PAYU_TEST_MERCHANT_KEY)
                : process.env.PAYU_MERCHANT_KEY_PROD;
            return raw?.trim() || undefined;
        },
        get merchantSalt() {
            const raw = this.useTest
                ? (process.env.PAYU_MERCHANT_SALT || process.env.PAYU_TEST_MERCHANT_SALT)
                : process.env.PAYU_MERCHANT_SALT_PROD;
            return raw?.trim() || undefined;
        },
        /** Optional V2 salt used for mcpLookup HMAC-SHA1 in CheckoutPro SDK */
        get merchantSaltV2() {
            const raw = this.useTest
                ? (process.env.PAYU_MERCHANT_SALT_V2 || process.env.PAYU_TEST_MERCHANT_SALT_V2)
                : process.env.PAYU_MERCHANT_SALT_V2_PROD;
            return raw?.trim() || undefined;
        },
        /** Internet-reachable API base used for surl/furl */
        publicApiUrl: (process.env.PAYU_PUBLIC_API_URL || process.env.INVOICE_BASE_URL || 'http://localhost:3030').replace(/\/$/, ''),
        /** SPA origin to 302 after PayU callback */
        webReturnUrl: (process.env.PAYU_WEB_RETURN_URL || 'http://localhost:5173').replace(/\/$/, ''),
        get paymentUrl() {
            return this.useTest
                ? 'https://test.payu.in/_payment'
                : 'https://secure.payu.in/_payment';
        },
        get postServiceUrl() {
            return this.useTest
                ? 'https://test.payu.in/merchant/postservice.php?form=2'
                : 'https://info.payu.in/merchant/postservice.php?form=2';
        },
        /** CheckoutPro: "1" = test, "0" = production */
        get environment(): '0' | '1' {
            return this.useTest ? '1' : '0';
        },
    },

    paymentProvider: process.env.PAYMENT_PROVIDER || 'payu',

    /**
     * Fail-fast when PayU is the active provider but merchant credentials are missing.
     * Call once at process boot (see src/index.ts).
     */
    assertPayuConfigured() {
        if (this.paymentProvider !== 'payu') return;
        const key = this.payu.merchantKey;
        const salt = this.payu.merchantSalt;
        if (!key || !salt) {
            const env = this.payu.useTest ? 'test' : 'production';
            const hint = this.payu.useTest
                ? 'Set PAYU_MERCHANT_KEY + PAYU_MERCHANT_SALT (or PAYU_TEST_*) from PayU Dashboard → Test Mode → API Keys'
                : 'Set PAYU_MERCHANT_KEY_PROD + PAYU_MERCHANT_SALT_PROD on the server .env (never commit)';
            throw new Error(
                `PAYMENT_PROVIDER=payu but ${env} merchant key/salt is missing. ${hint}`,
            );
        }
    },

    upi: {
        merchantVpa: process.env.UPI_MERCHANT_VPA || 'payments@wizhub',
        merchantName: process.env.UPI_MERCHANT_NAME || 'WizHub',
        bankProvider: (process.env.PAYMENT_BANK_PROVIDER || 'mock') as
            | 'hdfc' | 'icici' | 'axis' | 'sbi' | 'kotak' | 'mock',
        bankApiKey: process.env.BANK_API_KEY || '',
        bankApiSecret: process.env.BANK_API_SECRET || '',
        bankMerchantId: process.env.BANK_MERCHANT_ID || '',
        bankBaseUrl: process.env.BANK_BASE_URL || 'https://api.mock-bank.local',
        paymentExpiryMinutes: parseInteger(process.env.UPI_PAYMENT_EXPIRY_MINUTES, 30),
        invoiceBaseUrl: process.env.INVOICE_BASE_URL || 'http://localhost:3030',
    },

    redis: {
        url: process.env.REDIS_URL || 'redis://localhost:6379',
        /** Off by default — PayU is sync; BullMQ/UPI workers need REDIS_ENABLED=true */
        enabled: process.env.REDIS_ENABLED === 'true',
        connectTimeoutMs: parseInteger(process.env.REDIS_CONNECT_TIMEOUT_MS, 10_000),
        commandTimeoutMs: parseInteger(process.env.REDIS_COMMAND_TIMEOUT_MS, 5_000),
        lockTtlMs: parseInteger(process.env.PAYMENT_LOCK_TTL_MS, 30_000),
        cacheTtlPendingSec: parseInteger(process.env.PAYMENT_STATUS_CACHE_TTL_PENDING_SEC, 3),
        cacheTtlTerminalSec: parseInteger(process.env.PAYMENT_STATUS_CACHE_TTL_TERMINAL_SEC, 300),
    },

    /** Per-window request caps (window = rateLimitWindowSec, default 60s) */
    security: {
        rateLimitWindowSec: parseInteger(process.env.RATE_LIMIT_WINDOW_SEC, 60),
        rateLimit: {
            authLoginMax: parseInteger(process.env.RATE_LIMIT_AUTH_LOGIN_MAX, 10),
            authPasswordResetMax: parseInteger(process.env.RATE_LIMIT_AUTH_PASSWORD_RESET_MAX, 5),
            paymentCreateMax: parseInteger(process.env.RATE_LIMIT_PAYMENT_CREATE_MAX, 20),
            paymentVerifyMax: parseInteger(process.env.RATE_LIMIT_PAYMENT_VERIFY_MAX, 30),
            webhookMax: parseInteger(process.env.RATE_LIMIT_WEBHOOK_MAX, 120),
            publicMax: parseInteger(process.env.RATE_LIMIT_PUBLIC_MAX, 120),
            globalMax: parseInteger(process.env.RATE_LIMIT_GLOBAL_MAX, 300),
        },
        /** Comma-separated IPs; empty = allow all (used by optional webhook allowlist middleware) */
        webhookIpAllowlist: (process.env.WEBHOOK_IP_ALLOWLIST || '')
            .split(',')
            .map((ip) => ip.trim())
            .filter(Boolean),
    },

    process: {
        /** api = HTTP only | worker = background jobs only | all = single-process (PayU) */
        role: (process.env.PROCESS_ROLE || 'all') as 'api' | 'worker' | 'all',
        runPaymentWorkers: process.env.RUN_PAYMENT_WORKERS === 'true',
    },

    queue: {
        paymentVerifyConcurrency: parseInteger(process.env.PAYMENT_VERIFY_CONCURRENCY, 10),
        invoiceConcurrency: parseInteger(process.env.INVOICE_WORKER_CONCURRENCY, 5),
        paymentVerifyAttempts: parseInteger(process.env.PAYMENT_VERIFY_ATTEMPTS, 20),
        paymentVerifyBackoffMs: parseInteger(process.env.PAYMENT_VERIFY_BACKOFF_MS, 5000),
    },

    database: {
        poolMax: parseInteger(process.env.DATABASE_POOL_MAX, 20),
        poolIdleTimeoutMs: parseInteger(process.env.DATABASE_POOL_IDLE_TIMEOUT_MS, 30_000),
        poolConnectionTimeoutMs: parseInteger(process.env.DATABASE_POOL_CONNECTION_TIMEOUT_MS, 10_000),
    },

    jwt: {
        refreshSecret: process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET || '',
        refreshTtlDays: parseInteger(process.env.JWT_REFRESH_TTL_DAYS, 30),
        accessTtlMinutes: parseInteger(process.env.JWT_ACCESS_TTL_MINUTES, 60),
    },

    googleWallet: {
        projectId: trimEnv(process.env.GOOGLE_CLOUD_PROJECT_ID),
        issuerId: trimEnv(process.env.GOOGLE_WALLET_ISSUER_ID),
        serviceAccountEmail: trimEnv(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL),
        /** PEM private key; newlines may be escaped as \n in env */
        privateKey: (() => {
            const raw = trimEnv(process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY);
            if (!raw) return undefined;
            return raw.replace(/\\n/g, '\n');
        })(),
        classSuffix: trimEnv(process.env.GOOGLE_WALLET_CLASS_SUFFIX) || 'vastu_order_receipt',
        origins: (process.env.GOOGLE_WALLET_ORIGINS ||
            'https://vastuarunsharma.com,https://www.vastuarunsharma.com,http://localhost:5173,http://localhost:3001')
            .split(',')
            .map((o) => o.trim())
            .filter(Boolean),
        logoUri: trimEnv(process.env.GOOGLE_WALLET_LOGO_URI) ||
            'https://vastuarunsharma.com/favicon.ico',
        hexBackgroundColor: trimEnv(process.env.GOOGLE_WALLET_HEX_BG) || '#1B4332',
        get configured() {
            return !!(this.issuerId && this.serviceAccountEmail && this.privateKey);
        },
    },
};
