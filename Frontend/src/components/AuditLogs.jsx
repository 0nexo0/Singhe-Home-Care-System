// frontend/src/components/AuditLogs.jsx - UPDATED WITH COMPLETE EXCEL EXPORT
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  FileText, Search, Info, Calendar, Filter, RefreshCw,
  Download, TrendingUp, Users, Activity, AlertTriangle,
  Shield, Clock, Eye, X, ChevronLeft, ChevronRight,
  BarChart3, AlertCircle, CheckCircle, XCircle,
  LogIn, LogOut, Key, UserPlus, Edit, Trash2,
  Database, FileSpreadsheet, Zap, UserCheck, UserX,
  Globe, Server, Cpu, Bell, Settings, Award, Target,
  ArrowUpRight, ArrowDownRight, Minus, MoreVertical,
  Maximize2, Minimize2, Copy, Check, Loader2,
  UserCircle, Briefcase, Crown, Star, BadgeCheck,
  FilterX, Phone, Mail, MapPin, CalendarDays,
  Wifi, WifiOff
} from 'lucide-react';
import api from '../services/api';
import { useWebSocket } from '../hooks/useWebSocket';
import * as XLSX from 'xlsx';

// ==================== PRESENTATIONAL HELPERS ====================
// These are pure and live at module scope. Anything that renders JSX must be
// declared here rather than inside AuditLogs(): a component created during
// render gets a new type identity every pass, so React tears the old tree
// down and mounts a fresh one instead of updating it. That is what discarded
// UserFilterDropdown's open/closed state every time a live audit event
// arrived and re-rendered the page.

const getRoleIcon = (role) => {
  const roleMap = {
    'admin': { icon: Crown, color: 'text-amber-500', bg: 'bg-amber-100', label: 'Administrator' },
    'marketing agent': { icon: Star, color: 'text-purple-500', bg: 'bg-purple-100', label: 'Marketing Agent' },
    'agent': { icon: Briefcase, color: 'text-blue-500', bg: 'bg-blue-100', label: 'Support Agent' },
  };
  const matched = roleMap[role?.toLowerCase()] || { icon: UserCircle, color: 'text-gray-500', bg: 'bg-gray-100', label: role || 'User' };
  const Icon = matched.icon;
  return { Icon, ...matched };
};

const getUserInitials = (username) => {
  return username?.charAt(0)?.toUpperCase() || 'U';
};

const getUserAvatarColor = (username) => {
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
  const hash = username?.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0) || 0;
  return colors[hash % colors.length];
};

const AnimatedStatCard = ({ title, value, icon: Icon, color, change, subtitle }) => (
  <div className={`group relative overflow-hidden bg-gradient-to-r ${color} rounded-2xl p-5 text-white shadow-xl hover:shadow-2xl transition-all duration-300 transform hover:-translate-y-1`}>
    <div className="absolute top-0 right-0 w-32 h-32 opacity-10 group-hover:opacity-20 transition-opacity">
      <Icon className="w-full h-full" />
    </div>
    <div className="relative z-10">
      <div className="flex items-center justify-between mb-2">
        <p className="text-white/80 text-xs font-medium tracking-wide">{title}</p>
        <Icon className="h-6 w-6 opacity-80" />
      </div>
      <p className="text-3xl font-bold mb-1">{typeof value === 'number' ? value.toLocaleString() : value}</p>
      {subtitle && <p className="text-white/70 text-[10px]">{subtitle}</p>}
      {change !== undefined && (
        <div className="flex items-center gap-1 mt-2">
          {change > 0 ? (
            <ArrowUpRight className="h-3 w-3 text-green-300" />
          ) : change < 0 ? (
            <ArrowDownRight className="h-3 w-3 text-red-300" />
          ) : (
            <Minus className="h-3 w-3 text-gray-300" />
          )}
          <span className="text-[10px] font-medium">{Math.abs(change)}% from yesterday</span>
        </div>
      )}
    </div>
    <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/20 transform scale-x-0 group-hover:scale-x-100 transition-transform duration-500 origin-left" />
  </div>
);

