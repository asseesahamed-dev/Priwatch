# PrivateRoom

A privacy-first, zero-account real-time video conferencing web application built for **Windows PCs/laptops** and **Android mobile devices** in the browser.

## Key Features

- **Zero Login / Zero Storage**: No Google login, email, phone number, accounts, recordings, chat logs, or room history. Sessions live strictly in RAM.
- **Password-Protected Rooms**: Custom room names and passwords hashed server-side with `crypto.scrypt` + per-room random salt and verified with `crypto.timingSafeEqual`.
- **Separate Credential Sharing**: Host can copy and share the room name and password separately from inside the room.
- **Real-Time Audio & Video**: Native WebRTC with Socket.IO token-authenticated signaling, STUN/TURN support, polite-peer glare-free negotiation, and automatic ICE restarts.
- **Live SFU Scaling Ready**: Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` on the server to switch seamlessly to LiveKit SFU mode for large rooms.
- **Real Screen Sharing with System Audio**: Uses `navigator.mediaDevices.getDisplayMedia` with explicit system/tab audio requests, simultaneous microphone capture, native stop-sharing detection, and honest warnings when a browser/OS does not support system audio.
- **Responsive Screen-Sharing Layouts**:
  - **Desktop**: ~78% shared screen on the left, ~22% scrollable vertical participant strip on the right with names below thumbnails.
  - **Android / Mobile**: Shared screen on top with a horizontally scrollable, collapsible participant strip and touch-friendly controls.
- **Real Microphone Activity Detection**: Web Audio API `AnalyserNode` RMS volume monitor highlights active speakers (no fake indicators).
- **Host Controls**: View participants, mute participants (sends direct mute command), remove participants (invalidates their session token), lock/unlock room access, and close the room for everyone.
- **Automatic Cleanup**: Rooms expire and delete themselves automatically when closed, emptied, or past TTL. Supports in-memory storage (default) or Redis with TTL (`REDIS_URL`).

## Project Structure

```
privateroom/
├── server/                 # Node.js + Express + Socket.IO + optional Redis & LiveKit
│   ├── src/
│   │   ├── config.ts       # Env config (STUN/TURN, TTLs, Redis, LiveKit)
│   │   ├── crypto.ts       # scrypt password hashing & ephemeral tokens
│   │   ├── store.ts        # Ephemeral InMemory & Redis room stores
│   │   ├── signaling.ts    # Authenticated WebRTC signaling & host controls
│   │   ├── types.ts        # Shared server types
│   │   └── index.ts        # Express REST API & HTTP/WS server
│   ├── .env.example
│   └── Dockerfile
└── client/                 # React + TypeScript + Vite + Tailwind CSS v4 + Lucide
    ├── src/
    │   ├── context/SessionContext.tsx  # In-memory-only session state
    │   ├── hooks/useWebRTCRoom.ts      # Unified WebRTC P2P + LiveKit SFU engine
    │   ├── lib/                        # API client, Web Audio meter, media utils
    │   ├── components/                 # VideoTile, ScreenShareStage, Drawers, Modals
    │   └── pages/                      # Landing, Create, Join, Room, Closed
    ├── .env.example
    └── vercel.json
```

## Quick Start (Local Development)

1. Install dependencies for both server and client:
   ```bash
   cd privateroom
   npm run install:all
   ```
   *(On Windows PowerShell if scripts are disabled, use `npm.cmd` instead of `npm`.)*

2. Start the backend server (port `4000`):
   ```bash
   npm run dev:server
   ```

3. Start the frontend dev server (port `5173`):
   ```bash
   npm run dev:client
   ```

4. Open `http://localhost:5173` in two browser tabs or windows to test real-time calls and screen sharing!

## Testing on an Android Phone (LAN HTTPS)

Mobile browsers require **HTTPS** (a Secure Context) to access camera, microphone, and screen APIs on non-localhost addresses.

1. Run the backend normally (`npm run dev:server`).
2. Start the frontend with built-in self-signed SSL:
   ```bash
   npm run dev:client:https
   ```
3. On your Android phone connected to the same Wi-Fi, open `https://<your-pc-lan-ip>:5173` and accept the local development certificate warning.

*(Note: Android browsers generally do not support capturing system/device audio during web screen sharing. PrivateRoom detects this accurately and notifies users while keeping their microphone active.)*

## Global Deployment & Native Installers

- **Cloud deployment (Vercel + Render/Railway + LiveKit Cloud)**: see [DEPLOYMENT.md](./DEPLOYMENT.md).
- **Windows Desktop installer (`PrivateRoom-Setup.exe`) & Android (`PrivateRoom.apk` / `PrivateRoom.aab`)**: see [INSTALLERS.md](./INSTALLERS.md).

## Production Deployment

### Frontend (Vercel)
- Set root directory to `client`.
- Build command: `npm run build`
- Output directory: `dist`
- Environment variable: `VITE_SERVER_URL=https://your-backend-domain.com`

### Backend (Render / Railway / Fly.io / VPS)
- Deploy `server/` (Dockerfile included).
- Required env vars:
  - `NODE_ENV=production`
  - `CLIENT_ORIGINS=https://your-privateroom.vercel.app`
- Recommended for restrictive cellular/corporate NATs:
  - `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL`
- Optional for multi-instance temporary state with TTL:
  - `REDIS_URL`
- Optional for SFU scaling (large rooms):
  - `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
