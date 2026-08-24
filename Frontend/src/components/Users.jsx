// frontend/src/components/Users.jsx - Updated with EPF validation
import React, { useState, useEffect } from 'react';
import { checkPassword, PASSWORD_MIN_LENGTH } from '../utils/passwordPolicy';
import { userService } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import Swal from "sweetalert2";

import {
  Users as UsersIcon,
  UserPlus,
  CheckCircle,
  XCircle,
  RefreshCw,
  Edit,
  Trash2,
  Key,
  Search,
  X,
  Calendar,
  Shield
} from 'lucide-react';
import { toast, ToastContainer } from 'react-toastify';
import { Eye, EyeOff } from "lucide-react";

// ==================== PASSWORD HELPERS ====================
// Both live at module scope: defining a component inside Users() gives it a
// fresh identity on every render, so React unmounts and remounts the bar
// instead of updating it -- which is what made the password inputs lose
// focus while typing.

const getPasswordStrength = (password) => {
  if (!password) return null;
  let score = 0;
  if (password.length >= PASSWORD_MIN_LENGTH) score++;
  if (password.length >= 16) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[!@#$%^&*(),.?":{}|<>]/.test(password)) score++;
  if (/[A-Z]/.test(password)) score++;

  if (score <= 2) return { label: 'Weak', bars: 1, barColor: 'bg-red-500', textColor: 'text-red-500' };
  if (score === 3) return { label: 'Fair', bars: 2, barColor: 'bg-amber-500', textColor: 'text-amber-500' };
  if (score === 4) return { label: 'Strong', bars: 3, barColor: 'bg-green-500', textColor: 'text-green-600' };
  return { label: 'Very Strong', bars: 4, barColor: 'bg-green-600', textColor: 'text-green-700' };
};

const PasswordStrengthBar = ({ password }) => {
  const strength = getPasswordStrength(password);
  if (!strength) return null;
  return (
    <div className="mt-1 space-y-1 min-h-5">
      <div className="flex gap-1">
        {[1, 2, 3, 4].map((bar) => (
          <div
            key={bar}
            className={`h-1 flex-1 rounded-full transition-colors duration-300 ${bar <= strength.bars ? strength.barColor : 'bg-gray-200'}`}
          />
        ))}
      </div>
      <p className={`text-[13px] font-medium ${strength.textColor}`}>{strength.label}</p>
    </div>
  );
};

const Users = () => {

  //add for error display in Reset password option
  const [errors, setErrors] = useState({});

  //show password in Reset password
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState('create');
  const [selectedUser, setSelectedUser] = useState(null);
  const [formData, setFormData] = useState({
    first_name: '',
    last_name: '',
    epf_no: '',
    password: '',
    confirm_password: '',
    role: 'agent'
  });
  const [generatedUsername, setGeneratedUsername] = useState('');
  const [passwordData, setPasswordData] = useState({
    new_password: '',
    confirm_password: ''
  });

  // Separate errors state for create form password fields
  const [createErrors, setCreateErrors] = useState({});

  const { user: currentUser } = useAuth();

  // ==================== EPF VALIDATION HELPERS ====================

  const validateEPF = (value) => {
    const cleaned = value.replace(/\D/g, '');
    return cleaned.slice(0, 5);
  };

  const isValidEPF = (value) => {
    return /^\d{1,5}$/.test(value);
  };

  // Validate for reset-password modal
  const validate = (data) => {
    const errs = {};
    const password = data.new_password;

    if (!password) {
      errs.new_password = "Password is required";
    } else {
      if (password.length < PASSWORD_MIN_LENGTH) {
        errs.new_password = `Must be at least ${PASSWORD_MIN_LENGTH} characters`;
      } else if (!/[0-9]/.test(password)) {
        errs.new_password = "Must include at least 1 number";
      } else if (!/[!@#$%^&*(),.?":{}|<>]/.test(password)) {
        errs.new_password = "Must include at least 1 symbol";
      }
    }

    if (data.confirm_password && data.confirm_password !== data.new_password) {
      errs.confirm_password = "Passwords do not match";
    }

    return errs;
  };

  // Validate for create modal password fields
  const validateCreatePassword = (data) => {
    const errs = {};
    const password = data.password;

    if (password) {
      if (password.length < PASSWORD_MIN_LENGTH) {
        errs.password = `Must be at least ${PASSWORD_MIN_LENGTH} characters`;
      } else if (!/[0-9]/.test(password)) {
        errs.password = "Must include at least 1 number";
      } else if (!/[!@#$%^&*(),.?":{}|<>]/.test(password)) {
        errs.password = "Must include at least 1 symbol";
      }
    }

    if (data.confirm_password && data.confirm_password !== data.password) {
      errs.confirm_password = "Passwords do not match";
    }

    return errs;
  };

  // ==================== HANDLERS ====================

  const handleEPFChange = (e) => {
    const rawValue = e.target.value;
    const validatedValue = validateEPF(rawValue);
    setFormData({ ...formData, epf_no: validatedValue });
  };

  useEffect(() => {
    if (formData.first_name && formData.epf_no) {
      const username = `${formData.first_name.toLowerCase()}-${formData.epf_no.toLowerCase()}`;
      setGeneratedUsername(username);
    } else {
      setGeneratedUsername('');
    }
  }, [formData.first_name, formData.epf_no]);

  const fetchUsers = async () => {
    try {
      setLoading(true);
      let activeStatus = null;
      if (statusFilter === 'active') activeStatus = true;
      if (statusFilter === 'inactive') activeStatus = false;

      const data = await userService.getAllUsers(0, 100, searchTerm || null, roleFilter || null, activeStatus);
      setUsers(data || []);
    } catch (err) {
      setError('Failed to fetch users');
    } finally {
      setLoading(false);
    }
  };

  // Declared after fetchUsers so the effect does not read the binding
  // before it is initialised.
  useEffect(() => {
    fetchUsers();
  }, []);

  const handleCreateUser = async (e) => {
    e.preventDefault();

    if (!formData.epf_no || !isValidEPF(formData.epf_no)) {
      toast.error("EPF No must be 1-5 digits (numbers only)");
      return;
    }

    if (formData.password !== formData.confirm_password) {
      toast.error("Passwords do not match");
      return;
    }

    const createPolicyError = checkPassword(formData.password, {
      firstName: formData.first_name,
      lastName: formData.last_name,
    });
    if (createPolicyError) {
      toast.error(createPolicyError);
      return;
    }

    try {
      await userService.createUser({
        first_name: formData.first_name,
        last_name: formData.last_name,
        epf_no: formData.epf_no,
        password: formData.password,
        role: formData.role
      });
      toast.success("User Created successfully");

      setTimeout(() => {
        setShowModal(false);
        resetForm();
        fetchUsers();
      }, 3000);

    } catch (err) {
      setError('');
      toast.error(err.response?.data?.detail || "Failed to create user");
    }
  };

  const handleUpdateUser = async (e) => {
    e.preventDefault();

    if (formData.epf_no && !isValidEPF(formData.epf_no)) {
      toast.error("EPF No must be 1-5 digits (numbers only)");
      return;
    }

    try {
      await userService.updateUser(selectedUser.id, {
        first_name: formData.first_name,
        last_name: formData.last_name,
        epf_no: formData.epf_no,
        role: formData.role
      });
      setShowModal(false);
      resetForm();
      fetchUsers();
      toast.success("User updated successfully");
    } catch (err) {
      setError(err.response?.data?.detail || 'Failed to update user');
      toast.error(err.response?.data?.detail || 'Failed to update user');
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    if (passwordData.new_password !== passwordData.confirm_password) {
      toast.error("Passwords do not match");
      return;
    }
    const resetPolicyError = checkPassword(passwordData.new_password, {
      username: selectedUser?.username,
      firstName: selectedUser?.first_name,
      lastName: selectedUser?.last_name,
    });
    if (resetPolicyError) {
      toast.error(resetPolicyError);
      return;
    }
    try {
      await userService.resetUserPassword(selectedUser.id, passwordData.new_password, passwordData.confirm_password);
      toast.success("Password Reset successfully");

      setTimeout(() => {
        setShowModal(false);
        resetForm();
        fetchUsers();
      }, 3000);

    } catch (err) {
      setError(err.response?.data?.detail || 'Failed to reset password');
    }
  };

  const handleDeleteUser = async (userId, userName) => {
    const swalWithBootstrapButtons = Swal.mixin({
      customClass: {
        confirmButton: "btn btn-danger",
        cancelButton: "btn btn-secondary",
      },
      buttonsStyling: false,
    });

    const result = await swalWithBootstrapButtons.fire({
      title: "Are you sure?",
      text: `Delete "${userName}"? This cannot be undone.`,
      icon: "warning",
      showCancelButton: true,
      confirmButtonText: "Yes, delete it!",
      cancelButtonText: "No, cancel!",
      reverseButtons: true,
      confirmButtonColor: "#dc3545",
      cancelButtonColor: "#6c757d",
      customClass: {
        confirmButton: "swal-confirm-btn",
        cancelButton: "swal-cancel-btn",
      },
    });

    if (result.isConfirmed) {
      try {
        const response = await userService.deleteUser(userId);
        console.log(JSON.stringify(response, null, 2));

        await swalWithBootstrapButtons.fire({
          title: "Deleted!",
          text: `${userName} has been deleted successfully.`,
          icon: "success",
          customClass: { confirmButton: "swal-confirm-btn2" },
        });

        toast.success("User deleted successfully");
        fetchUsers();
      } catch (err) {
        const errorMessage = err.response?.data?.detail || "Failed to delete user";
        setError(errorMessage);

        swalWithBootstrapButtons.fire({
          title: "Error!",
          text: errorMessage,
          icon: "error",
          customClass: { confirmButton: "swal-confirm-btn2" },
        });

        toast.error(errorMessage);
      }
    } else if (result.dismiss === Swal.DismissReason.cancel) {
      swalWithBootstrapButtons.fire({
        title: "Cancelled",
        text: "User deletion was cancelled.",
        icon: "info",
        customClass: { confirmButton: "swal-confirm-btn2" },
      });
    }
  };

  const handleToggleStatus = async (userId) => {
    try {
      await userService.toggleUserStatus(userId);
      fetchUsers();
    } catch (err) {
      setError('Failed to update user status');
    }
  };

  const openCreateModal = () => {
    setModalMode('create');
    setSelectedUser(null);
    setFormData({
      first_name: '',
      last_name: '',
      epf_no: '',
      password: '',
      confirm_password: '',
      role: 'agent'
    });
    setGeneratedUsername('');
    setErrors({});
    setCreateErrors({});
    setShowNewPassword(false);
    setShowConfirmPassword(false);
    setShowModal(true);
  };

  const openEditModal = (user) => {
    setModalMode('edit');
    setSelectedUser(user);
    setFormData({
      first_name: user.first_name,
      last_name: user.last_name,
      epf_no: user.epf_no || '',
      password: '',
      confirm_password: '',
      role: user.role
    });
    setGeneratedUsername(user.username);
    setErrors({});
    setCreateErrors({});
    setShowModal(true);
  };

  const openResetPasswordModal = (user) => {
    setModalMode('reset-password');
    setSelectedUser(user);
    setPasswordData({ new_password: '', confirm_password: '' });
    setErrors({});
    setShowNewPassword(false);
    setShowConfirmPassword(false);
    setShowModal(true);
  };

  const resetForm = () => {
    setFormData({
      first_name: '',
      last_name: '',
      epf_no: '',
      password: '',
      confirm_password: '',
      role: 'agent'
    });
    setPasswordData({ new_password: '', confirm_password: '' });
    setGeneratedUsername('');
    setError('');
    setErrors({});
    setCreateErrors({});
  };

  const getRoleBadgeColor = (role) => {
    switch (role) {
      case 'admin': return 'bg-purple-100 text-purple-800';
      case 'marketing_agent': return 'bg-blue-100 text-blue-800';
      case 'agent': return 'bg-green-100 text-green-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  // Derived states for create modal
  const passwordError = formData.password.length > 0 && formData.password.length < PASSWORD_MIN_LENGTH;
  const passwordsMatch = formData.confirm_password.length > 0 && formData.password === formData.confirm_password;
  const confirmPasswordError = formData.confirm_password.length > 0 && formData.password !== formData.confirm_password;

  // Create button is enabled only when password passes ALL strength rules AND passwords match
  const isCreateFormValid =
    formData.password.length >= PASSWORD_MIN_LENGTH &&
    /[0-9]/.test(formData.password) &&
    /[!@#$%^&*(),.?":{}|<>]/.test(formData.password) &&
    formData.password === formData.confirm_password &&
    formData.confirm_password.length > 0;

  // Reset Password button is enabled only when new password passes ALL strength rules AND passwords match
  const isResetFormValid =
    passwordData.new_password.length >= PASSWORD_MIN_LENGTH &&
    /[0-9]/.test(passwordData.new_password) &&
    /[!@#$%^&*(),.?":{}|<>]/.test(passwordData.new_password) &&
    passwordData.new_password === passwordData.confirm_password &&
    passwordData.confirm_password.length > 0;

  return (
    <div>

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

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <div className="bg-gradient-to-r from-blue-500 to-blue-600 rounded-xl p-4 text-white">
          <p className="text-blue-100 text-sm">Total Users</p>
          <p className="text-2xl font-bold">{users.length}</p>
        </div>
        <div className="bg-gradient-to-r from-green-500 to-green-600 rounded-xl p-4 text-white">
          <p className="text-green-100 text-sm">Active Users</p>
          <p className="text-2xl font-bold">{users.filter(u => u.is_active).length}</p>
        </div>
        <div className="bg-gradient-to-r from-purple-500 to-purple-600 rounded-xl p-4 text-white">
          <p className="text-purple-100 text-sm">Admins</p>
          <p className="text-2xl font-bold">{users.filter(u => u.role === 'admin').length}</p>
        </div>
        <div className="bg-gradient-to-r from-orange-500 to-orange-600 rounded-xl p-4 text-white">
          <p className="text-orange-100 text-sm">Agents</p>
          <p className="text-2xl font-bold">{users.filter(u => u.role === 'agent').length}</p>
        </div>
      </div>

      {/* Header */}
      <div className="flex justify-between items-center mb-6">
        <button onClick={openCreateModal} className="bg-gradient-to-r from-[#038334] to-[#039b47] text-white px-5 py-2.5 rounded-xl hover:from-blue-700 hover:to-indigo-700 flex items-center space-x-2 shadow-md">
          <UserPlus className="h-5 w-5" />
          <span>Add New User</span>
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl shadow-sm p-4 mb-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search by name, username, or EPF..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
            />
          </div>
          <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none">
            <option value="">All Roles</option>
            <option value="admin">Admin</option>
            <option value="marketing_agent">Marketing Agent</option>
            <option value="agent">Agent</option>
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none">
            <option value="">All Status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <button onClick={fetchUsers} className="bg-gray-100 text-gray-700 px-4 py-2 rounded-lg hover:bg-gray-200 flex items-center justify-center space-x-2">
            <RefreshCw className="h-4 w-4" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && <div className="mb-4 p-4 bg-red-50 text-red-800 rounded-lg">{error}</div>}

      {/* Users Table */}
      <div className="bg-white rounded-xl shadow-sm overflow-hidden">
        {users.length === 0 ? (
          <div className="text-center py-16">
            <UsersIcon className="h-16 w-16 text-gray-300 mx-auto mb-4" />
            <h3 className="text-lg font-medium text-gray-900 mb-2">No users found</h3>
            <button onClick={openCreateModal} className="bg-blue-600 text-white px-4 py-2 rounded-lg">Add User</button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-700">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-50 uppercase">User</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-50 uppercase">EPF No</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-50 uppercase">Role</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-50 uppercase">Status</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-50 uppercase">Joined</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-50 uppercase">Actions</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {users.map((user) => (
                  <tr key={user.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4">
                      <div className="flex items-center">
                        <div className="h-10 w-10 bg-gradient-to-r from-[#3a8eed] to-[#3a8eed] rounded-full flex items-center justify-center">
                          <span className="text-white font-medium">{user.first_name?.charAt(0).toUpperCase()}</span>
                        </div>
                        <div className="ml-4">
                          <div className="font-medium text-gray-900">{user.first_name} {user.last_name}</div>
                          <div className="text-xs text-gray-400">@{user.username}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="px-2.5 py-1 text-xs font-medium bg-gray-100 text-gray-700 rounded-full">
                        {user.epf_no}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className={`px-2.5 py-1 text-xs font-medium rounded-full ${getRoleBadgeColor(user.role)}`}>
                        {user.role?.replace('_', ' ').toUpperCase()}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className={`inline-flex items-center px-2.5 py-1 text-xs font-medium rounded-full ${user.is_active ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                        {user.is_active ? <CheckCircle className="h-3 w-3 mr-1" /> : <XCircle className="h-3 w-3 mr-1" />}
                        {user.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      {new Date(user.created_at).toLocaleDateString()}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex items-center space-x-3">
                        <button onClick={() => openEditModal(user)} className="text-blue-600 hover:text-blue-800" title="Edit">
                          <Edit className="h-4 w-4" />
                        </button>
                        <button onClick={() => openResetPasswordModal(user)} className="text-yellow-600 hover:text-yellow-800" title="Reset Password">
                          <Key className="h-4 w-4" />
                        </button>
                        {user.id !== currentUser?.id && (
                          <>
                            <button onClick={() => handleToggleStatus(user.id)} className={`text-sm ${user.is_active ? 'text-orange-600' : 'text-green-600'}`}>
                              {user.is_active ? 'Deactivate' : 'Activate'}
                            </button>
                            <button onClick={() => handleDeleteUser(user.id, user.first_name)} className="text-red-600 hover:text-red-800" title="Delete">
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        )}
                        {user.id === currentUser?.id && <span className="text-xs text-gray-400">Current user</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create/Edit/Reset Password Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity bg-opacity-50" onClick={() => setShowModal(false)} />
          <div className="flex min-h-full items-center justify-center p-4">
            <div className="relative bg-white rounded-2xl shadow-2xl max-w-md w-full">
              <div className="flex items-center justify-between p-6 bg-[#3a8eed] text-white rounded-t-2xl">
                <h2 className="text-xl font-bold">
                  {modalMode === 'create' && 'Add New User'}
                  {modalMode === 'edit' && 'Edit User'}
                  {modalMode === 'reset-password' && `Reset Password - ${selectedUser?.first_name} ${selectedUser?.last_name}`}
                </h2>
                <button onClick={() => setShowModal(false)}><X className="h-5 w-5" /></button>
              </div>

              <form onSubmit={modalMode === 'create' ? handleCreateUser : modalMode === 'edit' ? handleUpdateUser : handleResetPassword}>
                <div className="p-6 space-y-4">

                  {/* ── CREATE / EDIT fields ── */}
                  {(modalMode === 'create' || modalMode === 'edit') && (
                    <>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-medium mb-1">First Name *</label>
                          <input
                            type="text"
                            required
                            value={formData.first_name}
                            onChange={(e) => setFormData({ ...formData, first_name: e.target.value })}
                            className="w-full px-4 py-2 border rounded-lg border-gray-200 focus:ring-2 focus:ring-blue-500 outline-none"
                            placeholder="Enter first name"
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-medium mb-1">Last Name *</label>
                          <input
                            type="text"
                            required
                            value={formData.last_name}
                            onChange={(e) => setFormData({ ...formData, last_name: e.target.value })}
                            className="w-full px-4 py-2 border rounded-lg border-gray-200 focus:ring-2 focus:ring-blue-500 outline-none"
                            placeholder="Enter last name"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-medium mb-1">EPF No *</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          required
                          maxLength={5}
                          value={formData.epf_no}
                          onChange={handleEPFChange}
                          onKeyPress={(e) => {
                            if (!/[0-9]/.test(e.key)) e.preventDefault();
                          }}
                          onPaste={(e) => {
                            const pasted = (e.clipboardData || window.clipboardData).getData('text');
                            if (!/^\d*$/.test(pasted)) {
                              e.preventDefault();
                              toast.error("Only numbers allowed in EPF field");
                            }
                          }}
                          className="w-full px-4 py-2 border rounded-lg border-gray-200 focus:ring-2 focus:ring-blue-500 outline-none"
                          placeholder="Enter EPF number (max 5 digits)"
                        />
                        <p className="text-xs text-gray-400 mt-1">Numbers only, maximum 5 digits</p>
                        {formData.epf_no && !/^\d{1,5}$/.test(formData.epf_no) && (
                          <p className="text-xs text-red-500 mt-1">EPF must be 1-5 digits (numbers only)</p>
                        )}
                      </div>

                      {generatedUsername && (
                        <div className="bg-blue-50 p-3 rounded-lg border border-blue-200">
                          <label className="block text-sm font-medium text-blue-700 mb-1">Generated Username</label>
                          <p className="text-blue-600 font-mono text-sm font-medium">{generatedUsername}</p>
                        </div>
                      )}

                      <div>
                        <label className="block text-sm font-medium mb-1">Role *</label>
                        <select
                          value={formData.role}
                          onChange={(e) => setFormData({ ...formData, role: e.target.value })}
                          className="w-full px-4 py-2 border rounded-lg border-gray-200 focus:ring-2 focus:ring-blue-500 outline-none"
                        >
                          <option value="agent">Agent</option>
                          <option value="marketing_agent">Marketing Agent</option>
                          <option value="admin">Admin</option>
                        </select>
                      </div>

                      {/* ── Password fields — CREATE only ── */}
                      {modalMode === 'create' && (
                        <>
                          {/* Password */}
                          <div>
                            <label className="block text-sm font-medium mb-1">Password *</label>
                            <div className="relative">
                              <input
                                type={showNewPassword ? "text" : "password"}
                                required
                                value={formData.password}
                                onChange={(e) => {
                                  const updated = { ...formData, password: e.target.value };
                                  setFormData(updated);
                                  setCreateErrors(validateCreatePassword(updated));
                                }}
                                className={`w-full px-4 py-2 pr-10 border rounded-lg outline-none focus:ring-2 ${
                                  createErrors.password
                                    ? "border-red-500 focus:ring-red-500"
                                    : "border-gray-200 focus:ring-blue-500"
                                }`}
                                placeholder={`Min. ${PASSWORD_MIN_LENGTH} characters`}
                              />
                              <button
                                type="button"
                                onClick={() => setShowNewPassword((prev) => !prev)}
                                className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600"
                              >
                                {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                              </button>
                            </div>

                            {/* Strength bar shown when no validation error */}
                            {!createErrors.password && formData.password.length > 0 && (
                              <PasswordStrengthBar password={formData.password} />
                            )}

                            {/* Validation error */}
                            <div className="min-h-[20px] mt-1">
                              {createErrors.password && (
                                <p className="text-red-500 text-sm">{createErrors.password}</p>
                              )}
                            </div>
                          </div>

                          {/* Confirm Password */}
                          <div>
                            <label className="block text-sm font-medium mb-1">Confirm Password *</label>
                            <div className="relative">
                              <input
                                type={showConfirmPassword ? "text" : "password"}
                                required
                                value={formData.confirm_password}
                                onChange={(e) => {
                                  const updated = { ...formData, confirm_password: e.target.value };
                                  setFormData(updated);
                                  setCreateErrors(validateCreatePassword(updated));
                                }}
                                className={`w-full px-4 py-2 pr-10 border rounded-lg outline-none focus:ring-2 ${
                                  createErrors.confirm_password
                                    ? "border-red-500 focus:ring-red-500"
                                    : passwordsMatch
                                    ? "border-green-500 focus:ring-green-500"
                                    : "border-gray-200 focus:ring-blue-500"
                                }`}
                                placeholder="Confirm password"
                              />
                              <button
                                type="button"
                                onClick={() => setShowConfirmPassword((prev) => !prev)}
                                className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600"
                              >
                                {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                              </button>
                            </div>

                            <div className="min-h-[20px] mt-1">
                              {createErrors.confirm_password ? (
                                <p className="text-red-500 text-sm">{createErrors.confirm_password}</p>
                              ) : passwordsMatch ? (
                                <p className="text-green-500 text-sm">✓ Passwords match.</p>
                              ) : null}
                            </div>
                          </div>
                        </>
                      )}
                    </>
                  )}

                  {/* ── RESET PASSWORD fields ── */}
                  {modalMode === 'reset-password' && (
                    <>
                      <div>
                        <label className="block text-sm font-medium mb-1">New Password *</label>
                        <div className="relative">
                          <input
                            type={showNewPassword ? "text" : "password"}
                            required
                            value={passwordData.new_password}
                            onChange={(e) => {
                              const updated = { ...passwordData, new_password: e.target.value };
                              setPasswordData(updated);
                              setErrors(validate(updated));
                            }}
                            className="w-full px-4 py-2 pr-10 border rounded-lg border-gray-200 focus:ring-2 focus:ring-blue-500 outline-none"
                            placeholder={`Min. ${PASSWORD_MIN_LENGTH} characters`}
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewPassword((prev) => !prev)}
                            className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600"
                          >
                            {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                          </button>
                        </div>

                        {/* Strength bar shown when no validation error */}
                        {!errors.new_password && passwordData.new_password.length > 0 && (
                          <PasswordStrengthBar password={passwordData.new_password} />
                        )}

                        <div className="min-h-[20px] mt-1">
                          {errors.new_password && (
                            <p className="text-red-500 text-sm">{errors.new_password}</p>
                          )}
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-medium mb-1">Confirm Password *</label>
                        <div className="relative">
                          <input
                            type={showConfirmPassword ? "text" : "password"}
                            required
                            value={passwordData.confirm_password}
                            onChange={(e) => {
                              const updated = { ...passwordData, confirm_password: e.target.value };
                              setPasswordData(updated);
                              setErrors(validate(updated));
                            }}
                            className="w-full px-4 py-2 pr-10 border rounded-lg border-gray-200 focus:ring-2 focus:ring-blue-500 outline-none"
                            placeholder="Confirm password"
                          />
                          <button
                            type="button"
                            onClick={() => setShowConfirmPassword((prev) => !prev)}
                            className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600"
                          >
                            {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                          </button>
                        </div>
                        <div className="min-h-[20px] mt-1">
                          {errors.confirm_password && (
                            <p className="text-red-500 text-sm">{errors.confirm_password}</p>
                          )}
                        </div>
                      </div>
                    </>
                  )}

                </div>

                <div className="flex space-x-3 p-6 bg-gray-50 rounded-b-2xl">
                  <button type="button" onClick={() => setShowModal(false)} className="flex-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-100">Cancel</button>
                  <button
                    type="submit"
                    disabled={
                      (modalMode === 'create' && !isCreateFormValid) ||
                      (modalMode === 'reset-password' && !isResetFormValid)
                    }
                    className={`flex-1 px-4 py-2 rounded-lg text-white transition-colors ${
                      (modalMode === 'create' && !isCreateFormValid) ||
                      (modalMode === 'reset-password' && !isResetFormValid)
                        ? 'bg-blue-300 cursor-not-allowed'
                        : 'bg-blue-600 hover:bg-blue-700'
                    }`}
                  >
                    {modalMode === 'create' ? 'Create User' : modalMode === 'edit' ? 'Update User' : 'Reset Password'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Users;