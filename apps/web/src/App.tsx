import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { ROLE_LABEL, type Role } from '@agenthub/shared';
import { AuthProvider, RequireAuth, useAuth } from './auth';
import { MastersProvider } from './masters';
import { ToastProvider } from './toast';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/Login';
import { DashboardPage } from './pages/Dashboard';
import { CatalogPage } from './pages/Catalog';
import { WorkshopPage } from './pages/Workshop';
import { WorkshopWizardPage } from './pages/WorkshopWizard';
import { ReviewPage } from './pages/Review';
import { ReviewDetailPage } from './pages/ReviewDetail';
import { RequestsPage } from './pages/Requests';
import { KillSwitchPage } from './pages/KillSwitch';
import { AuditPage } from './pages/Audit';

function Forbidden({ roles }: { roles: Role[] }) {
  const { user } = useAuth();
  return (
    <div className="card">
      <div className="card-body">
        <h2 style={{ marginBottom: 6 }}>
          <span aria-hidden="true">🔒</span> この画面を表示する権限がありません
        </h2>
        <p className="muted">
          現在のロールは「{user ? ROLE_LABEL[user.role] : '未ログイン'}」です。この画面は
          {roles.map((role) => ROLE_LABEL[role]).join('・')}が利用できます。
        </p>
        <Link to="/" className="btn primary sm">
          ダッシュボードへ戻る
        </Link>
      </div>
    </div>
  );
}

function RoleGate({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (!roles.includes(user.role)) return <Forbidden roles={roles} />;
  return <>{children}</>;
}

function NotFound() {
  return (
    <div className="card">
      <div className="card-body">
        <h2 style={{ marginBottom: 6 }}>ページが見つかりません</h2>
        <p className="muted">URLを確認してください。</p>
        <Link to="/" className="btn primary sm">
          ダッシュボードへ戻る
        </Link>
      </div>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || undefined}>
      <AuthProvider>
        <ToastProvider>
          <MastersProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                element={
                  <RequireAuth>
                    <Layout />
                  </RequireAuth>
                }
              >
                <Route index element={<DashboardPage />} />
                <Route path="/catalog" element={<CatalogPage />} />
                <Route
                  path="/workshop"
                  element={
                    <RoleGate roles={['developer', 'admin']}>
                      <WorkshopPage />
                    </RoleGate>
                  }
                />
                <Route
                  path="/workshop/new"
                  element={
                    <RoleGate roles={['developer', 'admin']}>
                      <WorkshopWizardPage />
                    </RoleGate>
                  }
                />
                <Route
                  path="/workshop/:id"
                  element={
                    <RoleGate roles={['developer', 'admin']}>
                      <WorkshopWizardPage />
                    </RoleGate>
                  }
                />
                <Route
                  path="/review"
                  element={
                    <RoleGate roles={['security', 'approver', 'user', 'admin']}>
                      <ReviewPage />
                    </RoleGate>
                  }
                />
                <Route
                  path="/review/:id"
                  element={
                    <RoleGate roles={['security', 'approver', 'user', 'admin']}>
                      <ReviewDetailPage />
                    </RoleGate>
                  }
                />
                <Route
                  path="/requests"
                  element={
                    <RoleGate roles={['admin', 'approver', 'user', 'developer', 'security']}>
                      <RequestsPage />
                    </RoleGate>
                  }
                />
                <Route
                  path="/kill-switch"
                  element={
                    <RoleGate roles={['admin', 'security']}>
                      <KillSwitchPage />
                    </RoleGate>
                  }
                />
                <Route
                  path="/audit"
                  element={
                    <RoleGate roles={['admin', 'security', 'auditor']}>
                      <AuditPage />
                    </RoleGate>
                  }
                />
                <Route path="/404" element={<NotFound />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </MastersProvider>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
