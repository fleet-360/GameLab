import { Toaster } from "@/components/ui/toaster"
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { BrowserRouter as Router, Route, Routes } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import UserNotRegisteredError from '@/components/UserNotRegisteredError';
import ScrollToTop from './components/ScrollToTop';
import LabLayout from '@/components/lab/LabLayout';
import Dashboard from '@/pages/Dashboard';
import Games from '@/pages/Games';
import GameEditor from '@/pages/GameEditor';
import Experiments from '@/pages/Experiments';
import ExperimentEditor from '@/pages/ExperimentEditor';
import ExperimentStatus from '@/pages/ExperimentStatus';
import AdminGate from '@/components/lab/AdminGate';
import AdminLogin from '@/pages/AdminLogin';
import JoinExperiment from '@/pages/JoinExperiment';
import '@/components/lab/lab.css';

const AuthenticatedApp = () => {
  const { isLoadingAuth, isLoadingPublicSettings, authError, navigateToLogin } = useAuth();

  // Show loading spinner while checking app public settings or auth
  if (isLoadingPublicSettings || isLoadingAuth) {
    return (
      <div className="fixed inset-0 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  // Handle authentication errors
  if (authError) {
    if (authError.type === 'user_not_registered') {
      return <UserNotRegisteredError />;
    } else if (authError.type === 'auth_required') {
      // Redirect to login automatically
      navigateToLogin();
      return null;
    }
  }

  // Render the main app
  return (
    <Routes>
      <Route path="/admin-login" element={<AdminLogin />} />
      <Route path="/join/:experimentId" element={<JoinExperiment />} />
      <Route element={<AdminGate />}>
        <Route element={<LabLayout />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/games" element={<Games />} />
          <Route path="/games/new" element={<GameEditor />} />
          <Route path="/games/:id" element={<GameEditor />} />
          <Route path="/experiments" element={<Experiments />} />
          <Route path="/experiments/new" element={<ExperimentEditor />} />
          <Route path="/experiments/:id" element={<ExperimentEditor />} />
          <Route path="/experiments/:id/status" element={<ExperimentStatus />} />
        </Route>
      </Route>
      <Route path="*" element={<PageNotFound />} />
    </Routes>
  );
};


function App() {

  return (
    <AuthProvider>
      <QueryClientProvider client={queryClientInstance}>
        <Router>
          <ScrollToTop />
          <AuthenticatedApp />
        </Router>
        <Toaster />
      </QueryClientProvider>
    </AuthProvider>
  )
}

export default App