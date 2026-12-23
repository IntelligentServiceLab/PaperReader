import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { GroupDetailPage } from './pages/GroupDetailPage';
import { GroupsPage } from './pages/GroupsPage';
import { LibraryPage } from './pages/LibraryPage';
import { LoginPage } from './pages/LoginPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import type { ReactNode } from 'react';

function RequireAuth({ children }: { children: ReactNode }) {
  const { token, initializing } = useAuth();

  if (!token) {
    return <Navigate to="/login" replace />;
  }

  if (initializing) {
    return (
      <div className="min-h-screen bg-[var(--bg-paper)] flex items-center justify-center gap-2 text-[13px] text-[var(--text-sub)]">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--amber-accent)]" />
        <span>正在验证登录会话…</span>
      </div>
    );
  }

  return <>{children}</>;
}

function PublicOnlyLogin() {
  const { token } = useAuth();
  if (token) {
    return <Navigate to="/library" replace />;
  }
  return <LoginPage />;
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        {/* 夜间主题专用背景层：梵高《杏花》柔光画作 + 径向暗角，置于内容层之下 */}
        <div className="night-backdrop" aria-hidden="true">
          <img src="/almond-blossom.jpg" alt="" draggable={false} />
        </div>
        <div className="app-content-layer">
          <Routes>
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
            <Route path="/" element={<Navigate to="/library" replace />} />
            <Route path="*" element={<Navigate to="/library" replace />} />
          </Routes>
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
}

export default App;
