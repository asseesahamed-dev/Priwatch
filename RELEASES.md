# Priwatch — Publishing & Updating App Releases (GitHub Releases + Vercel)

The public download page lives at **`/download`** on your Vercel website (e.g. `https://priwatch.vercel.app/download`). It never displays fake buttons or broken links: each download button activates **only** when a real `https://` GitHub Release URL is configured in Vercel.

---

## First Release (v1.0.0)

1. Build the real installers (see [INSTALLERS.md](./INSTALLERS.md)):
   - `Priwatch-Setup.exe` (Windows 10/11 NSIS installer)
   - `Priwatch.apk` (signed Android APK)
2. Go to your GitHub repository → **Releases** → **Draft a new release**.
3. Create tag **`v1.0.0`**, add release notes, and upload **both** exact filenames:
   - `Priwatch-Setup.exe`
   - `Priwatch.apk`
4. Click **Publish release**.
5. In **Vercel** → Project **Settings** → **Environment Variables**, add:
   - `VITE_APP_VERSION` = `1.0.0`
   - `VITE_GITHUB_REPO` = `asseesahamed-dev/Priwatch`
   - `VITE_WINDOWS_DOWNLOAD_URL` = `https://github.com/asseesahamed-dev/Priwatch/releases/latest/download/Priwatch-Setup.exe`
   - `VITE_ANDROID_DOWNLOAD_URL` = `https://github.com/asseesahamed-dev/Priwatch/releases/latest/download/Priwatch.apk`
6. Trigger a Vercel redeploy.
7. **Verify both links live**: open `https://<your-site>.vercel.app/download` on Windows and Android, click both buttons, and confirm the actual `.exe` and `.apk` files download completely (HTTP 200/302 → real file size).

---

## Uploading Future Versions (v1.0.1, v1.1.0, …)

Because the URLs use **`/releases/latest/download/...`**:
1. Build new `Priwatch-Setup.exe` and `Priwatch.apk` with the same exact asset filenames.
2. Publish a new GitHub Release tagged **`v1.0.1`** (marked as **Latest**) and attach the new files.
   - GitHub automatically redirects `/releases/latest/download/Priwatch-Setup.exe` and `/releases/latest/download/Priwatch.apk` to the newest release!
3. Update `VITE_APP_VERSION` in Vercel to `1.0.1` and redeploy so the version badge on `/download` reflects the new release.
