// frontend/src/contexts/AuthContext.jsx - COMPLETE WITH WEBSOCKET INTEGRATION - EMAIL REMOVED
import React, { createContext, useState, useContext, useEffect, useCallback, useMemo, useRef } from 'react';
import { authService } from '../services/api';
import { toast, ToastContainer } from 'react-toastify';

const AuthContext = createContext(null);

// Renew the access token this many ms before it actually expires, so we
// proactively refresh in the background instead of waiting for a request
// to fail with 401 first (the reactive path in api.js still covers us
// if this timer is late, e.g. laptop was asleep).
const REFRESH_MARGIN_MS = 60 * 1000; // 1 minute

// Global reference for WebSocket disconnect
let globalDisconnectWebSocket = null;
let globalCheckAuthAndConnect = null;

export const setGlobalWebSocketDisconnect = (disconnectFn, checkAuthFn = null) => {
  globalDisconnectWebSocket = disconnectFn;
  globalCheckAuthAndConnect = checkAuthFn;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isSessionValid, setIsSessionValid] = useState(false);
  const wsDisconnectRef = useRef(null);
  const wsCheckAuthRef = useRef(null);

  const logout = useCallback(async () => {
    console.log('🚪 Logging out...');

    // 1. Dispatch custom logout event for WebSocket to catch
    try {
      window.dispatchEvent(new Event('logout'));
    } catch (e) {
      console.log('Logout event dispatch error:', e);
    }

    // 2. Disconnect WebSocket if connected
    if (globalDisconnectWebSocket) {
      try {
        globalDisconnectWebSocket();
        console.log('✅ WebSocket disconnected via global handler');
      } catch (e) {
        console.log('WebSocket disconnect error:', e);
      }
    }

    if (wsDisconnectRef.current) {
      try {
        wsDisconnectRef.current();
        console.log('✅ WebSocket disconnected via ref');
      } catch (e) {
        console.log('WebSocket disconnect ref error:', e);
      }
    }

    // 3. Call API logout FIRST, while the access token is still in
    // localStorage -- the request interceptor needs it to set the
    // Authorization header so the backend can identify which session/
    // refresh-token family to revoke. Clearing storage first (as this used
    // to do) meant the server-side revocation never actually ran.
    try {
      await authService.logout();
    } catch (error) {
      console.error('Logout API error:', error);
    }

    // 4. Clear local storage
    try {
      localStorage.removeItem('access_token');
      localStorage.removeItem('user');
      localStorage.removeItem('token_expiry');
    } catch (e) {
      console.log('Storage clear error:', e);
    }

    // 5. Update state
    setUser(null);
    setIsSessionValid(false);

    console.log('✅ Logout complete');

    toast.success("Logout Complete");
  }, []);

  // Declared after logout() because it calls it -- reading `logout` from an
  // earlier line would capture the binding before it is initialised.
  const checkSessionExpiry = useCallback(async () => {
    const tokenExpiry = localStorage.getItem('token_expiry');
    if (!tokenExpiry) return false;

    const expiryTime = parseInt(tokenExpiry);
    const timeLeft = expiryTime - Date.now();

    if (timeLeft <= 0) {
      console.log('⏰ Session expired, logging out');
      await logout();
      return false;
    }

    if (timeLeft <= REFRESH_MARGIN_MS) {
      try {
        console.log('🔄 Access token nearing expiry, refreshing silently...');
        await authService.refreshToken();
        console.log('✅ Silent refresh succeeded');
      } catch (e) {
        console.log('⏰ Silent refresh failed, logging out:', e?.response?.status);
        await logout();
        return false;
      }
    }
    return true;
  }, [logout]);

  const checkAuth = useCallback(async () => {
    const token = localStorage.getItem('access_token');
    const storedUser = localStorage.getItem('user');
    const tokenExpiry = localStorage.getItem('token_expiry');

    if (token && storedUser && tokenExpiry) {
      const expiryTime = parseInt(tokenExpiry);
      const now = Date.now();

      if (now < expiryTime) {
        try {
          const parsedUser = JSON.parse(storedUser);
          setUser(parsedUser);
          setIsSessionValid(true);
          console.log('✅ User authenticated:', parsedUser.username);

          // Trigger WebSocket reconnection after auth
          if (globalCheckAuthAndConnect) {
            setTimeout(() => {
              globalCheckAuthAndConnect();
            }, 500);
          }
        } catch (e) {
          console.error('Failed to parse user:', e);
          await logout();
        }
      } else {
        // Access token expired, but the refresh token (httpOnly cookie)
        // may still be valid, e.g. the tab was just closed/reopened.
        console.log('⏰ Access token expired on check, attempting silent refresh...');
        try {
          await authService.refreshToken();
          const parsedUser = JSON.parse(storedUser);
          setUser(parsedUser);
          setIsSessionValid(true);
          console.log('✅ Session restored via refresh token');
        } catch (e) {
          console.log('⏰ Refresh token invalid/expired, logging out');
          await logout();
        }
      }
    } else {
      console.log('⏸️ No token or user found');
    }
    setLoading(false);
  }, [logout]);

  const login = useCallback(async (username, password) => {
    try {
      console.log('🔑 Logging in...');
      const data = await authService.login(username, password);

      // Filter out email from user data if it exists
      const userData = {
        id: data.user.id,
        username: data.user.username,
        first_name: data.user.first_name,
        last_name: data.user.last_name,
        epf_no: data.user.epf_no,
        full_name: data.user.full_name,
        role: data.user.role,
        is_active: data.user.is_active,
        created_at: data.user.created_at,
        last_login: data.user.last_login
      };

      // Set user state immediately. This used to sit inside a
      // setTimeout(..., 3000), so for three seconds after a successful
      // login `user` was still null and `isSessionValid` still false --
      // PrivateRoute/ProtectedRoute saw an unauthenticated user and
      // bounced straight back to /login, which is why signing in
      // appeared to hang and sometimes kicked you out.
      setUser(userData);
      setIsSessionValid(true);

      console.log('✅ Login successful for:', userData.username);

      // Trigger WebSocket reconnection after login
      if (globalCheckAuthAndConnect) {
        setTimeout(() => {
          console.log('🔄 Triggering WebSocket connection after login');
          globalCheckAuthAndConnect();
        }, 500);
      }

      return data;
    } catch (error) {
      console.error('❌ Login failed:', error);
      throw error;
    }
  }, []);

  const changePassword = useCallback(async (currentPassword, newPassword, confirmPassword) => {
    await authService.changePassword(currentPassword, newPassword, confirmPassword);
    // After password change, logout to force re-login with new password
    await logout();
  }, [logout]);

  const hasRole = useCallback((roles) => {
    if (!user) return false;
    return roles.includes(user.role);
  }, [user]);

  // Clear the module-level WebSocket handles when the provider unmounts.
  //
  // There used to be a second effect here with [wsDisconnectRef.current,
  // wsCheckAuthRef.current] as its dependency array. Mutating a ref does
  // not trigger a render, so that effect could never observe a change and
  // never ran again after mount -- it was dead code. Registration is
  // already handled synchronously by setWsDisconnect/setWsCheckAuth
  // below, which is the only path that actually sets these.
  useEffect(() => {
    return () => {
      setGlobalWebSocketDisconnect(null, null);
    };
  }, []);

  // Check auth on mount
  useEffect(() => {
    checkAuth();

    // Check session expiry every minute
    const interval = setInterval(checkSessionExpiry, 60000);

    // Listen for storage changes (for multi-tab support)
    const handleStorageChange = (event) => {
      if (event.key === 'access_token' || event.key === 'user') {
        console.log(`🔑 Storage changed: ${event.key}`);
        if (!event.newValue) {
          // Another tab already logged out: it has cleared storage and
          // called the logout API. Calling the full logout() here would
          // re-POST /auth/logout with no token and show a second toast,
          // so just drop this tab's local auth state.
          setUser(null);
          setIsSessionValid(false);
        } else {
          // Token added or changed - recheck auth
          checkAuth();
        }
      }
    };

    // Listen for custom logout event
    const handleLogoutEvent = () => {
      console.log('🔑 Logout event received from another tab');
      setUser(null);
      setIsSessionValid(false);
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('logout', handleLogoutEvent);
    // (A no-op 'beforeunload' listener used to be registered here with no
    // matching removeEventListener, so every remount leaked one.)

    return () => {
      clearInterval(interval);
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('logout', handleLogoutEvent);
    };
  }, [checkAuth, checkSessionExpiry]);

  const value = useMemo(() => ({
    user,
    loading,
    isSessionValid,
    login,
    logout,
    changePassword,
    hasRole,
    // Expose these for WebSocket integration
    setWsDisconnect: (fn) => {
      wsDisconnectRef.current = fn;
      setGlobalWebSocketDisconnect(fn, wsCheckAuthRef.current);
    },
    setWsCheckAuth: (fn) => {
      wsCheckAuthRef.current = fn;
      setGlobalWebSocketDisconnect(wsDisconnectRef.current, fn);
    }
  }), [user, loading, isSessionValid, login, logout, changePassword, hasRole]);

  return (
    <AuthContext.Provider value={value}>
      <ToastContainer
        position="top-center"
        autoClose={3000}
        hideProgressBar={false}
        newestOnTop
        closeOnClick
        pauseOnFocusLoss
        draggable
        pauseOnHover
        theme="dark"
        toastClassName="!font-sans"
        bodyClassName="!text-sm !font-sans"
      />
      {children}
    </AuthContext.Provider>
  );
};