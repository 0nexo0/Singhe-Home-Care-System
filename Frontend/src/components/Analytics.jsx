// frontend/src/components/Analytics.jsx - ENHANCED WITH ADVANCED FILTERING
import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  AreaChart,
  Area,
  ComposedChart,
} from "recharts";
import {
  TrendingUp,
  TrendingDown,
  Activity,
  Users,
  Phone,
  MapPin,
  Clock,
  Award,
  Calendar,
  Download,
  RefreshCw,
  AlertCircle,
  BarChart3,
  ArrowUpRight,
  ArrowDownRight,
  Target,
  Globe,
  Star,
  UserCheck,
  Wifi,
  WifiOff,
  Zap,
  Crown,
  Briefcase,
  Filter,
  Search,
  ChevronDown,
  ChevronUp,
  Eye,
  FileSpreadsheet,
  X,
  Calendar as CalendarIcon,
  User,
  CheckCircle,
  XCircle,
  Clock as ClockIcon,
  Sliders,
  FilterX,
  Printer,
  Mail,
  Share2,
} from "lucide-react";
import api from "../services/api";
import { useWebSocket } from "../hooks/useWebSocket";
import { useAuth } from "../contexts/AuthContext";
import * as XLSX from "xlsx";
import {
  format,
  parseISO,
  startOfDay,
  endOfDay,
  subDays,
  isWithinInterval,
} from "date-fns";

// ==================== FILTER CONFIGURATION ====================

const FILTER_CONFIG = {
  statuses: [
    "All",
    "New",
    "Pending Followup",
    "Completed",
    "Unreachable",
    "Line Busy",
  ],
  dateRanges: [
    { label: "Today", value: "today" },
    { label: "Yesterday", value: "yesterday" },
    { label: "Last 7 Days", value: "last7" },
    { label: "Last 30 Days", value: "last30" },
    { label: "Last 90 Days", value: "last90" },
    { label: "Custom Range", value: "custom" },
  ],
  roles: ["All", "admin", "marketing_agent", "agent"],
  sortOptions: [
    { label: "Completion Rate (High to Low)", value: "completion_rate_desc" },
    { label: "Completion Rate (Low to High)", value: "completion_rate_asc" },
    { label: "Total Calls (Most)", value: "total_calls_desc" },
    { label: "Total Calls (Least)", value: "total_calls_asc" },
    { label: "Completed Calls (Most)", value: "completed_calls_desc" },
    { label: "Completed Calls (Least)", value: "completed_calls_asc" },
    { label: "Pending Calls (Most)", value: "pending_calls_desc" },
    { label: "Agent Name (A-Z)", value: "name_asc" },
    { label: "Agent Name (Z-A)", value: "name_desc" },
  ],
};

// A single source of truth for "what do the filters look like with nothing
// customized" -- used both for the initial state and for Reset, so the two
// can never drift out of sync with each other.
const getDefaultFilters = () => ({
  status: "All",
  agent_id: "",
  agent_role: "All",
  city: "All",
  start_date: format(subDays(new Date(), 29), "yyyy-MM-dd"),
  end_date: format(new Date(), "yyyy-MM-dd"),
  search: "",
  sort_by: "completion_rate_desc",
  min_completion_rate: "",
  max_completion_rate: "",
  show_only_active: false,
});

// ==================== ADVANCED FILTER PANEL ====================

