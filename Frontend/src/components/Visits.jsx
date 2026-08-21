// frontend/src/components/Visits.jsx - WITH LOCALSTORAGE PERSISTENCE FOR ACTIVE SESSIONS
import React, { useState, useEffect, forwardRef, useImperativeHandle, useMemo, useCallback } from 'react';
import { playNotificationSound } from '../utils/notificationSound';
import { useAuth } from '../contexts/AuthContext';
import {
  Phone, MessageSquare, RefreshCw, Lock, Save, MapPin,
  Calendar, Stethoscope, Search, Activity, Clipboard, X,
  ChevronLeft, ChevronRight, Wifi, WifiOff, Zap, Users,
  CheckCircle, AlertCircle, Clock, PhoneCall, PhoneForwarded,
  ExternalLink, Copy, Bell, BellRing
} from 'lucide-react';
import api from '../services/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { ToastContainer } from 'react-toastify';

const STATUS_OPTIONS = [
  { id: "Completed", label: "Call Resolved", color: "bg-emerald-600 hover:bg-emerald-700", icon: CheckCircle },
  { id: "Pending Followup", label: "Set Followup", color: "bg-amber-500 hover:bg-amber-600", icon: Clock },
  { id: "Unreachable", label: "Unreachable", color: "bg-rose-500 hover:bg-rose-600", icon: AlertCircle },
  { id: "Line Busy", label: "Line Busy", color: "bg-slate-600 hover:bg-slate-700", icon: Phone },
];

const ITEMS_PER_PAGE = 10;

// ==================== LOCALSTORAGE HELPERS ====================

const STORAGE_KEY = 'hvs_active_session';

const getStoredActiveSession = () => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      return JSON.parse(stored);
    }
    return null;
  } catch {
    return null;
  }
};

const setStoredActiveSession = (data) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (e) {
    console.error('Failed to save active session to localStorage:', e);
  }
};

const clearStoredActiveSession = () => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    console.error('Failed to clear active session from localStorage:', e);
  }
};

// Phone number utilities
const formatPhoneNumber = (phone) => {
  if (!phone) return '';
  const cleaned = phone.toString().replace(/\D/g, '');
  if (cleaned.length === 11 && cleaned.startsWith('94')) {
    return `+(${cleaned.slice(0, 2)}) ${cleaned.slice(2, 4)} ${cleaned.slice(4, 8)} ${cleaned.slice(8, 11)}`;
  }
  if (cleaned.length === 10) {
    return `+(94) ${cleaned.slice(0, 2)} ${cleaned.slice(2, 6)} ${cleaned.slice(6, 10)}`;
  }
  if (cleaned.length === 11) {
    return `+(${cleaned.slice(0, 2)}) ${cleaned.slice(2, 4)} ${cleaned.slice(4, 8)} ${cleaned.slice(8, 11)}`;
  }
  if (cleaned.startsWith('0')) {
    return `+(94) ${cleaned.slice(1, 3)} ${cleaned.slice(3, 7)} ${cleaned.slice(7, 10)}`;
  }
  if (cleaned.length === 10) {
    return `+1 (${cleaned.slice(0, 3)}) ${cleaned.slice(3, 6)}-${cleaned.slice(6, 10)}`;
  }
  if (cleaned.length >= 11) {
    const countryCode = cleaned.slice(0, cleaned.length - 10);
    const numberPart = cleaned.slice(cleaned.length - 10);
    return `+(${countryCode}) ${numberPart.slice(0, 3)} ${numberPart.slice(3, 6)} ${numberPart.slice(6, 10)}`;
  }
  return phone;
};

const getCallLinks = (phoneNumber) => {
  if (!phoneNumber) return null;
  const cleaned = phoneNumber.toString().replace(/\D/g, '');
  return {
    tel: `tel:${cleaned}`,
    skype: `skype:${cleaned}?call`,
    whatsapp: `https://wa.me/${cleaned}`,
    teams: `microsoft-teams://call?number=${cleaned}`,
    zoom: `zoom://call?number=${cleaned}`,
    viber: `viber://call?number=${cleaned}`,
    telegram: `https://t.me/${cleaned}`,
  };
};

