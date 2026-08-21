// frontend/src/components/Dashboard.jsx
import React, { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  Shield, Users, Home, Clock, Phone, CheckCircle,
  Activity, TrendingUp, Calendar, MapPin, Star,
  ArrowUpRight, ArrowDownRight, Eye, FileText,
  UserCheck, AlertCircle, Award, Target, Zap,
  BarChart3, RefreshCw, Bell, LogIn, Edit
} from 'lucide-react';
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer, AreaChart, Area, ComposedChart
} from 'recharts';
import { useNavigate } from 'react-router-dom';
import api from '../services/api';

// Helper components for custom icons.
// These are called as <CustomLogIn size={14} .../> to match the lucide
// icons around them, but the `size` prop was ignored and no width/height
// was set -- so the browser fell back to the default replaced-element size
// of 300x150px and each icon blew out the activity row it sat in.
const CustomLogIn = ({ className, size = 24 }) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
  >
    <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>
  </svg>
);

const CustomEdit = ({ className, size = 24 }) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
  >
    <path d="M17 3l4 4-7 7H10v-4l7-7zM4 20h16"/>
  </svg>
);

// StatCard and COLORS live at module scope. StatCard was declared inside
// Dashboard, so a new component type was created on every render and React
// unmounted/remounted all four stat cards each time state changed --
// discarding their DOM (and the hover/transition state) on every refresh
// tick instead of updating in place.
const StatCard = ({ title, value, icon: Icon, color, trend, suffix }) => (
  <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-200 hover:shadow-md transition-all group">
    <div className="flex items-center justify-between">
      <div>
        <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">{title}</p>
        <p className="text-2xl font-bold text-gray-900 mt-1">
          {typeof value === 'number' ? value.toLocaleString() : value}
          {suffix && <span className="text-sm font-normal text-gray-500 ml-1">{suffix}</span>}
        </p>
        {trend !== undefined && trend !== null && (
          <div className={`flex items-center gap-1 mt-2 text-xs ${trend >= 0 ? 'text-green-600' : 'text-red-600'}`}>
            {trend >= 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
            <span>{Math.abs(trend)}% from last week</span>
          </div>
        )}
      </div>
      <div className={`h-12 w-12 ${color} rounded-xl flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform`}>
        <Icon size={22} className="text-white" />
      </div>
    </div>
  </div>
);

const COLORS = {
  'New': '#3B82F6',
  'Pending Followup': '#F59E0B',
  'Completed': '#10B981',
  'Unreachable': '#EF4444',
  'Line Busy': '#6B7280'
};

const Dashboard = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  // window.location.href for in-app links forced a full document reload
  // (blank screen, re-download of the bundle, re-auth bootstrap).
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({
    total_visits: 0,
    new_visits: 0,
    pending_followup: 0,
    completed: 0,
    ongoing_calls: 0,
    completion_rate: 0
  });
  const [recentActivity, setRecentActivity] = useState([]);
  const [recentVisits, setRecentVisits] = useState([]);
  const [dailyTrend, setDailyTrend] = useState([]);
  const [statusDistribution, setStatusDistribution] = useState([]);
  const [topCities, setTopCities] = useState([]);
  const [userStats, setUserStats] = useState(null);
  const [lastSyncTime, setLastSyncTime] = useState(null);

  // `initial` gates the full-screen spinner. Every call used to
  // setLoading(true), so the 30-second auto-refresh replaced the whole
  // dashboard with the "Loading dashboard..." spinner twice a minute,
  // discarding scroll position and chart hover state each time.
  const fetchDashboardData = async ({ initial = false } = {}) => {
    if (initial) setLoading(true);
    try {
      await Promise.all([
        fetchVisitStats(),
        fetchRecentVisits(),
        fetchDailyTrend(),
        fetchStatusDistribution(),
        fetchTopCities(),
        // These three endpoints are admin-only (role_required(["admin"]))
        // on the backend, so for agents they only ever produced 403s in
        // the console and a never-populated panel.
        ...(isAdmin
          ? [fetchRecentActivity(), fetchUserSpecificStats(), fetchLastSyncTime()]
          : []),
      ]);
    } catch (error) {
      console.error('Failed to fetch dashboard data:', error);
    } finally {
      if (initial) setLoading(false);
    }
  };

  const fetchVisitStats = async () => {
    try {
      const response = await api.get('/visits/stats/summary');
      const data = response.data;
      setStats({
        total_visits: data.total || 0,
        new_visits: data.new || 0,
        pending_followup: data.pending_followup || 0,
        completed: data.completed || 0,
        ongoing_calls: data.ongoing_calls || 0,
        completion_rate: data.completion_rate || 0
      });
    } catch (error) {
      console.error('Failed to fetch visit stats:', error);
    }
  };

  const fetchRecentActivity = async () => {
    try {
      const response = await api.get('/audit-logs/stats?days=7');
      const activities = response.data.recent_activity || [];
      setRecentActivity(activities.slice(0, 5));
    } catch (error) {
      console.error('Failed to fetch recent activity:', error);
    }
  };

  const fetchRecentVisits = async () => {
    try {
      const response = await api.get('/visits/?limit=5');
      setRecentVisits(response.data || []);
    } catch (error) {
      console.error('Failed to fetch recent visits:', error);
    }
  };

  const fetchDailyTrend = async () => {
    try {
      const response = await api.get('/analytics/daily-trend?days=7');
      setDailyTrend(response.data || []);
    } catch (error) {
      console.error('Failed to fetch daily trend:', error);
    }
  };

  const fetchStatusDistribution = async () => {
    try {
      const response = await api.get('/analytics/status-distribution');
      setStatusDistribution(response.data || []);
    } catch (error) {
      console.error('Failed to fetch status distribution:', error);
    }
  };

  const fetchTopCities = async () => {
    try {
      const response = await api.get('/analytics/top-cities?limit=5');
      setTopCities(response.data || []);
    } catch (error) {
      console.error('Failed to fetch top cities:', error);
    }
  };

  const fetchUserSpecificStats = async () => {
    try {
      const response = await api.get('/audit-logs/user-activity?days=30');
      const userData = response.data?.find(u => u.username === user?.username);
      setUserStats(userData || null);
    } catch (error) {
      console.error('Failed to fetch user stats:', error);
    }
  };

  const fetchLastSyncTime = async () => {
    try {
      const response = await api.get('/metabase/scheduler-status');
      setLastSyncTime(response.data.last_sync_time);
    } catch (error) {
      console.error('Failed to fetch sync time:', error);
    }
  };

  useEffect(() => {
    fetchDashboardData({ initial: true });

    // Auto-refresh every 30 seconds (background, no loading state)
    const interval = setInterval(() => {
      fetchDashboardData();
    }, 30000);

    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good Morning';
    if (hour < 18) return 'Good Afternoon';
    return 'Good Evening';
  };

  const getRoleDisplayName = (role) => {
    const roleMap = {
      'admin': 'System Administrator',
      'marketing_agent': 'Marketing Agent',
      'agent': 'Support Agent'
    };
    return roleMap[role] || role;
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[#3a8eed] mx-auto mb-4"></div>
          <p className="text-gray-500">Loading dashboard...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Welcome Section */}
      <div className="bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] rounded-2xl p-6 text-white shadow-lg">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="text-2xl">{getGreeting()}</span>
              <span className="text-2xl">
                {user?.first_name ? `, ${user.first_name}!` : '!'}
              </span>
            </div>
            <h1 className="text-3xl font-bold">
              Welcome to Home Visit Management System
            </h1>
            <p className="text-blue-100 mt-2 flex items-center gap-2 flex-wrap">
              <Shield size={16} />
              Role: <span className="font-semibold">{getRoleDisplayName(user?.role)}</span>
              {lastSyncTime && (
                <span className="ml-0 md:ml-4 text-xs opacity-75">
                  Last sync: {new Date(lastSyncTime).toLocaleString()}
                </span>
              )}
            </p>
          </div>
          <div className="bg-white/20 backdrop-blur-sm rounded-xl p-3 text-center">
            <p className="text-xs opacity-80">Today's Date</p>
            <p className="text-xl font-bold">{new Date().toLocaleDateString('en-US', {
              weekday: 'long',
              year: 'numeric',
              month: 'long',
              day: 'numeric'
            })}</p>
          </div>
        </div>
      </div>

      {/* Stats Cards - All roles can see these */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* No `trend` is passed: this card used to render a hardcoded
            "5.2% from last week" that was never computed from any data and
            never changed, which is worse than showing nothing. */}
        <StatCard
          title="Total Visits"
          value={stats.total_visits}
          icon={Home}
          color="bg-blue-600"
        />
        <StatCard
          title="New Visits"
          value={stats.new_visits}
          icon={Bell}
          color="bg-amber-500"
        />
        <StatCard
          title="Completed"
          value={stats.completed}
          icon={CheckCircle}
          color="bg-emerald-600"
        />
        <StatCard
          title="Completion Rate"
          value={stats.completion_rate}
          icon={Target}
          color="bg-purple-600"
          suffix="%"
        />
      </div>

      {/* Quick Stats Footer */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-gradient-to-r from-cyan-50 to-blue-50 rounded-xl p-4 text-center">
          <div className="flex items-center justify-center gap-2 mb-2">
            <Phone size={16} className="text-blue-500" />
            <span className="text-xs font-medium text-gray-500 uppercase">Ongoing Calls</span>
          </div>
          <p className="text-2xl font-bold text-gray-900">{stats.ongoing_calls}</p>
        </div>
        <div className="bg-gradient-to-r from-amber-50 to-orange-50 rounded-xl p-4 text-center">
          <div className="flex items-center justify-center gap-2 mb-2">
            <Clock size={16} className="text-amber-500" />
            <span className="text-xs font-medium text-gray-500 uppercase">Pending Followup</span>
          </div>
          <p className="text-2xl font-bold text-gray-900">{stats.pending_followup}</p>
        </div>
        <div className="bg-gradient-to-r from-emerald-50 to-teal-50 rounded-xl p-4 text-center">
          <div className="flex items-center justify-center gap-2 mb-2">
            <CheckCircle size={16} className="text-emerald-500" />
            <span className="text-xs font-medium text-gray-500 uppercase">Completed</span>
          </div>
          <p className="text-2xl font-bold text-gray-900">{stats.completed}</p>
        </div>
        <div className="bg-gradient-to-r from-purple-50 to-pink-50 rounded-xl p-4 text-center">
          <div className="flex items-center justify-center gap-2 mb-2">
            <Target size={16} className="text-purple-500" />
            <span className="text-xs font-medium text-gray-500 uppercase">Success Rate</span>
          </div>
          <p className="text-2xl font-bold text-gray-900">{stats.completion_rate}%</p>
        </div>
      </div>

      {/* Charts Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Daily Trend Chart */}
        <div className="bg-white rounded-xl shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-gray-900 flex items-center gap-2">
              <TrendingUp size={18} className="text-blue-600" />
              Weekly Visit Trend
            </h3>
            <button
              onClick={fetchDashboardData}
              className="text-gray-400 hover:text-gray-600 transition-colors"
              title="Refresh"
            >
              <RefreshCw size={16} />
            </button>
          </div>
          <ResponsiveContainer width="100%" height={280}>
            <AreaChart data={dailyTrend}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
              <XAxis dataKey="date" stroke="#9CA3AF" fontSize={12} />
              <YAxis stroke="#9CA3AF" fontSize={12} />
              <Tooltip />
              <Area
                type="monotone"
                dataKey="total"
                stroke="#3B82F6"
                fill="#93C5FD"
                name="Total Visits"
              />
              <Area
                type="monotone"
                dataKey="completed"
                stroke="#10B981"
                fill="#A7F3D0"
                name="Completed"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>



        {/* Status Distribution */}
        <div className="bg-white rounded-xl shadow-sm p-5">
          <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <BarChart3 size={18} className="text-[#3a8eed]" />
            Status Distribution
          </h3>
          <ResponsiveContainer width="100%" height={280}>
            <PieChart>
              <Pie
                data={statusDistribution}
                cx="50%"
                cy="50%"
                innerRadius={60}
                outerRadius={100}
                paddingAngle={5}
                dataKey="value"
                label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
              >
                {statusDistribution.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.color || COLORS[entry.name]} />
                ))}
              </Pie>
              <Tooltip />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </div>
      </div>



      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent Visits */}
        <div className="bg-white rounded-xl shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-gray-900 flex items-center gap-2">
              <Calendar size={18} className="text-[#3a8eed]" />
              Recent Home Visits
            </h3>
            <button
              onClick={() => navigate('/visits')}
              className="text-xs text-[#3a8eed] hover:text-[#3a8eed] font-medium"
            >
               All →
            </button>
          </div>
          <div className="space-y-3">
            {recentVisits.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                No recent visits
              </div>
            ) : (
              recentVisits.map((visit, idx) => (
                <div key={idx} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg hover:bg-gray-100 transition-colors">
                  <div>
                    <p className="font-medium text-gray-900">{visit.patient_name}</p>
                    <div className="flex items-center gap-3 mt-1">
                      <span className="text-xs text-gray-500 flex items-center gap-1">
                        <MapPin size={10} />
                        {visit.patient_address_city || 'N/A'}
                      </span>
                      <span className="text-xs text-gray-500">
                        {visit.metabase_created_time ? new Date(visit.metabase_created_time).toLocaleDateString() : 'N/A'}
                      </span>
                    </div>
                  </div>
                  <span className={`px-2 py-1 text-xs font-medium rounded-full ${
                    visit.patient_status === 'Completed' ? 'bg-green-100 text-green-700' :
                    visit.patient_status === 'New' ? 'bg-blue-100 text-[#3a8eed]' :
                    'bg-amber-100 text-amber-700'
                  }`}>
                    {visit.patient_status === 'Pending Followup' ? 'Pending' : visit.patient_status}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Top Cities */}
        <div className="bg-white rounded-xl shadow-sm p-5">
          <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <MapPin size={18} className="text-emerald-600" />
            Top Cities by Visit Count
          </h3>
          <div className="space-y-3">
            {topCities.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                No city data available
              </div>
            ) : (
              topCities.map((city, idx) => (
                <div key={idx}>
                  <div className="flex justify-between text-sm mb-1">
                    <span className="text-gray-700">{city.city}</span>
                    <span className="text-gray-500">{city.count} visits</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    {/* Guarded denominator: dividing by
                        topCities[0]?.count produced NaN (undefined) or
                        Infinity (zero), and `width: NaN%` is an invalid
                        declaration the browser drops - leaving every bar
                        rendered at full width. */}
                    <div
                      className="bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] rounded-full h-2 transition-all"
                      style={{
                        width: `${Math.min(
                          100,
                          topCities[0]?.count ? (city.count / topCities[0].count) * 100 : 0
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Admin-Only Section */}
      {user?.role === 'admin' && (
        <div className="bg-white rounded-xl shadow-sm p-5">
          <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Shield size={18} className="text-amber-600" />
            Admin Controls & Quick Actions
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              onClick={() => navigate('/users')}
              className="flex items-center gap-3 p-4 bg-gray-50 rounded-xl hover:bg-gray-100 transition-all group"
            >
              <div className="h-10 w-10 bg-blue-100 rounded-lg flex items-center justify-center group-hover:scale-110 transition-transform">
                <Users size={20} className="text-blue-600" />
              </div>
              <div className="text-left">
                <p className="font-medium text-gray-900">User Management</p>
                <p className="text-xs text-gray-500">Add, edit, or remove users</p>
              </div>
            </button>

            <button
              onClick={() => navigate('/audit-logs')}
              className="flex items-center gap-3 p-4 bg-gray-50 rounded-xl hover:bg-gray-100 transition-all group"
            >
              <div className="h-10 w-10 bg-purple-100 rounded-lg flex items-center justify-center group-hover:scale-110 transition-transform">
                <FileText size={20} className="text-purple-600" />
              </div>
              <div className="text-left">
                <p className="font-medium text-gray-900">Audit Logs</p>
                <p className="text-xs text-gray-500">View system activity</p>
              </div>
            </button>

            <button
              onClick={() => navigate('/analytics')}
              className="flex items-center gap-3 p-4 bg-gray-50 rounded-xl hover:bg-gray-100 transition-all group"
            >
              <div className="h-10 w-10 bg-emerald-100 rounded-lg flex items-center justify-center group-hover:scale-110 transition-transform">
                <BarChart3 size={20} className="text-emerald-600" />
              </div>
              <div className="text-left">
                <p className="font-medium text-gray-900">Analytics</p>
                <p className="text-xs text-gray-500">View detailed reports</p>
              </div>
            </button>

            <button
              onClick={() => navigate('/visits')}
              className="flex items-center gap-3 p-4 bg-gray-50 rounded-xl hover:bg-gray-100 transition-all group"
            >
              <div className="h-10 w-10 bg-amber-100 rounded-lg flex items-center justify-center group-hover:scale-110 transition-transform">
                <Phone size={20} className="text-amber-600" />
              </div>
              <div className="text-left">
                <p className="font-medium text-gray-900">Manage Visits</p>
                <p className="text-xs text-gray-500">Handle home visits</p>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Recent Activity Feed - admin only: it is fed by /audit-logs/stats,
          which the backend restricts to admins. */}
      {isAdmin && (
      <div className="bg-white rounded-xl shadow-sm p-5">
        <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
          <Activity size={18} className="text-indigo-600" />
          Recent System Activity
        </h3>
        <div className="space-y-3">
          {recentActivity.length === 0 ? (
            <div className="text-center py-8 text-gray-500">
              No recent activity
            </div>
          ) : (
            recentActivity.map((activity, idx) => (
              <div key={idx} className="flex items-start gap-3 p-3 border-b border-gray-100 last:border-0 hover:bg-gray-50 transition-colors">
                <div className="flex-shrink-0">
                  <div className={`h-8 w-8 rounded-full flex items-center justify-center ${
                    activity.action === 'LOGIN' ? 'bg-green-100' :
                    activity.action === 'VISIT_UPDATE' ? 'bg-blue-100' :
                    'bg-gray-100'
                  }`}>
                    {activity.action === 'LOGIN' ? <CustomLogIn size={14} className="text-green-600" /> :
                     activity.action === 'VISIT_UPDATE' ? <CustomEdit size={14} className="text-blue-600" /> :
                     <Activity size={14} className="text-gray-600" />}
                  </div>
                </div>
                <div className="flex-1">
                  <p className="text-sm text-gray-900">
                    <span className="font-medium">{activity.username}</span>
                    {' '}{activity.details || `performed ${activity.action}`}
                  </p>
                  <p className="text-xs text-gray-400 mt-1">
                    {new Date(activity.created_at).toLocaleString()}
                  </p>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
      )}
    </div>
  );
};

export default Dashboard;