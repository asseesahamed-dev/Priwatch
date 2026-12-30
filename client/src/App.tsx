import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider } from './context/SessionContext';
import { UpdateBanner } from './components/UpdateBanner';
import { CreateRoomPage } from './pages/CreateRoomPage';
import { DownloadPage } from './pages/DownloadPage';
import { JoinRoomPage } from './pages/JoinRoomPage';
import { LandingPage } from './pages/LandingPage';
import { RoomClosedPage } from './pages/RoomClosedPage';
import { RoomPage } from './pages/RoomPage';

const IS_DOWNLOAD_ONLY = import.meta.env.VITE_DOWNLOAD_ONLY === 'true';

export default function App() {
  if (IS_DOWNLOAD_ONLY) {
    return (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<DownloadPage downloadOnly />} />
        </Routes>
      </BrowserRouter>
    );
  }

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
        <UpdateBanner />
      </BrowserRouter>
    </SessionProvider>
  );
}
