# backend/app/utils/password_policy.py
"""
One place that decides whether a password is acceptable.

The rules previously existed in three separate copies -- the Pydantic
validators in schemas.py, `validate_password()` in routers/users.py, and
regexes in the React forms -- which is how they drift: schemas.py enforced
a minimum of 8 with no upper bound, users.py had its own copy of the same
checks, and neither rejected "Password1!" or a password equal to the
user's own name.

Everything server-side now calls check_password() here.
"""
import re
from typing import Optional

from app.config import settings

SPECIAL_CHARACTERS = '!@#$%^&*(),.?":{}|<>'

# bcrypt only considers the first 72 BYTES of a password. Anything beyond
# that is silently ignored, which means "correct horse battery staple..."
# padded past 72 bytes would authenticate against a different long
# password sharing the same prefix. Reject rather than silently truncate.
MAX_PASSWORD_BYTES = 72

# Passwords that satisfy every composition rule and are still worthless.
# Deliberately short and targeted at what the existing rules let through
# (a digit + a symbol is trivially satisfied by "Password1!").
_COMMON_PASSWORDS = {
    "password", "password1", "password1!", "password123", "password@123",
    "passw0rd", "p@ssw0rd", "p@ssword1", "admin", "admin123", "admin@123",
    "administrator", "welcome1", "welcome@123", "qwerty123", "qwerty@123",
    "letmein1", "iloveyou1", "abc12345", "12345678", "123456789",
    "1234567890", "changeme1", "changeme!", "singhe123", "singhe@123",
    "hospital1", "hospital@123", "homecare1", "homecare@123",
}

_SEQUENCES = ("0123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiop", "asdfghjkl")


def _has_long_run(password: str) -> bool:
    """True if 4+ identical characters repeat (e.g. 'aaaa')."""
    return re.search(r"(.)\1{3,}", password) is not None


def _has_sequence(password: str, length: int = 5) -> bool:
    """True if the password contains a straight keyboard/alphabet run."""
    lowered = password.lower()
    for seq in _SEQUENCES:
        for i in range(len(seq) - length + 1):
            chunk = seq[i:i + length]
            if chunk in lowered or chunk[::-1] in lowered:
                return True
    return False


def check_password(
    password: str,
    username: Optional[str] = None,
    first_name: Optional[str] = None,
    last_name: Optional[str] = None,
) -> Optional[str]:
    """
    Validate a candidate password.

    Returns None when acceptable, otherwise a human-readable reason. The
    identity arguments are optional so callers that do not have them (the
    Pydantic validators) can still apply the structural rules.
    """
    if not password:
        return "Password is required"

    if len(password) < settings.PASSWORD_MIN_LENGTH:
        return f"Password must be at least {settings.PASSWORD_MIN_LENGTH} characters"

    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        return (
            f"Password must be at most {MAX_PASSWORD_BYTES} bytes "
            f"(bcrypt ignores anything beyond that)"
        )

    if not any(c.isdigit() for c in password):
        return "Password must contain at least one number"

    if not any(c in SPECIAL_CHARACTERS for c in password):
        return "Password must contain at least one special character"

    if not any(c.isalpha() for c in password):
        return "Password must contain at least one letter"

    # Mixed case: cheap to satisfy, and it meaningfully widens the search
    # space against the wordlist-plus-suffix guesses these rules invite.
    if not (any(c.islower() for c in password) and any(c.isupper() for c in password)):
        return "Password must contain both uppercase and lowercase letters"

    normalised = password.strip().lower()
    if normalised in _COMMON_PASSWORDS:
        return "This password is too common - choose something less predictable"

    # Strip the trailing digits/symbols people append to a base word, so
    # "Password123!" is caught by the same list entry as "password".
    stem = re.sub(r"[\d\W_]+$", "", normalised)
    if stem and stem in _COMMON_PASSWORDS:
        return "This password is too common - choose something less predictable"

    if _has_long_run(password):
        return "Password must not repeat the same character four or more times"

    if _has_sequence(password):
        return "Password must not contain a long keyboard or alphabet sequence"

    # A password derived from the account's own identity is the first thing
    # anyone guesses, and every one of those values is visible to other
    # users of this system.
    for label, value in (
        ("username", username),
        ("first name", first_name),
        ("last name", last_name),
    ):
        if value and len(value) >= 3 and value.strip().lower() in normalised:
            return f"Password must not contain your {label}"

    return None


def validate_password(password: str) -> bool:
    """Boolean form, kept for the existing call sites in routers/users.py."""
    return check_password(password) is None
