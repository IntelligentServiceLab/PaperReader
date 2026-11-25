import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, Eye, EyeOff, Loader2, Lock, Mail, User } from 'lucide-react';
import {
  extractToken,
  extractUser,
  fetchCaptchaApi,
  loginApi,
  registerApi,
} from '../api/auth';
import { CaptchaField } from '../components/CaptchaField';
import { PasswordStrengthMeter } from '../components/PasswordStrengthMeter';
import { useAuth } from '../context/AuthContext';
import type { CaptchaResponse } from '../types/workbench';
import { evaluatePassword, isValidEmail, isValidUsername } from '../utils/password';

type AuthMode = 'login' | 'register';

export function LoginPage() {
  const navigate = useNavigate();
  const { completeAuth } = useAuth();

  const [mode, setMode] = useState<AuthMode>('login');
  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [captcha, setCaptcha] = useState<CaptchaResponse | null>(null);
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaError, setCaptchaError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadCaptcha = useCallback(async () => {
    setCaptchaLoading(true);
    setCaptchaError(null);
    try {
      const next = await fetchCaptchaApi();
      setCaptcha(next);
    } catch (err) {
      setCaptchaError(err instanceof Error ? err.message : '验证码加载失败，点击重试');
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCaptcha();
  }, [loadCaptcha]);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
    setNotice(null);
    setPassword('');
    setConfirmPassword('');
    setCaptchaCode('');
    void loadCaptcha();
  };

  const usernameTouched = username.length > 0;
  const usernameInvalid = mode === 'register' && usernameTouched && !isValidUsername(username);
  const emailTouched = email.trim().length > 0;
  const emailInvalid = mode === 'register' && emailTouched && !isValidEmail(email);
  const passwordEval = evaluatePassword(password, username);
  const confirmMismatch =
    mode === 'register' && confirmPassword.length > 0 && password !== confirmPassword;

  const registerDisabled =
    mode === 'register' &&
    (!isValidUsername(username) ||
      emailInvalid ||
      !passwordEval.isValid ||
      password !== confirmPassword ||
      !captchaCode.trim());

  const loginDisabled =
    mode === 'login' && (!identifier.trim() || !password || !captchaCode.trim());

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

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
        navigate('/library', { replace: true });
      } catch (err) {
        setError(err instanceof Error ? err.message : '登录失败，请稍后重试');
        setCaptchaCode('');
        void loadCaptcha();
      } finally {
        setLoading(false);
      }
      return;
    }

    // Register flow
    const trimmedUser = username.trim();
    if (!isValidUsername(trimmedUser)) {
      setError('用户名需为 3~32 位字母、数字、下划线或连字符。');
      return;
    }
    if (email.trim() && !isValidEmail(email)) {
      setError('邮箱格式不正确。');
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
        email: email.trim() || undefined,
        password,
        captchaId: captcha.captchaId,
        captchaCode: trimmedCaptcha,
      });
      const jwt = extractToken(res);
      if (jwt) {
        completeAuth(jwt, extractUser(res, trimmedUser));
        navigate('/library', { replace: true });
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
      setError(err instanceof Error ? err.message : '注册失败，请稍后重试');
      setCaptchaCode('');
      void loadCaptcha();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen paper-dot-bg flex flex-col items-center justify-center px-6 py-10">
      <div className="ios-modal-enter w-full max-w-[540px] bg-white border border-[#E6E4DD] shadow-[0_20px_50px_rgba(28,25,23,0.08)] overflow-hidden">
        {/* Clean Brand Header */}
        <div className="px-10 pt-8 pb-6 border-b border-[#E6E4DD] flex items-center gap-4">
          <div className="w-11 h-11 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
            <BookOpen className="w-5.5 h-5.5" />
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight text-[#1C1917]">
            Paper Reader
          </h1>
        </div>

        {/* Mode Switcher */}
        <div className="px-10 pt-6">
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
        </div>

        <form onSubmit={handleSubmit} className="px-10 pt-6 pb-9 space-y-4">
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

          {mode === 'login' ? (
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
          ) : (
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
                  邮箱（可选）
                </label>
                <div className="relative">
                  <Mail className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@lab.edu"
                    className={`ios-input w-full h-12 pl-11 pr-4 text-[15px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] ${
                      emailInvalid ? 'border-[#DC2626] focus:border-[#DC2626]' : ''
                    }`}
                  />
                </div>
                {emailInvalid && (
                  <p className="text-[12px] text-[#B91C1C]">请输入有效的邮箱地址</p>
                )}
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <label htmlFor="password" className="block text-[13.5px] font-medium text-[#57606A]">
              密码
            </label>
            <div className="relative">
              <Lock className="w-4.5 h-4.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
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

            {mode === 'register' && (
              <PasswordStrengthMeter password={password} username={username} />
            )}
          </div>

          {mode === 'register' && (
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
          )}

          <CaptchaField
            value={captchaCode}
            onChange={setCaptchaCode}
            captcha={captcha}
            loading={captchaLoading}
            error={captchaError}
            onRefresh={() => void loadCaptcha()}
          />

          <div className="pt-2">
            <button
              type="submit"
              disabled={loading || loginDisabled || registerDisabled}
              className="ios-press w-full h-12 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[15px] font-medium flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed shadow-xs"
            >
              {loading && <Loader2 className="w-4.5 h-4.5 animate-spin" />}
              <span>{mode === 'login' ? '登录' : '注册并登录'}</span>
            </button>
          </div>
        </form>
      </div>

      <p className="mt-6 text-[13.5px] text-[#8C959F] tracking-wide">科研阅读工作台</p>
    </div>
  );
}
