import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider } from './context/SessionContext';
import { CreateRoomPage } from './pages/CreateRoomPage';
import { DownloadPage } from './pages/DownloadPage';
import { JoinRoomPage } from './pages/JoinRoomPage';
import { LandingPage } from './pages/LandingPage';
import { RoomClosedPage } from './pages/RoomClosedPage';
import { RoomPage } from './pages/RoomPage';

export default function App() {
  return (
    <SessionProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/create" element={<CreateRoomPage />} />
          <Route path="/join" element={<JoinRoomPage />} />
          <Route path="/download" element={<DownloadPage />} />
          <Route path="/room/:roomId" element={<RoomPage />} />
          <Route path="/closed" element={<RoomClosedPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </SessionProvider>
  );
}
