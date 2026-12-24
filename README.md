# Personal OS

**A local-first personal studio for learning, reading, strategy, fitness, and everyday life.**

Personal OS replaces a scattered stack of SaaS subscriptions and notes with one calm, unified application that runs locally in SQLite and plain files on your machine, syncs privately to your iPhone over Tailscale as an installable PWA, and backs up into a single passphrase-encrypted file.

![Today Command Center — Light Mode](docs/screenshots/01-today-light.png)

---

## Why Local-First?

Your reading highlights, study mastery, training & recovery logs, relationships, and multi-year decisions belong on your own machine—not locked inside half a dozen proprietary clouds.

- **100% Local Storage:** SQLite + validated JSON files on `127.0.0.1`—no cloud backend, no SaaS account, no telemetry.
- **5 Calm Domains:** **Today**, **Learn**, **Library**, **Strategy**, and **Life**, connected by sub-100ms **`Cmd+K` Universal Search** and grounded cross-pillar synthesis.
- **Private iPhone PWA + Shortcuts:** Pair with Tailscale (`tailscale serve`) for a full-screen iPhone Home Screen app over Wi-Fi or 5G, plus 1-tap Apple Shortcuts for saving X/Safari links and logging workouts.
- **10-Year Durability:** 1-click **AES-256-GCM encrypted full-OS backup** (online SQLite snapshots + fitness logs + books + attachments) with SHA-256 verified restore and automatic pre-restore safety snapshots.
- **Zero-Friction Demo Mode:** First boot loads a rich fictional showcase (*Alex Rivera*) across every domain—then hit **Start Fresh** in Settings whenever you're ready for a clean slate.

---

## Quick Start (60 Seconds)

**Prerequisites:** Python 3.10+, Node.js 22.13+, and `npm`.

```sh
git clone https://github.com/patrickgoldstein/personal-os.git
cd personal-os
./start.sh
```

