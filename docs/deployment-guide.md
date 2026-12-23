# Production deployment (PM2 + nginx, no Docker)

Everything runs on one VPS behind the host's nginx:

| Site | What runs | Served by |
|---|---|---|
| `api.vastuarunsharma.com` | API (`~/vastu_backend`) under PM2 as `vastu-api` on `127.0.0.1:3030` | nginx → proxy |
| `vastuarunsharma.com` | Static build of `~/vastuarunsharma.com` in `/var/www/vastuarunsharma.com/current` | nginx → files |
| `admin.vastuarunsharma.com` | Static build of `~/admin.vastu` in `/var/www/admin.vastuarunsharma.com/current` | nginx → files |

Each repo has a `deploy.sh` that pulls `master`, builds and switches to the new version. CI runs it over SSH after tests pass on `master`.

The nginx site files live in each repo under `deploy/nginx/`.

---

## 1. One-time server setup

Run these as the deploy user (the one that owns `~/vastu_backend`), not root.

### Runtimes

```bash
# Bun: the API and the admin build. Use the version in .bun-version.
curl -fsSL https://bun.sh/install | bash -s "bun-v$(cat ~/vastu_backend/.bun-version)"
source ~/.bashrc

# Node 22 + npm: the website build and PM2
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# PM2, started on boot, with capped logs
sudo npm install -g pm2
pm2 startup systemd          # run the sudo command it prints
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 5
pm2 set pm2-logrotate:compress true
```

### Chromium (only for the WhatsApp client)

If you don't use WhatsApp alerts, set `WHATSAPP_ENABLED=false` in `~/vastu_backend/.env` and skip this step.

Otherwise, install Chromium and point `PUPPETEER_EXECUTABLE_PATH` in `.env` at it:

```bash
sudo apt install -y chromium      # Debian: /usr/bin/chromium
# Ubuntu: sudo snap install chromium   ->  /snap/bin/chromium
which chromium chromium-browser
```

### Folders for the two static sites

```bash
sudo mkdir -p /var/www/vastuarunsharma.com /var/www/admin.vastuarunsharma.com
sudo chown -R "$USER": /var/www/vastuarunsharma.com /var/www/admin.vastuarunsharma.com
# nginx must be able to read them
sudo chmod 755 /var/www/vastuarunsharma.com /var/www/admin.vastuarunsharma.com

# The website's security headers (CSP etc.) are read from its repo
sudo mkdir -p /etc/nginx/snippets
sudo ln -sfn ~/vastuarunsharma.com/security-headers.conf /etc/nginx/snippets/vastuarunsharma-security-headers.conf
```

---

## 2. Moving from Docker (one time)

Do this after merging the PM2 change into `master` in all three repos.

### 2a. Look before deleting

The backend container holds about 40 GB. Check what it is before the container is removed, because removing it deletes it:

```bash
docker exec vastu_backend sh -c 'cd /app && ls -laS | head -15'
```

Copy out anything worth keeping. These folders were near-empty, but copying them costs nothing:

```bash
cd ~/vastu_backend
git pull origin master
docker cp vastu_backend:/app/uploads/. uploads/ 2>/dev/null || true
docker cp vastu_backend:/app/storage/. storage/ 2>/dev/null || true
docker cp vastu_backend:/app/.wwebjs_auth/. .wwebjs_auth/ 2>/dev/null || true
docker cp vastu_backend:/app/logs/. logs/ 2>/dev/null || true
```

### 2b. Build the two sites while the old containers keep serving

```bash
cd ~/vastuarunsharma.com && git pull origin master && ./deploy.sh
cd ~/admin.vastu && git pull origin master && ./deploy.sh
```

### 2c. Switch nginx to the new configs

Find the current site files with `grep -ln "127.0.0.1:30" /etc/nginx/sites-enabled/*`. Back them up, then install the repo versions:

```bash
sudo mkdir -p /root/nginx-backup && sudo cp -a /etc/nginx/sites-available /root/nginx-backup/
for f in ~/vastu_backend/deploy/nginx/api.vastuarunsharma.com.conf \
         ~/vastuarunsharma.com/deploy/nginx/vastuarunsharma.com.conf \
         ~/admin.vastu/deploy/nginx/admin.vastuarunsharma.com.conf; do
  name=$(basename "$f" .conf)
  sudo cp "$f" /etc/nginx/sites-available/"$name"
  sudo ln -sfn /etc/nginx/sites-available/"$name" /etc/nginx/sites-enabled/"$name"
done
# Remove the old enabled site files that proxied to the containers (names from the grep above)
sudo nginx -t && sudo systemctl reload nginx
```

The repo configs assume the certificates are at `/etc/letsencrypt/live/<domain>/`. Compare with `sudo certbot certificates` and with your old site files. If `nginx -t` complains, fix the paths before reloading.

The website and admin panel are now served from `/var/www`, and the API still goes to the old container on port 3030.

### 2d. Move the API to PM2 (about one minute of API downtime)

```bash
docker stop vastu_backend        # frees port 3030
cd ~/vastu_backend && ./deploy.sh
pm2 status                       # vastu-api: online
curl -fsS https://api.vastuarunsharma.com/health
```

If something goes wrong, `pm2 delete vastu-api && docker start vastu_backend` brings the old API back.

### 2e. Remove Docker and free the space

```bash
docker rm -f vastu_backend vastu_website admin_vastu_panel
docker system prune -a -f        # images, stopped containers, build cache
df -h /
# Optional, once everything has worked for a few days:
# sudo apt purge -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
# sudo rm -rf /var/lib/docker /var/lib/containerd
```

### 2f. Fix the GitHub deploy secrets

The automatic deploys have been failing:
- **Backend:** the server rejects `SSH_PRIVATE_KEY`.
- **Website and admin panel:** `SERVER_IP` isn't set.

Set `SERVER_IP`, `SERVER_USER` and `SSH_PRIVATE_KEY` in each repo's Actions secrets. The key's public half must be in the deploy user's `~/.ssh/authorized_keys`.

---

## 3. Day to day

| Task | Command |
|---|---|
| Deploy by hand | `cd ~/<repo> && ./deploy.sh` (or `./deploy.sh <commit-sha>`) |
| API status / logs | `pm2 status`, `pm2 logs vastu-api` |
| Restart the API | `pm2 restart vastu-api` |
| Roll back a static site | `ls /var/www/<site>/releases`, then `ln -sfn /var/www/<site>/releases/<sha> /var/www/<site>/current` |
| Disk use | `df -h /`, `du -sh ~/.pm2/logs ~/vastu_backend/logs /var/www/*` |

What keeps the disk in check:
- PM2 logs are rotated by `pm2-logrotate`.
- The API's own log files stop at 5 × 10 MB each.
- Core dumps are disabled for the API (`scripts/start-api.sh`).
- The static sites keep their last 3 releases.
- Bun's download cache is cleared after each deploy.

Health check: `GET /health` on the API.
