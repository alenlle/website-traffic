# Website Load Tester

Controlled, authorized-domain-only load testing and browser behaviour
simulation for your own website. Drives real Chromium sessions with
Playwright, ramps concurrency gradually, measures client-side page
performance, optionally pulls real server CPU/RAM/network stats from an
agent you run on your own server, and reports results live on a dashboard.

**This tool only ever navigates to domains you list in `AUTHORIZED_DOMAINS`.**
Every navigation (direct, search-engine entry, and discovered internal
links) is checked against that allowlist before it happens.

## What it does

- Launches real Chromium browser sessions via Playwright, **visible on
  screen by default** (uncheck "Show Chromium window" on the dashboard, or
  pass `headless: true`, to run it hidden instead).
- Every session (= one Chromium) opens **multiple tabs at once in the same
  browser**: one tab goes straight to your URL, and one more tab per search
  engine listed in `src/config/searchEngines.json` - each of those searches
  the session's keyword, finds your site in the results (homepage, a service
  page, whatever page ranks), and **clicks that result link** - a genuine
  click-through, the same as a real visitor, not a direct jump to the URL.
  If no matching result link is found, or the click doesn't land on your
  domain, that tab falls back to opening the URL directly - but still with
  the search engine's results-page URL set as the `Referer`, so your site's
  analytics attributes the visit to that search engine (organic search), not
  to "direct" traffic. The session's own dedicated "direct" tab is the only
  one that opens with no referrer at all. One-shot per tab - never retried,
  never used to probe the search engine itself.
- **Multiple keywords = one Chromium per keyword.** Put one keyword (or a
  `site:yourdomain.com` query) per line in "Search Keywords" on the
  dashboard; each session that spawns picks the next one in order (cycling
  back to the start if there are more sessions than keywords), and every
  search-engine tab in that session searches that same keyword. Leave it
  blank to auto-use `site:<your-domain>` everywhere.
- **Add or remove search engines by editing `src/config/searchEngines.json`**
  - no code changes, no restart needed, it's read fresh on every test start.
  Some engines need quirks of their own to submit the search box reliably -
  e.g. Bing needs Enter pressed twice (confirmed by testing); that's the
  `"doubleEnter": true` flag already set on its entry.
- **If a search engine serves a CAPTCHA/anti-bot challenge** (e.g. Google's
  "unusual traffic" page, or a reCAPTCHA/hCAPTCHA/Arkose iframe) instead of
  real results, the tool detects it and falls back straight to the target
  URL for that tab - it never attempts to solve or click through it, by
  design (see Safety notes). How often this happened shows as "⚠ N
  captcha/challenge screens skipped" on the dashboard.
- **Optional backlink/third-party link-health check.** Put one URL per line
  in "Backlink / Third-party URLs" (Advanced settings) - pages elsewhere
  where your site is supposedly linked (a directory listing, a blog post
  that mentioned you, etc). Each session that spawns checks the next one in
  the list (cycling, same as keywords): it opens that page, looks for a link
  to your target domain, and clicks it through if found - exactly like the
  search-engine tabs. If the link can't be found, that's reported as broken,
  not silently covered up - see "Backlink link-health" on the dashboard and
  `backlinkHealth` in the exported report (JSON/CSV/PDF) for exactly which
  URLs failed. Leave it blank and no backlink tab is added at all.
- **Before reading a backlink page, it dismisses popups/overlays** (cookie
  consent banners, newsletter signup modals, etc) - up to two stacked ones -
  the same way a real visitor would, so a link hidden underneath one isn't
  missed. This is ordinary page interaction, not an anti-bot bypass: it only
  looks for an actual visible close button (`aria-label="Close"`, `.close`,
  a lone ×/✕/✖/✗ icon, etc), never anything resembling a CAPTCHA/challenge.
- **Target URL, Search Keywords, and Backlink URLs are hardcoded in
  `src/config/defaults.js`'s `testDefaults`** for this site
  (freelancersdev.com) so the dashboard form comes pre-filled every time -
  nothing to retype. Still an editable text field if you ever need to
  override it for one run; change the default in `defaults.js` to update it
  for good.
