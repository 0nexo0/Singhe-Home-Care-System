// frontend/src/pages/Profile.jsx
import React, { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { 
  UserCircle, 
  User, 
  Calendar, 
  Shield, 
  Badge,
  Award,
  Clock,
  Activity,
  Users,
  Phone,
  MapPin,
  Mail,
  Edit,
  Settings,
  LogOut,
  Key,
  Star,
  CheckCircle,
  AlertCircle,
  ChevronRight,
  ExternalLink,
  Copy,
  Check
} from 'lucide-react';

const Profile = () => {
  const { user, logout } = useAuth();
  const [copied, setCopied] = useState(false);

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getRoleDetails = (role) => {
    const roleMap = {
      'admin': {
        icon: Shield,
        color: 'text-purple-600',
        bg: 'bg-purple-100',
        border: 'border-purple-200',
        gradient: 'from-purple-600 to-purple-700',
        badgeColor: 'bg-purple-600',
        label: 'System Administrator',
        description: 'Full system access and control'
      },
      'marketing_agent': {
        icon: Star,
        color: 'text-blue-600',
        bg: 'bg-blue-100',
        border: 'border-blue-200',
        gradient: 'from-blue-600 to-blue-700',
        badgeColor: 'bg-blue-600',
        label: 'Marketing Agent',
        description: 'Manage visits and analytics'
      },
      'agent': {
        icon: Users,
        color: 'text-green-600',
        bg: 'bg-green-100',
        border: 'border-green-200',
        gradient: 'from-green-600 to-green-700',
        badgeColor: 'bg-green-600',
        label: 'Support Agent',
        description: 'Handle patient visits'
      }
    };
    return roleMap[role] || roleMap['agent'];
  };

  const getInitials = (name) => {
    if (!name) return 'U';
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  };

  const getAvatarColor = (name) => {
    const colors = [
      'from-blue-500 to-blue-600',
      'from-purple-500 to-purple-600',
      'from-emerald-500 to-emerald-600',
      'from-rose-500 to-rose-600',
      'from-amber-500 to-amber-600',
      'from-cyan-500 to-cyan-600',
      'from-indigo-500 to-indigo-600',
      'from-pink-500 to-pink-600',
      'from-teal-500 to-teal-600',
      'from-orange-500 to-orange-600'
    ];
    const hash = (name || '').split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
    return colors[Math.abs(hash) % colors.length];
  };

  const formatDate = (dateString) => {
    if (!dateString) return 'N/A';
    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return 'N/A';
      return new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(date);
    } catch {
      return 'N/A';
    }
  };

  const roleDetails = getRoleDetails(user?.role);
  const RoleIcon = roleDetails.icon;
  const avatarColor = getAvatarColor(user?.full_name || user?.username);
  const initials = getInitials(user?.full_name || user?.username);

  // Stats (mock data - replace with real data from API)
  const stats = {
    totalVisits: 0,
    completedVisits: 0,
    completionRate: 0,
    activeDays: 0
  };

  return (
    <div className="max-w-6xl mx-auto p-4">
      {/* Profile Header */}
      <div className="relative bg-gradient-to-r from-slate-800 via-slate-700 to-slate-800 rounded-2xl overflow-hidden shadow-xl mb-6">
        {/* Background Pattern */}
        <div className="absolute inset-0 opacity-10">
          <div className="absolute top-0 right-0 w-96 h-96 bg-blue-500 rounded-full blur-3xl" />
          <div className="absolute bottom-0 left-0 w-80 h-80 bg-purple-500 rounded-full blur-3xl" />
        </div>
        
        <div className="relative p-6 md:p-8">
          <div className="flex flex-col md:flex-row items-start md:items-center gap-6">
            {/* Avatar */}
            <div className="relative">
              <div className={`w-24 h-24 md:w-28 md:h-28 rounded-2xl bg-gradient-to-br ${avatarColor} flex items-center justify-center text-white text-3xl font-bold shadow-lg ring-4 ring-white/20`}>
                {initials}
              </div>
              <div className="absolute -bottom-1 -right-1">
                <div className={`px-2.5 py-1 ${roleDetails.badgeColor} rounded-full text-white text-xs font-bold flex items-center gap-1 shadow-lg`}>
                  <RoleIcon size={12} />
                  {user?.role?.replace('_', ' ').toUpperCase()}
                </div>
              </div>
            </div>

            {/* User Info */}
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-2xl md:text-3xl font-bold text-white">
                  {user?.full_name || user?.username}
                </h1>
                <span className={`px-3 py-1 ${roleDetails.bg} ${roleDetails.color} rounded-full text-xs font-bold border ${roleDetails.border} flex items-center gap-1.5`}>
                  <RoleIcon size={14} />
                  {roleDetails.label}
                </span>
              </div>
              {/* <p className="text-white/70 text-sm mt-1 flex items-center gap-2">
                <User size={14} />
                @{user?.username}
                <span className="w-1 h-1 bg-white/30 rounded-full" />
                <Badge size={14} />
                EPF: {user?.epf_no || 'N/A'}
              </p> */}
              <p className="text-white/60 text-xs mt-2 flex items-center gap-3">
                {/* <span className="flex items-center gap-1">
                  <Calendar size={12} />
                  Joined {formatDate(user?.created_at)}
                </span> */}
                <span className="flex items-center gap-1">
                  <Clock size={12} />
                  Status: {user?.is_active ? (
                    <span className="text-emerald-400 flex items-center gap-1">
                      <CheckCircle size={12} />
                      Active
                    </span>
                  ) : (
                    <span className="text-rose-400 flex items-center gap-1">
                      <AlertCircle size={12} />
                      Inactive
                    </span>
                  )}
                </span>
              </p>
            </div>

            {/* Quick Actions */}
            <div className="flex flex-wrap gap-2 mt-4 md:mt-0">
              {/* <button
                onClick={() => {}}
                className="px-4 py-2 bg-white/10 hover:bg-white/20 text-white rounded-xl transition-all text-sm font-medium flex items-center gap-2 backdrop-blur-sm border border-white/10"
              >
                <Edit size={16} />
                Edit Profile
              </button> */}
              <button
                onClick={logout}
                className="px-4 py-2 bg-rose-500/20 hover:bg-rose-500/30 text-rose-400 rounded-xl transition-all text-sm font-medium flex items-center gap-2 backdrop-blur-sm border border-rose-500/20"
              >
                <LogOut size={16} />
                Logout
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column - Profile Details */}
        <div className="lg:col-span-2 space-y-6">
          {/* Personal Information Card */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center gap-2">
              <UserCircle size={20} className="text-blue-600" />
              <h2 className="font-semibold text-gray-900">Personal Information</h2>
            </div>
            <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Username */}
              <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors group">
                <div className="p-2 bg-blue-100 rounded-lg">
                  <User size={16} className="text-blue-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Username</p>
                  <p className="font-medium text-gray-900 truncate">{user?.username}</p>
                </div>
                <button
                  onClick={() => copyToClipboard(user?.username)}
                  className="opacity-0 group-hover:opacity-100 transition-opacity p-1 text-gray-400 hover:text-blue-600"
                >
                  {copied ? <Check size={14} className="text-green-500" /> : <Copy size={14} />}
                </button>
              </div>

              {/* Full Name */}
              <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors">
                <div className="p-2 bg-purple-100 rounded-lg">
                  <UserCircle size={16} className="text-purple-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Full Name</p>
                  <p className="font-medium text-gray-900 truncate">{user?.full_name || 'N/A'}</p>
                </div>
              </div>

              {/* EPF Number */}
              <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors">
                <div className="p-2 bg-emerald-100 rounded-lg">
                  <Badge size={16} className="text-emerald-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">EPF Number</p>
                  <p className="font-medium text-gray-900 font-mono">{user?.epf_no || 'N/A'}</p>
                </div>
              </div>

              {/* Role */}
              <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors">
                <div className="p-2 bg-amber-100 rounded-lg">
                  <Shield size={16} className="text-amber-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Role</p>
                  <p className="font-medium text-gray-900 capitalize">{user?.role?.replace('_', ' ')}</p>
                </div>
              </div>

              {/* Status */}
              <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors">
                <div className="p-2 bg-cyan-100 rounded-lg">
                  <Activity size={16} className="text-cyan-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Status</p>
                  <p className={`font-medium flex items-center gap-1.5 ${user?.is_active ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {user?.is_active ? (
                      <>
                        <CheckCircle size={14} />
                        Active
                      </>
                    ) : (
                      <>
                        <AlertCircle size={14} />
                        Inactive
                      </>
                    )}
                  </p>
                </div>
              </div>

              {/* Member Since */}
              <div className="flex items-start gap-3 p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors">
                <div className="p-2 bg-indigo-100 rounded-lg">
                  <Calendar size={16} className="text-indigo-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Member Since</p>
                  <p className="font-medium text-gray-900">{formatDate(user?.created_at)}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Stats Card */}
          {/* <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center gap-2">
              <Activity size={20} className="text-blue-600" />
              <h2 className="font-semibold text-gray-900">Activity Overview</h2>
            </div>
            <div className="p-6 grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="text-center p-3 bg-gradient-to-br from-blue-50 to-blue-100/50 rounded-xl">
                <p className="text-2xl font-bold text-blue-700">{stats.totalVisits}</p>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Total Visits</p>
              </div>
              <div className="text-center p-3 bg-gradient-to-br from-emerald-50 to-emerald-100/50 rounded-xl">
                <p className="text-2xl font-bold text-emerald-700">{stats.completedVisits}</p>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Completed</p>
              </div>
              <div className="text-center p-3 bg-gradient-to-br from-purple-50 to-purple-100/50 rounded-xl">
                <p className="text-2xl font-bold text-purple-700">{stats.completionRate}%</p>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Completion Rate</p>
              </div>
              <div className="text-center p-3 bg-gradient-to-br from-amber-50 to-amber-100/50 rounded-xl">
                <p className="text-2xl font-bold text-amber-700">{stats.activeDays}</p>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">Active Days</p>
              </div>
            </div>
          </div> */}
        </div>

        {/* Right Column - Sidebar */}
        <div className="space-y-6">
          {/* Quick Actions Card */}
          {/* <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center gap-2">
              <Settings size={20} className="text-blue-600" />
              <h2 className="font-semibold text-gray-900">Quick Actions</h2>
            </div>
            <div className="p-4 space-y-2">
              <button className="w-full flex items-center justify-between p-3 bg-gray-50 hover:bg-gray-100 rounded-xl transition-colors group">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-100 rounded-lg">
                    <Key size={16} className="text-blue-600" />
                  </div>
                  <span className="text-sm font-medium text-gray-700">Change Password</span>
                </div>
                <ChevronRight size={16} className="text-gray-400 group-hover:translate-x-1 transition-transform" />
              </button>

              <button className="w-full flex items-center justify-between p-3 bg-gray-50 hover:bg-gray-100 rounded-xl transition-colors group">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-purple-100 rounded-lg">
                    <Users size={16} className="text-purple-600" />
                  </div>
                  <span className="text-sm font-medium text-gray-700">Manage Team</span>
                </div>
                <ChevronRight size={16} className="text-gray-400 group-hover:translate-x-1 transition-transform" />
              </button>

              <button className="w-full flex items-center justify-between p-3 bg-gray-50 hover:bg-gray-100 rounded-xl transition-colors group">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-emerald-100 rounded-lg">
                    <Activity size={16} className="text-emerald-600" />
                  </div>
                  <span className="text-sm font-medium text-gray-700">View Analytics</span>
                </div>
                <ChevronRight size={16} className="text-gray-400 group-hover:translate-x-1 transition-transform" />
              </button>

              <button className="w-full flex items-center justify-between p-3 bg-gray-50 hover:bg-gray-100 rounded-xl transition-colors group">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-amber-100 rounded-lg">
                    <Award size={16} className="text-amber-600" />
                  </div>
                  <span className="text-sm font-medium text-gray-700">Achievements</span>
                </div>
                <ChevronRight size={16} className="text-gray-400 group-hover:translate-x-1 transition-transform" />
              </button>
            </div>
          </div> */}

          {/* Account Details Card */}
          {/* <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center gap-2">
              <Shield size={20} className="text-blue-600" />
              <h2 className="font-semibold text-gray-900">Account Details</h2>
            </div>
            <div className="p-4 space-y-3">
              <div className="flex justify-between items-center p-2 bg-gray-50 rounded-lg">
                <span className="text-sm text-gray-500">Account ID</span>
                <span className="text-sm font-mono text-gray-900">#{user?.id}</span>
              </div>
              <div className="flex justify-between items-center p-2 bg-gray-50 rounded-lg">
                <span className="text-sm text-gray-500">Role</span>
                <span className={`text-sm font-medium capitalize ${roleDetails.color}`}>
                  {user?.role?.replace('_', ' ')}
                </span>
              </div>
              <div className="flex justify-between items-center p-2 bg-gray-50 rounded-lg">
                <span className="text-sm text-gray-500">Status</span>
                <span className={`text-sm font-medium ${user?.is_active ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {user?.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
              <div className="flex justify-between items-center p-2 bg-gray-50 rounded-lg">
                <span className="text-sm text-gray-500">Verified</span>
                <span className="text-sm font-medium text-emerald-600 flex items-center gap-1">
                  <CheckCircle size={14} />
                  Yes
                </span>
              </div>
            </div>
          </div> */}

          {/* Session Info */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center gap-2">
              <Clock size={20} className="text-blue-600" />
              <h2 className="font-semibold text-gray-900">Session</h2>
            </div>
            <div className="p-4 space-y-2 text-sm">
              <div className="flex justify-between items-center">
                <span className="text-gray-500">Last Login</span>
                <span className="text-gray-700">{formatDate(user?.last_login)}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-500">Session Status</span>
                <span className="text-emerald-600 font-medium flex items-center gap-1">
                  <CheckCircle size={14} />
                  Active
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Profile;