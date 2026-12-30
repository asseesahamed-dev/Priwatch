import React, { useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { UpdateBanner } from './src/components/UpdateBanner';
import { CreateRoomScreen } from './src/screens/CreateRoomScreen';
import { JoinRoomScreen } from './src/screens/JoinRoomScreen';
import { LandingScreen } from './src/screens/LandingScreen';
import { RoomClosedScreen } from './src/screens/RoomClosedScreen';
import { RoomScreen } from './src/screens/RoomScreen';
import type { ClosedReason, RoomSession } from './src/types';

type Route =
  | { name: 'landing' }
  | { name: 'create' }
  | { name: 'join' }
  | { name: 'room'; session: RoomSession }
  | { name: 'closed'; reason: ClosedReason; roomName?: string };

/**
 * Purely in-memory session routing — zero accounts, zero saved rooms or history.
 */
export default function App() {
  const [route, setRoute] = useState<Route>({ name: 'landing' });

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: '#090d16' }} edges={['top', 'bottom']}>
        <StatusBar style="light" backgroundColor="#090d16" />

        {route.name === 'landing' && (
          <LandingScreen
            onCreatePress={() => setRoute({ name: 'create' })}
            onJoinPress={() => setRoute({ name: 'join' })}
          />
        )}

        {route.name === 'create' && (
          <CreateRoomScreen
            onBack={() => setRoute({ name: 'landing' })}
            onSuccess={(session) => setRoute({ name: 'room', session })}
          />
        )}

        {route.name === 'join' && (
          <JoinRoomScreen
            onBack={() => setRoute({ name: 'landing' })}
            onSuccess={(session) => setRoute({ name: 'room', session })}
          />
        )}

        {route.name === 'room' && (
          <RoomScreen
            session={route.session}
            onClosed={(reason, roomName) => setRoute({ name: 'closed', reason, roomName })}
          />
        )}

        {route.name === 'closed' && (
          <RoomClosedScreen
            reason={route.reason}
            roomName={route.roomName}
            onHome={() => setRoute({ name: 'landing' })}
          />
        )}

        <UpdateBanner />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
