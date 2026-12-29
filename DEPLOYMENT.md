# PrivateRoom — Global Deployment Guide

Deploy **PrivateRoom** with **Vercel** (React frontend), **Render or Railway** (Node.js + Socket.IO backend), and **LiveKit Cloud** (global WebRTC SFU with automatic TURN/TLS relays).

---

## Step 1: Set Up LiveKit Cloud (Global Media + TURN)
1. Create a free project at https://cloud.livekit.io.
2. Copy these 3 values (keep API key & secret **only on the backend** — never put them in Vercel!):
   - `LIVEKIT_URL` (starts with `wss://...livekit.cloud`)
   - `LIVEKIT_API_KEY`
   - `LIVEKIT_API_SECRET`

*(Optional: If you also want standalone TURN fallback for WebRTC P2P mode, set `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL`. Optional Redis for multi-instance temporary room TTLs: set `REDIS_URL`.)*

---

## Step 2: Push Repository to GitHub
From `C:\Users\ASSEES\.gemini\antigravity\scratch\privateroom`:
```powershell
git init
git add .
git commit -m "Prepare PrivateRoom for global production deployment"
git branch -M main
git remote add origin https://github.com/<your-username>/privateroom.git
git push -u origin main
```

---

## Step 3: Deploy Backend (Render — recommended, or Railway)

### Option A: Render (`render.yaml`)
1. Go to https://dashboard.render.com → **New** → **Blueprint** → select your GitHub repo.
2. Render reads `render.yaml` and builds using the root `Dockerfile` (compiles `@privateroom/shared` + `server` cleanly).
3. Fill in these environment variables:
   - `LIVEKIT_URL` = `wss://your-project.livekit.cloud`
   - `LIVEKIT_API_KEY` = `your-api-key`
   - `LIVEKIT_API_SECRET` = `your-api-secret`
   - `CLIENT_ORIGINS` = `https://your-app.vercel.app` *(update right after Step 4)*
   - *(Optional)* `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL`, `REDIS_URL`
4. Verify health endpoint:
   `https://<your-backend>.onrender.com/api/health`
   Confirm `"status": "ok"` and `"mediaMode": "livekit"`.

### Option B: Railway (`railway.toml`)
1. Connect your GitHub repo at https://railway.app → set the same env vars (`NODE_ENV=production`, `SERVE_STATIC=false`, `ROOM_TTL_SECONDS=21600`, `CLIENT_ORIGINS`, `LIVEKIT_*`).
2. Railway automatically builds with root `Dockerfile` and runs `/api/health`.

---

## Step 4: Deploy Frontend (Vercel)
1. Go to https://vercel.com/new and import your GitHub repo.
2. Leave **Root Directory** as the **repository root** (`.` — Vercel automatically reads root `vercel.json` to build `@privateroom/shared` first and serve `client/dist`).
3. Add **one** environment variable:
   - `VITE_SERVER_URL` = `https://<your-backend>.onrender.com` *(no trailing slash; never add LiveKit secrets here!)*
4. Deploy and copy your live Vercel URL (e.g. `https://privateroom-xxx.vercel.app`).
5. Go back to Render/Railway and set `CLIENT_ORIGINS=https://privateroom-xxx.vercel.app` (comma-separated if you add a custom domain).

---

## Step 5: Verify Cross-Network Global Access (Must Pass Before Declaring Ready)
Test between **two different networks** (e.g., Windows PC on home Wi-Fi + Android phone on 4G/5G mobile data):
1. Open `https://<your-app>.vercel.app` on both devices.
2. Check backend health reports `"mediaMode": "livekit"` and zero CORS errors in DevTools.
3. Host (Windows Chrome/Edge) creates a room with custom name & password.
4. Participant (Android Chrome on mobile data):
   - Wrong password shows an inline error.
   - Correct password joins cleanly over HTTPS/WSS.
5. Host selects a local H.264/AAC `.mp4` movie (only the host has the file).
6. Participant automatically receives **both movie video and audio** (click **Enable Movie Audio** if prompted by browser autoplay policy) without selecting any file.
7. Test Pause, Resume, Seek, mic/camera toggle, and Screen Share.
8. Confirm closing the room disconnects both devices immediately and deletes the temporary room.

---

## Security & Privacy Checklist
- No `LIVEKIT_API_SECRET` or `TURN_CREDENTIAL` exists in `client/`.
- Backend verifies passwords with `crypto.scrypt` + `crypto.timingSafeEqual`.
- Rooms automatically expire after `ROOM_TTL_SECONDS` (`21600s` = 6 hours) and clear immediately when emptied or closed.
- No permanent user accounts, recordings, chat logs, or cloud movie uploads.
