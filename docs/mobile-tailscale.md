# Mobile PWA, Private Tailscale HTTPS & iOS Share Sheet Setup

Personal OS can be used as an installable full-screen iPhone Progressive Web App (PWA) and receive 1-tap links from Safari or X.com over your private Tailscale network — with **zero cloud database** and **zero public internet exposure**.

## Security Model

1. **Strict Loopback Binding (`127.0.0.1` only)**
   - Both the FastAPI backend (`127.0.0.1:8000`) and Vite frontend (`127.0.0.1:3000`) bind strictly to the Mac's loopback interface (`127.0.0.1`), never `0.0.0.0`.
   - Local Wi-Fi peers on cafés, airports, or shared LANs cannot reach either port directly.
2. **Tailnet-Only WireGuard HTTPS (`tailscale serve`, never `funnel`)**
   - Running `tailscale serve --bg http://127.0.0.1:3000` exposes the local Vite server exclusively to authenticated devices signed into your private Tailscale tailnet over end-to-end encrypted WireGuard + automatic TLS (`https://<mac-name>.<tailnet>.ts.net`).
   - Vite proxies `/api/*` over loopback to `http://127.0.0.1:8000`, so a single private HTTPS origin serves both the UI and API.
   - **Never** run `tailscale funnel` — Personal OS is single-user local software without public multi-user authentication.
   - Any device permitted by your tailnet access rules to reach this service can use the app and its API; the app does not add its own login. Restrict tailnet access accordingly.
3. **Host Header & CORS Hardening**
   - Vite `server.allowedHosts` permits only `localhost`, `127.0.0.1`, and `.ts.net`.
   - FastAPI CORS allows localhost dev origins alongside private `https://*.ts.net` origins validated by `^https://[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.ts\.net(?::\d+)?$` (never `*`, rejecting `http://*.ts.net` and spoofed suffixes such as `https://evil.ts.net.attacker.com`).
   - CORS is not authentication: this pattern includes hostnames from other tailnets. Do not browse untrusted `ts.net` sites on a browser that can reach the local backend, and do not rely on CORS to enforce tailnet access.
4. **Single Local SQLite Source of Truth**
   - All captured links, X.com plain-text snapshots, notes, and categories persist directly in git-ignored `local-data/daily-life.sqlite` on your Mac.

## MacBook Sleep Caveat

Because Personal OS runs directly on your Mac with no cloud relay:

- Your Mac must be **awake** with Personal OS (`uvicorn` + `npm run dev`) and Tailscale running when you open the iPhone PWA or trigger the Share Sheet Shortcut.
- When working away from your desk, keep the Mac awake on power (macOS Energy Saver / `caffeinate -dimsu` / Amphetamine).
- To disable remote tailnet access at any time:
  ```sh
  tailscale serve reset
  ```

## Step 1 — Enable Private Tailscale HTTPS on Mac

1. In the Tailscale admin console, ensure **MagicDNS** and **HTTPS Certificates** are enabled for your tailnet.
2. Start the backend (`127.0.0.1:8000`) and frontend (`127.0.0.1:3000`) as usual (`docs/academic-preview.md`).
3. Proxy `http://127.0.0.1:3000` to your private tailnet in the background:
   ```sh
   tailscale serve --bg http://127.0.0.1:3000
   ```
4. Check `tailscale serve status` (or open **Resources → Browser Clipper → iPhone PWA & Share Sheet** in Personal OS) to copy your exact `https://<mac-name>.<tailnet>.ts.net` URL.

## Step 2 — Install the iPhone Home Screen PWA

1. Install and connect the **Tailscale** app on your iPhone.
2. Open `https://<mac-name>.<tailnet>.ts.net` in **Safari** on iPhone.
3. Tap **Share** → **Add to Home Screen** → **Add**.
4. Personal OS installs with its custom Warm Paper studio icon, `#F7F4EE` theme color, `display: standalone` chrome-free layout, and `viewport-fit=cover` safe-area insets for the iPhone Dynamic Island/notch and home indicator.
5. No offline-caching Service Worker is registered, ensuring Vite bundles and `/api/*` responses are never served stale.

## Step 3 — 1-Tap iOS Share Sheet Apple Shortcut

`POST /api/resources/quick-capture` is purpose-built for Apple Shortcuts' **Get Contents of URL** action:

- Accepts either **JSON** (`application/json`) or **Form** (`application/x-www-form-urlencoded` / `multipart/form-data`) payloads:
  - `url` *(required)* — `http://` or `https://` URL (also extracts the URL cleanly if an iOS app wraps it in share caption text).
  - `title` *(optional)* — auto-unfurled via the SSRF-safe metadata unfurler when blank or when an `x.com` / `twitter.com` post is shared, degrading gracefully offline so capture never fails.
  - `quote` or `snapshot_text` *(optional)* — stored permanently in SQLite (auto-populated from X.com oEmbed plain text when sharing an X post).
  - `note` *(optional)* — personal context ("Why I saved this").
  - `category_name` *(optional)* — case-insensitive match against existing Resource categories (falls back safely to `General`).
  - `tags` *(optional)* — JSON string array or comma-separated string.
- **Deduplication & Response:** Repeat captures of an existing URL reuse the existing Resource record (merging any new tags, notes, or missing snapshot) and return:
  ```json
  {
    "id": 42,
    "title": "@karpathy: Tokenization is at the heart of many subtle LLM bugs…",
    "url": "https://x.com/karpathy/status/189999999999",
    "category_name": "General",
    "source_type": "x",
    "status": "inbox",
    "deduplicated": false,
    "message": "Saved to Personal OS Resources"
  }
  ```

### Apple Shortcut Recipe (`Save to Personal OS`)

1. Open **Shortcuts** on iPhone, tap **+**, and name the shortcut **Save to Personal OS**.
2. Tap **(i)** → enable **Show in Share Sheet**, and set the top action to **Receive `URLs` and `Safari web pages` input from Share Sheet**.
3. Add **Get Contents of URL**:
   - **URL:** `https://<mac-name>.<tailnet>.ts.net/api/resources/quick-capture`
   - **Method:** `POST`
   - **Request Body:** `JSON`
   - **Fields:**
     ```json
     {
       "url": "<Shortcut Input>",
       "note": "",
       "category_name": "General"
     }
     ```
4. Add **Get Dictionary Value** → get **Value** for `message` in `Contents of URL`.
5. Add **Show Notification** → set body to `Dictionary Value` (*"Saved to Personal OS Resources"*).