// User Filter Dropdown Component
const UserFilterDropdown = ({ filters, setFilters, uniqueUsers }) => {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSelectUser = (username) => {
    setFilters({ ...filters, username });
    setIsOpen(false);
  };

  const selectedUser = uniqueUsers.find(u => u.username === filters.username);

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg hover:bg-gray-100 transition-all text-sm"
      >
        <div className="flex items-center gap-2">
          <Users className="h-3.5 w-3.5 text-gray-400" />
          <span className="text-sm text-gray-700">
            {selectedUser ? selectedUser.username : 'All Users'}
          </span>
        </div>
        <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
      </button>

      {isOpen && (
        <div className="absolute top-full left-0 right-0 mt-1 bg-white rounded-lg shadow-xl border border-gray-200 z-50 max-h-100 overflow-y-auto animate-fadeIn">
          <div className="sticky top-0 bg-gray-50 px-2 py-1.5 border-b border-gray-200">
            <div className="relative">
              <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 h-3 w-3 text-gray-400" />
              <input
                type="text"
                placeholder="Search users..."
                className="w-full pl-6 pr-2 py-1 text-xs border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>
          <button
            onClick={() => handleSelectUser('')}
            className="w-full px-2 py-1.5 text-left hover:bg-gray-50 flex items-center gap-2 transition-colors text-xs"
          >
            <div className="h-5 w-5 bg-gray-200 rounded flex items-center justify-center">
              <Users className="h-2.5 w-2.5 text-gray-500" />
            </div>
            <div>
              <div className="text-xs font-medium text-gray-900">All Users</div>
              <div className="text-[14px] text-gray-500">Show all user activities</div>
            </div>
          </button>
          {uniqueUsers.map(userOption => {
            const { Icon: RoleIcon, color: roleColor } = getRoleIcon(userOption.role);
            return (
              <button
                key={userOption.username}
                onClick={() => handleSelectUser(userOption.username)}
                className="w-full px-2 py-1.5 text-left hover:bg-gray-50 flex items-center gap-2 transition-colors text-xs"
              >
                <div className={`h-5 w-5 ${getUserAvatarColor(userOption.username)} rounded flex items-center justify-center text-white text-[10px] font-bold`}>
                  {getUserInitials(userOption.username)}
                </div>
                <div className="flex-1">
                  <div className="text-xs font-medium text-gray-900">{userOption.username}</div>
                  <div className="flex items-center gap-0.5">
                    <RoleIcon className={`h-2 w-2 ${roleColor}`} />
                    <span className={`text-[10px] capitalize ${roleColor}`}>{userOption.role}</span>
                  </div>
                </div>
                {filters.username === userOption.username && (
                  <CheckCircle className="h-3 w-3 text-green-500" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

const AuditLogs = () => {
  const { user } = useAuth();
  const { isConnected, lastMessage, connectionError, totalConnected } = useWebSocket(true);

  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [stats, setStats] = useState(null);
  const [summary, setSummary] = useState(null);
  const [selectedLog, setSelectedLog] = useState(null);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [copiedField, setCopiedField] = useState(null);
  const [userDetailsCache, setUserDetailsCache] = useState({});
  const [expandedCards, setExpandedCards] = useState({
    stats: true,
    charts: true,
    filters: true
  });
  const [filters, setFilters] = useState({
    action: '',
    severity: '',
    start_date: '',
    end_date: '',
    search: '',
    user_role: '',
    username: ''
  });
  const [actions, setActions] = useState([]);
  const [availableUsers, setAvailableUsers] = useState([]);
  const [chartView, setChartView] = useState('activity');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(15);
  const [liveUpdateCount, setLiveUpdateCount] = useState(0);
  const [securityAlerts, setSecurityAlerts] = useState([]);
  const [showAlertBanner, setShowAlertBanner] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (liveUpdateCount > 0) {
      const timer = setTimeout(() => setLiveUpdateCount(0), 10000);
      return () => clearTimeout(timer);
    }
  }, [liveUpdateCount]);

  // ==================== DATA FETCHING FUNCTIONS ====================

  const fetchLogs = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams();

      if (filters.action && filters.action !== '') {
        params.append('action', filters.action);
      }
      if (filters.severity && filters.severity !== '') {
        params.append('severity', filters.severity);
      }
      if (filters.start_date && filters.start_date !== '') {
        params.append('start_date', filters.start_date);
      }
      if (filters.end_date && filters.end_date !== '') {
        params.append('end_date', filters.end_date);
      }
      if (filters.search && filters.search !== '') {
        params.append('search', filters.search);
      }
      if (filters.user_role && filters.user_role !== '') {
        params.append('user_role', filters.user_role);
      }
      if (filters.username && filters.username !== '') {
        params.append('username', filters.username);
      }

      params.append('limit', '500');

      const response = await api.get(`/audit-logs/?${params.toString()}`);
      setLogs(response.data);
      setError('');
    } catch (err) {
      console.error('Failed to fetch logs:', err);
      if (err.response?.status === 422) {
        setError('Invalid filter parameters. Please reset filters and try again.');
      } else {
        setError('Failed to fetch audit logs');
      }
    } finally {
      setLoading(false);
    }
  }, [filters]);

  const fetchStats = useCallback(async () => {
    try {
      const response = await api.get('/audit-logs/stats?days=30');
      setStats(response.data);
    } catch (err) {
      console.error('Failed to fetch stats:', err);
    }
  }, []);

  const fetchSummary = useCallback(async () => {
    try {
      const response = await api.get('/audit-logs/dashboard-summary');
      setSummary(response.data);
    } catch (err) {
      console.error('Failed to fetch summary:', err);
    }
  }, []);

  const fetchActions = useCallback(async () => {
    try {
      const response = await api.get('/audit-logs/actions');
      setActions(response.data);
    } catch (err) {
      console.error('Failed to fetch actions:', err);
    }
  }, []);

  const fetchAvailableUsers = useCallback(async () => {
    try {
      const response = await api.get('/users/');
      setAvailableUsers(response.data);
    } catch (err) {
      console.error('Failed to fetch users:', err);
    }
  }, []);

  const fetchUserDetails = useCallback(async (userId) => {
    if (userDetailsCache[userId]) return userDetailsCache[userId];
    try {
      const response = await api.get(`/users/${userId}`);
      setUserDetailsCache(prev => ({ ...prev, [userId]: response.data }));
      return response.data;
    } catch (err) {
      console.error('Failed to fetch user details:', err);
      return null;
    }
  }, [userDetailsCache]);

  const fetchSecurityAlerts = useCallback(async () => {
    try {
      const response = await api.get('/audit-logs/security/alerts');
      if (response.data) {
        const alerts = [];
        if (response.data.failed_logins?.length > 0) {
          alerts.push(...response.data.failed_logins.slice(0, 5).map(l => ({
            id: l.id,
            message: `Failed login attempt for ${l.username} from ${l.ip_address}`,
            severity: 'WARNING',
            timestamp: l.created_at
          })));
        }
        if (response.data.critical_events?.length > 0) {
          alerts.push(...response.data.critical_events.slice(0, 5).map(e => ({
            id: e.id,
            message: e.details || `Critical event: ${e.action}`,
            severity: 'CRITICAL',
            timestamp: e.created_at
          })));
        }
        setSecurityAlerts(alerts.slice(0, 10));
      }
    } catch (err) {
      console.error('Failed to fetch security alerts:', err);
    }
  }, []);

  // ==================== WEBSOCKET REAL-TIME HANDLER ====================

  useEffect(() => {
    if (!lastMessage) return;

    const { type, data } = lastMessage;
    console.log('📨 Audit WebSocket message:', type, data);

    switch (type) {
      case 'SECURITY_ALERT':
        setSecurityAlerts(prev => [{
          id: Date.now(),
          message: data.alert?.message || 'Security alert detected',
          severity: data.severity || 'WARNING',
          timestamp: data.timestamp || new Date().toISOString()
        }, ...prev].slice(0, 10));
        setShowAlertBanner(true);
        setLiveUpdateCount(prev => prev + 1);
        setTimeout(() => setShowAlertBanner(false), 10000);
        break;

      case 'AUDIT_EVENT':
        console.log('New audit event received:', data);
        fetchLogs();
        fetchStats();
        fetchSummary();
        setLiveUpdateCount(prev => prev + 1);
        break;

      case 'AUDIT_STATS_UPDATE':
        if (data) {
          setStats(prev => ({ ...prev, ...data }));
          setLiveUpdateCount(prev => prev + 1);
        }
        break;

      case 'CONNECTED':
        console.log('WebSocket connected for audit logs');
        break;

      default:
        break;
    }
  }, [lastMessage]);

  // ==================== INITIAL LOAD ====================

  useEffect(() => {
    fetchLogs();
    fetchStats();
    fetchSummary();
    fetchActions();
    fetchAvailableUsers();
    fetchSecurityAlerts();
  }, [fetchLogs, fetchStats, fetchSummary, fetchActions, fetchAvailableUsers, fetchSecurityAlerts]);

  // ==================== COMPLETE EXCEL EXPORT FUNCTION ====================

  const exportToExcel = useCallback(() => {
    setIsExporting(true);

    try {
      const wb = XLSX.utils.book_new();

      // ====== SHEET 1: DASHBOARD SUMMARY ======
      const dashboardData = [
        ['📊 AUDIT LOGS REPORT'],
        [''],
        ['┌─────────────────────────────────────────────────────────────────┐'],
        ['│                    KEY PERFORMANCE INDICATORS                  │'],
        ['├─────────────────────────────────────────────────────────────────┤'],
        ['│ Metric                                      │ Value          │'],
        ['├─────────────────────────────────────────────────────────────────┤'],
        [`│ Total Activities Today                      │ ${summary?.total_activities_today || 0}`],
        [`│ Unique Users Active                         │ ${summary?.unique_users_active || 0}`],
        [`│ Security Alerts                             │ ${summary?.security_alerts_count || 0}`],
        [`│ Failed Logins                              │ ${summary?.failed_logins_count || 0}`],
        ['├─────────────────────────────────────────────────────────────────┤'],
        ['│                    REPORT METADATA                            │'],
        ['├─────────────────────────────────────────────────────────────────┤'],
        [`│ Report Generated                            │ ${new Date().toLocaleString()}`],
        [`│ Total Logs Exporting                        │ ${logs.length}`],
        [`│ User                                        │ ${user?.username || 'N/A'}`],
        [`│ Role                                        │ ${user?.role || 'N/A'}`],
        ['└─────────────────────────────────────────────────────────────────┘']
      ];

      const wsDashboard = XLSX.utils.aoa_to_sheet(dashboardData);
      wsDashboard['!cols'] = [{ wch: 50 }, { wch: 25 }];
      XLSX.utils.book_append_sheet(wb, wsDashboard, 'Dashboard');

      // ====== SHEET 2: ALL AUDIT LOGS ======
      if (logs && logs.length > 0) {
        const logHeaders = [
          ['📋 ALL AUDIT LOGS'],
          [''],
          ['ID', 'Timestamp', 'User', 'Role', 'Action', 'Entity Type', 'Entity ID', 'Entity Name', 'Details', 'Severity', 'IP Address', 'Changes']
        ];

        const logRows = logs.map(log => [
          log.id || '',
          log.created_at ? new Date(log.created_at).toLocaleString() : '',
          log.username || '',
          log.user_role || '',
          log.action || '',
          log.entity_type || '',
          log.entity_id || '',
          log.entity_name || '',
          log.details || '',
          log.severity || 'INFO',
          log.ip_address || '',
          log.changes ? JSON.stringify(log.changes) : ''
        ]);

        const wsLogs = XLSX.utils.aoa_to_sheet([...logHeaders, ...logRows]);
        wsLogs['!cols'] = [
          { wch: 8 }, { wch: 20 }, { wch: 20 }, { wch: 15 }, { wch: 20 },
          { wch: 15 }, { wch: 15 }, { wch: 25 }, { wch: 40 }, { wch: 12 },
          { wch: 18 }, { wch: 50 }
        ];
        XLSX.utils.book_append_sheet(wb, wsLogs, 'All Logs');
      }

      // ====== SHEET 3: SUMMARY STATS ======
      const statsData = [
        ['📊 AUDIT STATISTICS'],
        ['']
      ];

      if (stats) {
        statsData.push(
          ['Metric', 'Value'],
          ['Total Activities (30 days)', stats.total_activities || 0],
          ['Unique Users', stats.unique_users || 0],
          ['Actions Performed', stats.total_actions || 0],
          ['Most Active User', stats.most_active_user || 'N/A'],
          ['Most Common Action', stats.most_common_action || 'N/A']
        );

        // Add action breakdown if available
        if (stats.action_breakdown && stats.action_breakdown.length > 0) {
          statsData.push([''], ['Action Breakdown:'], ['Action', 'Count']);
          stats.action_breakdown.forEach(item => {
            statsData.push([item.action || '', item.count || 0]);
          });
        }

        // Add user breakdown if available
        if (stats.user_breakdown && stats.user_breakdown.length > 0) {
          statsData.push([''], ['User Breakdown:'], ['User', 'Actions']);
          stats.user_breakdown.forEach(item => {
            statsData.push([item.username || '', item.count || 0]);
          });
        }
      }

      const wsStats = XLSX.utils.aoa_to_sheet(statsData);
      wsStats['!cols'] = [{ wch: 30 }, { wch: 25 }];
      XLSX.utils.book_append_sheet(wb, wsStats, 'Statistics');

      // ====== SHEET 4: ACTION TYPES SUMMARY ======
      if (actions && actions.length > 0) {
        const actionData = [
          ['🔍 ACTION TYPES SUMMARY'],
          [''],
          ['Action Type', 'Description']
        ];

        const actionDescriptions = {
          'LOGIN': 'User logged in',
          'LOGOUT': 'User logged out',
          'LOGIN_FAILED': 'Failed login attempt',
          'PASSWORD_CHANGE': 'Password changed',
          'PASSWORD_RESET': 'Password reset by admin',
          'USER_CREATE': 'New user created',
          'USER_UPDATE': 'User details updated',
          'USER_DELETE': 'User deleted',
          'USER_ACTIVATE': 'User activated',
          'USER_DEACTIVATE': 'User deactivated',
          'VISIT_LOCK': 'Visit locked by agent',
          'VISIT_UNLOCK': 'Visit unlocked',
          'VISIT_UPDATE': 'Visit updated',
          'VISIT_BULK_UPDATE': 'Bulk visit update',
          'METABASE_SYNC': 'Metabase sync performed',
          'EXPORT_DATA': 'Data exported',
          'APPROVE': 'Approval action',
          'GOLDEN_UPDATE': 'Golden record updated'
        };

        actions.forEach(action => {
          actionData.push([
            action,
            actionDescriptions[action] || 'Action performed'
          ]);
        });

        const wsActions = XLSX.utils.aoa_to_sheet(actionData);
        wsActions['!cols'] = [{ wch: 25 }, { wch: 50 }];
        XLSX.utils.book_append_sheet(wb, wsActions, 'Action Types');
      }

      // ====== SHEET 5: SECURITY ALERTS ======
      if (securityAlerts && securityAlerts.length > 0) {
        const alertData = [
          ['🔒 SECURITY ALERTS'],
          [''],
          ['Alert ID', 'Message', 'Severity', 'Timestamp']
        ];

        securityAlerts.forEach(alert => {
          alertData.push([
            alert.id || '',
            alert.message || '',
            alert.severity || 'WARNING',
            alert.timestamp ? new Date(alert.timestamp).toLocaleString() : ''
          ]);
        });

        const wsAlerts = XLSX.utils.aoa_to_sheet(alertData);
        wsAlerts['!cols'] = [
          { wch: 12 }, { wch: 50 }, { wch: 15 }, { wch: 20 }
        ];
        XLSX.utils.book_append_sheet(wb, wsAlerts, 'Security Alerts');
      }

      // ====== SHEET 6: USER ACTIVITY SUMMARY ======
      const userActivityData = [
        ['👤 USER ACTIVITY SUMMARY'],
        [''],
        ['User', 'Role', 'Total Actions']
      ];

      // Group logs by user
      const userMap = new Map();
      logs.forEach(log => {
        const key = log.username || 'Unknown';
        if (!userMap.has(key)) {
          userMap.set(key, {
            username: key,
            role: log.user_role || 'Unknown',
            count: 0
          });
        }
        userMap.get(key).count += 1;
      });

      // Sort by action count descending
      const sortedUsers = Array.from(userMap.values())
        .sort((a, b) => b.count - a.count);

      sortedUsers.forEach(user => {
        userActivityData.push([
          user.username,
          user.role,
          user.count
        ]);
      });

      if (sortedUsers.length === 0) {
        userActivityData.push(['No user activity found', '', 0]);
      }

      const wsUserActivity = XLSX.utils.aoa_to_sheet(userActivityData);
      wsUserActivity['!cols'] = [{ wch: 25 }, { wch: 20 }, { wch: 15 }];
      XLSX.utils.book_append_sheet(wb, wsUserActivity, 'User Activity');

      // ====== SHEET 7: SEVERITY BREAKDOWN ======
      const severityData = [
        ['⚠️ SEVERITY BREAKDOWN'],
        [''],
        ['Severity', 'Count', 'Percentage (%)']
      ];

      const severityCounts = {};
      logs.forEach(log => {
        const severity = log.severity || 'INFO';
        severityCounts[severity] = (severityCounts[severity] || 0) + 1;
      });

      const totalLogs = logs.length || 1;
      Object.entries(severityCounts).forEach(([severity, count]) => {
        severityData.push([
          severity,
          count,
          ((count / totalLogs) * 100).toFixed(1)
        ]);
      });

      if (Object.keys(severityCounts).length === 0) {
        severityData.push(['No data available', 0, 0]);
      }

      const wsSeverity = XLSX.utils.aoa_to_sheet(severityData);
      wsSeverity['!cols'] = [{ wch: 20 }, { wch: 15 }, { wch: 20 }];
      XLSX.utils.book_append_sheet(wb, wsSeverity, 'Severity Breakdown');

      // ====== SHEET 8: FILTER SUMMARY ======
      const filterData = [
        ['🔍 CURRENT FILTERS APPLIED'],
        [''],
        ['Filter', 'Value']
      ];

      const filterLabels = {
        action: 'Action Type',
        severity: 'Severity',
        start_date: 'Start Date',
        end_date: 'End Date',
        search: 'Search Keyword',
        user_role: 'User Role',
        username: 'Username'
      };

      let hasFilters = false;
      Object.entries(filters).forEach(([key, value]) => {
        if (value && value !== '') {
          filterData.push([filterLabels[key] || key, value]);
          hasFilters = true;
        }
      });

      if (!hasFilters) {
        filterData.push(['No filters applied', 'Showing all logs']);
      }

      const wsFilters = XLSX.utils.aoa_to_sheet(filterData);
      wsFilters['!cols'] = [{ wch: 25 }, { wch: 40 }];
      XLSX.utils.book_append_sheet(wb, wsFilters, 'Filter Summary');

      // ====== SHEET 9: RAW DATA EXPORT ======
      const rawData = [
        ['📋 RAW DATA EXPORT'],
        [''],
        ['Export Date:', new Date().toLocaleString()],
        ['Total Logs:', logs.length],
        ['Total Pages:', Math.ceil(logs.length / itemsPerPage)],
        [''],
        ['=== LOGS DATA ===']
      ];

      // Add all logs with all fields
      if (logs && logs.length > 0) {
        const allKeys = new Set();
        logs.forEach(log => {
          Object.keys(log).forEach(key => allKeys.add(key));
        });
        const headers = Array.from(allKeys);
        rawData.push(headers);

        logs.forEach(log => {
          const row = headers.map(key => {
            const value = log[key];
            if (value === null || value === undefined) return '';
            if (typeof value === 'object') return JSON.stringify(value);
            return String(value);
          });
          rawData.push(row);
        });
      }

      const wsRawData = XLSX.utils.aoa_to_sheet(rawData);
      wsRawData['!cols'] = Array.from({ length: 20 }, () => ({ wch: 20 }));
      XLSX.utils.book_append_sheet(wb, wsRawData, 'Raw Data');

      // Generate filename with date
      const filename = `Audit_Logs_Report_${new Date().toISOString().split('T')[0]}.xlsx`;

      // Save the file
      XLSX.writeFile(wb, filename);

      console.log('✅ Audit logs Excel export completed successfully');

    } catch (error) {
      console.error('Failed to export to Excel:', error);
      alert('Failed to export audit logs. Please try again.');
    } finally {
      setIsExporting(false);
    }
  }, [logs, summary, stats, actions, securityAlerts, filters, user, itemsPerPage]);

  // ==================== HELPER FUNCTIONS ====================

  const copyToClipboard = (text, fieldName) => {
    navigator.clipboard.writeText(text);
    setCopiedField(fieldName);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const getRoleBadge = (role) => {
    const { Icon, color, bg, label } = getRoleIcon(role);
    return (
      <div className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg ${bg}`}>
        <Icon className={`h-3 w-3 ${color}`} />
        <span className={`text-xs font-medium ${color}`}>{label}</span>
      </div>
    );
  };

  const getActionIcon = (action) => {
    const iconProps = "h-5 w-5";
    const wrapperClass = "p-1.5 rounded-lg";

    if (action?.includes('LOGIN') && !action?.includes('FAILED'))
      return <div className={`${wrapperClass} bg-emerald-100`}><LogIn className={`${iconProps} text-emerald-600`} /></div>;
    if (action?.includes('LOGIN_FAILED'))
      return <div className={`${wrapperClass} bg-red-100`}><AlertCircle className={`${iconProps} text-red-600`} /></div>;
    if (action?.includes('LOGOUT'))
      return <div className={`${wrapperClass} bg-gray-100`}><LogOut className={`${iconProps} text-gray-600`} /></div>;
    if (action?.includes('PASSWORD'))
      return <div className={`${wrapperClass} bg-amber-100`}><Key className={`${iconProps} text-amber-600`} /></div>;
    if (action?.includes('USER_CREATE'))
      return <div className={`${wrapperClass} bg-blue-100`}><UserPlus className={`${iconProps} text-blue-600`} /></div>;
    if (action?.includes('USER_UPDATE'))
      return <div className={`${wrapperClass} bg-purple-100`}><Edit className={`${iconProps} text-purple-600`} /></div>;
    if (action?.includes('USER_DELETE'))
      return <div className={`${wrapperClass} bg-red-100`}><Trash2 className={`${iconProps} text-red-600`} /></div>;
    if (action?.includes('USER_ACTIVATE'))
      return <div className={`${wrapperClass} bg-emerald-100`}><CheckCircle className={`${iconProps} text-emerald-600`} /></div>;
    if (action?.includes('USER_DEACTIVATE'))
      return <div className={`${wrapperClass} bg-rose-100`}><UserX className={`${iconProps} text-rose-600`} /></div>;
    if (action?.includes('VISIT'))
      return <div className={`${wrapperClass} bg-cyan-100`}><FileText className={`${iconProps} text-cyan-600`} /></div>;
    if (action?.includes('METABASE'))
      return <div className={`${wrapperClass} bg-indigo-100`}><Database className={`${iconProps} text-indigo-600`} /></div>;
    if (action?.includes('EXPORT'))
      return <div className={`${wrapperClass} bg-emerald-100`}><FileSpreadsheet className={`${iconProps} text-emerald-600`} /></div>;
    if (action?.includes('APPROVE'))
      return <div className={`${wrapperClass} bg-teal-100`}><CheckCircle className={`${iconProps} text-teal-600`} /></div>;
    return <div className={`${wrapperClass} bg-gray-100`}><Activity className={`${iconProps} text-gray-600`} /></div>;
  };

  const getSeverityBadge = (severity) => {
    const config = {
      CRITICAL: { bg: 'bg-gradient-to-r from-red-600 to-rose-600', text: 'text-white', icon: AlertTriangle },
      ERROR: { bg: 'bg-red-100', text: 'text-red-800', icon: AlertCircle },
      WARNING: { bg: 'bg-amber-100', text: 'text-amber-800', icon: AlertTriangle },
      INFO: { bg: 'bg-blue-100', text: 'text-blue-800', icon: Info }
    };
    const cfg = config[severity] || config.INFO;
    const Icon = cfg.icon;
    return (
      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold ${cfg.bg} ${cfg.text}`}>
        <Icon className="h-3 w-3" />
        {severity}
      </span>
    );
  };

  const getActionBadge = (action) => {
    const colors = {
      LOGIN: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      LOGIN_FAILED: 'bg-red-50 text-red-700 border-red-200',
      LOGOUT: 'bg-gray-50 text-gray-700 border-gray-200',
      PASSWORD: 'bg-amber-50 text-amber-700 border-amber-200',
      USER_CREATE: 'bg-blue-50 text-blue-700 border-blue-200',
      USER_UPDATE: 'bg-purple-50 text-purple-700 border-purple-200',
      USER_DELETE: 'bg-red-50 text-red-700 border-red-200',
      GOLDEN_UPDATE: 'bg-amber-50 text-amber-700 border-amber-200',
      APPROVE: 'bg-teal-50 text-teal-700 border-teal-200'
    };
    const baseColor = colors[action] || colors.LOGIN;
    return (
      <span className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${baseColor}`}>
        {action}
      </span>
    );
  };

  const refreshAllData = useCallback(async () => {
    setLoading(true);
    await Promise.all([
      fetchLogs(),
      fetchStats(),
      fetchSummary(),
      fetchSecurityAlerts()
    ]);
    setLoading(false);
  }, [fetchLogs, fetchStats, fetchSummary, fetchSecurityAlerts]);

  // Pagination
  const indexOfLastItem = currentPage * itemsPerPage;
  const indexOfFirstItem = indexOfLastItem - itemsPerPage;
  const currentLogs = logs.slice(indexOfFirstItem, indexOfLastItem);
  const totalPages = Math.ceil(logs.length / itemsPerPage);

  // Unique users from logs for filter
  const uniqueUsers = [...new Map(logs.map(log => [log.username, { username: log.username, role: log.user_role }])).values()];

  // User Avatar Component with Hover Card
  const UserAvatarWithCard = ({ username, role, userId, timestamp }) => {
    const [showTooltip, setShowTooltip] = useState(false);
    const [userDetails, setUserDetails] = useState(null);
    const [loadingDetails, setLoadingDetails] = useState(false);
    const timeoutRef = useRef(null);

    const handleMouseEnter = async () => {
      timeoutRef.current = setTimeout(async () => {
        setShowTooltip(true);
        if (!userDetails && userId) {
          setLoadingDetails(true);
          const details = await fetchUserDetails(userId);
          setUserDetails(details);
          setLoadingDetails(false);
        }
      }, 300);
    };

    const handleMouseLeave = () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      setShowTooltip(false);
    };

    const avatarColor = getUserAvatarColor(username);
    const initials = getUserInitials(username);
    const { Icon: RoleIcon, color: roleColor, label: roleLabel } = getRoleIcon(role);

    return (
      <div className="relative" onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave}>
        <div className="flex items-center gap-2 cursor-pointer">
          <div className={`relative h-8 w-8 bg-gradient-to-br ${avatarColor} rounded-lg flex items-center justify-center text-white font-bold shadow-md transition-transform hover:scale-105 text-xs`}>
            {initials}
            <div className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 bg-emerald-500 rounded-full ring-2 ring-white" />
          </div>
          <div>
            <div className="font-semibold text-gray-900 hover:text-blue-600 transition-colors text-sm">
              {username}
            </div>
            <div className="flex items-center gap-1 mt-0.5">
              <RoleIcon className={`h-2.5 w-2.5 ${roleColor}`} />
              <span className={`text-[10px] capitalize ${roleColor}`}>{roleLabel}</span>
            </div>
          </div>
        </div>

        {showTooltip && (
          <div className="absolute left-0 top-full mt-2 w-72 z-50 animate-fadeIn">
            <div className="bg-white rounded-xl shadow-2xl border border-gray-200 overflow-hidden">
              <div className={`bg-gradient-to-r ${avatarColor} p-3 text-white`}>
                <div className="flex items-center gap-2">
                  <div className="h-10 w-10 bg-white/20 rounded-lg flex items-center justify-center text-xl font-bold backdrop-blur">
                    {initials}
                  </div>
                  <div>
                    <h4 className="font-bold text-sm">{username}</h4>
                    <div className="flex items-center gap-1 mt-0.5">
                      <RoleIcon className="h-2.5 w-2.5" />
                      <span className="text-xs opacity-90">{roleLabel}</span>
                    </div>
                  </div>
                </div>
              </div>
              <div className="p-3 space-y-2">
                {loadingDetails ? (
                  <div className="flex items-center justify-center py-2">
                    <Loader2 className="h-4 w-4 text-blue-500 animate-spin" />
                  </div>
                ) : userDetails ? (
                  <>
                    <div className="flex items-center gap-2 text-xs">
                      <UserCircle className="h-3 w-3 text-gray-400" />
                      <span className="text-gray-600">ID: </span>
                      <span className="font-mono text-gray-900">#{userDetails.id}</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <Briefcase className="h-3 w-3 text-gray-400" />
                      <span className="text-gray-600">EPF: </span>
                      <span className="font-mono text-gray-900">{userDetails.epf_no}</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <Mail className="h-3 w-3 text-gray-400" />
                      <span className="text-gray-600">Email: </span>
                      <span className="text-gray-900">{userDetails.email}</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <CalendarDays className="h-3 w-3 text-gray-400" />
                      <span className="text-gray-600">Joined: </span>
                      <span className="text-gray-900">
                        {new Date(userDetails.created_at).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="pt-1 border-t border-gray-100">
                      <div className="flex items-center gap-2 text-[10px] text-gray-500">
                        <Clock className="h-2.5 w-2.5" />
                        <span>Last activity: {new Date(timestamp).toLocaleString()}</span>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="text-center py-1 text-gray-500 text-xs">
                    Click to view full profile
                  </div>
                )}
              </div>
              <div className="bg-gray-50 px-3 py-1.5 flex justify-end">
                <button
                  onClick={() => {
                    setFilters({ ...filters, username });
                    fetchLogs();
                  }}
                  className="text-[10px] text-blue-600 hover:text-blue-700 flex items-center gap-1"
                >
                  <Filter className="h-2.5 w-2.5" />
                  Filter by this user
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  if (loading && !stats) {
    return (
      <div className="flex items-center justify-center h-screen bg-gradient-to-br from-gray-50 to-gray-100">
        <div className="text-center">
          <Loader2 className="h-12 w-12 text-blue-600 animate-spin mx-auto mb-3" />
          <p className="text-gray-600 font-medium">Loading audit logs...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full bg-gradient-to-br from-gray-50 via-gray-100 to-gray-50">

      {/* WebSocket Status Indicator */}
      <div className="fixed top-20 right-3 z-50 flex flex-col items-end gap-1.5">
        <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full shadow-md transition-all duration-300 ${isConnected
            ? 'bg-green-100 text-green-700 border border-green-300'
            : 'bg-red-100 text-red-700 border border-red-300'
          }`}>
          {isConnected ? <Wifi size={12} className="animate-pulse" /> : <WifiOff size={12} />}
          <span className="text-[10px] font-medium">
            {isConnected ? 'Live' : 'Offline'}
          </span>
          {isConnected && totalConnected > 0 && (
            <span className="text-[8px] bg-green-200 px-1 py-0.5 rounded-full ml-0.5">
              {totalConnected}
            </span>
          )}
        </div>

        {liveUpdateCount > 0 && (
          <div className="bg-blue-500 text-white px-2 py-0.5 rounded-full shadow-lg text-[10px] font-medium animate-pulse flex items-center gap-0.5">
            <Zap size={8} />
            {liveUpdateCount}
          </div>
        )}
      </div>

      {/* Security Alert Banner */}
      {showAlertBanner && securityAlerts.length > 0 && (
        <div className="fixed top-20 left-1/2 transform -translate-x-1/2 z-50 animate-slideDown">
          <div className="bg-red-500 text-white px-4 py-2 rounded-lg shadow-lg flex items-center gap-2 text-sm">
            <AlertTriangle size={16} className="animate-pulse" />
            <div>
              <p className="font-semibold text-sm">Security Alert</p>
              <p className="text-xs opacity-90">{securityAlerts[0]?.message}</p>
            </div>
            <button onClick={() => setShowAlertBanner(false)} className="ml-2 hover:bg-white/20 rounded p-0.5">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-40 -right-40 w-80 h-80 bg-blue-400 rounded-full mix-blend-multiply filter blur-3xl opacity-10 animate-pulse" />
        <div className="absolute -bottom-40 -left-40 w-80 h-80 bg-purple-400 rounded-full mix-blend-multiply filter blur-3xl opacity-10 animate-pulse delay-1000" />
      </div>

      {/* MAIN CONTENT - FULL WIDTH WITH MINIMAL PADDING */}
      <div className="relative z-10 px-2 py-3 sm:px-3 lg:px-4">

        {/* Header Section */}
        <div className="mb-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold bg-gradient-to-r from-gray-900 to-gray-600 bg-clip-text text-transparent">
                Audit Logs
              </h1>
              <p className="text-gray-500 text-xs sm:text-sm flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5" />
                Real-time system audit trail & activity monitoring
                {isConnected && (
                  <span className="inline-flex items-center gap-0.5 text-[8px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">
                    <Zap size={7} />
                    Live
                  </span>
                )}
              </p>
            </div>
            <div className="flex gap-1.5 flex-wrap">
              <button
                onClick={refreshAllData}
                disabled={loading}
                className="group relative overflow-hidden bg-gradient-to-r from-gray-600 to-gray-700 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 hover:shadow-lg transition-all duration-300 text-xs sm:text-sm"
              >
                <RefreshCw size={13} className={loading ? 'animate-spin' : 'group-hover:rotate-180 transition-transform'} />
                <span>Refresh</span>
              </button>
              <button
                onClick={() => exportToExcel()}
                disabled={isExporting}
                className="group relative overflow-hidden bg-gradient-to-r from-emerald-600 to-teal-600 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 hover:shadow-lg hover:shadow-emerald-500/25 transition-all duration-300 text-xs sm:text-sm disabled:opacity-50"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>{isExporting ? 'Exporting...' : 'Export Excel'}</span>
              </button>
              {/* <button
                onClick={() => exportLogs('json')}
                className="group relative overflow-hidden bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 hover:shadow-lg hover:shadow-blue-500/25 transition-all duration-300 text-xs sm:text-sm"
              >
                <Download className="h-3.5 w-3.5 group-hover:animate-bounce" />
                <span>JSON</span>
              </button>
              <button
                onClick={() => exportLogs('csv')}
                className="group relative overflow-hidden bg-gradient-to-r from-emerald-600 to-teal-600 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 hover:shadow-lg hover:shadow-emerald-500/25 transition-all duration-300 text-xs sm:text-sm"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>CSV</span>
              </button> */}
            </div>
          </div>
        </div>

        {/* Stats Cards */}
        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 mb-4">
            <AnimatedStatCard
              title="Total Activities"
              value={summary.total_activities_today || 0}
              icon={Zap}
              color="from-blue-500 to-blue-700"
              subtitle="Last 24h"
              change={summary.activity_percentage_change}
            />
            <AnimatedStatCard
              title="Active Users"
              value={summary.unique_users_active || 0}
              icon={Users}
              color="from-purple-500 to-purple-700"
              subtitle="Last 7 days"
            />
            <AnimatedStatCard
              title="Security Events"
              value={summary.security_alerts_count || 0}
              icon={Shield}
              color="from-red-500 to-rose-700"
            />
            <AnimatedStatCard
              title="Failed Logins"
              value={summary.failed_logins_count || 0}
              icon={AlertCircle}
              color="from-amber-500 to-orange-700"
              subtitle="Last 7 days"
            />
          </div>
        )}

        {/* Filters Section - Keep as is */}
        <div className="bg-white/80 backdrop-blur-sm rounded-lg shadow-lg border border-gray-200/50 mb-3 overflow-hidden">
          <div
            className="flex items-center justify-between p-2.5 cursor-pointer hover:bg-gray-50/50 transition-colors"
            onClick={() => setExpandedCards({ ...expandedCards, filters: !expandedCards.filters })}
          >
            <div className="flex items-center gap-1.5">
              <Filter className="h-4 w-4 text-gray-500" />
              <h3 className="font-semibold text-gray-700 text-sm">Filters & Search</h3>
            </div>
            {expandedCards.filters ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </div>

          {expandedCards.filters && (
            <div className="p-2.5 pt-0 border-t border-gray-100 animate-slideDown">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                <div className="relative">
                  <Filter className="absolute left-2.5 top-1/2 transform -translate-y-1/2 h-3 w-3 text-gray-400" />
                  <select
                    value={filters.action}
                    onChange={(e) => setFilters({ ...filters, action: e.target.value })}
                    className="w-full pl-7 pr-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:ring-1 focus:ring-blue-500 focus:border-transparent outline-none transition-all"
                  >
                    <option value="">All Actions</option>
                    {actions.map(action => (
                      <option key={action} value={action}>{action}</option>
                    ))}
                  </select>
                </div>

                <div className="relative">
                  <Users className="absolute left-2.5 top-1/2 transform -translate-y-1/2 h-3 w-3 text-gray-400" />
                  <select
                    value={filters.user_role}
                    onChange={(e) => setFilters({ ...filters, user_role: e.target.value })}
                    className="w-full pl-7 pr-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none transition-all"
                  >
                    <option value="">All Roles</option>
                    <option value="admin">Admin</option>
                    <option value="marketing_agent">Marketing Agent</option>
                    <option value="agent">Agent</option>
                  </select>
                </div>

                <div className="relative">
                  <UserFilterDropdown
                    filters={filters}
                    setFilters={setFilters}
                    uniqueUsers={uniqueUsers}
                  />
                </div>

                <div className="relative">
                  <Calendar className="absolute left-2.5 top-1/2 transform -translate-y-1/2 h-3 w-3 text-gray-400" />
                  <input
                    type="date"
                    value={filters.start_date}
                    onChange={(e) => setFilters({ ...filters, start_date: e.target.value })}
                    className="w-full pl-7 pr-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none transition-all"
                  />
                </div>

                <div className="relative">
                  <Calendar className="absolute left-2.5 top-1/2 transform -translate-y-1/2 h-3 w-3 text-gray-400" />
                  <input
                    type="date"
                    value={filters.end_date}
                    onChange={(e) => setFilters({ ...filters, end_date: e.target.value })}
                    className="w-full pl-7 pr-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none transition-all"
                  />
                </div>

                <div className="relative">
                  <AlertCircle className="absolute left-2.5 top-1/2 transform -translate-y-1/2 h-3 w-3 text-gray-400" />
                  <select
                    value={filters.severity}
                    onChange={(e) => setFilters({ ...filters, severity: e.target.value })}
                    className="w-full pl-7 pr-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none transition-all"
                  >
                    <option value="">All Severities</option>
                    <option value="INFO">Info</option>
                    <option value="WARNING">Warning</option>
                    <option value="ERROR">Error</option>
                    <option value="CRITICAL">Critical</option>
                  </select>
                </div>

                <div className="relative col-span-2">
                  <Search className="absolute left-2.5 top-1/2 transform -translate-y-1/2 h-3 w-3 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Search logs by keyword, entity, or details..."
                    value={filters.search}
                    onChange={(e) => setFilters({ ...filters, search: e.target.value })}
                    className="w-full pl-7 pr-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:ring-1 focus:ring-blue-500 outline-none transition-all"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-1.5 mt-2">
                {Object.values(filters).some(v => v) && (
                  <button
                    onClick={() => {
                      setFilters({ action: '', severity: '', start_date: '', end_date: '', search: '', user_role: '', username: '' });
                      fetchLogs();
                    }}
                    className="bg-gray-100 text-gray-700 px-2.5 py-1 rounded-lg font-medium hover:bg-gray-200 transition-all duration-300 flex items-center gap-1 text-xs"
                  >
                    <FilterX className="h-3 w-3" />
                    Clear All
                  </button>
                )}
                <button
                  onClick={fetchLogs}
                  className="bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] text-white px-3 py-1 rounded-lg font-medium hover:shadow-lg transition-all duration-300 flex items-center gap-1 text-xs"
                >
                  <Search className="h-3 w-3" />
                  Apply
                </button>
              </div>

              {/* Active Filters Display */}
              {Object.values(filters).some(v => v) && (
                <div className="mt-1.5 pt-1.5 border-t border-gray-200 flex flex-wrap gap-1">
                  <span className="text-[9px] text-gray-500">Active:</span>
                  {filters.action && (
                    <span className="text-[8px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full">Action: {filters.action}</span>
                  )}
                  {filters.user_role && (
                    <span className="text-[8px] bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded-full">Role: {filters.user_role}</span>
                  )}
                  {filters.username && (
                    <span className="text-[8px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">User: {filters.username}</span>
                  )}
                  {filters.start_date && (
                    <span className="text-[8px] bg-gray-100 text-gray-700 px-1.5 py-0.5 rounded-full">From: {filters.start_date}</span>
                  )}
                  {filters.end_date && (
                    <span className="text-[8px] bg-gray-100 text-gray-700 px-1.5 py-0.5 rounded-full">To: {filters.end_date}</span>
                  )}
                  {filters.severity && (
                    <span className="text-[8px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">Severity: {filters.severity}</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Audit Logs Table - Keep as is */}
        <div className="bg-white rounded-lg shadow-xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-700">
                <tr>
                  <th className="px-3 py-2.5 text-left text-[10px] font-bold text-gray-100 uppercase tracking-wider">Timestamp</th>
                  <th className="px-3 py-2.5 text-left text-[10px] font-bold text-gray-100 uppercase tracking-wider">User & Role</th>
                  <th className="px-3 py-2.5 text-left text-[10px] font-bold text-gray-100 uppercase tracking-wider">Action</th>
                  <th className="px-3 py-2.5 text-left text-[10px] font-bold text-gray-100 uppercase tracking-wider">Details</th>
                  <th className="px-3 py-2.5 text-left text-[10px] font-bold text-gray-100 uppercase tracking-wider">Severity</th>
                  <th className="px-3 py-2.5 text-left text-[10px] font-bold text-gray-100 uppercase tracking-wider">IP</th>
                  <th className="px-3 py-2.5 text-left text-[10px] font-bold text-gray-100 uppercase tracking-wider"></th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-100">
                {loading ? (
                  <tr>
                    <td colSpan="7" className="px-3 py-12 text-center">
                      <Loader2 className="h-6 w-6 text-[#3a8eed] animate-spin mx-auto mb-2" />
                      <p className="text-gray-500 text-sm">Loading audit logs...</p>
                    </td>
                  </tr>
                ) : currentLogs.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="px-3 py-12 text-center">
                      <FileText className="h-10 w-10 text-gray-300 mx-auto mb-2" />
                      <p className="text-gray-500 text-sm">No audit logs found</p>
                    </td>
                  </tr>
                ) : (
                  currentLogs.map((log, index) => (
                    <tr key={log.id} className="hover:bg-gray-50 transition-colors duration-150 group animate-fadeIn" style={{ animationDelay: `${index * 30}ms` }}>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="text-xs text-gray-600 font-mono">
                          {new Date(log.created_at).toLocaleString()}
                        </div>
                        <div className="text-[9px] text-gray-400">
                          {new Date(log.created_at).toLocaleTimeString()}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <UserAvatarWithCard
                          username={log.username}
                          role={log.user_role}
                          userId={log.user_id}
                          timestamp={log.created_at}
                        />
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {getActionIcon(log.action)}
                          {getActionBadge(log.action)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 max-w-xs">
                        <div className="text-xs text-gray-600 truncate" title={log.details}>
                          {log.details || '-'}
                        </div>
                        {log.entity_type && (
                          <div className="text-[9px] text-gray-400 mt-0.5">
                            {log.entity_type}: {log.entity_id}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {getSeverityBadge(log.severity || 'INFO')}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <code className="text-[9px] bg-gray-100 px-1.5 py-0.5 rounded font-mono">
                          {log.ip_address || '-'}
                        </code>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <button
                          onClick={() => {
                            setSelectedLog(log);
                            setShowDetailModal(true);
                          }}
                          className="p-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition-all duration-200 group-hover:scale-110"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {!loading && logs.length > 0 && (
            <div className="px-3 py-2 border-t border-gray-200 flex items-center justify-between bg-gray-50">
              <div className="text-[10px] text-gray-500">
                Showing {indexOfFirstItem + 1} to {Math.min(indexOfLastItem, logs.length)} of {logs.length}
              </div>
              <div className="flex gap-1">
                <button
                  onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                  disabled={currentPage === 1}
                  className="px-2 py-1 bg-white border border-gray-300 rounded text-[10px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                >
                  Prev
                </button>
                <div className="flex gap-0.5">
                  {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                    let pageNum;
                    if (totalPages <= 5) {
                      pageNum = i + 1;
                    } else if (currentPage <= 3) {
                      pageNum = i + 1;
                    } else if (currentPage >= totalPages - 2) {
                      pageNum = totalPages - 4 + i;
                    } else {
                      pageNum = currentPage - 2 + i;
                    }
                    return (
                      <button
                        key={pageNum}
                        onClick={() => setCurrentPage(pageNum)}
                        className={`px-2 py-1 rounded text-[10px] font-medium transition-all ${currentPage === pageNum
                            ? 'bg-blue-600 text-white shadow-md'
                            : 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-50'
                          }`}
                      >
                        {pageNum}
                      </button>
                    );
                  })}
                </div>
                <button
                  onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                  disabled={currentPage === totalPages}
                  className="px-2 py-1 bg-white border border-gray-300 rounded text-[10px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Detail Modal - Keep as is */}
      {showDetailModal && selectedLog && (
        <div className="fixed inset-0 z-50 overflow-y-auto animate-fadeIn">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity" onClick={() => setShowDetailModal(false)} />
          <div className="flex min-h-full items-center justify-center p-3">
            <div className="relative bg-white rounded-xl shadow-2xl max-w-5xl w-full max-h-[90vh] overflow-y-auto animate-scaleUp">
              <div className="sticky top-0 bg-gradient-to-r from-gray-900 to-gray-800 text-white p-4 flex items-center justify-between rounded-t-xl">
                <div className="flex items-center gap-3">
                  {getActionIcon(selectedLog.action)}
                  <div>
                    <div className="flex items-center gap-2">
                      {getActionBadge(selectedLog.action)}
                      <span className="text-white/60 text-xs">
                        {selectedLog.entity_type && `${selectedLog.entity_type} / ${selectedLog.entity_id}`}
                      </span>
                    </div>
                    <h2 className="text-xl font-bold mt-0.5">{selectedLog.action}</h2>
                    <div className="flex items-center gap-2 mt-1">
                      <div className="flex items-center gap-1.5">
                        <div className={`h-5 w-5 bg-gradient-to-br ${getUserAvatarColor(selectedLog.username)} rounded-lg flex items-center justify-center text-white text-[10px] font-bold`}>
                          {getUserInitials(selectedLog.username)}
                        </div>
                        <span className="text-white/90 font-medium text-sm">{selectedLog.username}</span>
                      </div>
                      <span className="text-white/40 text-xs">•</span>
                      {getRoleBadge(selectedLog.user_role)}
                      <span className="text-white/40 text-xs">•</span>
                      <span className="text-white/70 text-xs">
                        {new Date(selectedLog.created_at).toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => setShowDetailModal(false)}
                  className="text-white/70 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-all"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="p-4 space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 p-3 bg-gradient-to-r from-gray-50 to-gray-100 rounded-lg">
                  <div>
                    <label className="text-[10px] text-gray-500 uppercase font-bold tracking-wider">User ID</label>
                    <p className="text-gray-900 font-mono text-sm mt-0.5">#{selectedLog.user_id}</p>
                  </div>
                  <div>
                    <label className="text-[10px] text-gray-500 uppercase font-bold tracking-wider">Role</label>
                    <div className="mt-0.5">{getRoleBadge(selectedLog.user_role)}</div>
                  </div>
                  <div>
                    <label className="text-[10px] text-gray-500 uppercase font-bold tracking-wider">IP Address</label>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <code className="text-xs bg-white px-1.5 py-0.5 rounded font-mono">{selectedLog.ip_address || '-'}</code>
                      {selectedLog.ip_address && (
                        <button
                          onClick={() => copyToClipboard(selectedLog.ip_address, 'ip')}
                          className="p-0.5 text-gray-400 hover:text-blue-600 transition-colors"
                        >
                          {copiedField === 'ip' ? <Check className="h-2.5 w-2.5 text-green-600" /> : <Copy className="h-2.5 w-2.5" />}
                        </button>
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="text-[10px] text-gray-500 uppercase font-bold tracking-wider">Severity</label>
                    <div className="mt-0.5">{getSeverityBadge(selectedLog.severity || 'INFO')}</div>
                  </div>
                </div>

                {selectedLog.details && (
                  <div className="bg-blue-50 rounded-lg p-3 border border-blue-200">
                    <label className="text-[10px] text-blue-600 uppercase font-bold tracking-wider mb-1 block">Event Details</label>
                    <p className="text-gray-700 text-sm">{selectedLog.details}</p>
                  </div>
                )}

                {selectedLog.changes && selectedLog.changes.length > 0 && (
                  <div>
                    <div className="flex items-center gap-2 mb-3">
                      <div className="h-6 w-6 bg-amber-100 rounded-lg flex items-center justify-center">
                        <Edit className="h-3.5 w-3.5 text-amber-600" />
                      </div>
                      <h3 className="text-base font-bold text-gray-900">Field Changes</h3>
                      <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded-full">
                        {selectedLog.changes.length} changes
                      </span>
                    </div>
                    <div className="space-y-2">
                      {selectedLog.changes.map((change, idx) => (
                        <div key={idx} className="border border-amber-200 rounded-lg overflow-hidden hover:shadow-md transition-shadow">
                          <div className="bg-amber-50 px-3 py-1.5 font-mono text-xs font-bold text-amber-800 border-b border-amber-200">
                            {change.field}
                          </div>
                          <div className="grid grid-cols-2 divide-x divide-amber-200">
                            <div className="p-3 bg-red-50">
                              <div className="flex items-center gap-1.5 mb-1">
                                <div className="h-4 w-4 bg-red-200 rounded-full flex items-center justify-center">
                                  <Minus className="h-2.5 w-2.5 text-red-600" />
                                </div>
                                <span className="text-[10px] font-bold text-red-600 uppercase tracking-wider">Before</span>
                              </div>
                              <div className="text-xs text-gray-700 font-mono break-all">
                                {change.before === 'NULL' ? (
                                  <span className="text-gray-400 italic">null</span>
                                ) : change.before}
                              </div>
                            </div>
                            <div className="p-3 bg-green-50 relative">
                              <div className="flex items-center gap-1.5 mb-1">
                                <div className="h-4 w-4 bg-green-200 rounded-full flex items-center justify-center">
                                  <Plus className="h-2.5 w-2.5 text-green-600" />
                                </div>
                                <span className="text-[10px] font-bold text-green-600 uppercase tracking-wider">After</span>
                              </div>
                              <div className="text-xs text-gray-700 font-mono break-all pr-6">
                                {change.after === 'NULL' ? (
                                  <span className="text-gray-400 italic">null</span>
                                ) : change.after}
                              </div>
                              <button
                                onClick={() => copyToClipboard(change.after, `change_${idx}`)}
                                className="absolute top-1.5 right-1.5 p-1 text-gray-400 hover:text-green-600 rounded hover:bg-green-100 transition-all"
                              >
                                {copiedField === `change_${idx}` ? <Check className="h-2.5 w-2.5 text-green-600" /> : <Copy className="h-2.5 w-2.5" />}
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedLog.old_value && Object.keys(selectedLog.old_value).length > 0 && (
                  <div>
                    <div className="flex items-center gap-2 mb-2">
                      <div className="h-6 w-6 bg-red-100 rounded-lg flex items-center justify-center">
                        <Database className="h-3.5 w-3.5 text-red-600" />
                      </div>
                      <h3 className="text-base font-bold text-gray-900">Before Snapshot</h3>
                      <button
                        onClick={() => copyToClipboard(JSON.stringify(selectedLog.old_value, null, 2), 'old')}
                        className="ml-auto text-gray-400 hover:text-blue-600 transition-colors"
                      >
                        {copiedField === 'old' ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
                      </button>
                    </div>
                    <div className="bg-gradient-to-br from-red-50 to-red-100 rounded-lg p-3 border border-red-200">
                      <pre className="text-[10px] text-gray-700 overflow-x-auto font-mono">
                        {JSON.stringify(selectedLog.old_value, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}

                {selectedLog.new_value && Object.keys(selectedLog.new_value).length > 0 && (
                  <div>
                    <div className="flex items-center gap-2 mb-2">
                      <div className="h-6 w-6 bg-green-100 rounded-lg flex items-center justify-center">
                        <Database className="h-3.5 w-3.5 text-green-600" />
                      </div>
                      <h3 className="text-base font-bold text-gray-900">After Snapshot</h3>
                      <button
                        onClick={() => copyToClipboard(JSON.stringify(selectedLog.new_value, null, 2), 'new')}
                        className="ml-auto text-gray-400 hover:text-blue-600 transition-colors"
                      >
                        {copiedField === 'new' ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
                      </button>
                    </div>
                    <div className="bg-gradient-to-br from-green-50 to-green-100 rounded-lg p-3 border border-green-200">
                      <pre className="text-[10px] text-gray-700 overflow-x-auto font-mono">
                        {JSON.stringify(selectedLog.new_value, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
              </div>

              <div className="sticky bottom-0 bg-gray-50 p-3 border-t flex justify-end gap-2">
                <button
                  onClick={() => copyToClipboard(JSON.stringify(selectedLog, null, 2), 'full')}
                  className="px-3 py-1.5 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-all flex items-center gap-1.5 text-xs"
                >
                  {copiedField === 'full' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  Copy Full Log
                </button>
                <button
                  onClick={() => setShowDetailModal(false)}
                  className="px-3 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-all text-xs"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// Simple Bar Chart Component (unchanged)
const SimpleBarChart = ({ data, maxHeight = 200 }) => {
  if (!data || data.length === 0) return <div className="text-center text-gray-500 py-12">No data available</div>;

  const maxValue = Math.max(...data.map(d => d.count));

  return (
    <div className="flex items-end gap-1 h-48">
      {data.slice(0, 20).map((item, idx) => (
        <div key={idx} className="flex-1 flex flex-col items-center group">
          <div className="relative w-full">
            <div
              className="w-full bg-gradient-to-t from-blue-500 to-blue-400 rounded-t transition-all duration-500 hover:from-blue-600 hover:to-blue-500 cursor-pointer"
              style={{ height: `${(item.count / maxValue) * maxHeight}px` }}
            >
              <div className="absolute -top-8 left-1/2 transform -translate-x-1/2 bg-gray-800 text-white text-xs px-2 py-1 rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                {item.count} events
              </div>
            </div>
          </div>
          <div className="text-[10px] text-gray-500 mt-2 transform -rotate-45 origin-top-left whitespace-nowrap">
            {item.date?.slice(5) || item.action?.slice(0, 6) || item.username?.slice(0, 6)}
          </div>
        </div>
      ))}
    </div>
  );
};

const SimpleHorizontalBar = ({ data }) => {
  if (!data || data.length === 0) return <div className="text-center text-gray-500 py-12">No data available</div>;

  const maxValue = Math.max(...data.map(d => d.count));

  return (
    <div className="space-y-3">
      {data.slice(0, 8).map((item, idx) => (
        <div key={idx} className="group">
          <div className="flex justify-between text-sm mb-1">
            <span className="font-medium text-gray-700 truncate flex-1">{item.action || item.username}</span>
            <span className="text-gray-500 font-mono ml-4">{item.count}</span>
          </div>
          <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden">
            <div
              className="bg-gradient-to-r from-green-500 to-emerald-500 rounded-full h-2 transition-all duration-500 group-hover:from-green-600 group-hover:to-emerald-600"
              style={{ width: `${(item.count / maxValue) * 100}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
};

const Plus = ({ className }) => {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
};

const ChevronDown = ({ className }) => {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
};

export default AuditLogs;