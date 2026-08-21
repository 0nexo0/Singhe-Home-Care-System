// frontend/src/utils/passwordPolicy.js
//
// Mirrors Backend/app/utils/password_policy.py.
//
// This is a UX convenience only -- the server is the authority and
// re-validates everything. It exists so the form does not accept a
// password the API will reject, which is what happened when the frontend
// enforced 8 characters and no case/sequence rules while the backend
// enforced more.
//
// Keep the two files in step when either changes.

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_BYTES = 72;
export const SPECIAL_CHARACTERS = '!@#$%^&*(),.?":{}|<>';

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password1!', 'password123', 'password@123',
  'passw0rd', 'p@ssw0rd', 'p@ssword1', 'admin', 'admin123', 'admin@123',
  'administrator', 'welcome1', 'welcome@123', 'qwerty123', 'qwerty@123',
  'letmein1', 'iloveyou1', 'abc12345', '12345678', '123456789',
  '1234567890', 'changeme1', 'changeme!', 'singhe123', 'singhe@123',
  'hospital1', 'hospital@123', 'homecare1', 'homecare@123',
]);

const SEQUENCES = ['0123456789', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl'];

const byteLength = (value) => new TextEncoder().encode(value).length;

const hasSequence = (password, length = 5) => {
  const lowered = password.toLowerCase();
  return SEQUENCES.some((seq) => {
    for (let i = 0; i <= seq.length - length; i += 1) {
      const chunk = seq.slice(i, i + length);
      const reversed = chunk.split('').reverse().join('');
      if (lowered.includes(chunk) || lowered.includes(reversed)) return true;
    }
    return false;
  });
};

/**
 * Returns null when the password is acceptable, otherwise a reason string.
 * `identity` may carry { username, firstName, lastName }.
 */
export const checkPassword = (password, identity = {}) => {
  if (!password) return 'Password is required';
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (byteLength(password) > PASSWORD_MAX_BYTES) {
    return `Password must be at most ${PASSWORD_MAX_BYTES} bytes`;
  }
  if (!/[0-9]/.test(password)) return 'Password must contain at least one number';
  if (![...password].some((c) => SPECIAL_CHARACTERS.includes(c))) {
    return 'Password must contain at least one special character';
  }
  if (!/[a-zA-Z]/.test(password)) return 'Password must contain at least one letter';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password)) {
    return 'Password must contain both uppercase and lowercase letters';
  }

  const normalised = password.trim().toLowerCase();
  const stem = normalised.replace(/[\d\W_]+$/, '');
  if (COMMON_PASSWORDS.has(normalised) || (stem && COMMON_PASSWORDS.has(stem))) {
    return 'This password is too common - choose something less predictable';
  }
  if (/(.)\1{3,}/.test(password)) {
    return 'Password must not repeat the same character four or more times';
  }
  if (hasSequence(password)) {
    return 'Password must not contain a long keyboard or alphabet sequence';
  }

  const checks = [
    ['username', identity.username],
    ['first name', identity.firstName],
    ['last name', identity.lastName],
  ];
  for (const [label, value] of checks) {
    if (value && value.length >= 3 && normalised.includes(value.trim().toLowerCase())) {
      return `Password must not contain your ${label}`;
    }
  }

  return null;
};

/** 0-5 strength score used by the meters in the password forms. */
export const scorePassword = (password) => {
  if (!password) return 0;
  let score = 0;
  if (password.length >= PASSWORD_MIN_LENGTH) score += 1;
  if (password.length >= 16) score += 1;
  if (/[0-9]/.test(password)) score += 1;
  if ([...password].some((c) => SPECIAL_CHARACTERS.includes(c))) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (checkPassword(password) !== null) score = Math.min(score, 2);
  return score;
};

export default checkPassword;
