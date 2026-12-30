import React, { useEffect, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { Download, X } from 'lucide-react-native';
import { APP_VERSION, GITHUB_REPO } from '../config';

interface AvailableUpdate {
  latestVersion: string;
  currentVersion: string;
  downloadUrl: string;
  sizeMb: string | null;
}

function parseSemver(raw: string): [number, number, number] | null {
  const match = raw.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] > b[2];
}

export function UpdateBanner() {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!GITHUB_REPO) return;
    let cancelled = false;

    type GhAsset = { name?: string; browser_download_url?: string; size?: number };
    type GhRelease = { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: GhAsset[] };

    void fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { 'Cache-Control': 'no-cache' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: GhRelease | null) => {
        if (cancelled || !data || data.draft || data.prerelease) return;
        const latestClean = (data.tag_name || '').trim().replace(/^v/i, '');
        if (!latestClean || !isNewerVersion(latestClean, APP_VERSION)) return;
        const assets = Array.isArray(data.assets) ? data.assets : [];
        const apkAsset = assets.find((a) => /Priwatch\.apk$/i.test(a.name || ''));
        if (!apkAsset?.browser_download_url) return;
        setUpdate({
          latestVersion: latestClean,
          currentVersion: APP_VERSION.replace(/^v/i, ''),
          downloadUrl: apkAsset.browser_download_url,
          sizeMb:
            apkAsset.size && apkAsset.size > 0
              ? `${(apkAsset.size / (1024 * 1024)).toFixed(1)} MB`
              : null,
        });
      })
      .catch(() => {
        // Silent when offline
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!update || dismissed) return null;

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <View style={styles.header}>
          <Text style={styles.badge}>UPDATE AVAILABLE</Text>
          <Pressable onPress={() => setDismissed(true)} hitSlop={8}>
            <X color="#94a3b8" size={18} />
          </Pressable>
        </View>

        <Text style={styles.title}>Priwatch v{update.latestVersion} is ready</Text>
        <Text style={styles.body}>
          Current: v{update.currentVersion}. Checks work on Wi-Fi or mobile data
          {update.sizeMb ? ` (~${update.sizeMb} APK)` : ''}. Tap the downloaded APK to install over this version.
        </Text>

        <View style={styles.actions}>
          <Pressable
            style={styles.downloadBtn}
            onPress={() => void Linking.openURL(update.downloadUrl)}
          >
            <Download color="#fff" size={15} />
            <Text style={styles.downloadText}>Download Update</Text>
          </Pressable>
          <Pressable style={styles.laterBtn} onPress={() => setDismissed(true)}>
            <Text style={styles.laterText}>Later</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 18,
    zIndex: 100,
    elevation: 30,
  },
  card: {
    backgroundColor: '#0f172a',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(99,102,241,0.5)',
    padding: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  badge: {
    color: '#a5b4fc',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
  },
  title: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
    marginTop: 4,
  },
  body: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  downloadBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#4f46e5',
    borderRadius: 12,
    paddingVertical: 10,
  },
  downloadText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  laterBtn: {
    backgroundColor: '#1e293b',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#334155',
  },
  laterText: {
    color: '#cbd5e1',
    fontSize: 13,
    fontWeight: '600',
  },
});
