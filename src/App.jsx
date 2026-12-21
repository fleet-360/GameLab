import { lazy, Suspense } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter as Router, Route, Routes } from 'react-router-dom';
import { queryClientInstance } from '@/lib/query-client';
import PageNotFound from '@/lib/PageNotFound';
import ScrollToTop from '@/components/ScrollToTop';
import LabLayout from '@/components/lab/LabLayout';
import AdminGate from '@/components/lab/AdminGate';
import Dashboard from '@/pages/Dashboard';
import Games from '@/pages/Games';
import Experiments from '@/pages/Experiments';
import ExperimentEditor from '@/pages/ExperimentEditor';
import ExperimentStatus from '@/pages/ExperimentStatus';
import AdminLogin from '@/pages/AdminLogin';
import JoinExperiment from '@/pages/JoinExperiment';
import '@/components/lab/lab.css';

// The game editor carries the rich-text editor, which participants never need: it loads on demand.
const GameEditor = lazy(() => import('@/pages/GameEditor'));
const loading = <div className="page-loading" dir="rtl">טוען…</div>;

// Admin screens sit behind AdminGate, which asks the server for the session (rule 15); the
// participant join page and the admin sign-in are public.
export default function App() {
  return (
    <QueryClientProvider client={queryClientInstance}>
      <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ScrollToTop />
        <Routes>
          <Route path="/admin-login" element={<AdminLogin />} />
          <Route path="/join/:experimentId" element={<JoinExperiment />} />
          <Route element={<AdminGate />}>
            <Route element={<LabLayout />}>
              <Route path="/" element={<Dashboard />} />
              <Route path="/games" element={<Games />} />
              <Route path="/games/new" element={<Suspense fallback={loading}><GameEditor /></Suspense>} />
              <Route path="/games/:id" element={<Suspense fallback={loading}><GameEditor /></Suspense>} />
              <Route path="/experiments" element={<Experiments />} />
              <Route path="/experiments/new" element={<ExperimentEditor />} />
              <Route path="/experiments/:id" element={<ExperimentEditor />} />
              <Route path="/experiments/:id/status" element={<ExperimentStatus />} />
            </Route>
          </Route>
          <Route path="*" element={<PageNotFound />} />
        </Routes>
      </Router>
    </QueryClientProvider>
  );
}
