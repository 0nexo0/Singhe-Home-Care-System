// frontend/src/services/api.js
import axios from 'axios';

// Reads from Frontend/.env (VITE_API_URL) so production builds point at the
// real API instead of silently hitting localhost.
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  withCredentials: true, // Important for CORS
});

// Request interceptor to add token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('access_token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// ---- Silent-refresh machinery ----
// The refresh token itself lives in an httpOnly cookie (set by the backend
// on /auth/login and /auth/refresh) -- this JS code never reads or stores
// it directly, which is the point: it can't be stolen via XSS/localStorage
// scraping the way a token sitting in localStorage could be.
//
// If multiple requests 401 at the same time (e.g. a page fires several
// calls right as the access token expires), we only want ONE refresh call
// in flight; everyone else should wait for it and retry once it resolves.
let isRefreshing = false;
let pendingQueue = [];

const resolvePending = (newToken, err) => {
  pendingQueue.forEach(({ resolve, reject }) => {
    if (err) reject(err);
    else resolve(newToken);
  });
  pendingQueue = [];
};

const clearAuthStorage = () => {
  localStorage.removeItem('access_token');
  localStorage.removeItem('user');
  localStorage.removeItem('token_expiry');
};

async function performRefresh() {
  // Plain axios (not the `api` instance) so this call doesn't recursively
  // go through these same interceptors, and withCredentials so the
  // httpOnly refresh cookie is actually sent.
  const response = await axios.post(
    `${API_BASE_URL}/auth/refresh`,
    {},
    { withCredentials: true }
  );
  const { access_token, expires_in } = response.data;
  localStorage.setItem('access_token', access_token);
  localStorage.setItem('token_expiry', Date.now() + expires_in * 1000);
  return access_token;
}

// Response interceptor for token expiration
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const url = originalRequest?.url;

    if (error.response?.status !== 401) {
      return Promise.reject(error);
    }

    // Don't try to refresh for these -- they're either the refresh call
    // itself failing, a login failure, or an intentional non-logout 401.
    if (
      url?.includes('/auth/refresh') ||
      url?.includes('/auth/login') ||
      (url?.includes('/auth/change-password') &&
        error.response?.data?.detail === 'Current password is incorrect')
    ) {
      if (url?.includes('/auth/refresh')) {
        clearAuthStorage();
      }
      return Promise.reject(error);
    }

    // Only attempt the refresh-and-retry dance once per request
    if (originalRequest._retry) {
      clearAuthStorage();
      return Promise.reject(error);
    }
    originalRequest._retry = true;

    if (isRefreshing) {
      // A refresh is already in flight -- queue this request behind it
      return new Promise((resolve, reject) => {
        pendingQueue.push({
          resolve: (newToken) => {
            originalRequest.headers.Authorization = `Bearer ${newToken}`;
            resolve(api(originalRequest));
          },
          reject,
        });
      });
    }

    isRefreshing = true;
    try {
      const newToken = await performRefresh();
      resolvePending(newToken, null);
      originalRequest.headers.Authorization = `Bearer ${newToken}`;
      return api(originalRequest);
    } catch (refreshError) {
      resolvePending(null, refreshError);
      clearAuthStorage();
      // window.location.href = '/login';
      return Promise.reject(refreshError);
    } finally {
      isRefreshing = false;
    }
  }
);

// ==================== AUTH SERVICES ====================

