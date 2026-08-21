// frontend/src/components/PrivateRoute.jsx
import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

const PrivateRoute = () => {
  const { user, isSessionValid } = useAuth();

  if (!user || !isSessionValid) {
    return <Navigate to="/login" />;
  }

  return <Outlet />;
};

export default PrivateRoute;