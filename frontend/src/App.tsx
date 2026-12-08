import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import LandingPage from './pages/LandingPage';

const AuthPage = React.lazy(() => import('./pages/AuthPage').then(m => ({ default: m.AuthPage })));
const HeroUIWrapper = React.lazy(() => import('./components/HeroUIWrapper'));
const DashboardPage = React.lazy(() => import('./pages/DashboardPage').then(m => ({ default: m.DashboardPage })));

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div
        data-testid="app-loading-spinner"
        className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e] flex flex-col items-center justify-center text-slate-900 dark:text-zinc-100"
      >
        <Loader2 className="w-8 h-8 text-emerald-500 animate-spin mb-3" />
        <p className="text-xs text-slate-500 dark:text-zinc-400 font-medium tracking-wide">
          Memuat sesi Rezekify...
        </p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

const RootRoute: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div
        data-testid="app-loading-spinner"
        className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e] flex flex-col items-center justify-center text-slate-900 dark:text-zinc-100"
      >
        <Loader2 className="w-8 h-8 text-emerald-500 animate-spin mb-3" />
        <p className="text-xs text-slate-500 dark:text-zinc-400 font-medium tracking-wide">
          Memuat sesi Rezekify...
        </p>
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to={`/dashboard${location.search}`} replace />;
  }

  return <LandingPage />;
};

const AppContent: React.FC = () => {
  const { isLoading } = useAuth();

  if (isLoading) {
    return (
      <div
        data-testid="app-loading-spinner"
        className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e] flex flex-col items-center justify-center text-slate-900 dark:text-zinc-100"
      >
        <Loader2 className="w-8 h-8 text-emerald-500 animate-spin mb-3" />
        <p className="text-xs text-slate-500 dark:text-zinc-400 font-medium tracking-wide">
          Memuat sesi Rezekify...
        </p>
      </div>
    );
  }

  return (
    <BrowserRouter>
      <React.Suspense fallback={<div className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e]" />}>
        <Routes>
          <Route path="/" element={<RootRoute />} />
          <Route path="/login" element={<HeroUIWrapper><AuthPage /></HeroUIWrapper>} />
          <Route path="/register" element={<HeroUIWrapper><AuthPage /></HeroUIWrapper>} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <div className="min-h-screen bg-slate-50 dark:bg-[#0c0c0e] text-slate-900 dark:text-zinc-100 selection:bg-emerald-500/30">
                  <HeroUIWrapper><DashboardPage /></HeroUIWrapper>
                </div>
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </React.Suspense>
    </BrowserRouter>
  );
};

export const App: React.FC = () => {
  return (
    <ThemeProvider>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </ThemeProvider>
  );
};

export default App;