export const authService = {
  login: async (username, password) => {
    {
      const response = await api.post('/auth/login', { username, password });

      if (response.data.access_token) {
        // Filter out email from user data before storing
        const userData = response.data.user;
        const filteredUser = {
          id: userData.id,
          username: userData.username,
          first_name: userData.first_name,
          last_name: userData.last_name,
          epf_no: userData.epf_no,
          full_name: userData.full_name,
          role: userData.role,
          is_active: userData.is_active,
          created_at: userData.created_at,
          last_login: userData.last_login
        };

        localStorage.setItem('access_token', response.data.access_token);
        localStorage.setItem('user', JSON.stringify(filteredUser));
        localStorage.setItem('token_expiry', Date.now() + response.data.expires_in * 1000);
      }

      return response.data;
    }
  },

logout: async () => {
    try {
      // Check if we even have a token before making the request
      const token = localStorage.getItem('access_token');
      if (token) {
        await api.post('/auth/logout');
      }
    } catch (error) {
      // It's safe to ignore a 401 on logout, because we are clearing credentials anyway.
      // Only log the error if it's something else (like a 500 server error).
      if (error.response?.status !== 401) {
        console.error('Logout error:', error);
      }
    } finally {
      // This will always run, ensuring the frontend clears the session
      localStorage.removeItem('access_token');
      localStorage.removeItem('user');
      localStorage.removeItem('token_expiry');
      
      // Optional: Force redirect to login if your AuthContext isn't doing it automatically
      // window.location.href = '/login'; 
    }
  },

  // Proactively renew the access token ahead of expiry. Returns the new
  // access token on success; throws if the refresh token (httpOnly
  // cookie) is missing, expired, revoked, or reused.
  refreshToken: async () => {
    return await performRefresh();
  },

  changePassword: async (currentPassword, newPassword, confirmPassword) => {
    return await api.post('/auth/change-password', {
      current_password: currentPassword,
      new_password: newPassword,
      confirm_password: confirmPassword
    });
  },

  getCurrentUser: async () => {
    const response = await api.get('/auth/me');
    // Filter out email from response
    const userData = response.data;
    if (userData) {
      const filteredUser = {
        id: userData.id,
        username: userData.username,
        first_name: userData.first_name,
        last_name: userData.last_name,
        epf_no: userData.epf_no,
        full_name: userData.full_name,
        role: userData.role,
        is_active: userData.is_active,
        created_at: userData.created_at,
        last_login: userData.last_login
      };
      return filteredUser;
    }
    return response.data;
  }
};

// ==================== USER SERVICES ====================

export const userService = {
  getAllUsers: async (skip = 0, limit = 100, search = null, role = null, isActive = null) => {
    try {
      const params = { skip, limit };
      if (search && search.trim()) params.search = search.trim();
      if (role) params.role = role;
      if (isActive !== null && isActive !== '') params.is_active = isActive;

      console.log('Making API call to /users/ with params:', params);
      const response = await api.get('/users/', { params });
      console.log('API response status:', response.status);
      console.log('API response data:', response.data);
      
      // Filter out email from each user in the response
      const filteredUsers = response.data.map(user => {
        const { email, ...userWithoutEmail } = user;
        return userWithoutEmail;
      });
      
      return filteredUsers;
    } catch (error) {
      console.error('API call failed:', error);
      console.error('Error response:', error.response);
      throw error;
    }
  },

  getUserById: async (userId) => {
    const response = await api.get(`/users/${userId}`);
    // Filter out email from response
    const { email, ...userWithoutEmail } = response.data;
    return userWithoutEmail;
  },

  createUser: async (userData) => {
    // Remove any email field if present (shouldn't be there anyway)
    const { email, ...cleanUserData } = userData;
    const response = await api.post('/users/register', cleanUserData);
    return response.data;
  },

  updateUser: async (userId, userData) => {
    // Remove any email field if present
    const { email, ...cleanUserData } = userData;
    const response = await api.put(`/users/${userId}`, cleanUserData);
    return response.data;
  },

  resetUserPassword: async (userId, newPassword, confirmPassword) => {
    const response = await api.put(`/users/${userId}/reset-password`, {
      new_password: newPassword,
      confirm_password: confirmPassword
    });
    return response.data;
  },

  deleteUser: async (userId) => {
    const response = await api.delete(`/users/${userId}`);
    return response.data;
  },

  toggleUserStatus: async (userId) => {
    const response = await api.put(`/users/${userId}/toggle-status`);
    return response.data;
  }
};

export default api;