`./start.sh` sets up the Python virtual environment, installs dependencies, seeds the fictional **Alex Rivera** demo workspace on first boot, and launches the app at **[http://127.0.0.1:3000](http://127.0.0.1:3000)**. Press `Ctrl-C` to stop.

### Ready to Use It for Yourself?
Open **Backup & Workspace** (top header) → **Demo & Reset** → **Start Fresh (Clear All Data)** (or click **Start Fresh** in the top Demo Mode banner). Personal OS saves a local safety snapshot, clears the demo data, and keeps your workspace clean on every future restart.

---

## Tour of the 5 Domains

### 1. Today & Weekly Executive Review
Daily Command Center combining local calendar events, Garmin Morning Readiness (Sleep & Body Battery), checkable **Weekly Top 3 Priorities**, Life Admin deadlines, and a calm 10-minute **Sunday Weekly Review** pulling live signals across every pillar.

| Light Mode | Dark Mode |
| :---: | :---: |
| ![Today Light](docs/screenshots/01-today-light.png) | ![Today Dark](docs/screenshots/02-today-dark.png) |

### 2. Learn (Courses, Practice Dojo & Continuous Learning)
Math-first study guides, worked problems, exam cheat sheets, a dual-mode FSRS spaced-repetition **Practice Dojo**, and an interactive dependency-mapped **Continuous Learning** canvas.

![Learn Studio](docs/screenshots/04-learn-studio-light.png)

### 3. Library (In-App Book Reader, Highlights → Sparks, Resources & Synthesis)
- **In-App EPUB & PDF Book Reader:** Zero-scroll Single Page viewport fit (with smart PDF margin trimming), dark/sepia/light themes, and in-reader highlights that save directly as **Sparks** with 1-click **Jump to passage**.
- **Resources Inbox:** Unfurls web articles & X.com links with tags, notes, and promotion to Sparks/Lab/Learning.
- **Cross-Library Synthesis:** Strictly local-grounded AI synthesis across your Books, Sparks, Resources, Learning, and Lab with validated clickable `[S#]` source citations (works with `OPENAI_API_KEY` or deterministic local fallback).

![Library Books and Sparks](docs/screenshots/03-library-books-sparks-light.png)

### 4. Strategy (Living Directions, Decisions Lab & Investing)
Multi-year **Living Directions** (vision, thesis, tiered capabilities, milestones, immutable review diffs, portable JSON/Markdown export), a Decisions & Experiments **Lab**, and a local-first **Investing** research & portfolio decision ledger.

![Strategy Living Directions Dark](docs/screenshots/05-strategy-directions-dark.png)

### 5. Life (Fitness, Garmin Recovery, Meditation, People CRM & Life Admin)
- **Fitness:** Weekly Training Balance (Zones 1–5 accumulated time + Cardio `Run/Bike/Walk` & Strength `Upper/Lower/Both` breakdowns), 12-week consistency heatmap, dark-mode Training Trends, and structured 5-field workout notes.
- **Garmin Connect Integration (Optional, Local-Only):** Pulls Sleep, Body Battery, Resting HR, HRV, and Activities + HR Zones 1–5 locally via `garminconnect` (tokens stored at `chmod 600`, passwords never saved) alongside a **Readiness × Training Load** view.
- **People CRM & Catch-Up Prep:** Interaction logs, birthdays, follow-ups, and 1-click pre-meeting briefs that surface relevant Library items to share.
- **Life Admin & Meditation:** Home/car/tax tasks with dated maintenance activity timelines + a calm Meditation timer with selectable chimes and 28-day consistency tracking.

![Life Fitness and Recovery](docs/screenshots/06-life-fitness-recovery-light.png)

---

## Private iPhone PWA & Apple Shortcuts

Keep Personal OS bound strictly to `127.0.0.1` on your computer and reach it privately from your iPhone anywhere on Wi-Fi or 5G:

1. Install [Tailscale](https://tailscale.com/) (free personal plan) on your computer and iPhone, signed into the same tailnet, with **MagicDNS** and **HTTPS Certificates** enabled.
2. Run one command on your computer:
   ```sh
   tailscale serve --bg http://127.0.0.1:3000
   ```
3. Open `https://<your-machine>.<your-tailnet>.ts.net` in iPhone Safari → **Share → Add to Home Screen**.

*(Do not expose this single-user local app via Tailscale Funnel.)* Built-in setup guides inside **Resources** and **Fitness** walk through 1-tap Apple Shortcuts for saving X/Safari links (`/api/resources/quick-capture`) and logging workouts (`/api/fitness/quick-capture`). See [docs/mobile-tailscale.md](docs/mobile-tailscale.md).

<p align="center">
  <img src="docs/screenshots/07-mobile-today-light.png" alt="iPhone PWA Mobile View" width="320" />
</p>

---

## Encrypted Full-OS Backup & Restore

Click **Backup** in the top header to create a passphrase-encrypted `.posbackup` archive (PBKDF2-HMAC-SHA256 + AES-256-GCM) capturing online SQLite snapshots of all databases, fitness logs, books, and attachments with per-file SHA-256 checksums. Restore includes a full **Preview** step and automatically saves a local pre-restore safety snapshot first.

---

## Optional AI Features

AI actions (Course Tutor, Cross-Library Synthesis, People Catch-Up Prep) are strictly opt-in and grounded in your local data. To enable them, set `OPENAI_API_KEY` in your local environment before starting the backend. Without an API key, Personal OS runs 100% locally with deterministic offline fallbacks.

---

## Architecture

- **Frontend:** React + TypeScript + Vite (`frontend/`)
- **Backend:** FastAPI + SQLite + validated JSON journals (`backend/`)
- **Tests:** 296+ backend `pytest` tests + 87 Playwright E2E browser tests (light, dark, and mobile viewports)

See [docs/architecture.md](docs/architecture.md), [docs/security.md](docs/security.md), and [ROADMAP.md](ROADMAP.md) for deep technical details.

## License

[MIT](LICENSE)