// Phone Action Modal Component
const PhoneActionModal = ({ phoneNumber, patientName, onClose, onCopy }) => {
  const [selectedApp, setSelectedApp] = useState('tel');
  const [showCopyToast, setShowCopyToast] = useState(false);

  const links = getCallLinks(phoneNumber);
  if (!links) return null;

  const callApps = [
    { id: 'tel', name: 'System Dialer', icon: Phone, color: 'bg-green-600', description: 'Use your default phone app' },
    { id: 'skype', name: 'Skype', icon: PhoneForwarded, color: 'bg-blue-600', description: 'Call via Skype' },
    { id: 'whatsapp', name: 'WhatsApp', icon: MessageSquare, color: 'bg-emerald-600', description: 'Call via WhatsApp' },
    { id: 'teams', name: 'Microsoft Teams', icon: PhoneCall, color: 'bg-purple-600', description: 'Call via Teams' },
    { id: 'zoom', name: 'Zoom', icon: PhoneCall, color: 'bg-cyan-600', description: 'Call via Zoom' },
    { id: 'viber', name: 'Viber', icon: Phone, color: 'bg-indigo-600', description: 'Call via Viber' },
    { id: 'telegram', name: 'Telegram', icon: MessageSquare, color: 'bg-sky-600', description: 'Call via Telegram' },
  ];

  const handleCall = () => {
    const url = links[selectedApp];
    if (url) {
      window.open(url, '_blank');
      setTimeout(() => onClose(), 500);
    }
  };

  const handleCopyNumber = () => {
    navigator.clipboard.writeText(phoneNumber);
    setShowCopyToast(true);
    if (onCopy) onCopy(phoneNumber);
    setTimeout(() => setShowCopyToast(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 animate-fadeIn">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-2xl overflow-hidden">
        <div className="bg-gradient-to-r from-blue-600 to-indigo-600 p-4 text-white">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <PhoneCall size={24} />
              <div>
                <h3 className="font-bold text-lg">Call Patient</h3>
                <p className="text-blue-100 text-md">{patientName}</p>
              </div>
            </div>
            <button onClick={onClose} className="text-white/80 hover:text-white">
              <X size={20} />
            </button>
          </div>
          <div className="mt-3 bg-white/20 rounded-lg p-2 text-center">
            <p className="text-lg font-mono font-bold">{formatPhoneNumber(phoneNumber)}</p>
            <button
              onClick={handleCopyNumber}
              className="mt-1 text-xs text-white/80 hover:text-white flex items-center justify-center gap-1"
            >
              <Copy size={12} />
              Copy number
            </button>
          </div>
        </div>

        <div className="p-4">
          <p className="text-xs text-gray-500 mb-3">Choose how to call:</p>
          <div className="grid grid-cols-2 gap-2">
            {callApps.map((app) => {
              const Icon = app.icon;
              const isSelected = selectedApp === app.id;
              return (
                <button
                  key={app.id}
                  onClick={() => setSelectedApp(app.id)}
                  className={`p-3 rounded-xl transition-all text-left flex items-center gap-3 ${isSelected
                    ? `${app.color} text-white shadow-md`
                    : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-200'
                    }`}
                >
                  <div className={`p-2 rounded-lg ${isSelected ? 'bg-white/20' : 'bg-gray-200'}`}>
                    <Icon size={16} className={isSelected ? 'text-white' : 'text-gray-600'} />
                  </div>
                  <div>
                    <p className="text-md font-medium">{app.name}</p>
                    <p className="text-[10px] opacity-75">{app.description}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="p-4 border-t border-gray-100 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition"
          >
            Cancel
          </button>
          <button
            onClick={handleCall}
            className="flex-1 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition flex items-center justify-center gap-2"
          >
            <PhoneCall size={16} />
            Call Now
          </button>
        </div>

        {showCopyToast && (
          <div className="absolute bottom-4 left-1/2 transform -translate-x-1/2 bg-gray-800 text-white px-3 py-1 rounded-full text-xs animate-fadeIn">
            Number copied!
          </div>
        )}
      </div>
    </div>
  );
};

// Clickable Phone Number Component
const ClickablePhoneNumber = ({ phoneNumber, patientName, onCallInitiated }) => {
  const [showModal, setShowModal] = useState(false);

  if (!phoneNumber) {
    return <span className="text-gray-400 text-[10px]">No number</span>;
  }

  const formattedNumber = formatPhoneNumber(phoneNumber);

  const handleClick = (e) => {
    e.stopPropagation();
    setShowModal(true);
    if (onCallInitiated) onCallInitiated(phoneNumber);
  };

  return (
    <>
      <button
        onClick={handleClick}
        className="flex items-center gap-1 text-blue-600 hover:text-blue-800 transition-colors group mt-1 w-full justify-start"
        title="Click to call"
      >
        <span className="text-[14px] font-mono hover:underline truncate">{formattedNumber}</span>
        <ExternalLink size={8} className="opacity-0 group-hover:opacity-100 transition flex-shrink-0" />
      </button>

      {showModal && (
        <PhoneActionModal
          phoneNumber={phoneNumber}
          patientName={patientName}
          onClose={() => setShowModal(false)}
        />
      )}
    </>
  );
};

// ==================== ACTION POPUP MODAL ====================
const ActionPopup = ({ visit, onClose, onSave, onUnlock, user, isConnected, sendMessage, saving }) => {
  const [actionData, setActionData] = useState({
    patient_status: visit?.patient_status === 'New' ? '' : visit?.patient_status || '',
    remarks: visit?.remarks || ''
  });

  const handleSave = async () => {
    if (!actionData.patient_status) {
      return;
    }
    await onSave(visit.id, actionData.patient_status, actionData.remarks);
  };

  const handleUnlock = async () => {
    await onUnlock(visit.id);
  };

  if (!visit) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 animate-fadeIn">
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
      <div className="max-w-md w-full bg-white rounded-2xl shadow-2xl overflow-hidden">
        <div className="bg-gradient-to-r from-slate-700 to-slate-800 p-4 text-white">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity size={20} className="text-blue-400" />
              <h3 className="font-bold text-lg">Action Form</h3>
              {isConnected && (
                <span className="text-[10px] bg-green-500/30 text-green-300 px-2 py-0.5 rounded-full">Live</span>
              )}
            </div>
            <button onClick={onClose} className="text-white/70 hover:text-white transition p-1 rounded hover:bg-white/10">
              <X size={20} />
            </button>
          </div>
          <div className="mt-2">
            <p className="font-medium text-lg">{visit.patient_name}</p>
            <p className="text-slate-400 text-sm font-mono">ID: {visit.id?.slice(-8)}</p>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="bg-slate-50 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center gap-2.5">
              <MapPin size={16} className="text-slate-400" />
              <span className="text-slate-700 text-sm">{visit.patient_address_city || 'N/A'}</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Phone size={16} className="text-slate-400" />
              <ClickablePhoneNumber
                phoneNumber={visit.patient_contact_number}
                patientName={visit.patient_name}
              />
            </div>
            <div className="flex items-center gap-2.5">
              <Stethoscope size={16} className="text-slate-400" />
              <span className="text-slate-700 text-sm">Dr. {visit.requesting_practitioner_name?.substring(0, 30) || 'N/A'}</span>
            </div>
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-2">
              Update Status
            </label>
            <div className="grid grid-cols-2 gap-2">
              {STATUS_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const isSelected = actionData.patient_status === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => setActionData({ ...actionData, patient_status: opt.id })}
                    className={`p-2.5 rounded-xl text-sm font-semibold text-center transition-all flex items-center justify-center gap-2 ${isSelected
                      ? `${opt.color} text-white shadow-lg scale-[1.02]`
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border-2 border-transparent'
                      }`}
                  >
                    <Icon size={16} />
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {!actionData.patient_status && (
              <p className="text-xs text-red-500 mt-2">Please select a status</p>
            )}
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-2">
              Remarks / Notes
            </label>
            <textarea
              rows={3}
              value={actionData.remarks}
              onChange={(e) => setActionData({ ...actionData, remarks: e.target.value })}
              placeholder="Add call notes, patient response, follow-up details..."
              className="w-full border border-slate-200 rounded-xl p-3 text-sm focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 resize-none bg-white"
            />
          </div>
        </div>

        <div className="border-t border-slate-200 p-4 bg-slate-50 flex gap-3">
          <button
            onClick={handleUnlock}
            className="flex-1 px-4 py-2.5 border border-red-300 text-red-600 rounded-xl hover:bg-red-50 transition font-medium text-sm flex items-center justify-center gap-2"
          >
            <Lock size={16} />
            Release Call
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !actionData.patient_status}
            className="flex-1 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl transition font-medium text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {saving ? (
              <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></div>
            ) : (
              <Save size={16} />
            )}
            <span>{saving ? 'Saving...' : 'Save & Release'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

const Visits = forwardRef(({ highlightedRecordId, onHighlightCleared }, ref) => {
  const { user } = useAuth();
  const {
    isConnected,
    lastMessage,
    sendMessage,
    connectionError,
    totalConnected,
    newRecords
  } = useWebSocket(true);

  const [visits, setVisits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('New');
  const [selectedVisit, setSelectedVisit] = useState(null);
  const [showActionPopup, setShowActionPopup] = useState(false);
  const [lockedVisits, setLockedVisits] = useState(new Set());
  const [currentUserLocks, setCurrentUserLocks] = useState([]);
  const [saving, setSaving] = useState(false);
  const [selectedRemarks, setSelectedRemarks] = useState(null);
  const [selectedPatientName, setSelectedPatientName] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [highlightedRow, setHighlightedRow] = useState(null);
  const [callingInProgress, setCallingInProgress] = useState(false);
  const [toast, setToast] = useState(null);
  const [wsRetryCount, setWsRetryCount] = useState(0);
  const [lastSyncTime, setLastSyncTime] = useState(null);
  const [liveUpdateCount, setLiveUpdateCount] = useState(0);
  const [showNewRecordBanner, setShowNewRecordBanner] = useState(false);
  const [newRecordCount, setNewRecordCount] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);

  // ===== LOCALSTORAGE PERSISTED ACTIVE SESSION =====
  const [hasActiveSession, setHasActiveSession] = useState(false);
  const [storedSessionData, setStoredSessionData] = useState(null);

  const showToast = useCallback((message, type = 'info') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  }, []);

  const logCallAttempt = useCallback(async (phoneNumber, patientName) => {
    try {
      await api.post('/analytics/log-call', {
        phone_number: phoneNumber,
        patient_name: patientName,
        timestamp: new Date().toISOString(),
        agent_id: user?.id,
        agent_name: user?.full_name
      }).catch(() => { });
    } catch (err) {
      console.error('Failed to log call:', err);
    }
  }, [user]);


  // ==================== LOCALSTORAGE SESSION MANAGEMENT ====================

  // Restore active session from localStorage on mount
  useEffect(() => {
    const stored = getStoredActiveSession();
    if (stored && stored.user_id === user?.id) {
      console.log('🔄 Restored active session from localStorage:', stored);
      setHasActiveSession(true);
      setStoredSessionData(stored);
    } else if (stored && stored.user_id !== user?.id) {
      // Clear session from different user
      clearStoredActiveSession();
    }
  }, [user?.id]);

  // Save active session to localStorage when it changes
  useEffect(() => {
    if (hasActiveSession && user) {
      const sessionData = {
        user_id: user.id,
        user_name: user.username,
        started_at: new Date().toISOString(),
        active_visit_id: currentUserLocks.length > 0 ? currentUserLocks[0]?.id : null
      };
      setStoredActiveSession(sessionData);
      setStoredSessionData(sessionData);
    } else if (!hasActiveSession) {
      clearStoredActiveSession();
      setStoredSessionData(null);
    }
  }, [hasActiveSession, user, currentUserLocks]);

  // ==================== CORE DATA FETCHING ====================

  const fetchVisitsData = useCallback(async () => {
    try {
      const response = await api.get('/visits/available');
      return response.data;
    } catch (err) {
      console.error('Failed to fetch visits:', err);
      throw err;
    }
  }, []);

  const refreshVisitsData = useCallback(async (showSuccessToast = false) => {
    try {
      console.log('🔄 Refreshing visits data...');
      const data = await fetchVisitsData();

      setVisits(data);
      setLastSyncTime(new Date());

      const locked = new Set();
      data.forEach(visit => {
        if (visit.agent_status === 'Ongoing' && visit.locked_by_agent_id !== user?.id) {
          locked.add(visit.id);
        }
      });
      setLockedVisits(locked);

      // Check if user has active session from data
      const userHasLock = data.some(visit =>
        visit.agent_status === 'Ongoing' && visit.locked_by_agent_id === user?.id
      );

      // ===== IMPORTANT: Only update if not already persisted =====
      if (!hasActiveSession && userHasLock) {
        setHasActiveSession(true);
      } else if (hasActiveSession && !userHasLock) {
        // Check localStorage as fallback
        const stored = getStoredActiveSession();
        if (stored && stored.user_id === user?.id) {
          // Keep session active from localStorage
          setHasActiveSession(true);
        } else {
          setHasActiveSession(false);
        }
      }

      setRefreshKey(prev => prev + 1);
      console.log('✅ Data refreshed successfully, records:', data.length);

      if (showSuccessToast) {
        showToast('✅ Table refreshed successfully', 'success');
      }
      return data;
    } catch (err) {
      console.error('Refresh failed:', err);
      setError('Failed to refresh data');
      throw err;
    }
  }, [user?.id, fetchVisitsData, showToast, hasActiveSession]);

  const fetchVisits = useCallback(async (isManualRefresh = false) => {
    if (isManualRefresh) setIsRefreshing(true);
    else setLoading(true);

    try {
      const data = await fetchVisitsData();
      setVisits(data);
      setLastSyncTime(new Date());

      const locked = new Set();
      data.forEach(visit => {
        if (visit.agent_status === 'Ongoing' && visit.locked_by_agent_id !== user?.id) {
          locked.add(visit.id);
        }
      });
      setLockedVisits(locked);

      // Check if user has active session from data
      const userHasLock = data.some(visit =>
        visit.agent_status === 'Ongoing' && visit.locked_by_agent_id === user?.id
      );

      // ===== IMPORTANT: Use localStorage as primary source =====
      const stored = getStoredActiveSession();
      if (stored && stored.user_id === user?.id) {
        setHasActiveSession(true);
        setStoredSessionData(stored);
        console.log('🔄 Session restored from localStorage on fetch');
      } else if (userHasLock) {
        setHasActiveSession(true);
      } else {
        setHasActiveSession(false);
      }

      setRefreshKey(prev => prev + 1);

      if (isManualRefresh) {
        showToast('Data refreshed successfully', 'success');
      }

    } catch (err) {
      setError('Failed to fetch visits');
      console.error(err);
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [user?.id, showToast, fetchVisitsData]);

  const fetchMyLocks = useCallback(async () => {
    try {
      const response = await api.get('/visits/my-locks');
      setCurrentUserLocks(response.data);

      // Update session based on actual locks
      const hasLocks = response.data.length > 0;
      if (hasLocks) {
        setHasActiveSession(true);
      } else {
        // Check localStorage as fallback
        const stored = getStoredActiveSession();
        if (stored && stored.user_id === user?.id) {
          setHasActiveSession(true);
        } else {
          setHasActiveSession(false);
        }
      }
    } catch (err) {
      console.error('Failed to fetch locks:', err);
    }
  }, [user?.id]);

  // ==================== REAL-TIME NEW RECORDS HANDLER ====================

  useEffect(() => {
    if (!lastMessage) return;

    const { type, data } = lastMessage;
    console.log('📨 WebSocket message received:', type, data);

    switch (type) {
      case 'CONNECTED':
        setWsRetryCount(0);
        showToast('Connected to real-time server', 'success');
        // Refresh data on reconnect
        fetchVisits();
        fetchMyLocks();
        break;

      case 'NEW_RECORDS': {
        // Braced so these declarations are scoped to this case instead of
        // the whole switch block (no-case-declarations / TDZ hazard).
        const records = data?.records || [];

        if (records.length > 0) {
          console.log(`📋 ${records.length} new record(s) received in real-time!`);
          playNotificationSound();
          showToast(`⚡ ${records.length} new patient(s) added! Auto-refreshing...`, 'success');
          setLiveUpdateCount(prev => prev + records.length);
          setNewRecordCount(prev => prev + records.length);
          setShowNewRecordBanner(true);

          setTimeout(async () => {
            try {
              const freshData = await fetchVisitsData();
              setVisits(freshData);
              setLastSyncTime(new Date());

              const locked = new Set();
              freshData.forEach(visit => {
                if (visit.agent_status === 'Ongoing' && visit.locked_by_agent_id !== user?.id) {
                  locked.add(visit.id);
                }
              });
              setLockedVisits(locked);

              // Check if user has active session
              const userHasLock = freshData.some(visit =>
                visit.agent_status === 'Ongoing' && visit.locked_by_agent_id === user?.id
              );

              // ===== IMPORTANT: Keep localStorage session if exists =====
              const stored = getStoredActiveSession();
              if (stored && stored.user_id === user?.id) {
                setHasActiveSession(true);
              } else if (userHasLock) {
                setHasActiveSession(true);
              }

              setRefreshKey(prev => prev + 1);
              showToast('✅ Table updated with new records', 'success');
            } catch (err) {
              console.error('Auto-refresh failed:', err);
            }
          }, 500);
        }
        break;
      }

      case 'VISIT_LOCKED':
        setVisits(prevVisits =>
          prevVisits.map(visit =>
            visit.id === data.visit_id
              ? {
                ...visit,
                agent_status: 'Ongoing',
                locked_by_agent_id: data.locked_by_id,
                locked_by_agent_name: data.locked_by_name
              }
              : visit
          )
        );
        setLockedVisits(prev => new Set([...prev, data.visit_id]));
        setLiveUpdateCount(prev => prev + 1);

        if (data.locked_by_id === user?.id) {
          setHasActiveSession(true);
          // Save to localStorage immediately
          const sessionData = {
            user_id: user.id,
            user_name: user.username,
            started_at: new Date().toISOString(),
            active_visit_id: data.visit_id
          };
          setStoredActiveSession(sessionData);
          setStoredSessionData(sessionData);
          console.log('💾 Session saved to localStorage on lock');
        }

        if (data.locked_by_id !== user?.id) {
          showToast(`🔒 ${data.locked_by_name || 'An agent'} started a call`, 'info');
        }
        break;

      case 'VISIT_UNLOCKED':
        setVisits(prevVisits =>
          prevVisits.map(visit =>
            visit.id === data.visit_id
              ? {
                ...visit,
                agent_status: 'Available',
                locked_by_agent_id: null,
                locked_by_agent_name: null
              }
              : visit
          )
        );
        setLockedVisits(prev => {
          const newSet = new Set(prev);
          newSet.delete(data.visit_id);
          return newSet;
        });
        setCurrentUserLocks(prev => prev.filter(lock => lock.id !== data.visit_id));
        setLiveUpdateCount(prev => prev + 1);

        if (data.unlocked_by_id === user?.id || data.visit_id === selectedVisit?.id) {
          const updatedLocks = currentUserLocks.filter(lock => lock.id !== data.visit_id);
          const hasLocks = updatedLocks.length > 0;

          // ===== IMPORTANT: Check if we still have session in localStorage =====
          if (!hasLocks) {
            const stored = getStoredActiveSession();
            if (stored && stored.user_id === user?.id && stored.active_visit_id === data.visit_id) {
              // This was the active visit, clear it
              clearStoredActiveSession();
              setStoredSessionData(null);
              setHasActiveSession(false);
              console.log('🗑️ Session cleared from localStorage on unlock');
            } else {
              setHasActiveSession(false);
            }
          } else {
            setHasActiveSession(true);
            // Update localStorage with remaining lock
            const sessionData = {
              user_id: user.id,
              user_name: user.username,
              started_at: new Date().toISOString(),
              active_visit_id: updatedLocks[0]?.id || null
            };
            setStoredActiveSession(sessionData);
          }
        }

        if (selectedVisit?.id === data.visit_id) {
          setSelectedVisit(null);
          setShowActionPopup(false);
        }

        if (data.unlocked_by_id !== user?.id) {
          showToast(`🔓 Visit unlocked`, 'info');
        }
        break;

      case 'VISIT_UPDATED':
        setVisits(prevVisits =>
          prevVisits.map(visit =>
            visit.id === data.visit_id
              ? {
                ...visit,
                patient_status: data.new_status,
                agent_status: 'Available',
                locked_by_agent_id: null,
                locked_by_agent_name: null
              }
              : visit
          )
        );
        setLockedVisits(prev => {
          const newSet = new Set(prev);
          newSet.delete(data.visit_id);
          return newSet;
        });
        setCurrentUserLocks(prev => prev.filter(lock => lock.id !== data.visit_id));
        setLiveUpdateCount(prev => prev + 1);

        if (data.updated_by_id === user?.id) {
          const updatedLocks = currentUserLocks.filter(lock => lock.id !== data.visit_id);
          const hasLocks = updatedLocks.length > 0;

          if (!hasLocks) {
            const stored = getStoredActiveSession();
            if (stored && stored.user_id === user?.id) {
              clearStoredActiveSession();
              setStoredSessionData(null);
              setHasActiveSession(false);
              console.log('🗑️ Session cleared from localStorage on update');
            } else {
              setHasActiveSession(false);
            }
          } else {
            setHasActiveSession(true);
          }
        }

        if (selectedVisit?.id === data.visit_id) {
          setSelectedVisit(null);
          setShowActionPopup(false);
        }

        if (data.updated_by_id !== user?.id) {
          showToast(`📝 Visit updated to ${data.new_status}`, 'success');
        }
        break;

      default:
        break;
    }
  }, [lastMessage, user?.id, selectedVisit, showToast, fetchVisitsData, fetchVisits, fetchMyLocks, currentUserLocks]);

  // Reset live update count after 10 seconds
  useEffect(() => {
    if (liveUpdateCount > 0) {
      const timer = setTimeout(() => setLiveUpdateCount(0), 10000);
      return () => clearTimeout(timer);
    }
  }, [liveUpdateCount]);

  // Auto-hide new record banner after 10 seconds
  useEffect(() => {
    if (showNewRecordBanner) {
      const timer = setTimeout(() => {
        setShowNewRecordBanner(false);
        setNewRecordCount(0);
      }, 10000);
      return () => clearTimeout(timer);
    }
  }, [showNewRecordBanner]);

  // Handle WebSocket reconnection
  useEffect(() => {
    if (!isConnected && wsRetryCount < 3) {
      const timer = setTimeout(() => {
        setWsRetryCount(prev => prev + 1);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [isConnected, wsRetryCount]);

  // Expose methods to parent component
  useImperativeHandle(ref, () => ({
    clearHighlight: () => {
      setHighlightedRow(null);
      if (onHighlightCleared) onHighlightCleared();
    },
    refreshData: () => {
      fetchVisits(true);
      fetchMyLocks();
    },
    refreshTable: () => {
      refreshVisitsData(true);
    },
    getActiveSession: () => {
      return getStoredActiveSession();
    },
    clearActiveSession: () => {
      clearStoredActiveSession();
      setHasActiveSession(false);
      setStoredSessionData(null);
    }
  }));

  // Filter visits
  const filteredVisits = useMemo(() => {
    return visits
      .filter((visit) => {
        const matchesSearch =
          (visit.patient_name && visit.patient_name.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (visit.patient_address_city && visit.patient_address_city.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (visit.requesting_practitioner_name && visit.requesting_practitioner_name.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (visit.patient_contact_number && visit.patient_contact_number.includes(searchQuery)) ||
          String(visit.id).includes(searchQuery);
        const matchesStatus = statusFilter === 'All' || visit.patient_status === statusFilter;
        return matchesSearch && matchesStatus;
      })
      .sort((a, b) => {
        const timeA = a.metabase_created_time ? new Date(a.metabase_created_time).getTime() : 0;
        const timeB = b.metabase_created_time ? new Date(b.metabase_created_time).getTime() : 0;
        if (timeA !== timeB) return timeB - timeA;
        return String(b.id).localeCompare(String(a.id));
      });
  }, [visits, searchQuery, statusFilter, refreshKey]);

  // Handle highlighted record from notifications
  useEffect(() => {
    if (highlightedRecordId && filteredVisits.length > 0) {
      setHighlightedRow(highlightedRecordId);

      const recordIndex = filteredVisits.findIndex(v => v.id === highlightedRecordId);
      if (recordIndex !== -1) {
        const targetPage = Math.floor(recordIndex / ITEMS_PER_PAGE) + 1;
        if (targetPage !== currentPage) setCurrentPage(targetPage);
      }

      setTimeout(() => {
        const element = document.getElementById(`visit-record-${highlightedRecordId}`);
        if (element) {
          element.scrollIntoView({ behavior: 'smooth', block: 'center' });
          element.classList.add('highlight-pulse');
          setTimeout(() => {
            const el = document.getElementById(`visit-record-${highlightedRecordId}`);
            if (el) el.classList.remove('highlight-pulse');
            setHighlightedRow(null);
            if (onHighlightCleared) onHighlightCleared();
          }, 3000);
        }
      }, 800);
    }
  }, [highlightedRecordId, filteredVisits, currentPage, onHighlightCleared]);

  // Initial fetch
  useEffect(() => {
    const initialize = async () => {
      // First restore from localStorage
      const stored = getStoredActiveSession();
      if (stored && stored.user_id === user?.id) {
        setHasActiveSession(true);
        setStoredSessionData(stored);
        console.log('🔄 Session restored from localStorage on mount');
      }

      await fetchMyLocks();
      await fetchVisits();
    };
    initialize();

    const interval = setInterval(() => {
      if (!isConnected) {
        console.log('🔄 Polling fallback: fetching data...');
        refreshVisitsData(false);
      }
    }, 15000);

    return () => clearInterval(interval);
  }, [fetchVisits, fetchMyLocks, isConnected, user?.id, refreshVisitsData]);

  // Reset page on filter change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter]);

  // ==================== VISIT ACTION HANDLERS ====================

  const handleStartCall = useCallback(async (visit) => {
    // ===== CHECK IF USER ALREADY HAS AN ACTIVE SESSION =====
    if (hasActiveSession && !currentUserLocks.some(l => l.id === visit.id)) {
      showToast('You already have an active call. Complete or release it first.', 'warning');
      return;
    }

    if (visit.patient_status === 'Completed') {
      showToast('This visit has already been completed. No further action needed.', 'warning');
      return;
    }

    if (callingInProgress) {
      showToast('Please wait, processing previous request...', 'warning');
      return;
    }

    if (lockedVisits.has(visit.id) && !currentUserLocks.some(l => l.id === visit.id)) {
      showToast(`This visit is already locked by another agent`, 'error');
      return;
    }

    setCallingInProgress(true);

    try {
      const response = await api.post(`/visits/${visit.id}/lock`, {
        agent_id: user?.id,
        agent_name: user?.full_name
      });

      if (response.data.success) {
        const updatedVisit = {
          ...visit,
          agent_status: 'Ongoing',
          locked_by_agent_id: user?.id,
          locked_by_agent_name: `${user?.first_name} ${user?.last_name}`
        };

        setVisits(prevVisits =>
          prevVisits.map(v => v.id === visit.id ? updatedVisit : v)
        );
        setLockedVisits(prev => new Set([...prev, visit.id]));
        setCurrentUserLocks(prev => [...prev, updatedVisit]);
        setHasActiveSession(true);

        // ===== SAVE TO LOCALSTORAGE IMMEDIATELY =====
        const sessionData = {
          user_id: user.id,
          user_name: user.username,
          started_at: new Date().toISOString(),
          active_visit_id: visit.id
        };
        setStoredActiveSession(sessionData);
        setStoredSessionData(sessionData);
        console.log('💾 Session saved to localStorage');

        setSelectedVisit(updatedVisit);
        setShowActionPopup(true);

        if (isConnected && sendMessage) {
          sendMessage({
            type: 'VISIT_LOCKED',
            visit_id: visit.id,
            locked_by_id: user?.id,
            locked_by_name: `${user?.first_name} ${user?.last_name}`
          });
        }

        showToast('✅ Visit locked successfully', 'success');
      }
    } catch (err) {
      console.error('Failed to lock visit:', err);

      if (err.response?.status === 409) {
        showToast(err.response?.data?.detail, 'error');
        await fetchVisits();
        await fetchMyLocks();
      } else {
        showToast('Failed to lock visit. Please try again.', 'error');
      }
    } finally {
      setCallingInProgress(false);
    }
  }, [callingInProgress, lockedVisits, currentUserLocks, hasActiveSession, user, isConnected, sendMessage, showToast, fetchVisits, fetchMyLocks]);

  const handleSaveAndRelease = useCallback(async (visitId, patientStatus, remarks) => {
    if (!patientStatus) {
      showToast('Please select a patient status before finalizing.', 'error');
      return;
    }

    setSaving(true);
    try {
      const response = await api.put(`/visits/${visitId}/update`, {
        agent_id: user?.id,
        agent_name: user?.full_name,
        patient_status: patientStatus,
        remarks: remarks
      });

      if (response.data.success) {
        setSelectedVisit(null);
        setShowActionPopup(false);

        // ===== CLEAR LOCALSTORAGE =====
        clearStoredActiveSession();
        setStoredSessionData(null);
        setHasActiveSession(false);
        console.log('🗑️ Session cleared from localStorage');

        await fetchVisits();
        await fetchMyLocks();

        if (isConnected && sendMessage) {
          sendMessage({
            type: 'VISIT_UPDATED',
            visit_id: visitId,
            new_status: patientStatus,
            updated_by_id: user?.id
          });
          sendMessage({
            type: 'VISIT_UNLOCKED',
            visit_id: visitId,
            unlocked_by_id: user?.id
          });
        }

        showToast('✅ Visit updated successfully', 'success');
      }
    } catch (err) {
      showToast('Failed to update visit', 'error');
      console.error(err);
    } finally {
      setSaving(false);
    }
  }, [user, isConnected, sendMessage, fetchVisits, fetchMyLocks, showToast]);

  const handleUnlock = useCallback(async (visitId) => {
    try {
      await api.post(`/visits/${visitId}/unlock`);

      // ===== CLEAR LOCALSTORAGE =====
      clearStoredActiveSession();
      setStoredSessionData(null);
      setHasActiveSession(false);
      console.log('🗑️ Session cleared from localStorage');

      await fetchVisits();
      await fetchMyLocks();
      if (selectedVisit?.id === visitId) {
        setSelectedVisit(null);
        setShowActionPopup(false);
      }

      if (isConnected && sendMessage) {
        sendMessage({
          type: 'VISIT_UNLOCKED',
          visit_id: visitId,
          unlocked_by_id: user?.id
        });
      }

      showToast('✅ Visit unlocked successfully', 'success');
    } catch (err) {
      showToast('Failed to unlock visit', 'error');
    }
  }, [fetchVisits, fetchMyLocks, selectedVisit, isConnected, sendMessage, user, showToast]);

  // ==================== FORMATTING HELPERS ====================

  const formatBirthdate = (dateString) => {
    if (!dateString) return 'N/A';
    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return dateString;
      return `${date.getFullYear()} ${date.toLocaleString('default', { month: 'short' })}`;
    } catch { return dateString; }
  };

  const formatCreatedTime = (timeString) => {
    if (!timeString) return 'Prior Node';
    try {
      const dateObj = new Date(timeString);
      if (isNaN(dateObj.getTime())) return timeString;
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const day = dateObj.getUTCDate();
      const month = months[dateObj.getUTCMonth()];
      const year = dateObj.getUTCFullYear();
      let hours = dateObj.getUTCHours();
      const minutes = String(dateObj.getUTCMinutes()).padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      hours = hours % 12;
      hours = hours ? hours : 12;
      return `${month} ${day}, ${year}, ${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
    } catch { return timeString; }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'New': return 'bg-blue-100 text-blue-800 border border-blue-200';
      case 'Pending Followup': return 'bg-amber-100 text-amber-700 border border-amber-200';
      case 'Completed': return 'bg-emerald-100 text-emerald-700 border border-emerald-200';
      case 'Unreachable': return 'bg-rose-100 text-rose-700 border border-rose-200';
      case 'Line Busy': return 'bg-slate-100 text-slate-700 border border-slate-200';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  // ==================== PAGINATION ====================

  const totalPages = Math.ceil(filteredVisits.length / ITEMS_PER_PAGE);
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
  const endIndex = startIndex + ITEMS_PER_PAGE;
  const currentVisits = filteredVisits.slice(startIndex, endIndex);

  const goToPage = (page) => {
    setCurrentPage(Math.max(1, Math.min(page, totalPages)));
  };

  // ==================== LOADING STATE ====================

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full bg-slate-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  // ==================== RENDER ====================

  return (
    <div className="h-full flex flex-col bg-slate-50">
      {/* Real-time new record banner */}
      {showNewRecordBanner && newRecordCount > 0 && (
        <div className="fixed top-20 left-1/2 transform -translate-x-1/2 z-50 animate-slideDown">
          <div className="bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] text-white px-6 py-3 rounded-xl shadow-lg flex items-center gap-3">
            <BellRing size={20} className="animate-pulse" />
            <div>
              <p className="font-bold text-md">{newRecordCount} new patient{newRecordCount > 1 ? 's' : ''} added!</p>
              <p className="text-xs opacity-90">Table updated!</p>
            </div>
            <button
              onClick={() => {
                setShowNewRecordBanner(false);
                setNewRecordCount(0);
              }}
              className="bg-white/20 hover:bg-white/30 px-3 py-1 rounded-lg text-xs font-medium transition"
            >
              Dismiss
            </button>
            <button
              onClick={() => setShowNewRecordBanner(false)}
              className="text-white/70 hover:text-white"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      {/* WebSocket status indicator */}
      <div className="fixed top-4 right-8 z-50 flex flex-col items-end gap-2">
        <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full shadow-md transition-all duration-300 ${isConnected
          ? 'bg-green-100 text-green-700 border border-green-300'
          : 'bg-red-100 text-red-700 border border-red-300'
          }`}>
          {isConnected ? (
            <>
              <Wifi size={14} className="animate-pulse" />
              <span className="text-xs font-medium">Real-Time Active</span>
              {totalConnected > 0 && (
                <span className="text-[10px] bg-green-200 px-1.5 py-0.5 rounded-full ml-1">
                  {totalConnected} online
                </span>
              )}
            </>
          ) : (
            <>
              <WifiOff size={14} />
              <span className="text-xs font-medium">Polling Mode</span>
            </>
          )}
        </div>

        {liveUpdateCount > 0 && (
          <div className="bg-blue-500 text-white px-3 py-1 rounded-full shadow-lg text-xs font-medium animate-pulse flex items-center gap-1">
            <Zap size={10} />
            {liveUpdateCount} live update{liveUpdateCount !== 1 ? 's' : ''}
          </div>
        )}

        {lastSyncTime && (
          <div className="text-[10px] text-gray-800 bg-white/80 px-2 py-0.5 rounded-full ">
            Last sync: {lastSyncTime.toLocaleTimeString()}
          </div>
        )}
      </div>

      {/* Header */}
      <div className="bg-white border-b border-slate-200 px-6 py-3 shrink-0">
        <div className="flex justify-between items-center">
          <div>
            <h1 className="text-xl font-bold text-gray-900">Home Visits</h1>
            <p className="text-gray-500 text-xs mt-0.5 flex items-center gap-2">
              <Activity size={12} />
              Manage and track patient home visits
              {isConnected && (
                <span className="inline-flex items-center gap-1 text-[12px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">
                  <Zap size={12} />
                  Real-time
                </span>
              )}
              {newRecordCount > 0 && (
                <span className="inline-flex items-center gap-1 text-[12px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full animate-pulse">
                  <Bell size={12} />
                  {newRecordCount} new
                </span>
              )}
              {hasActiveSession && (
                <span className="inline-flex items-center gap-1 text-[12px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full animate-pulse">
                  <Lock size={12} />
                  Active Call
                </span>
              )}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => { fetchVisits(true); fetchMyLocks(); }}
              disabled={isRefreshing}
              className="bg-blue-600 text-white px-3 py-1.5 rounded-lg hover:bg-blue-700 flex items-center gap-2 text-md disabled:opacity-50 transition-all"
            >
              <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />
              <span>Sync Now</span>
            </button>
            <button
              onClick={() => refreshVisitsData(true)}
              className="bg-gray-100 text-gray-700 px-3 py-1.5 rounded-lg hover:bg-gray-200 flex items-center gap-2 text-md"
            >
              <RefreshCw size={14} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      </div>

      {/* Active Session Banner */}
      {hasActiveSession && (
        <div className="mx-6 mt-2 p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Lock size={18} className="text-amber-600" />
            <div>
              <p className="text-sm font-medium text-amber-800">You have an active call</p>
              <p className="text-xs text-amber-600">Complete or release your current call before starting a new one</p>
              {storedSessionData && (
                <p className="text-xs text-amber-500 mt-1">
                  Session started: {new Date(storedSessionData.started_at).toLocaleTimeString()}
                </p>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            {currentUserLocks.length > 0 && (
              <button
                onClick={() => {
                  const lock = currentUserLocks[0];
                  setSelectedVisit(lock);
                  setShowActionPopup(true);
                }}
                className="px-3 py-1 text-sm bg-amber-600 hover:bg-amber-700 text-white rounded-lg transition"
              >
                Resume Call
              </button>
            )}
            <button
              onClick={() => {
                if (currentUserLocks.length > 0) {
                  handleUnlock(currentUserLocks[0].id);
                } else {
                  // If no locks but session exists in localStorage, clear it
                  clearStoredActiveSession();
                  setHasActiveSession(false);
                  setStoredSessionData(null);
                  showToast('Session cleared', 'info');
                }
              }}
              className="px-3 py-1 text-sm bg-red-500 hover:bg-red-600 text-white rounded-lg transition"
            >
              Release Call
            </button>
          </div>
        </div>
      )}

      {/* Filters bar */}
      <div className="px-6 py-6 shrink-0 mb-6">
        <div className="flex flex-col sm:flex-row gap-2 items-center justify-between">
          <div className="flex items-center gap-2 w-full sm:w-auto flex-1">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-800" size={14} />
              <input
                type="text"
                placeholder="Search by name, city, phone, or practitioner..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-100 bg-slate-200 border border-slate-200 rounded-lg pl-9 pr-3 py-1.5 text-md focus:outline-none focus:border-blue-500 transition"
              />
            </div>

            <button
              onClick={() => refreshVisitsData(true)}
              className="bg-emerald-600 text-white px-3 py-2 shadow-2xl rounded-md hover:bg-emerald-700 flex items-center gap-1.5 text-md transition-all whitespace-nowrap"
              title="Refresh table only"
            >
              <RefreshCw size={14} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[12px] font-semibold text-slate-900 uppercase">Filter:</span>
            {['New', 'All', 'Pending Followup', 'Completed', 'Unreachable', 'Line Busy'].map((filter) => (
              <button
                key={filter}
                onClick={() => setStatusFilter(filter)}
                className={`px-2.5 py-1 rounded-sm text-[12px] font-semibold transition ${statusFilter === filter
                  ? 'bg-[#114d92] text-white shadow-sm'
                  : 'bg-slate-200 text-slate-600 hover:bg-slate-200'
                  }`}
              >
                {filter === 'Pending Followup' ? 'Pending' : filter}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Active Sessions */}
      {currentUserLocks.length > 0 && (
        <div className="px-6 py-2 shrink-0">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-2">
            <h3 className="text-[12px] font-semibold text-amber-700 mb-1.5 flex items-center gap-1">
              <Lock size={10} />
              Your Active Sessions ({currentUserLocks.length})
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {currentUserLocks.map(lock => (
                <div key={lock.id} className="bg-white rounded-lg px-2 py-1 flex items-center space-x-1.5 shadow-sm border border-amber-200">
                  <Lock className="h-3.5 w-3.5 text-amber-600" />
                  <span className="text-[12px] font-medium text-gray-700 truncate max-w-[120px]">{lock.patient_name}</span>
                  <button
                    onClick={() => {
                      setSelectedVisit(lock);
                      setShowActionPopup(true);
                    }}
                    className="text-amber-600 hover:text-amber-700 text-[12px] font-semibold"
                  >
                    Resume
                  </button>
                  <button onClick={() => handleUnlock(lock.id)} className="text-red-600 hover:text-red-800 text-[12px] font-semibold">Release</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Error messages */}
      {error && (
        <div className="px-6 py-1 shrink-0">
          <div className="p-2 bg-red-50 text-red-800 rounded-lg text-xs flex items-center justify-between">
            <span>{error}</span>
            <button onClick={() => setError('')} className="text-red-600 hover:text-red-800">×</button>
          </div>
        </div>
      )}

      {connectionError && !isConnected && (
        <div className="px-6 py-1 shrink-0">
          <div className="p-2 bg-yellow-50 text-yellow-800 rounded-lg text-xs flex items-center gap-2">
            <AlertCircle size={12} />
            <span>WebSocket connection issue: {connectionError}. Using polling mode.</span>
          </div>
        </div>
      )}

      {/* Main content */}
      <div className="flex-1 overflow-hidden px-6 pb-6">
        <div className="h-full flex flex-col overflow-hidden bg-white border border-slate-200 rounded-lg shadow-sm">
          <div className="flex-1 overflow-auto">
            <table className="w-full text-md">
              <thead className="sticky top-0 bg-slate-600 border-b border-slate-600 z-10">
                <tr className="text-[12px] text-slate-50 font-black tracking-wider uppercase">
                  <th className="p-3 text-left">Patient</th>
                  <th className="p-3 text-right">Action</th>
                  <th className="p-3 text-left">Origin</th>
                  <th className="p-3 text-left">Location</th>
                  <th className="p-3 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {currentVisits.length === 0 ? (
                  <tr>
                    <td colSpan="5" className="p-20 text-center text-md text-slate-400">
                      <Activity size={32} className="mx-auto mb-2 text-slate-300" />
                      No visits found
                    </td>
                  </tr>
                ) : (
                  currentVisits.map((visit) => {
                    const isLocked = lockedVisits.has(visit.id);
                    const isMyLock = currentUserLocks.some(lock => lock.id === visit.id);
                    const isLockedByOther = isLocked && !isMyLock;
                    const isHighlighted = highlightedRow === visit.id;
                    const isNewRecord = visit._isNew === true;
                    const isCompleted = visit.patient_status === 'Completed';

                    const isCallDisabled = isLockedByOther || callingInProgress || isCompleted || (hasActiveSession && !isMyLock);

                    return (
                      <tr
                        key={visit.id}
                        id={`visit-record-${visit.id}`}
                        className={`hover:bg-slate-200 transition-colors duration-150
                          ${isLockedByOther ? 'opacity-60 bg-slate-50' : ''}
                          ${isHighlighted ? 'highlight-row' : ''}
                          ${isNewRecord ? 'bg-blue-50/30 animate-fadeIn' : ''}
                          ${isCompleted ? 'bg-emerald-50/30' : ''}
                          ${hasActiveSession && !isMyLock ? 'opacity-50' : ''}
                        `}
                      >
                        <td className="p-3 align-top">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">{visit.patient_name}</span>
                            {isNewRecord && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded-full text-[12px] font-bold uppercase animate-pulse">
                                <Zap size={8} />
                                New
                              </span>
                            )}
                            {isCompleted && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-[12px] font-bold">
                                <CheckCircle size={10} />
                                Done
                              </span>
                            )}
                            {isMyLock && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded-full text-[12px] font-bold animate-pulse">
                                <Lock size={8} />
                                Your Call
                              </span>
                            )}
                          </div>
                          <div className="text-[12px] text-slate-400 flex items-center gap-1 mt-0.5">
                            <Calendar size={12} /> {formatBirthdate(visit.patient_birthdate)}
                          </div>
                        </td>

                        <td className="p-3 text-right align-top w-2">
                          <button
                            onClick={() => handleStartCall(visit)}
                            disabled={isCallDisabled}
                            className={`px-2.5 py-1 rounded-lg font-bold text-[12px] inline-flex items-center gap-1 shadow-sm transition-all ${
                              isCompleted
                                ? 'bg-gray-300 text-gray-500 cursor-not-allowed opacity-60'
                                : isMyLock
                                  ? 'bg-amber-500 hover:bg-amber-600 text-white'
                                  : isLockedByOther
                                    ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                    : hasActiveSession
                                      ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                      : 'bg-[#3a8eed] hover:bg-[#3a8eed] text-white'
                            }`}
                            title={
                              isCompleted
                                ? 'Visit already completed'
                                : isLockedByOther
                                  ? `Locked by ${visit.locked_by_agent_name || 'another agent'}`
                                  : isMyLock
                                    ? 'Resume this call'
                                    : hasActiveSession
                                      ? 'You have an active call. Complete it first.'
                                      : 'Start call'
                            }
                          >
                            {isCompleted ? (
                              <CheckCircle size={14} />
                            ) : (
                              <Phone size={14} />
                            )}
                            {isCompleted ? 'Done' : isMyLock ? 'Resume' : 'Call'}
                          </button>
                        </td>

                        <td className="p-3 align-top">
                          <div className="flex items-center gap-1">
                            <Stethoscope size={11} className="text-blue-500" />
                            <span className="text-md">{visit.requesting_practitioner_name?.substring(0, 25) || 'N/A'}</span>
                          </div>
                          <div className="text-[12px] text-slate-400 mt-0.5">{formatCreatedTime(visit.metabase_created_time)}</div>
                          <div className="text-[12px] text-slate-400 font-mono mt-0.5">ID: {visit.id.slice(-12)}</div>
                        </td>
                        <td className="p-3 align-top">
                          <div className="flex items-center gap-1">
                            <MapPin size={12} className="text-slate-400" />
                            <span>{visit.patient_address_city?.substring(0, 20) || 'N/A'}</span>
                          </div>
                        </td>
                        <td className="p-3 align-top">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className={`px-1.5 py-0.5 rounded text-[12px] font-bold uppercase ${getStatusColor(visit.patient_status)}`}>
                              {visit.patient_status === 'Pending Followup' ? 'Pending' : visit.patient_status}
                            </span>
                            {visit.remarks && (
                              <button onClick={() => { setSelectedRemarks(visit.remarks); setSelectedPatientName(visit.patient_name); }}
                                className="p-0.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded transition"
                                title="View remarks">
                                <Clipboard size={20} />
                              </button>
                            )}
                          </div>
                          {visit.agent_status === 'Ongoing' && !isCompleted && (
                            <div className="mt-1.5">
                              {isMyLock ? (
                                <span className="inline-flex items-center gap-1 text-[8px] font-bold text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded">
                                  <Lock size={8} /> Your active call
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[8px] font-bold text-red-500 bg-red-50 px-1.5 py-0.5 rounded">
                                  <Lock size={8} /> Locked by {visit.locked_by_agent_name?.split(' ')[0] || 'Agent'}
                                </span>
                              )}
                            </div>
                          )}
                          {isCompleted && (
                            <div className="mt-1.5">
                              <span className="inline-flex items-center gap-1 text-[8px] font-bold text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded">
                                <CheckCircle size={8} /> Completed
                              </span>
                            </div>
                          )}
                          {hasActiveSession && !isMyLock && !isCompleted && (
                            <div className="mt-1.5">
                              <span className="inline-flex items-center gap-1 text-[8px] font-bold text-amber-500 bg-amber-50 px-1.5 py-0.5 rounded">
                                <Lock size={8} /> Waiting for your active call to complete
                              </span>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {filteredVisits.length > 0 && (
            <div className="border-t border-slate-200 px-3 py-3 bg-gray-50 shrink-0">
              <div className="flex items-center justify-between">
                <div className="text-[12px] text-slate-500">
                  Showing {startIndex + 1} to {Math.min(endIndex, filteredVisits.length)} of {filteredVisits.length} entries
                </div>
                <div className="flex items-center gap-1">
                  <button onClick={() => goToPage(currentPage - 1)} disabled={currentPage === 1}
                    className="p-1 rounded hover:bg-slate-100 disabled:opacity-40 transition">
                    <ChevronLeft size={14} />
                  </button>
                  <div className="flex items-center gap-1 ">
                    {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                      let pageNum = totalPages <= 5 ? i + 1 : currentPage <= 3 ? i + 1 : currentPage >= totalPages - 2 ? totalPages - 4 + i : currentPage - 2 + i;
                      return (
                        <button key={pageNum} onClick={() => goToPage(pageNum)}
                          className={`min-w-[24px] h-8 px-3 rounded text-[12px] font-medium transition ${currentPage === pageNum ? 'bg-[#0667d4] text-white' : 'text-slate-600 hover:bg-slate-100'
                            }`}>
                          {pageNum}
                        </button>
                      );
                    })}
                  </div>
                  <button onClick={() => goToPage(currentPage + 1)} disabled={currentPage === totalPages}
                    className="p-1 rounded hover:bg-slate-100 disabled:opacity-40 transition">
                    <ChevronRight size={24} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Action Popup */}
      {showActionPopup && selectedVisit && (
        <ActionPopup
          visit={selectedVisit}
          onClose={() => {
            setShowActionPopup(false);
            setSelectedVisit(null);
          }}
          onSave={handleSaveAndRelease}
          onUnlock={handleUnlock}
          user={user}
          isConnected={isConnected}
          sendMessage={sendMessage}
          saving={saving}
        />
      )}

      {toast && (
        <div
          className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-4 rounded-lg shadow-lg text-white animate-fadeIn ${toast.type === "error"
            ? "bg-red-500"
            : toast.type === "success"
              ? "bg-green-500"
              : toast.type === "warning"
                ? "bg-orange-500"
                : "bg-blue-500"
            }`}
        >
          {toast.message}
        </div>
      )}

      {/* Remarks Modal */}
      {selectedRemarks && (
        <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-white rounded-xl shadow-xl">
            <div className="flex items-center justify-between p-3 border-b">
              <div className="flex items-center gap-2">
                <MessageSquare size={24} className="text-blue-600" />
                <h3 className="font-semibold text-md">Notes for {selectedPatientName}</h3>
              </div>
              <button onClick={() => setSelectedRemarks(null)} className="text-slate-400 hover:text-slate-600 p-1 rounded hover:bg-slate-100">
                <X size={24} />
              </button>
            </div>
            <div className="p-4">
              <p className="text-md text-slate-600 whitespace-pre-wrap bg-slate-50 p-3 rounded-lg max-h-60 overflow-y-auto">
                {selectedRemarks}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

Visits.displayName = 'Visits';

export default Visits;