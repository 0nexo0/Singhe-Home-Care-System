// frontend/src/App.jsx
import React from 'react';
import { AuthProvider } from './contexts/AuthContext';
import AppRouter from './components/AppRouter';
import ErrorBoundary from './components/ErrorBoundary';

function App() {
  return (
    // ErrorBoundary existed as a file but was never rendered anywhere, so
    // any render-time exception took the whole app down to a blank page.
    <ErrorBoundary>
      <AuthProvider>
        <AppRouter />
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
