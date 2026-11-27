import type {
  AuthResponse,
  CaptchaResponse,
  ForgotPasswordSendCodeResponse,
  UserProfile,
} from '../types/workbench';
import { apiJson } from './client';

export interface LoginPayload {
  identifier: string;
  password: string;
  captchaId: string;
  captchaCode: string;
}

export interface RegisterPayload {
  username: string;
  email: string;
  password: string;
  captchaId: string;
  captchaCode: string;
}

export interface ChangePasswordPayload {
  oldPassword: string;
  newPassword: string;
}

export interface ForgotPasswordSendCodePayload {
  identifier: string;
  captchaId: string;
  captchaCode: string;
}

export interface ResetPasswordPayload {
  identifier: string;
  code: string;
  newPassword: string;
}

export interface UpdateEmailPayload {
  currentPassword: string;
  newEmail: string;
}

export function extractToken(res: AuthResponse): string | null {
  return res.token ?? res.accessToken ?? res.jwt ?? null;
}

export function extractUser(res: AuthResponse, fallbackUsername?: string): UserProfile | null {
  if (res.user) return res.user;
  if (res.username) {
    return { username: res.username, email: res.email };
  }
  if (fallbackUsername) {
    return { username: fallbackUsername };
  }
  return null;
}

export async function fetchCaptchaApi(): Promise<CaptchaResponse> {
  return apiJson<CaptchaResponse>('/api/v1/auth/captcha');
}

export async function loginApi(payload: LoginPayload): Promise<AuthResponse> {
  return apiJson<AuthResponse>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function registerApi(payload: RegisterPayload): Promise<AuthResponse> {
  return apiJson<AuthResponse>('/api/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function refreshTokenApi(): Promise<AuthResponse> {
  return apiJson<AuthResponse>('/api/v1/auth/refresh', {
    method: 'POST',
  });
}

export async function logoutApi(): Promise<void> {
  await apiJson<unknown>('/api/v1/auth/logout', {
    method: 'POST',
  });
}

export async function logoutAllApi(): Promise<void> {
  await apiJson<unknown>('/api/v1/auth/logout-all', {
    method: 'POST',
  });
}

export async function changePasswordApi(payload: ChangePasswordPayload): Promise<void> {
  await apiJson<unknown>('/api/v1/auth/change-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendForgotPasswordCodeApi(
  payload: ForgotPasswordSendCodePayload
): Promise<ForgotPasswordSendCodeResponse> {
  return apiJson<ForgotPasswordSendCodeResponse>('/api/v1/auth/forgot-password/send-code', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function resetPasswordApi(payload: ResetPasswordPayload): Promise<void> {
  await apiJson<unknown>('/api/v1/auth/forgot-password/reset', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateEmailApi(payload: UpdateEmailPayload): Promise<UserProfile> {
  return apiJson<UserProfile>('/api/v1/auth/update-email', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchMeApi(): Promise<UserProfile> {
  return apiJson<UserProfile>('/api/v1/auth/me');
}
