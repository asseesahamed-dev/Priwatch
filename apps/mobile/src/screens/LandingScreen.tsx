import React from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { KeyRound, Plus, ShieldCheck } from 'lucide-react-native';

interface LandingScreenProps {
  onCreatePress: () => void;
  onJoinPress: () => void;
}

export function LandingScreen({ onCreatePress, onJoinPress }: LandingScreenProps) {
  return (
    <ScrollView
      contentContainerStyle={styles.container}
      style={styles.root}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.brandRow}>
        <Image source={require('../../assets/priwatch-logo.jpg')} style={styles.logo} />
        <Text style={styles.brandText}>
          Pri<Text style={styles.brandAccent}>watch</Text>
        </Text>
      </View>

      <View style={styles.badge}>
        <ShieldCheck color="#6ee7b7" size={14} />
        <Text style={styles.badgeText}>Zero Accounts · Zero Stored History</Text>
      </View>

      <Text style={styles.headline}>Meet privately.{'\n'}Watch together.</Text>
      <Text style={styles.subtitle}>
        Create a password-protected room or join friends with no sign-up required. Stream movies and talk in real time on Android &amp; Windows.
      </Text>

      <View style={styles.cards}>
        <Pressable style={({ pressed }) => [styles.primaryCard, pressed && styles.pressed]} onPress={onCreatePress}>
          <View style={styles.primaryIcon}>
            <Plus color="#ffffff" size={26} />
          </View>
          <Text style={styles.cardTitle}>CREATE A ROOM</Text>
          <Text style={styles.cardDesc}>
            Set a custom room name &amp; password, then invite friends straight in as host.
          </Text>
        </Pressable>

        <Pressable style={({ pressed }) => [styles.secondaryCard, pressed && styles.pressed]} onPress={onJoinPress}>
          <View style={styles.secondaryIcon}>
            <KeyRound color="#a5b4fc" size={24} />
          </View>
          <Text style={styles.cardTitle}>JOIN A ROOM</Text>
          <Text style={styles.cardDesc}>
            Enter the exact room name, password, and a temporary display name to watch together.
          </Text>
        </Pressable>
      </View>

      <Text style={styles.credit}>
        Built by <Text style={styles.creditName}>Assees Ahamed A</Text>
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#090d16' },
  container: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 32,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 18 },
  logo: { width: 64, height: 64, borderRadius: 16 },
  brandText: { fontSize: 30, fontWeight: '700', color: '#ffffff' },
  brandAccent: { color: '#818cf8' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: 'rgba(16,185,129,0.35)',
    backgroundColor: 'rgba(16,185,129,0.1)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    marginBottom: 20,
  },
  badgeText: { color: '#6ee7b7', fontSize: 12, fontWeight: '600' },
  headline: {
    color: '#ffffff',
    fontSize: 32,
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 38,
  },
  subtitle: {
    color: '#94a3b8',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 21,
    marginTop: 12,
    maxWidth: 360,
  },
  cards: { width: '100%', maxWidth: 420, gap: 14, marginTop: 28 },
  primaryCard: {
    backgroundColor: '#131a30',
    borderWidth: 1,
    borderColor: 'rgba(99,102,241,0.5)',
    borderRadius: 24,
    padding: 22,
  },
  secondaryCard: {
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 24,
    padding: 22,
  },
  pressed: { opacity: 0.88, transform: [{ scale: 0.99 }] },
  primaryIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#4f46e5',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  secondaryIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  cardTitle: { color: '#ffffff', fontSize: 19, fontWeight: '700' },
  cardDesc: { color: '#94a3b8', fontSize: 13, lineHeight: 19, marginTop: 6 },
  credit: { color: '#64748b', fontSize: 12, marginTop: 32 },
  creditName: { color: '#a5b4fc', fontWeight: '600' },
});
