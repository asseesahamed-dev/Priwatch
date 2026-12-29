# Priwatch Android Mobile App (`apps/mobile`)

A real native **React Native + Expo** Android application (no WebView placeholder) built by **Assees Ahamed A**.

## Features
- Native dark-mode UI matching the **Priwatch** brand & popcorn-and-soda logo
- Private room creation & password-protected joining (zero accounts, zero history)
- Connects to the **exact same Node.js + Socket.IO backend** (`EXPO_PUBLIC_SERVER_URL`)
- **LiveKit Cloud SFU** native audio, camera, and movie video+audio streaming (`@livekit/react-native` + `@livekit/react-native-webrtc`)
- Portrait & landscape full-screen movie player + keep-awake for long movies
- Collapsible participant strip, host controls, mic/camera/speaker controls, and background camera pausing

## Important Note on Movie Audio & Video Between Windows & Android
For reliable cross-platform movie video + audio between **Windows hosts** and **Android viewers** (and vice versa), configure **LiveKit Cloud** on your backend (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`). Without LiveKit, the Android app shows a clear notice explaining LiveKit is required for native SFU media.

## Automatic Cloud Build (Recommended)
Pushing a version tag (`v1.0.0`, `v1.0.1`, …) to GitHub triggers `.github/workflows/build-release.yml`, which compiles:
- `Priwatch-Setup.exe` (Windows Tauri installer)
- `Priwatch.apk` (Android direct-install APK)
- `Priwatch.aab` (Android Play Store App Bundle)

and attaches all three directly to **GitHub Releases**.

### Required GitHub Secret
- `VITE_SERVER_URL` = `https://<your-deployed-backend>` (used by both Windows and Android builds!)

### Optional Permanent Android Signing Secrets (for Play Store updates)
Generate a keystore once on your PC:
```powershell
keytool -genkeypair -v -storetype PKCS12 -keystore priwatch-release.keystore -alias priwatch -keyalg RSA -keysize 2048 -validity 10000
```
Then add as GitHub Actions Secrets:
- `ANDROID_KEYSTORE_BASE64` (base64 of `priwatch-release.keystore`)
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS` (`priwatch`)
- `ANDROID_KEY_PASSWORD`