- The dashboard keeps only Target URL and Search Keywords visible by
  default; everything else (concurrency, timing, ramp-up...) is under a
  collapsed "Advanced settings" section with sensible defaults already
  filled in, and Target URL auto-fills itself when only one domain is in
  `AUTHORIZED_DOMAINS`.
- Scrolls pages, discovers header/footer/nav links, visits a configurable
  number of internal pages, never clicks the same link twice, never submits
  forms or logs in.
- Gradually ramps concurrent sessions up to a configured cap, with a
  configurable test duration and cooldown.
- Aborts automatically if the error rate or average response time crosses
  a safety threshold (see `.env`), or on the dashboard's Emergency Stop.
- Captures Navigation Timing (DNS/connect/TTFB/DOMContentLoaded/full load),
  HTTP status, failed requests, and JS errors per page visit.
- Optionally polls a small agent (`server-agent/agent.js`) you run on your
  own server for real CPU/RAM/network numbers during the test.
- Live dashboard (WebSocket-driven charts) + CSV/JSON/PDF reports per run.

## Project structure

```
load-test-tool/
  src/
    server.js            Express + WebSocket server, entry point
    config/defaults.js     env-driven configuration
    config/searchEngines.json  <- EDIT THIS to add/remove search engines
    config/searchEngines.js    loads/validates searchEngines.json
    db/                   SQLite schema + prepared statements
    engine/
      domainAuthorization.js   allowlist enforcement (used everywhere)
      sessionRunner.js         one session = one browser, multiple tabs
      searchEngineEntry.js     one-shot search + click-through for a tab
      metricsCollector.js      Navigation Timing + error tracking
      serverMonitor.js         polls the server-agent
      loadTestEngine.js        ramp-up/concurrency/safety orchestrator
    routes/api.js          REST API (start/stop/status/reports)
    reports/reportGenerator.js  CSV/JSON/PDF export
    ws/wsServer.js          real-time broadcast to the dashboard
  public/                 dashboard (HTML/CSS/vanilla JS + Chart.js)
  server-agent/agent.js   run THIS on your own server for real metrics
  tests/                  node:test unit tests
  data/                   SQLite DB + activity log (gitignored)
  reports-output/         exported CSV/JSON/PDF reports (gitignored)
```

## Installation

```bash
cd load-test-tool
npm install
npm run install-browsers   # downloads Chromium for Playwright
cp env.example .env
```

Edit `.env`:

```
AUTHORIZED_DOMAINS=example.com,www.example.com
PORT=4000
# Optional, for real server CPU/RAM/network metrics:
SERVER_AGENT_URL=http://your-server:4100/metrics
SERVER_AGENT_TOKEN=some-long-random-shared-secret
```

## Adding/removing search engines

Edit **`src/config/searchEngines.json`**:

```json
[
  { "name": "google", "enabled": true, "url": "https://www.google.com", "box": "input[name=\"q\"], textarea[name=\"q\"]" },
  { "name": "bing", "enabled": true, "url": "https://www.bing.com", "box": "input[name=\"q\"], textarea[name=\"q\"]" },
  { "name": "duckduckgo", "enabled": true, "url": "https://duckduckgo.com", "box": "input[name=\"q\"], textarea[name=\"q\"]" }
]
```

Set `"enabled": false` to skip one without deleting it, or add a new block
for another engine (most use a search box named `q`; `box` is the CSS
selector the tool fills in and presses Enter on). No restart needed - this
file is re-read every time you click Start Test.

## Running

```bash
npm start
```

Open `http://localhost:4000`. The dashboard shows the authorized-domain
allowlist, a test-configuration form, live stats/charts, and a table of
past runs with CSV/JSON/PDF export links.

### Optional: real server metrics

On the server that hosts the site you're testing (must be a machine you
control):

```bash
AGENT_PORT=4100 AGENT_TOKEN=some-long-random-shared-secret node server-agent/agent.js
```

Point `SERVER_AGENT_URL`/`SERVER_AGENT_TOKEN` in the load tester's `.env`
at it. Without this, the dashboard still shows all client-side metrics;
CPU/RAM fields just read "n/a" (the tool never fabricates server numbers).

## Running from the CLI (headless, no dashboard)

