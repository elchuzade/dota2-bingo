import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { Layout, Page } from './components/Layout';
import { ButtonLink, Empty } from './components/ui';
import { LoginPage, RegisterPage, RequireHost, SettingsPage } from './pages/Auth';
import { DashboardPage, NewRoomPage } from './pages/Dashboard';
import { CardPage, HostPage, LandingPage, RoomsPage, TournamentPage } from './pages/Public';
import { RoomPage } from './pages/Room';
import { RoomLivePage, RoomResultsPage, RoomStudioPage } from './pages/Studio';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: 1 }, mutations: { retry: false } },
});

const NotFound = () => (
  <Page narrow>
    <Empty title="Page not found"><ButtonLink to="/" className="mt-3">Home</ButtonLink></Empty>
  </Page>
);

const host = (page: React.ReactNode) => <RequireHost>{page}</RequireHost>;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<LandingPage />} />
            <Route path="rooms" element={<RoomsPage />} />
            <Route path="room/:slug" element={<RoomPage />} />
            <Route path="card/:publicId" element={<CardPage />} />
            <Route path="host/:username" element={<HostPage />} />
            <Route path="tournament/:slug" element={<TournamentPage />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="dashboard" element={host(<DashboardPage />)} />
            <Route path="dashboard/rooms/new" element={host(<NewRoomPage />)} />
            <Route path="dashboard/rooms/:id" element={host(<RoomStudioPage />)} />
            <Route path="dashboard/rooms/:id/live" element={host(<RoomLivePage />)} />
            <Route path="dashboard/rooms/:id/results" element={host(<RoomResultsPage />)} />
            <Route path="dashboard/settings" element={host(<SettingsPage />)} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
