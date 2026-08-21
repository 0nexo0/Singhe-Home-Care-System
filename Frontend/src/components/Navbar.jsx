// frontend/src/components/Navbar.jsx - UPDATED WITH REACT ROUTER
import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useWebSocket } from '../hooks/useWebSocket';
import logoImg from '../assets/hvm.png';
import {
  Home,
  Users,
  UserCircle,
  LogOut,
  Key,
  Shield,
  BarChart3,
  Bell,
  ChevronDown,
  FileText,
  Calendar,
  X,
  CheckCircle,
  AlertCircle,
  Clock,
  Database,
  Activity,
  Users as UsersIcon,
  Crown,
  Star,
  Briefcase,
  Wifi,
  WifiOff,
  Zap,
  RefreshCw
} from 'lucide-react';
import api from '../services/api';
import { toast, ToastContainer } from 'react-toastify';

const Navbar = ({ currentPage, setCurrentPage, onOpenPasswordModal, onNavigateToRecord, navigate: navigateProp }) => {
  const { user, logout, setWsDisconnect, setWsCheckAuth } = useAuth();
  // useNavigate() must be called unconditionally. Written as
  // `navigateProp || useNavigate()`, the hook was skipped whenever a
  // navigate prop was supplied -- and AppRouter passes one -- so if that
  // prop ever became undefined between renders React would see a
  // different number of hooks and throw "Rendered more hooks than during
  // the previous render". Call the hook first, then prefer the prop.
  const routerNavigate = useNavigate();
  const navigate = navigateProp || routerNavigate;

  // WebSocket provides real-time online users
  const {
    isConnected,
    connectedUsers,
    totalConnected,
    connectionError,
    lastMessage,
    sendMessage,
    requestOnlineUsers,
    disconnect: disconnectWebSocket,
    checkAuthAndConnect
  } = useWebSocket(true);

  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [expandedItem, setExpandedItem] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [notificationDropdownOpen, setNotificationDropdownOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [onlineMembersOpen, setOnlineMembersOpen] = useState(false);
  const [previousRecords, setPreviousRecords] = useState(new Set());
  const [searchOnlineUser, setSearchOnlineUser] = useState('');
  const [liveUserCount, setLiveUserCount] = useState(0);
  const [isRefreshingUsers, setIsRefreshingUsers] = useState(false);

  const dropdownRef = useRef(null);
  const notificationRef = useRef(null);
  const onlineMembersRef = useRef(null);
  const timeoutRef = useRef(null);
  const intervalRef = useRef(null);

  // Register WebSocket functions with AuthContext for logout handling
  useEffect(() => {
    if (setWsDisconnect) {
      setWsDisconnect(disconnectWebSocket);
    }
    if (setWsCheckAuth) {
      setWsCheckAuth(checkAuthAndConnect);
    }
  }, [disconnectWebSocket, checkAuthAndConnect, setWsDisconnect, setWsCheckAuth]);

  // Update live user count when WebSocket updates
  useEffect(() => {
    setLiveUserCount(totalConnected);
  }, [totalConnected]);

  // Listen for WebSocket user count updates
  useEffect(() => {
    if (lastMessage?.type === 'USER_COUNT') {
      setLiveUserCount(lastMessage.data?.total_connected || 0);
    }
  }, [lastMessage]);

  // Load saved notifications from localStorage on mount
  useEffect(() => {
    const savedNotifications = localStorage.getItem('notifications');
    if (savedNotifications) {
      try {
        const parsed = JSON.parse(savedNotifications);
        setNotifications(parsed);
        const unread = parsed.filter(n => !n.read).length;
        setUnreadCount(unread);
      } catch (e) {
        console.error('Failed to load saved notifications:', e);
      }
    }
  }, []);

  // Save notifications to localStorage whenever they change
  useEffect(() => {
    localStorage.setItem('notifications', JSON.stringify(notifications));
    const unread = notifications.filter(n => !n.read).length;
    setUnreadCount(unread);
  }, [notifications]);

  // Function to check for new records
  const checkForNewRecords = async () => {
    try {
      const token = localStorage.getItem('user_access_token');
      const response = await api.get('/visits/?limit=50', {
        headers: { Authorization: `Bearer ${token}` }
      });

      const currentRecords = response.data;
      const currentRecordIds = new Set(currentRecords.map(r => r.id));

      const newRecords = currentRecords.filter(record => !previousRecords.has(record.id));

      if (newRecords.length > 0) {
        const newNotifications = newRecords.map(record => ({
          id: `record_${record.id}_${Date.now()}`,
          type: 'new_record',
          recordId: record.id,
          patientName: record.patient_name,
          patientStatus: record.patient_status,
          practitioner: record.requesting_practitioner_name,
          city: record.patient_address_city,
          createdTime: record.metabase_created_time || new Date().toISOString(),
          timestamp: new Date().toISOString(),
          read: false
        }));

        setNotifications(prev => [...newNotifications, ...prev]);

        if (newRecords.length > 0 && Notification.permission === 'granted') {
          newRecords.forEach(record => {
            new Notification('New Home Visit Record', {
              body: `New patient: ${record.patient_name} from ${record.patient_address_city || 'Unknown location'}`,
              icon: '/vite.svg'
            });
          });
        }
      }

      setPreviousRecords(currentRecordIds);

    } catch (error) {
      console.error('Failed to check for new records:', error);
    }
  };

  // Initial load of records
  useEffect(() => {
    const loadInitialRecords = async () => {
      try {
        const token = localStorage.getItem('user_access_token');
        const response = await api.get('/visits/?limit=100', {
          headers: { Authorization: `Bearer ${token}` }
        });
        const recordIds = new Set(response.data.map(r => r.id));
        setPreviousRecords(recordIds);
      } catch (error) {
        console.error('Failed to load initial records:', error);
      }
    };

    loadInitialRecords();

    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }, []);

  // Set up interval to check for new records every 30 seconds
  useEffect(() => {
    intervalRef.current = setInterval(() => {
      checkForNewRecords();
    }, 30000);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [previousRecords]);

  // Close dropdowns when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setProfileDropdownOpen(false);
      }
      if (notificationRef.current && !notificationRef.current.contains(event.target)) {
        setNotificationDropdownOpen(false);
      }
      if (onlineMembersRef.current && !onlineMembersRef.current.contains(event.target)) {
        setOnlineMembersOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const handleNavigation = (page) => {
    setCurrentPage(page);
    setProfileDropdownOpen(false);
    setNotificationDropdownOpen(false);
    setOnlineMembersOpen(false);
    navigate(`/${page}`);
  };

  const handleNotificationClick = (notification) => {
    setNotifications(prev =>
      prev.map(n =>
        n.id === notification.id ? { ...n, read: true } : n
      )
    );

    setNotificationDropdownOpen(false);

    if (onNavigateToRecord) {
      onNavigateToRecord(notification.recordId);
    } else {
      navigate('/visits');
      sessionStorage.setItem('highlightRecordId', notification.recordId);
    }
  };

  const clearAllNotifications = () => {
    setNotifications([]);
    setNotificationDropdownOpen(false);
  };

  const markAllAsRead = () => {
    setNotifications(prev =>
      prev.map(n => ({ ...n, read: true }))
    );
  };

  const getTimeAgo = (timestamp) => {
    const seconds = Math.floor((new Date() - new Date(timestamp)) / 1000);

    if (seconds < 60) return `${seconds} seconds ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours > 1 ? 's' : ''} ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days > 1 ? 's' : ''} ago`;
  };

  // Get role icon and color
  const getRoleDetails = (role) => {
    const roleMap = {
      'admin': { icon: Crown, color: 'text-amber-500', bg: 'bg-amber-100', label: 'Administrator' },
      'marketing_agent': { icon: Star, color: 'text-purple-500', bg: 'bg-purple-100', label: 'Marketing Agent' },
      'agent': { icon: Briefcase, color: 'text-blue-500', bg: 'bg-blue-100', label: 'Support Agent' },
    };
    const defaultRole = { icon: UserCircle, color: 'text-gray-500', bg: 'bg-gray-100', label: role || 'User' };
    const normalizedRole = role?.toLowerCase();
    const matched = roleMap[normalizedRole] || defaultRole;
    return matched;
  };

  // Online users excluding Admins (base list before search)
  const visibleOnlineUsers = (connectedUsers || []).filter(member => {
    const role = member.role || '';
    return role.toLowerCase() !== 'admin';
  });

  // Filter online users by search (Admins are hidden from this list)
  const filteredOnlineUsers = visibleOnlineUsers.filter(member => {
    const searchTerm = searchOnlineUser.toLowerCase();
    const displayName = member.full_name || member.name || '';
    const role = member.role || '';
    return displayName.toLowerCase().includes(searchTerm) ||
      role.toLowerCase().includes(searchTerm);
  });

  // Navigation items
  const navigation = [
    { name: 'Dashboard', id: 'dashboard', icon: Home, roles: ['admin', 'marketing_agent', 'agent'] },
    { name: 'Home Visits', id: 'visits', icon: Calendar, roles: ['admin', 'marketing_agent', 'agent'] },
    { name: 'Analytics', id: 'analytics', icon: BarChart3, roles: ['admin', 'marketing_agent'] },
    { name: 'Audit Logs', id: 'audit-logs', icon: FileText, roles: ['admin'] },
    { name: 'User Management', id: 'users', icon: Users, roles: ['admin'] },
  ];

  const filteredNavigation = navigation.filter(item =>
    item.roles.includes(user?.role)
  );

  const handleMouseEnter = (index) => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    setExpandedItem(index);
  };

  const handleMouseLeave = () => {
    timeoutRef.current = setTimeout(() => {
      setExpandedItem(null);
    }, 300);
  };

  const getNotificationIcon = (type) => {
    switch (type) {
      case 'new_record':
        return <Database className="h-4 w-4 text-green-500" />;
      default:
        return <Activity className="h-4 w-4 text-blue-500" />;
    }
  };

  const getNotificationMessage = (notification) => {
    switch (notification.type) {
      case 'new_record':
        return (
          <div>
            <span className="font-medium text-gray-900">New patient record</span>
            <div className="text-sm text-gray-600 mt-0.5">
              {notification.patientName} from {notification.city || 'Unknown location'}
            </div>
            <div className="text-xs text-gray-400 mt-1">
              {notification.practitioner ? `Requested by: ${notification.practitioner}` : ''}
            </div>
          </div>
        );
      default:
        return <span className="text-gray-700">{notification.message}</span>;
    }
  };

  // Get user avatar color based on name
  const getUserAvatarColor = (name) => {
    const colors = [
      'from-blue-500 to-blue-600',
      'from-purple-500 to-purple-600',
      'from-emerald-500 to-emerald-600',
      'from-rose-500 to-rose-600',
      'from-amber-500 to-amber-600',
      'from-cyan-500 to-cyan-600',
      'from-indigo-500 to-indigo-600',
      'from-pink-500 to-pink-600'
    ];
    const hash = (name || '').split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
    return colors[Math.abs(hash) % colors.length];
  };

  // Manual refresh of online users
  const refreshOnlineUsers = () => {
    setIsRefreshingUsers(true);
    if (isConnected && sendMessage) {
      sendMessage({ type: 'get_connected_users' });
    }
    setTimeout(() => {
      setIsRefreshingUsers(false);
    }, 1000);
  };

  return (
    <nav className="fixed top-0 left-0 right-0 bg-white shadow-md z-50 border-b border-gray-200">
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
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo */}
<div
  className="flex items-center cursor-pointer"
  onClick={() => handleNavigation("dashboard")}
>
  <img
    src={logoImg} // Or whichever path method you used to fix it
    alt="HomeVisitPro Logo"
    className="h-20 w-auto max-w-[450px] object-contain dynamic-logo"
  />
</div>
          {/* Center Navigation - Expandable Icons */}
          <div className="flex-1 flex justify-center">
            <div className="flex items-center space-x-1 bg-gray-50 rounded-full p-1">
              {filteredNavigation.map((item, index) => {
                const isActive = currentPage === item.id;
                const isExpanded = expandedItem === index;
                const Icon = item.icon;

                return (
                  <button
                    key={item.name}
                    onClick={() => handleNavigation(item.id)}
                    onMouseEnter={() => handleMouseEnter(index)}
                    onMouseLeave={handleMouseLeave}
                    className={`
                      relative flex items-center transition-all duration-300 ease-out rounded-full
                      ${isActive
                        ? 'bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] text-white shadow-md'
                        : 'text-gray-700 hover:bg-gray-200'
                      }
                      ${isExpanded ? 'px-4 py-2' : 'px-3 py-2'}
                    `}
                    style={{ minWidth: isExpanded ? 'auto' : '40px' }}
                  >
                    <Icon className={`h-5 w-5 transition-all duration-300 ${isExpanded ? 'mr-2' : ''} ${isActive ? 'text-white' : 'text-gray-600'}`} />
                    <span className={`whitespace-nowrap transition-all duration-300 overflow-hidden font-medium ${isExpanded ? 'max-w-xs opacity-100 ml-0' : 'max-w-0 opacity-0 ml-0'}`}>
                      {item.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Section - Online Members, Notifications & User Profile */}
          <div className="flex items-center space-x-3">
            {/* Online Members Button */}
            <div className="relative" ref={onlineMembersRef}>
              <button
                onClick={() => setOnlineMembersOpen(!onlineMembersOpen)}
                className="relative p-2 rounded-full hover:bg-gray-100 transition-colors group"
                title="Online Members"
              >
                <UsersIcon size={20} className="text-gray-600" />
                {visibleOnlineUsers.length > 0 && ( 
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] bg-green-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center px-1 animate-pulse">
                    {visibleOnlineUsers.length > 9 ? '9+' : visibleOnlineUsers.length}
                  </span>
                )}
                {isConnected && (
                  <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full ring-2 ring-white"></span>
                )}
              </button>

              {/* Online Members Dropdown */}
              {onlineMembersOpen && (
                <div className="absolute right-0 mt-2 w-80 bg-white rounded-xl shadow-xl overflow-hidden animate-slideDown z-50">
                  {/* Header */}
                  <div className="p-4 bg-gradient-to-r from-green-50 to-emerald-50">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="font-semibold text-gray-900">Online Members</h3>
                        <p className="text-xs text-gray-500">
                          {visibleOnlineUsers.length} member{visibleOnlineUsers.length !== 1 ? 's' : ''} online
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={refreshOnlineUsers}
                          disabled={isRefreshingUsers}
                          className="p-1 rounded hover:bg-white/50 transition-colors"
                          title="Refresh online list"
                        >
                          <RefreshCw size={14} className={`text-gray-500 ${isRefreshingUsers ? 'animate-spin' : ''}`} />
                        </button>
                        <div className={`flex items-center gap-1 text-xs ${isConnected ? 'text-green-600' : 'text-gray-400'}`}>
                          {isConnected ? <Wifi size={12} className="animate-pulse" /> : <WifiOff size={12} />}
                          <span>{isConnected ? 'Live' : 'Offline'}</span>
                        </div>
                      </div>
                    </div>

                    {/* Search input */}
                    <div className="mt-3 relative">
                      <input
                        type="text"
                        placeholder="Search members..."
                        value={searchOnlineUser}
                        onChange={(e) => setSearchOnlineUser(e.target.value)}
                        className="w-full px-3 py-1.5 text-sm bg-white rounded-lg focus:outline-none focus:ring-2 focus:ring-green-500 pl-8"
                      />
                      <UsersIcon size={14} className="absolute left-2.5 top-1/2 transform -translate-y-1/2 text-gray-400" />
                    </div>
                  </div>

                  {/* Members List */}
                  <div className="max-h-80 overflow-y-auto">
                    {!isConnected ? (
                      <div className="p-8 text-center">
                        <WifiOff size={32} className="mx-auto text-gray-300 mb-2" />
                        <p className="text-sm text-gray-500">WebSocket disconnected</p>
                        <p className="text-xs text-gray-400 mt-1">Unable to fetch online members</p>
                      </div>
                    ) : filteredOnlineUsers.length === 0 ? (
                      <div className="p-8 text-center">
                        <UsersIcon size={32} className="mx-auto text-gray-300 mb-2" />
                        <p className="text-sm text-gray-500">No online members found</p>
                        {searchOnlineUser && (
                          <p className="text-xs text-gray-400 mt-1">Try a different search term</p>
                        )}
                      </div>
                    ) : (
                      <div className="divide-y divide-gray-100">
                        {filteredOnlineUsers.map((member) => {
                          const { icon: RoleIcon, color: roleColor, bg: roleBg, label: roleLabel } = getRoleDetails(member.role);
                          const avatarColor = getUserAvatarColor(member.full_name || member.name);
                          const displayName = member.full_name || member.name;
                          const initials = displayName?.charAt(0)?.toUpperCase() || 'U';

                          return (
                            <div
                              key={member.id}
                              className="p-3 hover:bg-gray-50 transition-colors cursor-pointer group"
                              onClick={() => {
                                setOnlineMembersOpen(false);
                              }}
                            >
                              <div className="flex items-center gap-3">
                                {/* Avatar */}
                                <div className={`relative h-10 w-10 bg-gradient-to-br ${avatarColor} rounded-xl flex items-center justify-center text-white font-bold shadow-sm group-hover:scale-105 transition-transform`}>
                                  {initials}
                                  <div className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-green-500 rounded-full ring-2 ring-white animate-pulse"></div>
                                </div>

                                {/* User Info */}
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2">
                                    <p className="font-medium text-gray-900 text-sm truncate">
                                      {displayName}
                                    </p>
                                    <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-medium ${roleBg} ${roleColor}`}>
                                      <RoleIcon size={8} />
                                      {roleLabel}
                                    </span>
                                  </div>
                                  {/* <p className="text-xs text-gray-500 truncate">
                                    ID: {member.id}
                                  </p> */}
                                </div>

                                {/* Online status indicator */}
                                <div className="flex items-center gap-1">
                                  <div className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse"></div>
                                  <span className="text-[10px] text-green-600">Online</span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Footer */}
                  <div className="p-3 bg-gray-50">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] text-gray-400">
                        Live updates via WebSocket
                      </span>
                      {isConnected && (
                        <span className="text-[10px] text-green-600 flex items-center gap-1">
                          <div className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse"></div>
                          Connected
                        </span>
                      )}
                    </div>
                    {user?.role === 'admin' && (
                      <button
                        onClick={() => {
                          setOnlineMembersOpen(false);
                          handleNavigation('users');
                        }}
                        className="text-xs text-blue-600 hover:text-blue-700 font-medium flex items-center justify-center gap-1 w-full pt-1 border-t border-gray-200 mt-1"
                      >
                        <UsersIcon size={12} />
                        Manage All Users
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Notifications Button */}
            <div className="relative" ref={notificationRef}>
              <button
                onClick={() => setNotificationDropdownOpen(!notificationDropdownOpen)}
                className="relative p-2 rounded-full hover:bg-gray-100 transition-colors"
              >
                <Bell size={20} className="text-gray-600" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center px-1 animate-pulse">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {/* Notifications Dropdown */}
              {notificationDropdownOpen && (
                <div className="absolute right-0 mt-2 w-96 bg-white rounded-xl shadow-xl border border-gray-100 overflow-hidden animate-slideDown z-50">
                  <div className="p-4 bg-gradient-to-r from-blue-100 to-indigo-100 flex items-center justify-between">
                    <div>
                      <h3 className="font-semibold text-gray-900">Notifications</h3>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {unreadCount} unread notification{unreadCount !== 1 ? 's' : ''}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {notifications.length > 0 && (
                        <>
                          <button
                            onClick={markAllAsRead}
                            className="text-xs text-[#3a8eed] hover:text-[#3a8eed] font-medium"
                          >
                            Mark all read
                          </button>
                          <button
                            onClick={clearAllNotifications}
                            className="text-xs text-gray-500 hover:text-gray-700"
                          >
                            Clear all
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="max-h-96 overflow-y-auto">
                    {notifications.length === 0 ? (
                      <div className="p-8 text-center">
                        <Bell size={32} className="mx-auto text-gray-300 mb-2" />
                        <p className="text-sm text-gray-500">No notifications</p>
                        <p className="text-xs text-gray-400 mt-1">New records will appear here</p>
                      </div>
                    ) : (
                      notifications.map((notification) => (
                        <div
                          key={notification.id}
                          onClick={() => handleNotificationClick(notification)}
                          className={`
                            p-4 border-b border-gray-100 hover:bg-gray-50 cursor-pointer transition-all duration-200
                            ${!notification.read ? 'bg-blue-50/30' : ''}
                          `}
                        >
                          <div className="flex items-start gap-3">
                            <div className="flex-shrink-0 mt-0.5">
                              {getNotificationIcon(notification.type)}
                            </div>
                            <div className="flex-1 min-w-0">
                              {getNotificationMessage(notification)}
                            </div>
                            <div className="flex-shrink-0 text-right">
                              <span className="text-xs text-gray-400 whitespace-nowrap">
                                {getTimeAgo(notification.timestamp)}
                              </span>
                              {!notification.read && (
                                <div className="mt-1">
                                  <span className="inline-block w-2 h-2 bg-blue-500 rounded-full"></span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  {notifications.length > 0 && (
                    <div className="p-2 bg-gray-50 border-t text-center">
                      <button
                        onClick={() => handleNavigation('visits')}
                        className="text-xs text-blue-600 hover:text-blue-700 font-medium"
                      >
                        View all records
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* User Profile Dropdown */}
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setProfileDropdownOpen(!profileDropdownOpen)}
                className="flex items-center space-x-2 p-1.5 rounded-full hover:bg-gray-100 transition-colors"
              >
                <div className="w-8 h-8 bg-gradient-to-r from-[#2076d8] to-[#1e7deb] rounded-full flex items-center justify-center">
                  <span className="text-white text-sm font-medium">
                    {user?.full_name?.charAt(0).toUpperCase() || user?.username?.charAt(0).toUpperCase() || 'U'}
                  </span>
                </div>
                <ChevronDown size={16} className={`text-gray-400 transition-transform duration-200 ${profileDropdownOpen ? 'rotate-180' : ''}`} />
              </button>

              {profileDropdownOpen && (
                <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl shadow-xl border border-gray-100 overflow-hidden animate-slideDown">
                  <div className="p-4 bg-gradient-to-r from-blue-100 to-indigo-100">
                    <div className="flex items-center space-x-3">
                      <div className="w-10 h-10 bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] rounded-full flex items-center justify-center">
                        <span className="text-white text-md font-bold">
                          {user?.full_name?.charAt(0).toUpperCase() || user?.username?.charAt(0).toUpperCase() || 'U'}
                        </span>
                      </div>
                      <div>
                        <p className="font-semibold text-gray-900 text-sm">{user?.full_name || user?.username}</p>
                        <p className="text-xs text-gray-500">{user?.email}</p>
                        <p className="text-xs text-gray-500 capitalize mt-0.5">
                          {user?.role?.replace('_', ' ')}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="py-2">
                    <button
                      onClick={() => {
                        setProfileDropdownOpen(false);
                        handleNavigation('profile');
                      }}
                      className="w-full flex items-center px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                    >
                      <UserCircle size={16} className="mr-3 text-gray-400" />
                      View Profile
                    </button>

                    <button
                      onClick={() => {
                        setProfileDropdownOpen(false);
                        onOpenPasswordModal();
                      }}
                      className="w-full flex items-center px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                    >
                      <Key size={16} className="mr-3 text-gray-400" />
                      Change Password
                    </button>

                    <hr className="my-1 border-gray-100" />

                    <button
                      onClick={handleLogout}
                      className="w-full flex items-center px-4 py-2.5 text-sm text-red-600 hover:bg-red-50 transition-colors"
                    >
                      <LogOut size={16} className="mr-3" />
                      Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </nav>
  );
};

export default Navbar;