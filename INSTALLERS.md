# Building Native Installers (Windows & Android)

PrivateRoom reuses one shared backend (`server/`), one shared TypeScript core (`packages/shared/`), and one shared React UI (`client/`).

> **Important:** Do NOT use `localhost` in production installer builds. Set `VITE_SERVER_URL=https://<your-deployed-backend>` in `client/.env.production` before building installers!

---

## 1. Windows Desktop Installer (`PrivateRoom-Setup.exe`)

### Prerequisites (one-time on Windows 10/11)
WebView2 is already installed on Windows 11 (and most Windows 10 machines). Install the missing build tools via PowerShell (`winget`):

```powershell
# 1. Rust & Cargo
winget install --id Rustlang.Rustup -e

# 2. Visual Studio C++ Build Tools (required by Rust/Tauri on Windows)
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

# 3. FFmpeg & ffprobe (for MKV/AVI/HEVC transcoding)
winget install --id Gyan.FFmpeg -e
```
Restart PowerShell after installation so `rustc`, `cargo`, `cl`, and `ffmpeg` are on `PATH`.

### Build `PrivateRoom-Setup.exe`
```powershell
cd C:\Users\ASSEES\.gemini\antigravity\scratch\privateroom

# Point desktop build to your live HTTPS backend
"VITE_SERVER_URL=https://your-privateroom-backend.onrender.com" | Set-Content client\.env.production

# Install Tauri CLI deps & build NSIS setup wizard
npm.cmd --prefix apps/desktop install
npm.cmd run desktop:build
```

Output installer location:
`apps/desktop/src-tauri/target/release/bundle/nsis/PrivateRoom_1.0.0_x64-setup.exe`
*(Rename to `PrivateRoom-Setup.exe` when distributing. NSIS automatically provides an installation wizard, desktop shortcut, Start Menu shortcut, and custom app icon.)*

---

## 2. Android Application (`PrivateRoom.apk` & `PrivateRoom.aab`)

### Prerequisites (one-time on Windows)
```powershell
# 1. JDK 17 (required by React Native / Android Gradle)
winget install --id EclipseAdoptium.Temurin.17.JDK -e

# 2. Android Studio (installs Android SDK, Build-Tools, NDK, and platform-tools/adb)
winget install --id Google.AndroidStudio -e
```
Set `JAVA_HOME` to JDK 17 and `ANDROID_HOME` to `%LOCALAPPDATA%\Android\Sdk`.

### Build Signed APK & Play Store AAB (Phase B — `apps/mobile`)
Once `apps/mobile` is initialized with React Native CLI and Gradle signing keystore (`privateroom-release.keystore`):
```powershell
cd apps/mobile/android
# Direct-install signed APK
.\gradlew.bat assembleRelease
# Play Store App Bundle
.\gradlew.bat bundleRelease
```
Outputs:
- `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` → `PrivateRoom.apk`
- `apps/mobile/android/app/build/outputs/bundle/release/app-release.aab` → `PrivateRoom.aab`
