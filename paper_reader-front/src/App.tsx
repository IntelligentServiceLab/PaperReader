import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { GroupDetailPage } from './pages/GroupDetailPage';
import { GroupsPage } from './pages/GroupsPage';
import { LibraryPage } from './pages/LibraryPage';
import { LoginPage } from './pages/LoginPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { ENABLE_LANDING_PAGE } from './config/features';
import { buildLoginUrl, DEFAULT_AUTH_REDIRECT, sanitizeRedirectTarget } from './utils/authRedirect';

const LandingPage =
  import.meta.env.VITE_ENABLE_LANDING === 'true'
    ? lazy(() => import('./pages/LandingPage').then((m) => ({ default: m.LandingPage })))
    : null;

function LandingFallback() {
  return (
    <div className="themed-shell min-h-screen bg-[var(--bg-paper)] flex items-center justify-center gap-2 text-[13px] text-[var(--text-sub)]">
      <Loader2 className="w-4 h-4 animate-spin text-[var(--amber-accent)]" />
      <span>正在打开 Paper Reader…</span>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { token, initializing } = useAuth();
  const location = useLocation();

  if (!token) {
    const target = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to={buildLoginUrl({ redirect: target })} replace />;
  }

  if (initializing) {
    return (
      <div className="themed-shell min-h-screen bg-[var(--bg-paper)] flex items-center justify-center gap-2 text-[13px] text-[var(--text-sub)]">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--amber-accent)]" />
        <span>正在验证登录会话…</span>
      </div>
    );
  }

  return <>{children}</>;
}

function PublicOnlyLogin() {
  const { token } = useAuth();
  const [searchParams] = useSearchParams();
  if (token) {
    return <Navigate to={sanitizeRedirectTarget(searchParams.get('redirect'))} replace />;
  }
  return <LoginPage />;
}

function RootEntry() {
  const { token } = useAuth();
  if (token) {
    return <Navigate to={DEFAULT_AUTH_REDIRECT} replace />;
  }
  if (!LandingPage) {
    return <Navigate to="/login" replace />;
  }
  return (
    <Suspense fallback={<LandingFallback />}>
      <LandingPage />
    </Suspense>
  );
}

function FallbackRoute() {
  const { token } = useAuth();
  return <Navigate to={token ? DEFAULT_AUTH_REDIRECT : ENABLE_LANDING_PAGE ? '/' : '/login'} replace />;
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <div className="app-content-layer">
          <Routes>
            <Route path="/" element={<RootEntry />} />
            {ENABLE_LANDING_PAGE && LandingPage && (
              <Route
                path="/home"
                element={
                  <Suspense fallback={<LandingFallback />}>
                    <LandingPage />
                  </Suspense>
                }
              />
            )}
            <Route path="/login" element={<PublicOnlyLogin />} />
            <Route
              path="/library"
              element={
                <RequireAuth>
                  <LibraryPage />
                </RequireAuth>
              }
            />
            <Route
              path="/groups"
              element={
                <RequireAuth>
                  <GroupsPage />
                </RequireAuth>
              }
            />
            <Route
              path="/groups/:groupId"
              element={
                <RequireAuth>
                  <GroupDetailPage />
                </RequireAuth>
              }
            />
            <Route
              path="/reader/:paperId"
              element={
                <RequireAuth>
                  <WorkbenchPage />
                </RequireAuth>
              }
            />
            <Route
              path="/reader"
              element={
                <RequireAuth>
                  <WorkbenchPage />
                </RequireAuth>
              }
            />
            <Route path="*" element={<FallbackRoute />} />
          </Routes>
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