`src/cli.js` runs one bounded test straight from the terminal - no Express
server, no WebSocket, no browser window needed - then prints a summary to
the console and exits. Useful anywhere there's no reachable URL for the
dashboard, e.g. a CI runner. Check your site's own analytics for the
resulting traffic instead of a generated report file.

```bash
TARGET_URL=https://example.com \
AUTHORIZED_DOMAINS=example.com \
TOTAL_SESSIONS=10 \
MAX_CONCURRENT_SESSIONS=5 \
TEST_DURATION_SECONDS=300 \
npm run run-test
```

All env vars are optional except `AUTHORIZED_DOMAINS` (same allowlist rule as
the dashboard - the test is blocked without it). Anything left unset falls
back to `testDefaults` in `src/config/defaults.js`. Recognized vars:
`TARGET_URL`, `SEARCH_KEYWORDS`, `BACKLINK_URLS`, `TOTAL_SESSIONS`,
`MAX_CONCURRENT_SESSIONS`, `RAMP_UP_SECONDS`, `TEST_DURATION_SECONDS`,
`COOLDOWN_SECONDS`, `PAGES_PER_SESSION`. The CLI always runs headless (no
display exists in CI), regardless of the dashboard's `headless` default.

### Running it from GitHub Actions (free, no VPS)

`.github/workflows/load-test.yml` runs `npm run run-test` on demand from
GitHub's own free Actions runners:

1. Push this repo to GitHub (public repo = unlimited free Actions minutes).
2. Open the repo's **Actions** tab -> **Run load test** -> **Run workflow**
   -> **Run workflow** again. Nothing to fill in - anyone with write access
   can trigger it with two clicks.
3. Watch the run's log for the summary printed at the end, or check your
   site's analytics for the traffic it generated - no report file is
   produced or uploaded.