const AdvancedFilterPanel = ({
  filters,
  onFilterChange,
  onApply,
  onReset,
  onExportFiltered,
  isExporting,
  totalFiltered,
  isOpen,
  onToggle,
  agentOptions = [],
  cityOptions = [],
}) => {
  const [localFilters, setLocalFilters] = useState(filters);
  const [dateRangePreset, setDateRangePreset] = useState("last30");

  // Keep the badge/subtitle date text accurate on first mount too.
  const dateRangeLabel =
    localFilters.start_date && localFilters.end_date
      ? `${localFilters.start_date} → ${localFilters.end_date}`
      : "All time";

  // Update local filters when parent filters change
  useEffect(() => {
    setLocalFilters(filters);
  }, [filters]);

  const handleFilterChange = (key, value) => {
    setLocalFilters((prev) => ({ ...prev, [key]: value }));
  };

  const handleDateRangePreset = (preset) => {
    setDateRangePreset(preset);
    const now = new Date();
    let startDate = "";
    let endDate = format(now, "yyyy-MM-dd");

    switch (preset) {
      case "today":
        startDate = format(now, "yyyy-MM-dd");
        break;
      case "yesterday": {
        // Braced: a bare `const` here is scoped to the entire switch
        // block, so every other case sat in its temporal dead zone.
        const yesterday = subDays(now, 1);
        startDate = format(yesterday, "yyyy-MM-dd");
        endDate = format(yesterday, "yyyy-MM-dd");
        break;
      }
      case "last7":
        startDate = format(subDays(now, 7), "yyyy-MM-dd");
        break;
      case "last30":
        startDate = format(subDays(now, 30), "yyyy-MM-dd");
        break;
      case "last90":
        startDate = format(subDays(now, 90), "yyyy-MM-dd");
        break;
      case "custom":
        // Don't auto-set custom range
        return;
      default:
        startDate = format(subDays(now, 30), "yyyy-MM-dd");
    }

    setLocalFilters((prev) => ({
      ...prev,
      start_date: startDate,
      end_date: endDate,
    }));
  };

  const handleApply = () => {
    onFilterChange(localFilters);
    onApply();
  };

  const handleReset = () => {
    const defaultFilters = getDefaultFilters();
    setLocalFilters(defaultFilters);
    setDateRangePreset("last30");
    onFilterChange(defaultFilters);
    onReset();
  };

  // Date range is always "set" to something (it defaults to Last 30 Days
  // rather than an empty state), so it's shown as its own persistent
  // control rather than counted as an "extra" active filter here.
  const hasActiveFilters = () => {
    const {
      status,
      agent_id,
      agent_role,
      city,
      search,
      min_completion_rate,
      max_completion_rate,
      show_only_active,
    } = localFilters;
    return (
      status !== "All" ||
      agent_id !== "" ||
      agent_role !== "All" ||
      (city && city !== "All") ||
      search !== "" ||
      min_completion_rate !== "" ||
      max_completion_rate !== "" ||
      show_only_active
    );
  };

  const activeFilterCount = () => {
    let count = 0;
    if (localFilters.status !== "All") count++;
    if (localFilters.agent_id !== "") count++;
    if (localFilters.agent_role !== "All") count++;
    if (localFilters.city && localFilters.city !== "All") count++;
    if (localFilters.search !== "") count++;
    if (localFilters.min_completion_rate !== "") count++;
    if (localFilters.max_completion_rate !== "") count++;
    if (localFilters.show_only_active) count++;
    return count;
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
      {/* Filter Header */}
      <div
        className="flex items-center justify-between p-4 cursor-pointer hover:bg-gray-50 transition-colors"
        onClick={onToggle}
      >
        <div className="flex items-center gap-3">
          <div className="p-2 bg-blue-100 rounded-lg">
            <Sliders size={18} className="text-blue-600" />
          </div>
          <div>
            <h3 className="font-semibold text-gray-900">Advanced Filters</h3>
            <p className="text-xs text-gray-500">
              {dateRangeLabel}
              {hasActiveFilters() &&
                ` · ${activeFilterCount()} more filter(s) active`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {hasActiveFilters() && (
            <span className="px-2 py-0.5 bg-blue-100 text-blue-700 text-xs font-bold rounded-full">
              {activeFilterCount()}
            </span>
          )}
          <ChevronDown
            size={20}
            className={`text-gray-400 transition-transform duration-300 ${isOpen ? "rotate-180" : ""}`}
          />
        </div>
      </div>

      {/* Filter Body */}
      {isOpen && (
        <div className="p-4 border-t border-gray-200 bg-gray-50/50 animate-slideDown">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Date Range Presets */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Date Range
              </label>
              <select
                value={dateRangePreset}
                onChange={(e) => handleDateRangePreset(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              >
                {FILTER_CONFIG.dateRanges.map((range) => (
                  <option key={range.value} value={range.value}>
                    {range.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Start Date */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Start Date
              </label>
              <input
                type="date"
                value={localFilters.start_date}
                onChange={(e) =>
                  handleFilterChange("start_date", e.target.value)
                }
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              />
            </div>

            {/* End Date */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                End Date
              </label>
              <input
                type="date"
                value={localFilters.end_date}
                onChange={(e) => handleFilterChange("end_date", e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              />
            </div>

            {/* Status Filter */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Status
              </label>
              <select
                value={localFilters.status}
                onChange={(e) => handleFilterChange("status", e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              >
                {FILTER_CONFIG.statuses.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </div>

            {/* Agent Role */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Agent Role
              </label>
              <select
                value={localFilters.agent_role}
                onChange={(e) =>
                  handleFilterChange("agent_role", e.target.value)
                }
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              >
                {FILTER_CONFIG.roles.map((role) => (
                  <option key={role} value={role}>
                    {role === "All"
                      ? "All Roles"
                      : role.replace("_", " ").toUpperCase()}
                  </option>
                ))}
              </select>
            </div>

            {/* Agent (real dropdown, drives every chart + table on the page) */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Agent
              </label>
              <select
                value={localFilters.agent_id}
                onChange={(e) => handleFilterChange("agent_id", e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              >
                <option value="">All Agents</option>
                {agentOptions.map((agent) => (
                  <option key={agent.agent_id} value={agent.agent_id}>
                    {agent.agent_name}
                    {agent.is_active === false ? " (inactive)" : ""}
                  </option>
                ))}
              </select>
            </div>

            {/* City -- filters every chart + table to one patient city */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                City
              </label>
              <select
                value={localFilters.city}
                onChange={(e) => handleFilterChange("city", e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              >
                <option value="All">All Cities</option>
                {cityOptions.map((city) => (
                  <option key={city} value={city}>
                    {city}
                  </option>
                ))}
              </select>
            </div>

            {/* Search */}
            <div className="md:col-span-2 lg:col-span-1">
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Search
              </label>
              <div className="relative">
                <Search
                  size={16}
                  className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400"
                />
                <input
                  type="text"
                  placeholder="Search by patient or agent..."
                  value={localFilters.search}
                  onChange={(e) => handleFilterChange("search", e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
                />
              </div>
            </div>

            {/* Min Completion Rate */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Min Completion Rate (%)
              </label>
              <input
                type="number"
                min="0"
                max="100"
                placeholder="e.g. 50"
                value={localFilters.min_completion_rate}
                onChange={(e) =>
                  handleFilterChange("min_completion_rate", e.target.value)
                }
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              />
            </div>

            {/* Max Completion Rate */}
            <div>
              <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                Max Completion Rate (%)
              </label>
              <input
                type="number"
                min="0"
                max="100"
                placeholder="e.g. 90"
                value={localFilters.max_completion_rate}
                onChange={(e) =>
                  handleFilterChange("max_completion_rate", e.target.value)
                }
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
              />
            </div>

            {/* Show Only Active */}
            <div className="flex items-end">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={localFilters.show_only_active}
                  onChange={(e) =>
                    handleFilterChange("show_only_active", e.target.checked)
                  }
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <span className="text-sm text-gray-700">
                  Show only active agents
                </span>
              </label>
            </div>
          </div>

          {/* Sort Options */}
          <div className="mt-4 pt-4 border-t border-gray-200">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 uppercase tracking-wider mb-1.5">
                  Sort By
                </label>
                <select
                  value={localFilters.sort_by}
                  onChange={(e) =>
                    handleFilterChange("sort_by", e.target.value)
                  }
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition bg-white"
                >
                  {FILTER_CONFIG.sortOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Active Filters Summary */}
              <div className="flex items-end justify-between gap-2">
                <div className="flex-1">
                  {hasActiveFilters() && (
                    <div className="flex flex-wrap gap-1">
                      <span className="text-xs text-gray-500 mr-1">
                        Active:
                      </span>
                      {localFilters.status !== "All" && (
                        <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">
                          Status: {localFilters.status}
                        </span>
                      )}
                      {localFilters.agent_role !== "All" && (
                        <span className="text-xs bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">
                          Role: {localFilters.agent_role}
                        </span>
                      )}
                      {localFilters.agent_id && (
                        <span className="text-xs bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full">
                          Agent:{" "}
                          {agentOptions.find(
                            (a) =>
                              String(a.agent_id) ===
                              String(localFilters.agent_id),
                          )?.agent_name || localFilters.agent_id}
                        </span>
                      )}
                      {localFilters.city && localFilters.city !== "All" && (
                        <span className="text-xs bg-teal-100 text-teal-700 px-2 py-0.5 rounded-full">
                          City: {localFilters.city}
                        </span>
                      )}
                      {localFilters.min_completion_rate && (
                        <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">
                          Min: {localFilters.min_completion_rate}%
                        </span>
                      )}
                      {localFilters.max_completion_rate && (
                        <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">
                          Max: {localFilters.max_completion_rate}%
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="mt-4 pt-4 border-t border-gray-200 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm text-gray-500">
              {totalFiltered > 0 && (
                <span className="font-medium text-gray-700">
                  {totalFiltered} result{totalFiltered !== 1 ? "s" : ""} found
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={handleReset}
                className="px-4 py-2 text-sm border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition flex items-center gap-2"
              >
                <FilterX size={16} />
                Reset All
              </button>
              <button
                onClick={handleApply}
                className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition flex items-center gap-2 shadow-sm"
              >
                <Filter size={16} />
                Apply Filters
              </button>
              <button
                onClick={onExportFiltered}
                disabled={isExporting || totalFiltered === 0}
                className="px-4 py-2 text-sm bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition flex items-center gap-2 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <FileSpreadsheet size={16} />
                {isExporting ? "Exporting..." : `Export (${totalFiltered})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ==================== MAIN ANALYTICS COMPONENT ====================

const Analytics = () => {
  const { user } = useAuth();
  const {
    isConnected,
    lastMessage,
    sendMessage,
    connectionError,
    totalConnected,
  } = useWebSocket(true);

  // ===== STATE =====
  const [loading, setLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);

  // ===== DATA STATE =====
  const [summary, setSummary] = useState(null);
  const [dailyTrend, setDailyTrend] = useState([]);
  const [statusDistribution, setStatusDistribution] = useState([]);
  const [hourlyActivity, setHourlyActivity] = useState([]);
  const [topCities, setTopCities] = useState([]);
  const [topPractitioners, setTopPractitioners] = useState([]);
  const [weeklySummary, setWeeklySummary] = useState([]);
  const [agentPerformance, setAgentPerformance] = useState([]);
  const [agentSummary, setAgentSummary] = useState(null);
  const [agentLeaderboard, setAgentLeaderboard] = useState([]);
  const [realtime, setRealtime] = useState(null);

  // ===== FILTER STATE =====
  // This is now the single source of truth for date range / agent / city
  // scoping across the entire page -- every chart and table below reads
  // from it instead of each keeping its own separate range.
  const [filters, setFilters] = useState(getDefaultFilters);
  const [filterOptions, setFilterOptions] = useState({
    agents: [],
    cities: [],
  });

  const [filteredData, setFilteredData] = useState([]);
  const [filteredCount, setFilteredCount] = useState(0);

  // ===== UI STATE =====
  const [selectedMetric, setSelectedMetric] = useState("volume");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [liveUpdatesEnabled, setLiveUpdatesEnabled] = useState(true);
  const [lastWebSocketUpdate, setLastWebSocketUpdate] = useState(null);
  const [expandedAgent, setExpandedAgent] = useState(null);
  const [agentSearchTerm, setAgentSearchTerm] = useState("");
  const [agentSortBy, setAgentSortBy] = useState("completion_rate");

  const COLORS = {
    New: "#3B82F6",
    "Pending Followup": "#F59E0B",
    Completed: "#10B981",
    Unreachable: "#EF4444",
    "Line Busy": "#6B7280",
  };

  // ==================== DATA FETCHING ====================

  // Builds the query string every chart/table endpoint shares: start_date,
  // end_date, agent_id, city. Endpoints that don't use a particular param
  // (e.g. /top-cities ignores city) simply ignore the extra key.
  const buildFilterParams = useCallback(
    (overrides = {}) => {
      const f = { ...filters, ...overrides };
      const params = new URLSearchParams();
      if (f.start_date) params.set("start_date", f.start_date);
      if (f.end_date) params.set("end_date", f.end_date);
      if (f.agent_id) params.set("agent_id", f.agent_id);
      if (f.city && f.city !== "All") params.set("city", f.city);
      return params;
    },
    [filters],
  );

  const fetchFilterOptions = useCallback(async () => {
    try {
      const response = await api.get("/analytics/filter-options");
      setFilterOptions(response.data);
    } catch (err) {
      console.error("Failed to fetch filter options:", err);
    }
  }, []);

  const fetchSummary = useCallback(async () => {
    try {
      const response = await api.get(
        `/analytics/summary?${buildFilterParams().toString()}`,
      );
      setSummary(response.data);
    } catch (err) {
      console.error("Failed to fetch summary:", err);
    }
  }, [buildFilterParams]);

  const fetchDailyTrend = useCallback(async () => {
    try {
      const response = await api.get(
        `/analytics/daily-trend?${buildFilterParams().toString()}`,
      );
      setDailyTrend(response.data);
    } catch (err) {
      console.error("Failed to fetch daily trend:", err);
    }
  }, [buildFilterParams]);

  const fetchStatusDistribution = useCallback(async () => {
    try {
      const response = await api.get(
        `/analytics/status-distribution?${buildFilterParams().toString()}`,
      );
      setStatusDistribution(response.data);
    } catch (err) {
      console.error("Failed to fetch status distribution:", err);
    }
  }, [buildFilterParams]);

  const fetchHourlyActivity = useCallback(async () => {
    try {
      const response = await api.get(
        `/analytics/hourly-activity?${buildFilterParams().toString()}`,
      );
      setHourlyActivity(response.data);
    } catch (err) {
      console.error("Failed to fetch hourly activity:", err);
    }
  }, [buildFilterParams]);

  const fetchTopCities = useCallback(async () => {
    try {
      const params = buildFilterParams();
      params.set("limit", "10");
      const response = await api.get(
        `/analytics/top-cities?${params.toString()}`,
      );
      setTopCities(response.data);
    } catch (err) {
      console.error("Failed to fetch top cities:", err);
    }
  }, [buildFilterParams]);

  const fetchTopPractitioners = useCallback(async () => {
    try {
      const params = buildFilterParams();
      params.set("limit", "10");
      const response = await api.get(
        `/analytics/top-practitioners?${params.toString()}`,
      );
      setTopPractitioners(response.data);
    } catch (err) {
      console.error("Failed to fetch top practitioners:", err);
    }
  }, [buildFilterParams]);

  const fetchWeeklySummary = useCallback(async () => {
    try {
      // Always a fixed rolling 7-day window by design -- only agent/city apply.
      const params = new URLSearchParams();
      if (filters.agent_id) params.set("agent_id", filters.agent_id);
      if (filters.city && filters.city !== "All")
        params.set("city", filters.city);
      const response = await api.get(
        `/analytics/weekly-summary?${params.toString()}`,
      );
      setWeeklySummary(response.data);
    } catch (err) {
      console.error("Failed to fetch weekly summary:", err);
    }
  }, [filters.agent_id, filters.city]);

  const fetchAgentPerformance = useCallback(async () => {
    try {
      const response = await api.get(
        `/analytics/agents?${buildFilterParams().toString()}`,
      );
      // Setting agentPerformance is enough: the effect below re-runs
      // applyFilters whenever it changes. Calling applyFilters here as well
      // duplicated that work through the copy captured when this callback was
      // memoized, which is a render behind once filters change.
      setAgentPerformance(response.data);
    } catch (err) {
      console.error("Failed to fetch agent performance:", err);
      setAgentPerformance([]);
      setFilteredData([]);
      setFilteredCount(0);
    }
  }, [buildFilterParams]);

  const fetchAgentSummary = useCallback(async () => {
    try {
      const response = await api.get(
        `/analytics/agents/summary?${buildFilterParams().toString()}`,
      );
      setAgentSummary(response.data);
    } catch (err) {
      console.error("Failed to fetch agent summary:", err);
      setAgentSummary({
        total_agents: 0,
        active_agents: 0,
        total_calls: 0,
        completed_calls: 0,
        pending_calls: 0,
        unreachable_calls: 0,
        line_busy_calls: 0,
        overall_completion_rate: 0,
        agent_stats: [],
      });
    }
  }, [buildFilterParams]);

  const fetchAgentLeaderboard = useCallback(async () => {
    try {
      const params = buildFilterParams();
      params.set("metric", agentSortBy);
      const response = await api.get(
        `/analytics/agents/leaderboard?${params.toString()}`,
      );
      setAgentLeaderboard(response.data.leaderboard || []);
    } catch (err) {
      console.error("Failed to fetch agent leaderboard:", err);
    }
  }, [buildFilterParams, agentSortBy]);

  const fetchRealtime = useCallback(async () => {
    try {
      const response = await api.get("/analytics/realtime");
      setRealtime({
        ...response.data,
        _isWebSocket: false,
      });
    } catch (err) {
      console.error("Failed to fetch realtime stats:", err);
    }
  }, []);

  const fetchAllData = useCallback(async () => {
    setLoading(true);
    await Promise.all([
      fetchSummary(),
      fetchDailyTrend(),
      fetchStatusDistribution(),
      fetchHourlyActivity(),
      fetchTopCities(),
      fetchTopPractitioners(),
      fetchWeeklySummary(),
      fetchAgentPerformance(),
      fetchAgentSummary(),
      fetchAgentLeaderboard(),
      fetchRealtime(),
    ]);
    setLoading(false);
  }, [
    fetchSummary,
    fetchDailyTrend,
    fetchStatusDistribution,
    fetchHourlyActivity,
    fetchTopCities,
    fetchTopPractitioners,
    fetchWeeklySummary,
    fetchAgentPerformance,
    fetchAgentSummary,
    fetchAgentLeaderboard,
    fetchRealtime,
  ]);

  // ==================== FILTERING LOGIC ====================

  const applyFilters = useCallback(
    (data) => {
      if (!data || data.length === 0) {
        setFilteredData([]);
        setFilteredCount(0);
        return;
      }

      let filtered = [...data];

      // Filter by status
      if (filters.status !== "All") {
        filtered = filtered.filter(
          (agent) =>
            agent.status_breakdown &&
            agent.status_breakdown[filters.status] > 0,
        );
      }

      // Filter by agent role
      if (filters.agent_role !== "All") {
        filtered = filtered.filter(
          (agent) => agent.agent_role === filters.agent_role,
        );
      }

      // Filter by agent ID or name
      if (filters.agent_id) {
        const searchTerm = filters.agent_id.toLowerCase();
        filtered = filtered.filter(
          (agent) =>
            agent.agent_name.toLowerCase().includes(searchTerm) ||
            String(agent.agent_id).includes(searchTerm),
        );
      }

      // Filter by search
      if (filters.search) {
        const searchTerm = filters.search.toLowerCase();
        filtered = filtered.filter(
          (agent) =>
            agent.agent_name.toLowerCase().includes(searchTerm) ||
            agent.agent_role.toLowerCase().includes(searchTerm) ||
            String(agent.agent_id).includes(searchTerm),
        );
      }

      // Filter by completion rate range
      if (filters.min_completion_rate) {
        const minRate = parseFloat(filters.min_completion_rate);
        filtered = filtered.filter((agent) => agent.completion_rate >= minRate);
      }
      if (filters.max_completion_rate) {
        const maxRate = parseFloat(filters.max_completion_rate);
        filtered = filtered.filter((agent) => agent.completion_rate <= maxRate);
      }

      // NOTE: date range is already applied server-side (every count in this
      // agent record is scoped to filters.start_date/end_date), so there's no
      // need to re-filter here. `last_active` reflects the agent's all-time
      // most recent activity, not activity within the selected range, so
      // filtering rows out based on it would incorrectly hide agents who were
      // genuinely active during the chosen window.

      // Filter active agents only
      if (filters.show_only_active) {
        filtered = filtered.filter(
          (agent) => agent.agent_status === "online" || agent.ongoing_calls > 0,
        );
      }

      // Apply sorting
      const sortBy = filters.sort_by || "completion_rate_desc";
      switch (sortBy) {
        case "completion_rate_desc":
          filtered.sort((a, b) => b.completion_rate - a.completion_rate);
          break;
        case "completion_rate_asc":
          filtered.sort((a, b) => a.completion_rate - b.completion_rate);
          break;
        case "total_calls_desc":
          filtered.sort((a, b) => b.total_calls - a.total_calls);
          break;
        case "total_calls_asc":
          filtered.sort((a, b) => a.total_calls - b.total_calls);
          break;
        case "completed_calls_desc":
          filtered.sort((a, b) => b.completed_calls - a.completed_calls);
          break;
        case "completed_calls_asc":
          filtered.sort((a, b) => a.completed_calls - b.completed_calls);
          break;
        case "pending_calls_desc":
          filtered.sort((a, b) => b.pending_calls - a.pending_calls);
          break;
        case "name_asc":
          filtered.sort((a, b) => a.agent_name.localeCompare(b.agent_name));
          break;
        case "name_desc":
          filtered.sort((a, b) => b.agent_name.localeCompare(a.agent_name));
          break;
        default:
          break;
      }

      setFilteredData(filtered);
      setFilteredCount(filtered.length);
    },
    [filters],
  );

  // Re-apply filters when agentPerformance or filters change
  useEffect(() => {
    applyFilters(agentPerformance);
  }, [agentPerformance, filters, applyFilters]);

  // ==================== ADVANCED EXCEL EXPORT WITH FILTERS ====================

  const exportFilteredData = useCallback(() => {
    if (filteredData.length === 0) {
      alert("No data to export. Please adjust your filters.");
      return;
    }

    setIsExporting(true);
    try {
      const wb = XLSX.utils.book_new();
      const now = new Date();

      // ===== SHEET 1: FILTERED AGENT PERFORMANCE =====
      const agentHeaders = [
        ["📊 FILTERED AGENT PERFORMANCE REPORT"],
        [""],
        ["┌─────────────────────────────────────────────────────────────────┐"],
        ["│                    FILTER SUMMARY                             │"],
        ["├─────────────────────────────────────────────────────────────────┤"],
        ["│ Filter                                        │ Value        │"],
        ["├─────────────────────────────────────────────────────────────────┤"],
        [`│ Status Filter                                │ ${filters.status}`],
        [
          `│ Agent Role Filter                            │ ${filters.agent_role}`,
        ],
        [
          `│ Agent Filter                                 │ ${filteredData[0] && filters.agent_id ? filterOptions.agents.find((a) => String(a.agent_id) === String(filters.agent_id))?.agent_name || filters.agent_id : "All Agents"}`,
        ],
        [
          `│ City Filter                                  │ ${filters.city && filters.city !== "All" ? filters.city : "All Cities"}`,
        ],
        [
          `│ Start Date                                   │ ${filters.start_date || "N/A"}`,
        ],
        [
          `│ End Date                                     │ ${filters.end_date || "N/A"}`,
        ],
        [
          `│ Min Completion Rate                          │ ${filters.min_completion_rate || "N/A"}%`,
        ],
        [
          `│ Max Completion Rate                          │ ${filters.max_completion_rate || "N/A"}%`,
        ],
        [
          `│ Show Only Active                             │ ${filters.show_only_active ? "Yes" : "No"}`,
        ],
        [`│ Sort By                                      │ ${filters.sort_by}`],
        ["├─────────────────────────────────────────────────────────────────┤"],
        [
          `│ Total Agents Found                           │ ${filteredData.length}`,
        ],
        ["└─────────────────────────────────────────────────────────────────┘"],
        [""],
        ["📋 AGENT PERFORMANCE DETAILS:"],
        [""],
        [
          "Rank",
          "Agent ID",
          "Agent Name",
          "Role",
          "Total Calls",
          "Completed",
          "Pending",
          "Unreachable",
          "Line Busy",
          "Completion Rate (%)",
          "Ongoing Calls",
          "Status",
          "Last Active",
        ],
      ];

      const agentRows = filteredData.map((agent, index) => [
        index + 1,
        agent.agent_id || "",
        agent.agent_name || "",
        agent.agent_role || "",
        agent.total_calls || 0,
        agent.completed_calls || 0,
        agent.pending_calls || 0,
        agent.unreachable_calls || 0,
        agent.line_busy_calls || 0,
        agent.completion_rate || 0,
        agent.ongoing_calls || 0,
        agent.agent_status || "idle",
        agent.last_active
          ? new Date(agent.last_active).toLocaleString()
          : "N/A",
      ]);

      const wsAgent = XLSX.utils.aoa_to_sheet([...agentHeaders, ...agentRows]);
      wsAgent["!cols"] = [
        { wch: 8 },
        { wch: 12 },
        { wch: 25 },
        { wch: 18 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 22 },
        { wch: 16 },
        { wch: 14 },
        { wch: 22 },
      ];
      XLSX.utils.book_append_sheet(wb, wsAgent, "Filtered Agents");

      // ===== SHEET 2: STATUS BREAKDOWN =====
      const statusData = [
        ["📊 STATUS BREAKDOWN FOR FILTERED AGENTS"],
        [""],
        [
          "Agent Name",
          "Completed",
          "Pending",
          "Unreachable",
          "Line Busy",
          "Total",
          "Completion Rate (%)",
        ],
      ];

      filteredData.forEach((agent) => {
        statusData.push([
          agent.agent_name || "",
          agent.completed_calls || 0,
          agent.pending_calls || 0,
          agent.unreachable_calls || 0,
          agent.line_busy_calls || 0,
          agent.total_calls || 0,
          agent.completion_rate || 0,
        ]);
      });

      const wsStatus = XLSX.utils.aoa_to_sheet(statusData);
      wsStatus["!cols"] = [
        { wch: 25 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 22 },
      ];
      XLSX.utils.book_append_sheet(wb, wsStatus, "Status Breakdown");

      // ===== SHEET 3: DAILY ACTIVITY FOR FILTERED AGENTS =====
      const dailyData = [
        ["📅 DAILY ACTIVITY SUMMARY"],
        [""],
        [
          "Date",
          "Total Calls",
          "Completed",
          "Pending",
          "Unreachable",
          "Line Busy",
        ],
      ];

      // Aggregate daily data from filtered agents
      const dailyAggregation = {};
      filteredData.forEach((agent) => {
        if (agent.daily_breakdown) {
          agent.daily_breakdown.forEach((day) => {
            if (!dailyAggregation[day.date]) {
              dailyAggregation[day.date] = {
                date: day.date,
                total: 0,
                completed: 0,
                pending: 0,
                unreachable: 0,
                line_busy: 0,
              };
            }
            dailyAggregation[day.date].completed += day.completed || 0;
            // Add other statuses if available in daily breakdown
          });
        }
      });

      Object.values(dailyAggregation).forEach((day) => {
        dailyData.push([
          day.date || "",
          day.total || 0,
          day.completed || 0,
          day.pending || 0,
          day.unreachable || 0,
          day.line_busy || 0,
        ]);
      });

      const wsDaily = XLSX.utils.aoa_to_sheet(dailyData);
      wsDaily["!cols"] = [
        { wch: 15 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
        { wch: 14 },
      ];
      XLSX.utils.book_append_sheet(wb, wsDaily, "Daily Activity");

      // ===== SHEET 4: COMPLETION RATE DISTRIBUTION =====
      const rateData = [
        ["📈 COMPLETION RATE DISTRIBUTION"],
        [""],
        ["Agent Name", "Completion Rate (%)", "Performance Level"],
      ];

      filteredData.forEach((agent) => {
        const rate = agent.completion_rate || 0;
        let level;
        if (rate >= 90) level = "🌟🌟🌟 Excellent";
        else if (rate >= 75) level = "🌟🌟 Good";
        else if (rate >= 50) level = "⭐ Fair";
        else level = "⚠️ Needs Improvement";

        rateData.push([agent.agent_name || "", rate, level]);
      });

      const wsRate = XLSX.utils.aoa_to_sheet(rateData);
      wsRate["!cols"] = [{ wch: 30 }, { wch: 22 }, { wch: 25 }];
      XLSX.utils.book_append_sheet(wb, wsRate, "Completion Distribution");

      // ===== SHEET 5: SUMMARY STATISTICS =====
      const totalCompleted = filteredData.reduce(
        (sum, a) => sum + (a.completed_calls || 0),
        0,
      );
      const totalCalls = filteredData.reduce(
        (sum, a) => sum + (a.total_calls || 0),
        0,
      );
      const avgCompletion =
        totalCalls > 0 ? (totalCompleted / totalCalls) * 100 : 0;
      const activeAgents = filteredData.filter(
        (a) => a.agent_status === "online",
      ).length;

      const summaryData = [
        ["📊 FILTERED DATA SUMMARY"],
        [""],
        ["Metric", "Value"],
        ["Total Agents", filteredData.length],
        ["Active Agents", activeAgents],
        ["Total Calls", totalCalls],
        ["Total Completed", totalCompleted],
        ["Overall Completion Rate", `${avgCompletion.toFixed(2)}%`],
        [""],
        ["Filter Applied", "Value"],
        ["Status Filter", filters.status],
        ["Role Filter", filters.agent_role],
        [
          "Date Range",
          `${filters.start_date || "N/A"} to ${filters.end_date || "N/A"}`,
        ],
        ["Min Completion Rate", `${filters.min_completion_rate || "N/A"}%`],
        ["Max Completion Rate", `${filters.max_completion_rate || "N/A"}%`],
        [""],
        ["Report Generated", now.toLocaleString()],
        ["User", user?.username || "N/A"],
      ];

      const wsSummary = XLSX.utils.aoa_to_sheet(summaryData);
      wsSummary["!cols"] = [{ wch: 30 }, { wch: 25 }];
      XLSX.utils.book_append_sheet(wb, wsSummary, "Summary");

      // ===== SHEET 6: RAW DATA =====
      const rawHeaders = [["📋 RAW DATA - ALL FIELDS"], [""]];
      const rawColumns = [
        "Agent ID",
        "Agent Name",
        "Role",
        "Total Calls",
        "Completed",
        "Pending",
        "Unreachable",
        "Line Busy",
        "Completion Rate (%)",
        "Ongoing Calls",
        "Status",
        "Last Active",
        "Assigned Calls",
        "Locked Calls",
      ];
      rawHeaders.push(rawColumns);

      filteredData.forEach((agent) => {
        rawHeaders.push([
          agent.agent_id || "",
          agent.agent_name || "",
          agent.agent_role || "",
          agent.total_calls || 0,
          agent.completed_calls || 0,
          agent.pending_calls || 0,
          agent.unreachable_calls || 0,
          agent.line_busy_calls || 0,
          agent.completion_rate || 0,
          agent.ongoing_calls || 0,
          agent.agent_status || "idle",
          agent.last_active
            ? new Date(agent.last_active).toLocaleString()
            : "N/A",
          agent.assigned_calls || 0,
          agent.locked_calls || 0,
        ]);
      });

      const wsRaw = XLSX.utils.aoa_to_sheet(rawHeaders);
      wsRaw["!cols"] = rawColumns.map(() => ({ wch: 18 }));
      XLSX.utils.book_append_sheet(wb, wsRaw, "Raw Data");

      // Generate filename with date and filter info
      const dateStr = format(now, "yyyy-MM-dd");
      const filterSuffix = filters.status !== "All" ? `_${filters.status}` : "";
      const roleSuffix =
        filters.agent_role !== "All" ? `_${filters.agent_role}` : "";
      const filename = `Analytics_Filtered_${dateStr}${filterSuffix}${roleSuffix}.xlsx`;

      XLSX.writeFile(wb, filename);
      console.log("✅ Filtered Excel export completed successfully");
    } catch (error) {
      console.error("Failed to export filtered data:", error);
      alert("Failed to export data. Please try again.");
    } finally {
      setIsExporting(false);
    }
  }, [filteredData, filters, user]);

  // ==================== WEBSOCKET HANDLERS ====================

  useEffect(() => {
    if (isConnected) {
      sendMessage({ type: "subscribe_analytics" });
    }
  }, [isConnected, sendMessage]);

  useEffect(() => {
    if (!lastMessage || !liveUpdatesEnabled) return;

    const { type, data } = lastMessage;

    switch (type) {
      case "ANALYTICS_UPDATE":
      case "REALTIME_STATS":
        setRealtime((prev) => ({
          ...prev,
          ...data,
          timestamp: data.timestamp || new Date().toISOString(),
          _isWebSocket: true,
        }));
        setLastWebSocketUpdate(new Date());
        break;

      case "AGENT_UPDATE":
        fetchAgentPerformance();
        fetchAgentSummary();
        break;

      case "VISIT_LOCKED":
      case "VISIT_UNLOCKED":
      case "VISIT_UPDATED":
        fetchRealtime();
        fetchAgentSummary();
        break;

      case "NEW_RECORDS":
        if (data.count > 0) {
          fetchAllData();
        }
        break;

      default:
        break;
    }
  }, [lastMessage, liveUpdatesEnabled]);

  // ==================== INITIAL LOAD ====================

  // Agent/city dropdown options only need to load once -- they don't
  // change as the person adjusts the date/agent/city filters.
  useEffect(() => {
    fetchFilterOptions();
  }, [fetchFilterOptions]);

  useEffect(() => {
    fetchAllData();

    const interval = setInterval(() => {
      if (!liveUpdatesEnabled || !isConnected) {
        fetchRealtime();
      }
    }, 30000);

    return () => clearInterval(interval);
  }, [fetchAllData, fetchRealtime, liveUpdatesEnabled, isConnected]);

  // ==================== MANUAL REFRESH ====================

  const refreshData = useCallback(async () => {
    setIsRefreshing(true);
    await fetchAllData();
    setIsRefreshing(false);
  }, [fetchAllData]);

  // ==================== HELPER FUNCTIONS ====================

  const getRoleColor = (role) => {
    switch (role) {
      case "admin":
        return "bg-purple-100 text-purple-800";
      case "marketing_agent":
        return "bg-blue-100 text-blue-800";
      default:
        return "bg-green-100 text-green-800";
    }
  };

  const getStatusColor = (rate) => {
    if (rate >= 80) return "text-emerald-600";
    if (rate >= 50) return "text-amber-600";
    return "text-red-600";
  };

  const getRoleIcon = (role) => {
    switch (role) {
      case "admin":
        return Crown;
      case "marketing_agent":
        return Star;
      default:
        return Briefcase;
    }
  };

  const getPerformanceLevel = (rate) => {
    if (rate >= 90)
      return { label: "Excellent", color: "text-emerald-600", emoji: "🌟🌟🌟" };
    if (rate >= 75)
      return { label: "Good", color: "text-blue-600", emoji: "🌟🌟" };
    if (rate >= 50)
      return { label: "Fair", color: "text-amber-600", emoji: "⭐" };
    return { label: "Needs Improvement", color: "text-red-600", emoji: "⚠️" };
  };

  // ==================== LOADING STATE ====================

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-gray-50">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-500">Loading analytics data...</p>
        </div>
      </div>
    );
  }

  // ==================== RENDER ====================

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      {/* ===== WEBSOCKET STATUS ===== */}
      <div className="fixed top-20 right-4 z-40 flex items-center gap-2">
        <div
          className={`flex items-center gap-2 px-3 py-1.5 rounded-full shadow-md ${
            isConnected
              ? "bg-green-100 text-green-700 border border-green-300"
              : "bg-red-100 text-red-700 border border-red-300"
          }`}
        >
          {isConnected ? (
            <Wifi size={14} className="animate-pulse" />
          ) : (
            <WifiOff size={14} />
          )}
          <span className="text-xs font-medium">
            {isConnected ? "Live Analytics" : "Polling Mode"}
          </span>
        </div>
        {lastWebSocketUpdate && isConnected && (
          <div className="text-[10px] text-gray-400 bg-white px-2 py-1 rounded-full shadow">
            Updated: {lastWebSocketUpdate.toLocaleTimeString()}
          </div>
        )}
      </div>

      {/* ===== HEADER ===== */}
      <div className="mb-6 flex flex-wrap justify-between items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            Analytics Dashboard
          </h1>
          <p className="text-gray-500 mt-1 flex items-center gap-2">
            <Activity size={16} />
            Comprehensive insights and performance metrics
            {isConnected && (
              <span className="inline-flex items-center gap-1 text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full">
                <Zap size={10} />
                Real-time
              </span>
            )}
            {filteredCount > 0 && filteredCount !== agentPerformance.length && (
              <span className="inline-flex items-center gap-1 text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">
                <Filter size={10} />
                {filteredCount} filtered
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-3 flex-wrap">
          <select
            value="__quick__"
            onChange={(e) => {
              const days = parseInt(e.target.value, 10);
              const today = new Date();
              setFilters((prev) => ({
                ...prev,
                start_date: format(subDays(today, days - 1), "yyyy-MM-dd"),
                end_date: format(today, "yyyy-MM-dd"),
              }));
            }}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            title="Quick date range (also adjustable, along with Agent and City, in Advanced Filters below)"
          >
            <option value="__quick__" disabled>
              Quick range…
            </option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={60}>Last 60 days</option>
            <option value={90}>Last 90 days</option>
          </select>

          <button
            onClick={() => setLiveUpdatesEnabled(!liveUpdatesEnabled)}
            className={`px-3 py-2 rounded-lg flex items-center gap-2 transition ${
              liveUpdatesEnabled
                ? "bg-blue-100 text-blue-700 border border-blue-300"
                : "bg-gray-100 text-gray-700"
            }`}
          >
            <Activity size={16} />
            <span className="text-sm">
              {liveUpdatesEnabled ? "Live: ON" : "Live: OFF"}
            </span>
          </button>

          <button
            onClick={refreshData}
            disabled={isRefreshing}
            className="bg-gray-100 text-gray-700 px-3 py-2 rounded-lg hover:bg-gray-200 flex items-center gap-2 disabled:opacity-50 transition"
          >
            <RefreshCw
              size={16}
              className={isRefreshing ? "animate-spin" : ""}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* ===== REAL-TIME STATS BANNER ===== */}
      {realtime && (
        <div
          className={`rounded-xl p-4 mb-6 text-white transition-all duration-500 ${
            realtime._isWebSocket
              ? "bg-gradient-to-r from-green-600 to-emerald-600 animate-pulse"
              : "bg-gradient-to-r from-blue-600 to-indigo-600"
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {realtime._isWebSocket ? (
                <Zap size={20} className="animate-pulse" />
              ) : (
                <Activity size={20} className="animate-pulse" />
              )}
              <span className="font-medium">
                {realtime._isWebSocket ? "Live Update" : "Live Updates"}
              </span>
              {realtime._isWebSocket && (
                <span className="text-xs bg-white/20 px-2 py-0.5 rounded-full">
                  REAL-TIME
                </span>
              )}
            </div>
            <span className="text-xs opacity-80">
              Last updated: {new Date(realtime.timestamp).toLocaleTimeString()}
              {realtime._isWebSocket && " (via WebSocket)"}
            </span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mt-3">
            <div>
              <p className="text-blue-100 text-xs">New (last hour)</p>
              <p className="text-2xl font-bold">
                {realtime.new_in_last_hour || 0}
              </p>
            </div>
            <div>
              <p className="text-blue-100 text-xs">Completed (last hour)</p>
              <p className="text-2xl font-bold">
                {realtime.completed_in_last_hour || 0}
              </p>
            </div>
            <div>
              <p className="text-blue-100 text-xs">Ongoing Calls</p>
              <p className="text-2xl font-bold">
                {realtime.ongoing_calls || 0}
              </p>
            </div>
            <div>
              <p className="text-blue-100 text-xs">Active Agents</p>
              <p className="text-2xl font-bold">
                {realtime.active_agents || 0}
              </p>
            </div>
            <div>
              <p className="text-blue-100 text-xs">Response Rate</p>
              <p className="text-2xl font-bold">
                {realtime.response_rate || 0}%
              </p>
            </div>
          </div>
          {realtime.top_agent && (
            <div className="mt-3 pt-3 border-t border-white/20 flex items-center gap-2">
              <Award size={16} />
              <span className="text-sm">
                Top Agent:{" "}
                <span className="font-bold">{realtime.top_agent.name}</span> (
                {realtime.top_agent.completed || 0} completed)
              </span>
            </div>
          )}
        </div>
      )}

      {/* ===== ADVANCED FILTER PANEL ===== */}
      {/* Scopes the Summary Stats, Charts, Agent Performance table, and Top
          Cities/Practitioners below by Date Range, Agent, and City. */}
      <div className="mb-6">
        <AdvancedFilterPanel
          filters={filters}
          onFilterChange={setFilters}
          onApply={() => applyFilters(agentPerformance)}
          onReset={() => {
            const defaults = getDefaultFilters();
            setFilters(defaults);
            setFilteredData(agentPerformance);
            setFilteredCount(agentPerformance.length);
          }}
          onExportFiltered={exportFilteredData}
          isExporting={isExporting}
          totalFiltered={filteredCount}
          isOpen={isFilterOpen}
          onToggle={() => setIsFilterOpen(!isFilterOpen)}
          agentOptions={filterOptions.agents}
          cityOptions={filterOptions.cities}
        />
      </div>

      {/* ===== SUMMARY STATS ===== */}
      {summary && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-200">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                  Total Visits
                </p>
                <p className="text-2xl font-bold text-gray-900 mt-1">
                  {summary.total_visits || 0}
                </p>
              </div>
              <div className="h-12 w-12 bg-blue-600 rounded-xl flex items-center justify-center shadow-lg">
                <Activity size={22} className="text-white" />
              </div>
            </div>
          </div>
          <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-200">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                  Completion Rate
                </p>
                <p className="text-2xl font-bold text-gray-900 mt-1">
                  {summary.completion_rate || 0}%
                </p>
              </div>
              <div className="h-12 w-12 bg-green-600 rounded-xl flex items-center justify-center shadow-lg">
                <Target size={22} className="text-white" />
              </div>
            </div>
          </div>
          <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-200">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                  Pending Rate
                </p>
                <p className="text-2xl font-bold text-gray-900 mt-1">
                  {summary.pending_rate || 0}%
                </p>
              </div>
              <div className="h-12 w-12 bg-amber-600 rounded-xl flex items-center justify-center shadow-lg">
                <Clock size={22} className="text-white" />
              </div>
            </div>
          </div>
          <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-200">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                  Active Agents
                </p>
                <p className="text-2xl font-bold text-gray-900 mt-1">
                  {summary.total_agents_active || 0}
                </p>
              </div>
              <div className="h-12 w-12 bg-purple-600 rounded-xl flex items-center justify-center shadow-lg">
                <Users size={22} className="text-white" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== CHARTS ===== */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6 mt-6">
        <div className="lg:col-span-2 bg-white rounded-xl shadow-sm p-5 border border-gray-200">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-gray-900">Daily Visit Trend</h3>
            <div className="flex gap-2">
              <button
                onClick={() => setSelectedMetric("volume")}
                className={`px-2 py-1 text-xs rounded transition ${
                  selectedMetric === "volume"
                    ? "bg-blue-600 text-white"
                    : "bg-gray-100 hover:bg-gray-200"
                }`}
              >
                Volume
              </button>
              <button
                onClick={() => setSelectedMetric("status")}
                className={`px-2 py-1 text-xs rounded transition ${
                  selectedMetric === "status"
                    ? "bg-blue-600 text-white"
                    : "bg-gray-100 hover:bg-gray-200"
                }`}
              >
                Status Breakdown
              </button>
            </div>
          </div>
          <ResponsiveContainer width="100%" height={350}>
            {selectedMetric === "volume" ? (
              <AreaChart data={dailyTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis dataKey="date" stroke="#9CA3AF" fontSize={12} />
                <YAxis stroke="#9CA3AF" fontSize={12} />
                <Tooltip />
                <Legend />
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
            ) : (
              <BarChart data={dailyTrend.slice(-14)}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis
                  dataKey="date"
                  angle={-45}
                  textAnchor="end"
                  height={60}
                  fontSize={10}
                />
                <YAxis stroke="#9CA3AF" fontSize={12} />
                <Tooltip />
                <Legend />
                <Bar dataKey="new" stackId="a" fill="#3B82F6" name="New" />
                <Bar
                  dataKey="pending"
                  stackId="a"
                  fill="#F59E0B"
                  name="Pending"
                />
                <Bar
                  dataKey="completed"
                  stackId="a"
                  fill="#10B981"
                  name="Completed"
                />
                <Bar
                  dataKey="unreachable"
                  stackId="a"
                  fill="#EF4444"
                  name="Unreachable"
                />
                <Bar
                  dataKey="line_busy"
                  stackId="a"
                  fill="#6B7280"
                  name="Line Busy"
                />
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>

        <div className="bg-white rounded-xl shadow-sm p-5 border border-gray-200">
          <h3 className="font-semibold text-gray-900 mb-4">
            Status Distribution
          </h3>
          <ResponsiveContainer width="100%" height={300}>
            <PieChart>
              <Pie
                data={statusDistribution}
                cx="50%"
                cy="50%"
                innerRadius={60}
                outerRadius={100}
                paddingAngle={5}
                dataKey="value"
                label={({ name, percent }) =>
                  `${name} ${(percent * 100).toFixed(0)}%`
                }
              >
                {statusDistribution.map((entry, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={entry.color || COLORS[entry.name]}
                  />
                ))}
              </Pie>
              <Tooltip />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* ===== HOURLY ACTIVITY & WEEKLY SUMMARY ===== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        <div className="bg-white rounded-xl shadow-sm p-5 border border-gray-200">
          <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Clock size={18} />
            Hourly Activity Distribution
          </h3>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={hourlyActivity}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
              <XAxis dataKey="label" stroke="#9CA3AF" fontSize={12} />
              <YAxis stroke="#9CA3AF" fontSize={12} />
              <Tooltip />
              <Bar dataKey="count" fill="#8B5CF6" radius={[4, 4, 0, 0]}>
                {hourlyActivity.map((entry, idx) => (
                  <Cell
                    key={idx}
                    fill={entry.count > 50 ? "#8B5CF6" : "#C4B5FD"}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          {summary && (
            <div className="mt-3 text-center text-sm text-gray-600">
              Peak hour:{" "}
              <span className="font-bold text-blue-600">
                {summary.busy_hour}:00
              </span>
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl shadow-sm p-5 border border-gray-200">
          <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Calendar size={18} />
            Weekly Performance
          </h3>
          <ResponsiveContainer width="100%" height={300}>
            <ComposedChart data={weeklySummary}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
              <XAxis dataKey="day" stroke="#9CA3AF" fontSize={12} />
              <YAxis yAxisId="left" stroke="#9CA3AF" fontSize={12} />
              <YAxis
                yAxisId="right"
                orientation="right"
                stroke="#10B981"
                fontSize={12}
              />
              <Tooltip />
              <Legend />
              <Bar
                yAxisId="left"
                dataKey="total"
                fill="#3B82F6"
                name="Total Visits"
              />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="completed"
                stroke="#10B981"
                name="Completed"
                strokeWidth={2}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* ===== FILTERED AGENT PERFORMANCE TABLE ===== */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden mb-6">
        <div className="p-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <UserCheck size={20} className="text-purple-600" />
            <h3 className="font-semibold text-gray-900">
              Agent Performance
              <span className="ml-2 text-sm font-normal text-gray-500">
                ({filteredCount} {filteredCount === 1 ? "agent" : "agents"}
                {filteredCount !== agentPerformance.length &&
                  ` filtered from ${agentPerformance.length}`}
                )
              </span>
            </h3>
            {isConnected && (
              <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full flex items-center gap-1">
                <Zap size={10} />
                Live
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Search size={14} className="text-gray-400" />
              <input
                type="text"
                placeholder="Search agents..."
                value={agentSearchTerm}
                onChange={(e) => setAgentSearchTerm(e.target.value)}
                className="px-2 py-1 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 w-40"
              />
            </div>
            <select
              value={agentSortBy}
              onChange={(e) => {
                setAgentSortBy(e.target.value);
                // Update filter sort
                setFilters((prev) => ({ ...prev, sort_by: e.target.value }));
              }}
              className="px-2 py-1 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="completion_rate_desc">
                Sort by Completion Rate
              </option>
              <option value="total_calls_desc">Sort by Total Calls</option>
              <option value="completed_calls_desc">Sort by Completed</option>
              <option value="name_asc">Sort by Name (A-Z)</option>
            </select>
            <button
              onClick={exportFilteredData}
              disabled={isExporting || filteredCount === 0}
              className="bg-emerald-600 text-white px-3 py-1.5 rounded-lg hover:bg-emerald-700 flex items-center gap-2 text-sm transition disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
            >
              <FileSpreadsheet size={16} />
              {isExporting ? "Exporting..." : `Export (${filteredCount})`}
            </button>
          </div>
        </div>

        {/* Agent Summary Cards */}
        {agentSummary && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 p-4 bg-gray-50 border-b border-gray-200">
            <div className="bg-blue-50 rounded-lg p-3 text-center border border-blue-200">
              <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                Total Agents
              </p>
              <p className="text-xl font-bold text-blue-700">
                {agentSummary.total_agents || 0}
              </p>
              <p className="text-[10px] text-gray-400 mt-1">From users table</p>
            </div>
            <div className="bg-green-50 rounded-lg p-3 text-center border border-green-200">
              <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                Active Agents
              </p>
              <p className="text-xl font-bold text-green-700">
                {agentSummary.active_agents || 0}
              </p>
              <p className="text-[10px] text-gray-400 mt-1">
                With calls in period
              </p>
            </div>
            <div className="bg-purple-50 rounded-lg p-3 text-center border border-purple-200">
              <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                Total Calls
              </p>
              <p className="text-xl font-bold text-purple-700">
                {agentSummary.total_calls || 0}
              </p>
              <p className="text-[10px] text-gray-400 mt-1">Locked by agents</p>
            </div>
            <div className="bg-amber-50 rounded-lg p-3 text-center border border-amber-200">
              <p className="text-xs text-gray-500 font-medium uppercase tracking-wider">
                Completion Rate
              </p>
              <p className="text-xl font-bold text-amber-700">
                {agentSummary.overall_completion_rate || 0}%
              </p>
              <p className="text-[10px] text-gray-400 mt-1">
                {agentSummary.completed_calls || 0} /{" "}
                {agentSummary.total_calls || 0} completed
              </p>
            </div>
          </div>
        )}

        {/* Agent Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  #
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Agent
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Role
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Total Calls
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Completed
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Pending
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Completion Rate
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Status
                </th>
                <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                  Performance
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filteredData.length === 0 ? (
                <tr>
                  <td
                    colSpan="9"
                    className="px-3 py-8 text-center text-gray-500"
                  >
                    <Users size={24} className="mx-auto text-gray-300 mb-2" />
                    No agents match the current filters
                    <button
                      onClick={() => {
                        setFilters({
                          status: "All",
                          agent_id: "",
                          agent_role: "All",
                          start_date: "",
                          end_date: "",
                          search: "",
                          sort_by: "completion_rate_desc",
                          min_completion_rate: "",
                          max_completion_rate: "",
                          show_only_active: false,
                        });
                        setFilteredData(agentPerformance);
                        setFilteredCount(agentPerformance.length);
                      }}
                      className="block mx-auto mt-2 text-sm text-blue-600 hover:text-blue-700"
                    >
                      Clear all filters
                    </button>
                  </td>
                </tr>
              ) : (
                filteredData.map((agent, idx) => {
                  const RoleIcon = getRoleIcon(agent.agent_role);
                  const isExpanded = expandedAgent === agent.agent_id;
                  const performance = getPerformanceLevel(
                    agent.completion_rate,
                  );

                  return (
                    <React.Fragment key={agent.agent_id}>
                      <tr
                        className="hover:bg-gray-50 transition cursor-pointer"
                        onClick={() =>
                          setExpandedAgent(isExpanded ? null : agent.agent_id)
                        }
                      >
                        <td className="px-3 py-2.5 text-xs text-gray-400 font-medium">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <div
                              className={`h-8 w-8 rounded-lg flex items-center justify-center text-white text-xs font-bold bg-gradient-to-r from-blue-500 to-indigo-600`}
                            >
                              {agent.agent_name?.charAt(0) || "?"}
                            </div>
                            <span className="font-medium text-gray-900">
                              {agent.agent_name}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${getRoleColor(agent.agent_role)}`}
                          >
                            <RoleIcon size={10} />
                            {agent.agent_role?.replace("_", " ").toUpperCase()}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-gray-600 font-mono">
                          {agent.total_calls || 0}
                        </td>
                        <td className="px-3 py-2.5 text-emerald-600 font-medium font-mono">
                          {agent.completed_calls || 0}
                        </td>
                        <td className="px-3 py-2.5 text-amber-600 font-mono">
                          {agent.pending_calls || 0}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <div className="w-16 bg-gray-200 rounded-full h-1.5">
                              <div
                                className={`rounded-full h-1.5 transition-all ${
                                  agent.completion_rate >= 80
                                    ? "bg-emerald-500"
                                    : agent.completion_rate >= 50
                                      ? "bg-amber-500"
                                      : "bg-red-500"
                                }`}
                                style={{
                                  width: `${Math.min(agent.completion_rate, 100)}%`,
                                }}
                              />
                            </div>
                            <span
                              className={`text-xs font-medium ${getStatusColor(agent.completion_rate)}`}
                            >
                              {agent.completion_rate}%
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                              agent.agent_status === "online"
                                ? "bg-green-100 text-green-700"
                                : "bg-gray-100 text-gray-500"
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                agent.agent_status === "online"
                                  ? "bg-green-500 animate-pulse"
                                  : "bg-gray-400"
                              }`}
                            />
                            {agent.agent_status === "online"
                              ? "Online"
                              : "Idle"}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`text-xs font-medium ${performance.color}`}
                          >
                            {performance.emoji} {performance.label}
                          </span>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan="9" className="px-3 py-3 bg-gray-50/50">
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                              <div className="bg-white rounded-lg p-2 shadow-sm">
                                <p className="text-[10px] text-gray-400">
                                  Unreachable
                                </p>
                                <p className="text-sm font-bold text-red-600">
                                  {agent.unreachable_calls || 0}
                                </p>
                              </div>
                              <div className="bg-white rounded-lg p-2 shadow-sm">
                                <p className="text-[10px] text-gray-400">
                                  Line Busy
                                </p>
                                <p className="text-sm font-bold text-gray-600">
                                  {agent.line_busy_calls || 0}
                                </p>
                              </div>
                              <div className="bg-white rounded-lg p-2 shadow-sm">
                                <p className="text-[10px] text-gray-400">
                                  Last Active
                                </p>
                                <p className="text-sm font-medium text-gray-900">
                                  {agent.last_active
                                    ? new Date(
                                        agent.last_active,
                                      ).toLocaleDateString()
                                    : "N/A"}
                                </p>
                              </div>
                              <div className="bg-white rounded-lg p-2 shadow-sm">
                                <p className="text-[10px] text-gray-400">
                                  Ongoing Calls
                                </p>
                                <p className="text-sm font-bold text-blue-600">
                                  {agent.ongoing_calls || 0}
                                </p>
                              </div>
                              <div className="bg-white rounded-lg p-2 shadow-sm col-span-2">
                                <p className="text-[10px] text-gray-400">
                                  Assigned / Locked Calls
                                </p>
                                <p className="text-sm font-medium text-gray-900">
                                  {agent.assigned_calls || 0} assigned /{" "}
                                  {agent.locked_calls || 0} locked
                                </p>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Footer with export info */}
        {filteredData.length > 0 && (
          <div className="p-3 border-t border-gray-200 bg-gray-50 flex flex-wrap justify-between items-center gap-2 text-xs text-gray-500">
            <div>
              Showing {filteredData.length} of {agentPerformance.length} agents
              {filteredData.length !== agentPerformance.length && (
                <span className="ml-2 text-blue-600">
                  ({filteredData.length} filtered)
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span>
                Total Calls:{" "}
                {filteredData.reduce((sum, a) => sum + (a.total_calls || 0), 0)}
              </span>
              <span>
                Completed:{" "}
                {filteredData.reduce(
                  (sum, a) => sum + (a.completed_calls || 0),
                  0,
                )}
              </span>
              <span>
                Avg Rate:{" "}
                {filteredData.length > 0
                  ? (
                      filteredData.reduce(
                        (sum, a) => sum + (a.completion_rate || 0),
                        0,
                      ) / filteredData.length
                    ).toFixed(1)
                  : 0}
                %
              </span>
            </div>
            <button
              onClick={exportFilteredData}
              disabled={isExporting}
              className="text-emerald-600 hover:text-emerald-700 font-medium flex items-center gap-1 transition disabled:opacity-50"
            >
              <FileSpreadsheet size={14} />
              {isExporting ? "Exporting..." : "Export to Excel"}
            </button>
          </div>
        )}
      </div>

      {/* ===== TOP CITIES & PRACTITIONERS ===== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        <div className="bg-white rounded-xl shadow-sm p-5 border border-gray-200">
          <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <MapPin size={18} />
            Top Cities by Visit Count
          </h3>
          <div className="space-y-3">
            {topCities.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                No city data available
              </div>
            ) : (
              topCities.slice(0, 8).map((city, idx) => (
                <div key={idx}>
                  <div className="flex justify-between text-sm mb-1">
                    <span className="text-gray-700">{city.city}</span>
                    <span className="text-gray-500">{city.count} visits</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div
                      className="bg-gradient-to-r from-blue-500 to-indigo-500 rounded-full h-2 transition-all"
                      style={{
                        width: `${(city.count / topCities[0]?.count) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm p-5 border border-gray-200">
          <h3 className="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Star size={18} />
            Top Referring Practitioners
          </h3>
          <div className="space-y-3">
            {topPractitioners.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                No practitioner data available
              </div>
            ) : (
              topPractitioners.slice(0, 8).map((practitioner, idx) => (
                <div key={idx}>
                  <div className="flex justify-between text-sm mb-1">
                    <span className="text-gray-700 truncate max-w-[200px]">
                      {practitioner.practitioner}
                    </span>
                    <span className="text-gray-500">
                      {practitioner.count} referrals
                    </span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div
                      className="bg-gradient-to-r from-purple-500 to-pink-500 rounded-full h-2 transition-all"
                      style={{
                        width: `${(practitioner.count / topPractitioners[0]?.count) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* ===== KEY INSIGHTS ===== */}
      {summary && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
          <div className="bg-gradient-to-r from-blue-50 to-indigo-50 rounded-xl p-4 border border-blue-100">
            <div className="flex items-center gap-3 mb-2">
              <Globe size={18} className="text-blue-600" />
              <span className="text-sm font-medium text-gray-700">
                Most Active City
              </span>
            </div>
            <p className="text-xl font-bold text-gray-900">
              {summary.most_active_city || "N/A"}
            </p>
          </div>
          <div className="bg-gradient-to-r from-purple-50 to-pink-50 rounded-xl p-4 border border-purple-100">
            <div className="flex items-center gap-3 mb-2">
              <Star size={18} className="text-purple-600" />
              <span className="text-sm font-medium text-gray-700">
                Top Practitioner
              </span>
            </div>
            <p className="text-xl font-bold text-gray-900 truncate">
              {summary.most_common_practitioner || "N/A"}
            </p>
          </div>
          <div className="bg-gradient-to-r from-green-50 to-emerald-50 rounded-xl p-4 border border-green-100">
            <div className="flex items-center gap-3 mb-2">
              <Clock size={18} className="text-green-600" />
              <span className="text-sm font-medium text-gray-700">
                Peak Business Hour
              </span>
            </div>
            <p className="text-xl font-bold text-gray-900">
              {summary.busy_hour}:00 - {summary.busy_hour + 1}:00
            </p>
          </div>
        </div>
      )}

      {/* ===== CONNECTION STATUS ===== */}
      {connectionError && (
        <div className="mt-6 p-3 bg-yellow-50 border border-yellow-200 rounded-lg text-center">
          <p className="text-xs text-yellow-700">
            ⚠️ WebSocket connection issue: {connectionError}. Analytics updates
            may be delayed.
          </p>
        </div>
      )}
    </div>
  );
};

export default Analytics;
