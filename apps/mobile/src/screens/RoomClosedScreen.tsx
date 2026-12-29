import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ClosedReason } from '../types';

const COPY: Record<ClosedReason, { title: string; body: string }> = {
  'host-closed': {
    title: 'This room has been closed',
    body: 'The host ended the session. All temporary room data has been deleted.',
  },
  removed: {
    title: 'You were removed',
    body: 'The host removed you from this room. Nothing was saved.',
  },
  expired: {
    title: 'Room no longer active',
    body: 'This room expired or was already closed.',
  },
  left: {
    title: 'You left the room',
    body: 'Your microphone and camera are stopped. No viewing history is stored.',
  },
  'not-found': {
    title: 'Room not found',
    body: 'This room does not exist or has already ended.',
  },
};

interface RoomClosedScreenProps {
  reason: ClosedReason;
  roomName?: string;
  onHome: () => void;
}

export function RoomClosedScreen({ reason, roomName, onHome }: RoomClosedScreenProps) {
  const { title, body } = COPY[reason] || COPY['host-closed'];
  return (
    <View style={styles.root}>
      <Image source={require('../../assets/priwatch-logo.jpg')} style={styles.logo} />
      <View style={styles.card}>
        <Text style={styles.title}>{title}</Text>
        {roomName ? <Text style={styles.roomBadge}>{roomName}</Text> : null}
        <Text style={styles.body}>{body}</Text>
        <Pressable style={styles.btn} onPress={onHome}>
          <Text style={styles.btnText}>Back to Home</Text>
        </Pressable>
      </View>
      <Text style={styles.credit}>
        Built by <Text style={styles.creditName}>Assees Ahamed A</Text>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#090d16',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  logo: { width: 58, height: 58, borderRadius: 15, marginBottom: 20 },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
  },
  title: { color: '#ffffff', fontSize: 22, fontWeight: '700', textAlign: 'center' },
  roomBadge: {
    color: '#cbd5e1',
    backgroundColor: '#1e293b',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    marginTop: 10,
    fontSize: 12,
  },
  body: { color: '#94a3b8', fontSize: 14, textAlign: 'center', marginTop: 12, lineHeight: 20 },
  btn: {
    backgroundColor: '#4f46e5',
    width: '100%',
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    marginTop: 22,
  },
  btnText: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
  credit: { color: '#64748b', fontSize: 12, marginTop: 24 },
  creditName: { color: '#a5b4fc', fontWeight: '600' },
});
