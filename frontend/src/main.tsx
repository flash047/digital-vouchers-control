import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ApiError } from './api';
import { AuthProvider, RequireAuth } from './auth';
import { AuditPage, StoresPage, UsersPage } from './pages/Admin';
import { ImportPage } from './pages/Import';
import { AnomaliesPage } from './pages/Anomalies';
import { AccountPage, ForcedPasswordPage, LoginPage } from './pages/Auth';
import { FinancePage } from './pages/Finance';
import { DashboardPage } from './pages/Dashboard';
import { HistoryPage } from './pages/History';
import { VerifyPage } from './pages/Verify';
import { VoucherPage } from './pages/Voucher';
import { Layout, ToastProvider } from './ui';
import './style.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      refetchOnWindowFocus: true,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/connexion" element={<LoginPage />} />
              <Route path="/mot-de-passe" element={<ForcedPasswordPage />} />
              <Route element={<RequireAuth><Layout /></RequireAuth>}>
                <Route index element={<VerifyPage />} />
                <Route path="finances" element={<RequireAuth permission="finance"><FinancePage /></RequireAuth>} />
                <Route path="tableau-de-bord" element={<RequireAuth permission="supervise"><DashboardPage /></RequireAuth>} />
                <Route path="anomalies" element={<RequireAuth permission="anomalies"><AnomaliesPage /></RequireAuth>} />
                <Route path="verifications" element={<RequireAuth permission="supervise"><HistoryPage /></RequireAuth>} />
                <Route path="bons/:reference" element={<RequireAuth permission="supervise"><VoucherPage /></RequireAuth>} />
                <Route path="magasins" element={<RequireAuth permission="stores.manage"><StoresPage /></RequireAuth>} />
                <Route path="utilisateurs" element={<RequireAuth permission="users.manage"><UsersPage /></RequireAuth>} />
                <Route path="import" element={<RequireAuth permission="users.manage"><ImportPage /></RequireAuth>} />
                <Route path="journal" element={<RequireAuth permission="audit.read"><AuditPage /></RequireAuth>} />
                <Route path="compte" element={<AccountPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
