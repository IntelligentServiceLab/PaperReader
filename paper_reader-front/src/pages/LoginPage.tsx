import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  User,
} from 'lucide-react';
import {
  extractToken,
  extractUser,
  fetchCaptchaApi,
  loginApi,
  registerApi,
  resetPasswordApi,
  sendForgotPasswordCodeApi,
} from '../api/auth';
import { formatClientError } from '../api/client';
import { CaptchaField } from '../components/CaptchaField';
import { PasswordStrengthMeter } from '../components/PasswordStrengthMeter';
import { useAuth } from '../context/AuthContext';
import type { CaptchaResponse } from '../types/workbench';
import { ENABLE_LANDING_PAGE } from '../config/features';
import { sanitizeRedirectTarget } from '../utils/authRedirect';
import { evaluatePassword, isValidEmail, isValidUsername } from '../utils/password';
import { applyStoredTheme, readStoredTheme } from '../utils/theme';

type AuthMode = 'login' | 'register' | 'forgot';
type ForgotStep = 'request' | 'reset';

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { completeAuth } = useAuth();

  const modeParam = searchParams.get('mode');
  const redirectTarget = sanitizeRedirectTarget(searchParams.get('redirect'));

  const [mode, setMode] = useState<AuthMode>(() =>
    modeParam === 'register' ? 'register' : 'login'
  );
  const [prevModeParam, setPrevModeParam] = useState(modeParam);
  const [forgotStep, setForgotStep] = useState<ForgotStep>('request');
  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  if (modeParam !== prevModeParam) {
    setPrevModeParam(modeParam);
    setMode(modeParam === 'register' ? 'register' : 'login');
    setShowPassword(false);
    setShowConfirmPassword(false);
  }

  const [captcha, setCaptcha] = useState<CaptchaResponse | null>(null);
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaError, setCaptchaError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    applyStoredTheme(readStoredTheme());
  }, []);

  const loadCaptcha = useCallback(async () => {
    setCaptchaLoading(true);
    setCaptchaError(null);
    try {
      const next = await fetchCaptchaApi();
      setCaptcha(next);
      setCaptchaCode('');
    } catch (err) {
      setCaptchaError(formatClientError(err, '验证码加载失败，点击重试'));
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCaptcha();
  }, [loadCaptcha]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownSeconds]);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    if (nextMode === 'forgot') {
      setForgotStep('request');
    }
    setError(null);
    setNotice(null);
    setPassword('');
    setConfirmPassword('');
    setResetCode('');
    setCaptchaCode('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    void loadCaptcha();
  };

  const handleResendReturn = () => {
    if (cooldownSeconds > 0) return;
    setForgotStep('request');
    setError(null);
    setNotice(null);
    setCaptchaCode('');
    void loadCaptcha();
  };

  const usernameTouched = username.length > 0;
  const usernameInvalid = mode === 'register' && usernameTouched && !isValidUsername(username);
  const emailTouched = email.trim().length > 0;
  const emailInvalid = mode === 'register' && emailTouched && !isValidEmail(email);
  const passwordSubject = mode === 'forgot' ? identifier : username;
  const passwordEval = evaluatePassword(password, passwordSubject);
  const confirmMismatch =
    (mode === 'register' || (mode === 'forgot' && forgotStep === 'reset')) &&
    confirmPassword.length > 0 &&
    password !== confirmPassword;

  const registerDisabled =
    mode === 'register' &&
    (!isValidUsername(username) ||
      !isValidEmail(email) ||
      !passwordEval.isValid ||
      password !== confirmPassword ||
      !captchaCode.trim());

  const loginDisabled =
    mode === 'login' && (!identifier.trim() || !password || !captchaCode.trim());

  const forgotDisabled =
    mode === 'forgot' &&
    (forgotStep === 'request'
      ? !identifier.trim() || !captchaCode.trim()
      : !identifier.trim() ||
        resetCode.trim().length < 4 ||
        !passwordEval.isValid ||
        password !== confirmPassword);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (mode === 'forgot' && forgotStep === 'reset') {
      const trimmedId = identifier.trim();
      const trimmedCode = resetCode.trim();
      if (!trimmedId) {
        setError('请先填写用户名或绑定邮箱。');
        return;
      }
      if (trimmedCode.length < 4) {
        setError('请输入邮箱收到的 6 位验证码。');
        return;
      }
      if (!passwordEval.isValid) {
        setError('新密码需为 8~64 位，包含大写/小写/数字/特殊字符中至少 3 类，且不能与账号相同。');
        return;
      }
      if (password !== confirmPassword) {
        setError('两次输入的新密码不一致。');
        return;
      }

      setLoading(true);
      try {
        await resetPasswordApi({
          identifier: trimmedId,
          code: trimmedCode,
          newPassword: password,
        });
        setMode('login');
        setForgotStep('request');
        setPassword('');
        setConfirmPassword('');
        setResetCode('');
        setCaptchaCode('');
        setCooldownSeconds(0);
        setNotice('密码已重置，请使用新密码登录。');
        void loadCaptcha();
      } catch (err) {
        setError(formatClientError(err, '重置密码失败，请稍后重试'));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!captcha?.captchaId) {
      setError('验证码尚未就绪，请点击右侧图片刷新后重试。');
      void loadCaptcha();
      return;
    }

    const trimmedCaptcha = captchaCode.trim();
    if (!trimmedCaptcha) {
      setError('请输入图形验证码。');
      return;
    }

    if (mode === 'forgot') {
      const trimmedId = identifier.trim();
      if (!trimmedId) {
        setError('请输入用户名或绑定邮箱。');
        return;
      }

      setLoading(true);
      try {
        const res = await sendForgotPasswordCodeApi({
          identifier: trimmedId,
          captchaId: captcha.captchaId,
          captchaCode: trimmedCaptcha,
        });
        setForgotStep('reset');
        setCooldownSeconds(res.cooldownSeconds ?? 60);
        setResetCode('');
        setPassword('');
        setConfirmPassword('');
        setCaptchaCode('');
        setNotice(res.message || '如果该账号存在且已绑定邮箱，6 位验证码已发送至对应邮箱。');
      } catch (err) {
        setError(formatClientError(err, '发送验证码失败，请稍后重试'));
        setCaptchaCode('');
        void loadCaptcha();
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'login') {
      const trimmedId = identifier.trim();
      if (!trimmedId || !password) {
        setError('请输入用户名/邮箱与密码。');
        return;
      }

      setLoading(true);
      try {
        const res = await loginApi({
          identifier: trimmedId,
          password,
          captchaId: captcha.captchaId,
          captchaCode: trimmedCaptcha,
        });
        const jwt = extractToken(res);
        if (!jwt) {
          throw new Error('登录响应中缺少访问令牌');
        }
        completeAuth(jwt, extractUser(res, trimmedId));
        navigate(redirectTarget, { replace: true });
      } catch (err) {
        setError(formatClientError(err, '登录失败，请稍后重试'));
        setCaptchaCode('');
        void loadCaptcha();
      } finally {
        setLoading(false);
      }
      return;
    }

    // Register flow
    const trimmedUser = username.trim();
    const trimmedEmail = email.trim();
    if (!isValidUsername(trimmedUser)) {
      setError('用户名需为 3~32 位字母、数字、下划线或连字符。');
      return;
    }
    if (!trimmedEmail || !isValidEmail(trimmedEmail)) {
      setError('请输入有效的邮箱地址。');
      return;
    }
    if (!passwordEval.isValid) {
      setError('密码需为 8~64 位，包含大写/小写/数字/特殊字符中至少 3 类，且不能与用户名相同。');
      return;
    }
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致。');
      return;
    }

    setLoading(true);
    try {
      const res = await registerApi({
        username: trimmedUser,
        email: trimmedEmail,
        password,
        captchaId: captcha.captchaId,
        captchaCode: trimmedCaptcha,
      });
      const jwt = extractToken(res);
      if (jwt) {
        completeAuth(jwt, extractUser(res, trimmedUser));
        navigate(redirectTarget, { replace: true });
      } else {
        setMode('login');
        setIdentifier(trimmedUser);
        setPassword('');
        setConfirmPassword('');
        setCaptchaCode('');
        setNotice('注册成功，请登录。');
        void loadCaptcha();
      }
    } catch (err) {
      setError(formatClientError(err, '注册失败，请稍后重试'));
      setCaptchaCode('');
      void loadCaptcha();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen paper-dot-bg flex flex-col items-center justify-center px-3 sm:px-6 py-10">
      <div className="ios-modal-enter w-full max-w-[540px] bg-white border border-[#E6E4DD] shadow-[0_20px_50px_rgba(28,25,23,0.08)] overflow-hidden">
        {/* Clean Brand Header */}
        <div className="px-4 sm:px-10 pt-8 pb-6 border-b border-[#E6E4DD] flex items-center justify-between gap-4">
          {ENABLE_LANDING_PAGE ? (
            <>
              <Link
                to="/home"
                title="返回首页"
                className="flex items-center gap-3.5 group cursor-pointer"
              >
                <div className="w-11 h-11 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0 group-hover:scale-[1.03] transition-transform">
                  <BookOpen className="w-5.5 h-5.5" />
                </div>
                <h1 className="text-[22px] font-semibold tracking-tight text-[#1C1917] group-hover:text-[#B45309] transition-colors">
                  Paper Reader
                </h1>
              </Link>
              <Link
                to="/home"
                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#78716C] hover:text-[#1C1917] whitespace-nowrap shrink-0 transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>首页</span>
              </Link>
            </>
          ) : (
            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
                <BookOpen className="w-5.5 h-5.5" />
              </div>
              <h1 className="text-[22px] font-semibold tracking-tight text-[#1C1917]">
                Paper Reader
              </h1>
            </div>
          )}
        </div>

        {/* Mode Switcher or Forgot Password Header */}
        <div className="px-4 sm:px-10 pt-6">
          {mode === 'forgot' ? (
            <div className="flex items-center justify-between py-2 px-3.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD]">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#D97706]" />
                <span className="text-[14.5px] font-semibold text-[#1C1917]">找回密码</span>
                <span className="text-[11.5px] px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#B45309] font-medium">
                  {forgotStep === 'request' ? '1/2 验证身份' : '2/2 重置密码'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-[#57606A] hover:text-[#1C1917] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>返回登录</span>
              </button>
            </div>
          ) : (
            <div className="ios-segment grid grid-cols-2">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`ios-press py-2.5 rounded-[9px] text-[14.5px] font-medium cursor-pointer ${
                  mode === 'login'
                    ? 'ios-segment-active'
                    : 'text-[#57606A] hover:text-[#1F2328]'
                }`}
              >
                账号登录
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`ios-press py-2.5 rounded-[9px] text-[14.5px] font-medium cursor-pointer ${
                  mode === 'register'
                    ? 'ios-segment-active'
                    : 'text-[#57606A] hover:text-[#1F2328]'
                }`}
              >
                注册新账号
              </button>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="px-4 sm:px-10 pt-6 pb-9 space-y-4">
          {error && (
            <div className="px-4 py-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[13.5px]">
              {error}
            </div>
          )}
          {notice && (
            <div className="px-4 py-3 rounded-lg bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[13.5px]">
              {notice}
            </div>
          )}

          {mode === 'login' && (
            <>
              <div className="space-y-2">
                <label htmlFor="identifier" className="block text-[13.5px] font-medium text-[#57606A]">
                  用户名或邮箱
                </label>
                <div className="relative">
                  <User className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="identifier"
                    type="text"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="请输入用户名或邮箱"
                    className="ios-input w-full h-12 pl-11 pr-4 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="password" className="block text-[13.5px] font-medium text-[#57606A]">
                    密码
                  </label>
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    className="text-[12.5px] font-medium text-[#D97706] hover:text-[#B45309] cursor-pointer"
                  >
                    忘记密码？
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入密码"
                    className="ios-input w-full h-12 pl-11 pr-11 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 rounded text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                  </button>
                </div>
              </div>

              <CaptchaField
                value={captchaCode}
                onChange={setCaptchaCode}
                captcha={captcha}
                loading={captchaLoading}
                error={captchaError}
                onRefresh={() => void loadCaptcha()}
              />
            </>
          )}

          {mode === 'register' && (
            <>
              <div className="space-y-1.5">
                <label htmlFor="username" className="block text-[13.5px] font-medium text-[#57606A]">
                  用户名
                </label>
                <div className="relative">
                  <User className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="3~32 位字母、数字、下划线或连字符"
                    className={`ios-input w-full h-12 pl-11 pr-4 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] ${
                      usernameInvalid ? 'border-[#DC2626] focus:border-[#DC2626]' : ''
                    }`}
                  />
                </div>
                {usernameInvalid && (
                  <p className="text-[12px] text-[#B91C1C]">
                    用户名需为 3~32 位字母、数字、下划线或连字符
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label htmlFor="email" className="block text-[13.5px] font-medium text-[#57606A]">
                  邮箱
                </label>
                <div className="relative">
                  <Mail className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@lab.edu（用于找回密码）"
                    className={`ios-input w-full h-12 pl-11 pr-4 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] ${
                      emailInvalid ? 'border-[#DC2626] focus:border-[#DC2626]' : ''
                    }`}
                  />
                </div>
                {emailInvalid && (
                  <p className="text-[12px] text-[#B91C1C]">请输入有效的邮箱地址</p>
                )}
              </div>

              <div className="space-y-1.5">
                <label htmlFor="password" className="block text-[13.5px] font-medium text-[#57606A]">
                  密码
                </label>
                <div className="relative">
                  <Lock className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入密码"
                    className="ios-input w-full h-12 pl-11 pr-11 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 rounded text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                  </button>
                </div>
                <PasswordStrengthMeter password={password} username={username} />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="confirmPassword"
                  className="block text-[13.5px] font-medium text-[#57606A]"
                >
                  确认密码
                </label>
                <div className="relative">
                  <Lock className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="confirmPassword"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="请再次输入密码"
                    className={`ios-input w-full h-12 pl-11 pr-11 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] ${
                      confirmMismatch ? 'border-[#DC2626] focus:border-[#DC2626]' : ''
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((v) => !v)}
                    aria-label={showConfirmPassword ? '隐藏密码' : '显示密码'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 rounded text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4.5 h-4.5" />
                    ) : (
                      <Eye className="w-4.5 h-4.5" />
                    )}
                  </button>
                </div>
                {confirmMismatch && (
                  <p className="text-[12px] text-[#B91C1C]">两次输入的密码不一致</p>
                )}
              </div>

              <CaptchaField
                value={captchaCode}
                onChange={setCaptchaCode}
                captcha={captcha}
                loading={captchaLoading}
                error={captchaError}
                onRefresh={() => void loadCaptcha()}
              />
            </>
          )}

          {mode === 'forgot' && forgotStep === 'request' && (
            <>
              <div className="space-y-2">
                <label
                  htmlFor="forgotIdentifier"
                  className="block text-[13.5px] font-medium text-[#57606A]"
                >
                  用户名或绑定邮箱
                </label>
                <div className="relative">
                  <User className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="forgotIdentifier"
                    type="text"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="请输入您的用户名或注册邮箱"
                    className="ios-input w-full h-12 pl-11 pr-4 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                </div>
              </div>

              <CaptchaField
                value={captchaCode}
                onChange={setCaptchaCode}
                captcha={captcha}
                loading={captchaLoading}
                error={captchaError}
                onRefresh={() => void loadCaptcha()}
              />

              <p className="text-[12px] leading-relaxed text-[#78716C]">
                系统将向该账号绑定的邮箱发送 6 位一次性验证码（10 分钟有效）。若早期注册账号未绑定邮箱，请登录后在「账号安全」中绑定或联系管理员重置。
              </p>
            </>
          )}

          {mode === 'forgot' && forgotStep === 'reset' && (
            <>
              <div className="px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] flex items-center justify-between gap-2 text-[13px]">
                <div className="min-w-0 truncate text-[#57606A]">
                  目标账号：<span className="font-medium text-[#1C1917]">{identifier.trim()}</span>
                </div>
                <button
                  type="button"
                  onClick={handleResendReturn}
                  disabled={cooldownSeconds > 0}
                  className="shrink-0 text-[12.5px] font-medium text-[#D97706] hover:text-[#B45309] disabled:text-[#A8A29E] cursor-pointer disabled:cursor-not-allowed"
                >
                  {cooldownSeconds > 0 ? `重新发送 (${cooldownSeconds}s)` : '重新获取验证码'}
                </button>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="resetCode" className="block text-[13.5px] font-medium text-[#57606A]">
                  邮箱验证码
                </label>
                <div className="relative">
                  <ShieldCheck className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="resetCode"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={8}
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value.replace(/\s+/g, ''))}
                    placeholder="请输入 6 位邮箱验证码"
                    className="ios-input w-full h-12 pl-11 pr-4 text-[15px] tracking-widest rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] placeholder:tracking-normal"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="resetNewPwd" className="block text-[13.5px] font-medium text-[#57606A]">
                  新密码
                </label>
                <div className="relative">
                  <Lock className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="resetNewPwd"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入新密码"
                    className="ios-input w-full h-12 pl-11 pr-11 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? '隐藏新密码' : '显示新密码'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 rounded text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                  </button>
                </div>
                <PasswordStrengthMeter password={password} username={identifier} />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="resetConfirmPwd"
                  className="block text-[13.5px] font-medium text-[#57606A]"
                >
                  确认新密码
                </label>
                <div className="relative">
                  <Lock className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="resetConfirmPwd"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="请再次输入新密码"
                    className={`ios-input w-full h-12 pl-11 pr-11 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] ${
                      confirmMismatch ? 'border-[#DC2626] focus:border-[#DC2626]' : ''
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((v) => !v)}
                    aria-label={showConfirmPassword ? '隐藏确认密码' : '显示确认密码'}
                    className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 rounded text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="w-4.5 h-4.5" />
                    ) : (
                      <Eye className="w-4.5 h-4.5" />
                    )}
                  </button>
                </div>
                {confirmMismatch && (
                  <p className="text-[12px] text-[#B91C1C]">两次输入的新密码不一致</p>
                )}
              </div>
            </>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={loading || loginDisabled || registerDisabled || forgotDisabled}
              className="ios-press w-full h-12 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[15px] font-medium flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed shadow-xs"
            >
              {loading && <Loader2 className="w-4.5 h-4.5 animate-spin" />}
              <span>
                {mode === 'login'
                  ? '登录'
                  : mode === 'register'
                    ? '注册并登录'
                    : forgotStep === 'request'
                      ? '发送重置验证码'
                      : '重置密码'}
              </span>
            </button>
          </div>
        </form>
      </div>

      <p className="mt-6 text-[13.5px] text-[#8C959F] tracking-wide">科研阅读工作台</p>
    </div>
  );
}
