import React, { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ArrowLeft, Eye, EyeOff } from 'lucide-react-native';
import { createRoom } from '../api';
import type { RoomSession } from '../types';

interface CreateRoomScreenProps {
  onBack: () => void;
  onSuccess: (session: RoomSession) => void;
}

export function CreateRoomScreen({ onBack, onSuccess }: CreateRoomScreenProps) {
  const [roomName, setRoomName] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    setError(null);
    if (roomName.trim().length < 2) {
      setError('Room name must be at least 2 characters.');
      return;
    }
    if (password.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }
    if (!displayName.trim()) {
      setError('Please enter your temporary display name.');
      return;
    }

    setLoading(true);
    try {
      const session = await createRoom({
        roomName: roomName.trim(),
        password,
        displayName: displayName.trim(),
      });
      onSuccess(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create room.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Pressable style={styles.backBtn} onPress={onBack}>
          <ArrowLeft color="#cbd5e1" size={18} />
          <Text style={styles.backText}>Back</Text>
        </Pressable>

        <View style={styles.card}>
          <View style={styles.brandRow}>
            <Image source={require('../../assets/priwatch-logo.jpg')} style={styles.logo} />
            <Text style={styles.title}>Create a Room</Text>
          </View>
          <Text style={styles.subtitle}>
            You will enter as host and can share the room name and password separately.
          </Text>

          {error && (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          <Text style={styles.label}>Custom Room Name</Text>
          <TextInput
            value={roomName}
            onChangeText={setRoomName}
            placeholder="e.g. Friday Movie Night"
            placeholderTextColor="#64748b"
            autoCapitalize="none"
            style={styles.input}
            maxLength={60}
          />

          <Text style={styles.label}>Room Password</Text>
          <View style={styles.passwordRow}>
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder="At least 4 characters"
              placeholderTextColor="#64748b"
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              style={styles.passwordInput}
              maxLength={128}
            />
            <Pressable style={styles.eyeBtn} onPress={() => setShowPassword((v) => !v)}>
              {showPassword ? <EyeOff color="#94a3b8" size={18} /> : <Eye color="#94a3b8" size={18} />}
            </Pressable>
          </View>

          <Text style={styles.label}>Temporary Display Name (Host)</Text>
          <TextInput
            value={displayName}
            onChangeText={setDisplayName}
            placeholder="How friends see you"
            placeholderTextColor="#64748b"
            style={styles.input}
            maxLength={40}
          />

          <Pressable
            style={[styles.submitBtn, loading && styles.disabled]}
            onPress={() => void handleSubmit()}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.submitText}>Create Room &amp; Enter</Text>
            )}
          </Pressable>
        </View>

        <Text style={styles.credit}>
          Built by <Text style={styles.creditName}>Assees Ahamed A</Text>
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#090d16' },
  container: { flexGrow: 1, paddingHorizontal: 20, paddingVertical: 24, justifyContent: 'center' },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 18, alignSelf: 'flex-start' },
  backText: { color: '#cbd5e1', fontSize: 14, fontWeight: '500' },
  card: {
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#1e293b',
    borderRadius: 24,
    padding: 22,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  logo: { width: 34, height: 34, borderRadius: 9 },
  title: { color: '#ffffff', fontSize: 22, fontWeight: '700' },
  subtitle: { color: '#94a3b8', fontSize: 13, marginTop: 8, marginBottom: 18, lineHeight: 19 },
  errorBox: {
    backgroundColor: 'rgba(244,63,94,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(244,63,94,0.45)',
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  errorText: { color: '#fecdd3', fontSize: 13 },
  label: { color: '#cbd5e1', fontSize: 12, fontWeight: '600', marginBottom: 6, marginTop: 10 },
  input: {
    backgroundColor: '#090d16',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    color: '#ffffff',
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
  },
  passwordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#090d16',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
  },
  passwordInput: { flex: 1, color: '#ffffff', paddingHorizontal: 14, paddingVertical: 12, fontSize: 14 },
  eyeBtn: { paddingHorizontal: 12, paddingVertical: 10 },
  submitBtn: {
    backgroundColor: '#4f46e5',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 22,
  },
  disabled: { opacity: 0.6 },
  submitText: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
  credit: { color: '#64748b', fontSize: 12, textAlign: 'center', marginTop: 22 },
  creditName: { color: '#a5b4fc', fontWeight: '600' },
});
