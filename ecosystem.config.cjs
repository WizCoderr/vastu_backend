// PM2 process file for the API (production runs on the VPS without Docker).
//   pm2 startOrReload ecosystem.config.cjs --update-env   (deploy.sh does this)
// Secrets come from .env in this folder, which Bun loads automatically.
module.exports = {
  apps: [
    {
      name: 'vastu-api',
      cwd: __dirname,
      script: 'scripts/start-api.sh',
      interpreter: 'bash',
      // One instance only: the Telegram bot (long polling), WhatsApp client and
      // background workers must not run twice.
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_restarts: 20,
      min_uptime: '20s',
      exp_backoff_restart_delay: 1000,
      max_memory_restart: '1500M',
      kill_timeout: 15000,
      time: true,
      env: {
        NODE_ENV: 'production',
        PROCESS_ROLE: 'all',
        PORT: '3030',
        // Only reachable through nginx on this server, as the Docker setup was.
        HOST: '127.0.0.1',
      },
    },
  ],
};
