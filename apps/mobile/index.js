import { registerGlobals } from '@livekit/react-native';
import { registerRootComponent } from 'expo';
import App from './App';

// Register native WebRTC globals before React Native mounts (required for LiveKit SFU & video/audio)
registerGlobals();

registerRootComponent(App);