By default it targets `https://freelancersdev.com` (matching
`testDefaults` in `src/config/defaults.js`). To point it at a different
site, duration, or session count **without touching the workflow file**,
set repo **Variables** (not Secrets - these values aren't sensitive) at
**Settings -> Secrets and variables -> Actions -> Variables tab -> New
repository variable**: `TARGET_URL`, `AUTHORIZED_DOMAINS`,
`SEARCH_KEYWORDS`, `TOTAL_SESSIONS`, `MAX_CONCURRENT_SESSIONS`,
`TEST_DURATION_SECONDS`. Any left unset keep using the defaults above.

This is job-based, not an always-on server: each run is one bounded test
that starts when you click the button (or on a `schedule:` cron you add
yourself) and stops on its own - there is no live dashboard reachable from
GitHub Actions. For a dashboard you can open any time to start/stop tests
and watch live charts, see "Deploying to a VPS" below.

## Deploying to a VPS (e.g. Hostinger) for 24/7 uptime

This keeps the **dashboard itself always reachable** so you can log in and
start a bounded test (fixed duration, as configured) whenever you want -
it does not make the tool generate traffic non-stop on its own. Nothing
here starts a test automatically; you still press Start.

1. **Provision the VPS.** Any Hostinger VPS plan with Ubuntu 22.04/24.04
   works. SSH in as root (or a sudo user).

2. **Install Node.js, git, and Playwright's OS dependencies:**
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo bash -
   sudo apt-get install -y nodejs git
   ```

3. **Get the code onto the VPS** (push this repo somewhere you control and
   clone it, or `scp -r load-test-tool user@your-vps-ip:/opt/`), then:
   ```bash
   cd /opt/load-test-tool
   npm install
   npx playwright install --with-deps chromium   # pulls in libnss3 etc. too
   cp env.example .env
   ```

4. **Edit `.env`** - on a VPS these two are not optional:
   ```
   AUTHORIZED_DOMAINS=yourdomain.com,www.yourdomain.com
   DASHBOARD_USERNAME=choose-a-username
   DASHBOARD_PASSWORD=choose-a-long-random-password
   HOST=127.0.0.1
   PORT=4000
   ```
   `DASHBOARD_USERNAME`/`DASHBOARD_PASSWORD` turn on HTTP Basic Auth for the
   whole dashboard (page, API, and the live-stats WebSocket) - without them
   anyone who finds the URL could start/stop tests. `HOST=127.0.0.1` keeps
   the app itself reachable only from the VPS, so Nginx (next step) is the
   only way in from outside.

5. **Put Nginx in front of it with HTTPS** (reverse proxy to `127.0.0.1:4000`):
   ```bash
   sudo apt-get install -y nginx
   ```
   `/etc/nginx/sites-available/load-test-tool`:
   ```nginx
   server {
     listen 80;
     server_name dashboard.yourdomain.com;
     location / {
       proxy_pass http://127.0.0.1:4000;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;   # needed for the /ws channel
       proxy_set_header Connection "upgrade";
       proxy_set_header Host $host;
     }
   }
   ```
   ```bash
   sudo ln -s /etc/nginx/sites-available/load-test-tool /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo apt-get install -y certbot python3-certbot-nginx
   sudo certbot --nginx -d dashboard.yourdomain.com   # free HTTPS cert
   ```

6. **Lock the firewall down** so only SSH/HTTP/HTTPS are reachable (the app
   port itself is already `127.0.0.1`-only, this is belt-and-suspenders):
   ```bash
   sudo ufw allow OpenSSH
   sudo ufw allow 80,443/tcp
   sudo ufw enable
   ```

7. **Keep it running 24/7 with pm2** (auto-restarts on crash, survives
   reboots):
   ```bash
   sudo npm install -g pm2
   pm2 start ecosystem.config.js
   pm2 save
   pm2 startup   # prints a command to run once, to enable start-on-reboot
   ```
   `pm2 logs load-test-tool` for live logs, `pm2 restart load-test-tool`
   after you edit `.env` or pull code changes.

8. **No display on a VPS** - when starting a test from the dashboard, check
   "Show Chromium window" **off** (headless) in Advanced settings; a visible
   browser window has nowhere to render over SSH and the test will fail
   with a clear error telling you so. (If you specifically need to watch it
   render, install `xvfb` and wrap the start command with `xvfb-run`, but
   that's extra complexity most people won't need here.)

## Testing

```bash
npm test
```

Runs the `node:test` suite (currently covers the domain-authorization guard
that every navigation path depends on).

## Database

SQLite is used out of the box (`data/loadtest.db`, created automatically).
For production-scale, long-running reporting, migrate `src/db/database.js`
to a `pg`-backed implementation against PostgreSQL - the prepared-statement
shape and `schema.sql` translate directly to equivalent `CREATE TABLE`
statements.

## Safety notes

- **"24/7" means the dashboard stays reachable, not that tests run
  non-stop.** Nothing in this tool starts a test on its own - every run is
  one you started, with a fixed duration/cooldown you set. Running it
  continuously against search engines would risk looking like traffic/rank
  manipulation, which is explicitly against the point of this tool (see
  below) - don't script it to loop tests back-to-back forever.
- Set `DASHBOARD_USERNAME`/`DASHBOARD_PASSWORD` in `.env` before exposing
  the dashboard on a public server/VPS - without them there is no login at
  all on the page, the API, or the live-stats WebSocket.
- Testing is hard-blocked outside `AUTHORIZED_DOMAINS`.
- `MAX_ERROR_RATE_PERCENT`, `MAX_AVG_RESPONSE_MS`, and
  `MAX_CONCURRENCY_HARD_CAP` in `.env` bound every run.
- The dashboard's Emergency Stop calls `POST /api/tests/stop`, which aborts
  new sessions immediately, lets in-flight ones close cleanly, and shuts the
  browser down.
- All activity is logged to `data/activity.log`.
- Never run this against a domain you don't own or have written permission
  to load-test, and never use the search-engine tabs to scrape search
  results, manipulate rankings, or defeat bot protections - each tab is a
  single controlled click-through, nothing more.
- The backlink feature exists to **check that your existing backlinks are
  live and still point to your site**, and as another realistic load-test
  entry point - not to generate repeated/automated click traffic through
  third-party sites to inflate referral numbers or make backlinks look more
  "active" for SEO purposes. That's traffic/ranking manipulation regardless
  of framing, and this tool won't be extended to do it at scale or on a loop.
