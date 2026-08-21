// frontend/src/components/AppRouter.jsx
import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import Navbar from './Navbar';
import ChangePasswordModal from './ChangePasswordModal';
import Login from './Login';
import ErrorBoundary from './ErrorBoundary';

// Route-level code splitting.
//
// Every page was a static import, so the whole app -- including recharts
// (Analytics/Dashboard) and the xlsx export library (AuditLogs/Analytics)
// -- was bundled into a single ~1.45 MB entry chunk that had to download
// and parse before the login screen could render, even for an agent who
// only ever opens Visits. These now load on first navigation to the route.
const Dashboard = lazy(() => import('./Dashboard'));
const Users = lazy(() => import('./Users'));
const Visits = lazy(() => import('./Visits'));
const Analytics = lazy(() => import('./Analytics'));
const AuditLogs = lazy(() => import('./AuditLogs'));
const Profile = lazy(() => import('./Profile'));

const RouteFallback = () => (
  <div className="flex items-center justify-center h-96">
    <div className="text-center">
      <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[#3a8eed] mx-auto mb-4"></div>
      <p className="text-gray-500">Loading...</p>
    </div>
  </div>
);

// Protected Route wrapper
const ProtectedRoute = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-gray-50 to-gray-100">
        <div className="text-center">
          <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600 font-medium">Loading...</p>
        </div>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return children;
};

const AppRouter = () => {
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [highlightedRecordId, setHighlightedRecordId] = useState(null);
  const visitsRef = useRef(null);

  // Check for highlighted record from sessionStorage on mount
  useEffect(() => {
    const savedHighlightId = sessionStorage.getItem('highlightRecordId');
    if (savedHighlightId) {
      setHighlightedRecordId(savedHighlightId);
      sessionStorage.removeItem('highlightRecordId');
    }
  }, []);

  // Redirect to dashboard on login if on login page
  useEffect(() => {
    if (user && !loading && location.pathname === '/login') {
      navigate('/dashboard', { replace: true });
    }
  }, [user, loading, location.pathname, navigate]);

  const handleNavigateToRecord = (recordId) => {
    navigate('/visits');
    setHighlightedRecordId(recordId);

    setTimeout(() => {
      const recordElement = document.getElementById(`visit-record-${recordId}`);
      if (recordElement) {
        recordElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        recordElement.classList.add('highlight-pulse');
        setTimeout(() => {
          recordElement.classList.remove('highlight-pulse');
        }, 2000);
      }
    }, 100);
  };

  const clearHighlightedRecord = () => {
    setHighlightedRecordId(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-gray-50 to-gray-100">
        <div className="text-center">
          <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600 font-medium">Loading your workspace...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Login />;
  }

  // MainLayout / VisitsLayout are declared at module scope (below the
  // AppRouter component) rather than inside it. Defining a component in a
  // render body creates a brand-new component *type* on every render, so
  // React cannot reconcile the previous tree against it -- it unmounts and
  // remounts the entire page subtree instead. That threw away all of
  // Dashboard/Visits/Analytics local state and re-fired their mount
  // effects (and therefore their data fetches) on every AppRouter render,
  // including every navigation and every password-modal toggle.
  const layoutProps = {
    navigate,
    onOpenPasswordModal: () => setShowPasswordModal(true),
    onNavigateToRecord: handleNavigateToRecord,
    showPasswordModal,
    onClosePasswordModal: () => setShowPasswordModal(false),
  };

  return (
    <Routes>
      <Route path="/login" element={<Login />} />

      <Route path="/" element={
        <ProtectedRoute>
          <Navigate to="/dashboard" replace />
        </ProtectedRoute>
      } />

      <Route path="/dashboard" element={
        <ProtectedRoute>
          <MainLayout currentPage="dashboard" {...layoutProps}>
            <Dashboard />
          </MainLayout>
        </ProtectedRoute>
      } />

      <Route path="/users" element={
        <ProtectedRoute>
          <MainLayout currentPage="users" {...layoutProps}>
            <Users />
          </MainLayout>
        </ProtectedRoute>
      } />

      <Route path="/visits" element={
        <ProtectedRoute>
          <VisitsLayout {...layoutProps}>
            <Visits
              ref={visitsRef}
              highlightedRecordId={highlightedRecordId}
              onHighlightCleared={clearHighlightedRecord}
            />
          </VisitsLayout>
        </ProtectedRoute>
      } />

      <Route path="/analytics" element={
        <ProtectedRoute>
          <MainLayout currentPage="analytics" {...layoutProps}>
            <Analytics />
          </MainLayout>
        </ProtectedRoute>
      } />

      <Route path="/audit-logs" element={
        <ProtectedRoute>
          <MainLayout currentPage="audit-logs" {...layoutProps}>
            <AuditLogs />
          </MainLayout>
        </ProtectedRoute>
      } />

      <Route path="/profile" element={
        <ProtectedRoute>
          <MainLayout currentPage="profile" {...layoutProps}>
            <Profile />
          </MainLayout>
        </ProtectedRoute>
      } />

      <Route path="*" element={
        <ProtectedRoute>
          <Navigate to="/dashboard" replace />
        </ProtectedRoute>
      } />
    </Routes>
  );
};

// ---------------------------------------------------------------------
// Layouts live at module scope so their component identity is stable
// across renders (see the note in AppRouter above).
// ---------------------------------------------------------------------

const MainLayout = ({
  children,
  currentPage,
  navigate,
  onOpenPasswordModal,
  onNavigateToRecord,
  showPasswordModal,
  onClosePasswordModal,
}) => (
  <>
    <Navbar
      currentPage={currentPage}
      setCurrentPage={(page) => navigate(`/${page}`)}
      onOpenPasswordModal={onOpenPasswordModal}
      onNavigateToRecord={onNavigateToRecord}
      navigate={navigate}
    />
    <main className="pt-20 pb-8 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>{children}</Suspense>
      </ErrorBoundary>
    </main>
    <ChangePasswordModal isOpen={showPasswordModal} onClose={onClosePasswordModal} />
  </>
);

// Visits page without padding wrapper
const VisitsLayout = ({
  children,
  navigate,
  onOpenPasswordModal,
  onNavigateToRecord,
  showPasswordModal,
  onClosePasswordModal,
}) => (
  <div className="h-screen flex flex-col">
    <Navbar
      currentPage="visits"
      setCurrentPage={(page) => navigate(`/${page}`)}
      onOpenPasswordModal={onOpenPasswordModal}
      onNavigateToRecord={onNavigateToRecord}
      navigate={navigate}
    />
    <div className="flex-1 overflow-auto">
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>{children}</Suspense>
      </ErrorBoundary>
    </div>
    <ChangePasswordModal isOpen={showPasswordModal} onClose={onClosePasswordModal} />
  </div>
);

export default AppRouter;