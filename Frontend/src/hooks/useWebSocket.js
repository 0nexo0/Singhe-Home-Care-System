// frontend/src/hooks/useWebSocket.js - ENHANCED WITH REALTIME HANDLING

import { useState, useEffect, useCallback, useRef } from 'react';
import { playNotificationSound } from '../utils/notificationSound';

const WS_BASE_URL = import.meta.env.VITE_WS_URL;

export const useWebSocket = (isEnabled = true) => {
  const [isConnected, setIsConnected] = useState(false);
  const [lastMessage, setLastMessage] = useState(null);
  const [connectionError, setConnectionError] = useState(null);
  const [connectedUsers, setConnectedUsers] = useState([]);
  const [totalConnected, setTotalConnected] = useState(0);
  const [newRecords, setNewRecords] = useState([]);
  const [pollingStatus, setPollingStatus] = useState({ is_running: false, record_count: 0 });
  const wsRef = useRef(null);
  const reconnectTimeoutRef = useRef(null);
  const pingIntervalRef = useRef(null);
  const messageQueueRef = useRef([]);
  const shouldReconnectRef = useRef(true);
  const reconnectAttemptsRef = useRef(0);
  const maxReconnectAttempts = 5;
  const isUnmountedRef = useRef(false);
  // Holds the latest connect(). The reconnect timer below fires long after
  // the render that scheduled it, so it cannot close over `connect` directly
  // without reading a binding that may already be stale.
  const connectRef = useRef(null);


  const getWebSocketUrl = useCallback(() => {
    const token = localStorage.getItem('access_token');

    if (!token) {
      return null;
    }

    // The token is NO LONGER put in the query string. A URL query is
    // written to server access logs, proxy logs and browser history, so a
    // token there is a credential left in plain text in several places we
    // do not control. It now travels in the Sec-WebSocket-Protocol header
    // instead (see connect() below), which is not logged.
    //
    // The identity params are gone too: the server derives user id, name
    // and role from the verified token and ignores whatever the client
    // claims, so sending them achieved nothing except leaking who is
    // connecting into those same logs.
    return { url: `${WS_BASE_URL}/ws`, token };
  }, []);

  const disconnectWebSocket = useCallback(() => {
    shouldReconnectRef.current = false;
    reconnectAttemptsRef.current = 0;

    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }

    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close(1000, 'User disconnected');
      } catch {
        /* socket already closed */
      }
      wsRef.current = null;
    }

    setIsConnected(false);
    setConnectedUsers([]);
    setTotalConnected(0);
  }, []);

  const isUserAuthenticated = useCallback(() => {
    const token = localStorage.getItem('access_token');
    const user = localStorage.getItem('user');
    return !!(token && user);
  }, []);

  const connect = useCallback(() => {
    if (!isEnabled || isUnmountedRef.current || !shouldReconnectRef.current) {
      return;
    }

    if (!isUserAuthenticated()) {
      console.log('⏸️ User not authenticated, skipping WebSocket connection');
      return;
    }

    const connection = getWebSocketUrl();
    if (!connection) {
      return;
    }

    console.log(`🔌 Connecting to WebSocket...`);

    try {
      // ['bearer', token] is the standard way to carry a credential on a
      // browser WebSocket, which cannot set request headers directly. The
      // server reads the second entry and echoes back only 'bearer'.
      wsRef.current = new WebSocket(connection.url, ['bearer', connection.token]);

      wsRef.current.onopen = () => {
        console.log('✅ WebSocket OPEN');
        setIsConnected(true);
        setConnectionError(null);
        reconnectAttemptsRef.current = 0;

        // Send ping every 30 seconds
        if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = setInterval(() => {
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'ping' }));
          }
        }, 30000);

        // Flush anything sendMessage() queued while the socket was down.
        // Messages were being pushed onto messageQueueRef and never read,
        // so every send attempted before the connection opened was
        // silently dropped.
        if (messageQueueRef.current.length > 0) {
          const queued = messageQueueRef.current;
          messageQueueRef.current = [];
          queued.forEach((message) => {
            try {
              wsRef.current?.send(JSON.stringify(message));
            } catch (e) {
              console.error('Failed to flush queued message:', e);
            }
          });
        }

        // Request status
        setTimeout(() => {
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'get_online_users' }));
          }
        }, 500);
      };

      wsRef.current.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          console.log('📨 WebSocket message:', data.type);

          // Handle different message types
          switch(data.type) {
            case 'CONNECTED':
              setConnectedUsers(data.data?.online_users || []);
              setTotalConnected(data.data?.total_online || 0);
              console.log(`✅ Connected! ${data.data?.total_online || 0} users online`);
              // Show connection status
              if (data.data?.realtime_enabled) {
                console.log(`📡 Real-time polling enabled (${data.data?.poll_interval_seconds}s interval)`);
              }
              break;

            case 'USER_COUNT':
              setConnectedUsers(data.data?.users || []);
              setTotalConnected(data.data?.total_connected || 0);
              break;

            case 'ONLINE_USERS':
              setConnectedUsers(data.data?.users || []);
              setTotalConnected(data.data?.total || 0);
              break;

            case 'NEW_RECORDS': {
              // NEW RECORDS RECEIVED INSTANTLY
              // Braced so the `const` below is scoped to this case rather
              // than leaking into the whole switch block (which is both an
              // ESLint no-case-declarations error and a real TDZ hazard if
              // another case is evaluated first).
              const records = data.data?.records || [];
              if (records.length > 0) {
                console.log(`📋 ${records.length} new record(s) received in real-time!`);

                // Play notification sound
                playNotificationSound();

                // Update state
                setNewRecords(records);
                setLastMessage(data);

                // Dispatch custom event for components
                window.dispatchEvent(new CustomEvent('newRecords', {
                  detail: {
                    records: records,
                    count: records.length,
                    instant: data.data?.instant || false
                  }
                }));
              }
              break;
            }

            case 'VISIT_LOCKED':
            case 'VISIT_UNLOCKED':
            case 'VISIT_UPDATED':
              setLastMessage(data);
              break;

            case 'pong':
              // Heartbeat response
              break;

            default:
              setLastMessage(data);
          }

        } catch (error) {
          console.error('Parse error:', error);
        }
      };

      wsRef.current.onerror = (error) => {
        console.error('❌ WebSocket error:', error);
        setConnectionError('Connection error');
      };

      wsRef.current.onclose = (event) => {
        console.log(`🔌 WebSocket closed: ${event.code}`);
        setIsConnected(false);

        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }

        if (shouldReconnectRef.current && isEnabled && !isUnmountedRef.current) {
          if (isUserAuthenticated()) {
            reconnectAttemptsRef.current += 1;
            const delay = Math.min(3000 * Math.pow(1.5, reconnectAttemptsRef.current - 1), 30000);

            if (reconnectAttemptsRef.current <= maxReconnectAttempts) {
              if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
              reconnectTimeoutRef.current = setTimeout(() => {
                console.log(`🔄 Reconnecting... (${reconnectAttemptsRef.current}/${maxReconnectAttempts})`);
                connectRef.current?.();
              }, delay);
            } else {
              console.log(`❌ Max reconnect attempts reached`);
              setConnectionError('Unable to reconnect after multiple attempts');
            }
          } else {
            console.log('⏸️ User not authenticated, not reconnecting');
          }
        }
      };
    } catch (error) {
      console.error('Creation error:', error);
      setConnectionError(error.message);
    }
  }, [isEnabled, getWebSocketUrl, isUserAuthenticated]);

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  const sendMessage = useCallback((message) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(message));
      return true;
    } else {
      messageQueueRef.current.push(message);
      return false;
    }
  }, []);

  const checkAuthAndConnect = useCallback(() => {
    const isAuth = isUserAuthenticated();

    if (isAuth) {
      shouldReconnectRef.current = true;
      if (!isConnected) {
        connect();
      }
    } else {
      shouldReconnectRef.current = false;
      if (isConnected || wsRef.current) {
        disconnectWebSocket();
      }
    }
  }, [isUserAuthenticated, isConnected, connect, disconnectWebSocket]);

  // Listen for storage changes (signin/signout)
  useEffect(() => {
    const handleStorageChange = (event) => {
      if (event.key === 'access_token' || event.key === 'user') {
        setTimeout(() => checkAuthAndConnect(), 100);
      }
    };

    const handleLogoutEvent = () => {
      shouldReconnectRef.current = false;
      disconnectWebSocket();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('logout', handleLogoutEvent);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('logout', handleLogoutEvent);
    };
  }, [checkAuthAndConnect, disconnectWebSocket]);

  // Cleanup
  useEffect(() => {
    isUnmountedRef.current = false;
    checkAuthAndConnect();

    return () => {
      isUnmountedRef.current = true;
      shouldReconnectRef.current = false;
      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
      if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
      if (wsRef.current) {
        try {
          wsRef.current.close(1000, 'Component unmount');
        } catch {
        /* socket already closed */
      }
        wsRef.current = null;
      }
    };
  }, []);

  return {
    isConnected,
    lastMessage,
    sendMessage,
    connectionError,
    connectedUsers,
    totalConnected,
    newRecords,
    disconnect: disconnectWebSocket,
    checkAuthAndConnect
  };
};