export type PasswordStrengthLevel = 'weak' | 'medium' | 'strong';

export interface PasswordValidationResult {
  lengthOk: boolean;
  classCount: number;
  classesOk: boolean;
  notSameAsUsername: boolean;
  isValid: boolean;
  level: PasswordStrengthLevel | null;
}

const USERNAME_REGEX = /^[A-Za-z0-9_-]{3,32}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidUsername(username: string): boolean {
  return USERNAME_REGEX.test(username.trim());
}

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email.trim());
}

export function evaluatePassword(
  password: string,
  username?: string
): PasswordValidationResult {
  const lengthOk = password.length >= 8 && password.length <= 64;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSpecial = /[^A-Za-z0-9]/.test(password);

  const classCount = [hasUpper, hasLower, hasDigit, hasSpecial].filter(Boolean).length;
  const classesOk = classCount >= 3;

  const trimmedUser = (username ?? '').trim();
  const notSameAsUsername =
    !trimmedUser || password.toLowerCase() !== trimmedUser.toLowerCase();

  const isValid = lengthOk && classesOk && notSameAsUsername;

  let level: PasswordStrengthLevel | null = null;
  if (password.length > 0) {
    if (!isValid) {
      level = 'weak';
    } else if (password.length >= 12 && classCount === 4) {
      level = 'strong';
    } else {
      level = 'medium';
    }
  }

  return {
    lengthOk,
    classCount,
    classesOk,
    notSameAsUsername,
    isValid,
    level,
  };
}
