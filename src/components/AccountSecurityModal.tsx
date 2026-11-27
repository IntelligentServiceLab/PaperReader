import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Loader2, LogOut, Mail, ShieldAlert, X } from 'lucide-react';
import { changePasswordApi, updateEmailApi } from '../api/auth';
import { useAuth } from '../context/AuthContext';
import { evaluatePassword, isValidEmail } from '../utils/password';
import { PasswordStrengthMeter } from './PasswordStrengthMeter';

interface AccountSecurityModalProps {
  open: boolean;
  username?: string;
  onClose: () => void;
  onLogoutAll: () => Promise<void>;
}

type SecurityTab = 'password' | 'email';

export function AccountSecurityModal({
  open,
  username,
  onClose,
  onLogoutAll,
}: AccountSecurityModalProps) {
  const { user, updateUser } = useAuth();
  const effectiveUsername = username ?? user?.username;
  const currentEmail = user?.email ?? null;

  const [tab, setTab] = useState<SecurityTab>('password');

  // Change password state
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOld, setShowOld] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  // Bind / update email state
  const [newEmail, setNewEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [showEmailPwd, setShowEmailPwd] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);
  const [loggingOutAll, setLoggingOutAll] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSuccessMsg(null);
    setConfirmLogoutAll(false);
    setNewEmail(currentEmail ?? '');
    setEmailPassword('');
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !saving && !loggingOutAll) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, currentEmail, saving, loggingOutAll, onClose]);

  if (!open) return null;

  const switchTab = (nextTab: SecurityTab) => {
    setTab(nextTab);
    setError(null);
    setSuccessMsg(null);
  };

  const newEval = evaluatePassword(newPassword, effectiveUsername);
  const mismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const passwordSubmitDisabled =
    saving ||
    !oldPassword ||
    !newEval.isValid ||
    newPassword !== confirmPassword;

  const trimmedNewEmail = newEmail.trim();
  const emailTouched = trimmedNewEmail.length > 0;
  const emailInvalid = emailTouched && !isValidEmail(trimmedNewEmail);
  const emailSubmitDisabled =
    saving || !isValidEmail(trimmedNewEmail) || !emailPassword;

  const handlePasswordSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!oldPassword) {
      setError('请输入原密码。');
      return;
    }
    if (!newEval.isValid) {
      setError('新密码不符合复杂度要求。');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致。');
      return;
    }

    setSaving(true);
    try {
      await changePasswordApi({ oldPassword, newPassword });
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMsg('密码已更新成功。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setSaving(false);
    }
  };

  const handleEmailSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!trimmedNewEmail || !isValidEmail(trimmedNewEmail)) {
      setError('请输入有效的邮箱地址。');
      return;
    }
    if (!emailPassword) {
      setError('请输入当前登录密码以验证身份。');
      return;
    }

    setSaving(true);
    try {
      const updatedProfile = await updateEmailApi({
        currentPassword: emailPassword,
        newEmail: trimmedNewEmail,
      });
      updateUser(updatedProfile);
      setEmailPassword('');
      setSuccessMsg(currentEmail ? '绑定邮箱已更新。' : '邮箱绑定成功，可用于找回密码。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新邮箱失败');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmLogoutAll = async () => {
    setLoggingOutAll(true);
    setError(null);
    try {
      await onLogoutAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '退出全部设备失败');
      setLoggingOutAll(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 ios-modal-backdrop flex items-center justify-center p-4"
      onClick={() => {
        if (!saving && !loggingOutAll) onClose();
      }}
    >
      <div
        className="ios-modal-enter w-full max-w-[460px] max-h-[90vh] flex flex-col bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#ECEAE4] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
              <KeyRound className="w-4 h-4 text-[#D97706]" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em]">账号安全</h2>
              {effectiveUsername && (
                <p className="text-[11.5px] text-[#78716C] truncate">
                  {effectiveUsername}
                  {' · '}
                  {currentEmail ? currentEmail : '未绑定邮箱'}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving || loggingOutAll}
            title="关闭"
            className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] cursor-pointer disabled:opacity-45 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          <div className="ios-segment grid grid-cols-2">
            <button
              type="button"
              onClick={() => switchTab('password')}
              className={`ios-press py-1.5 rounded-[9px] text-[12.5px] font-medium cursor-pointer ${
                tab === 'password'
                  ? 'ios-segment-active'
                  : 'text-[#57606A] hover:text-[#1F2328]'
              }`}
            >
              修改密码
            </button>
            <button
              type="button"
              onClick={() => switchTab('email')}
              className={`ios-press py-1.5 rounded-[9px] text-[12.5px] font-medium cursor-pointer ${
                tab === 'email'
                  ? 'ios-segment-active'
                  : 'text-[#57606A] hover:text-[#1F2328]'
              }`}
            >
              {currentEmail ? '修改邮箱' : '绑定邮箱'}
            </button>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12.5px]">
              {error}
            </div>
          )}
          {successMsg && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[12.5px]">
              {successMsg}
            </div>
          )}

          {tab === 'password' ? (
            <form onSubmit={handlePasswordSubmit} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="secOldPwd" className="block text-[12px] text-[#57534E]">
                  原密码
                </label>
                <div className="relative">
                  <input
                    id="secOldPwd"
                    type={showOld ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={oldPassword}
                    onChange={(e) => setOldPassword(e.target.value)}
                    placeholder="请输入当前密码"
                    className="ios-input w-full h-10 pl-3 pr-9 text-[13.5px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOld((v) => !v)}
                    aria-label={showOld ? '隐藏原密码' : '显示原密码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                  >
                    {showOld ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="secNewPwd" className="block text-[12px] text-[#57534E]">
                  新密码
                </label>
                <div className="relative">
                  <input
                    id="secNewPwd"
                    type={showNew ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="请输入新密码"
                    className="ios-input w-full h-10 pl-3 pr-9 text-[13.5px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNew((v) => !v)}
                    aria-label={showNew ? '隐藏新密码' : '显示新密码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                  >
                    {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <PasswordStrengthMeter password={newPassword} username={effectiveUsername} />
              </div>

              <div className="space-y-1">
                <label htmlFor="secConfirmPwd" className="block text-[12px] text-[#57534E]">
                  确认新密码
                </label>
                <div className="relative">
                  <input
                    id="secConfirmPwd"
                    type={showConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="请再次输入新密码"
                    className={`ios-input w-full h-10 pl-3 pr-9 text-[13.5px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] ${
                      mismatch ? 'border-[#DC2626] focus:border-[#DC2626]' : ''
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((v) => !v)}
                    aria-label={showConfirm ? '隐藏确认密码' : '显示确认密码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                  >
                    {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {mismatch && (
                  <p className="text-[12px] text-[#B91C1C]">两次输入的新密码不一致</p>
                )}
              </div>

              <button
                type="submit"
                disabled={passwordSubmitDisabled}
                className="ios-press w-full h-10 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[13px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed transition-colors shadow-xs"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>保存新密码</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleEmailSubmit} className="space-y-3">
              <div className="px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#ECEAE4] text-[12px] text-[#57534E] flex items-center gap-2">
                <Mail className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                <span className="truncate">
                  {currentEmail
                    ? `当前绑定邮箱：${currentEmail}`
                    : '尚未绑定邮箱，绑定后可用于登录时忘记密码找回。'}
                </span>
              </div>

              <div className="space-y-1">
                <label htmlFor="secNewEmail" className="block text-[12px] text-[#57534E]">
                  {currentEmail ? '新邮箱地址' : '邮箱地址'}
                </label>
                <input
                  id="secNewEmail"
                  type="email"
                  autoComplete="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="name@lab.edu"
                  className={`ios-input w-full h-10 px-3 text-[13.5px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E] ${
                    emailInvalid ? 'border-[#DC2626] focus:border-[#DC2626]' : ''
                  }`}
                />
                {emailInvalid && (
                  <p className="text-[12px] text-[#B91C1C]">请输入有效的邮箱地址</p>
                )}
              </div>

              <div className="space-y-1">
                <label htmlFor="secEmailPwd" className="block text-[12px] text-[#57534E]">
                  当前密码验证
                </label>
                <div className="relative">
                  <input
                    id="secEmailPwd"
                    type={showEmailPwd ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={emailPassword}
                    onChange={(e) => setEmailPassword(e.target.value)}
                    placeholder="请输入当前登录密码"
                    className="ios-input w-full h-10 pl-3 pr-9 text-[13.5px] rounded-xl text-[#1C1917] placeholder:text-[#A8A29E]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowEmailPwd((v) => !v)}
                    aria-label={showEmailPwd ? '隐藏密码' : '显示密码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                  >
                    {showEmailPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={emailSubmitDisabled}
                className="ios-press w-full h-10 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[13px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed transition-colors shadow-xs"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{currentEmail ? '更新绑定邮箱' : '确认绑定邮箱'}</span>
              </button>
            </form>
          )}

          {/* Logout All Devices Section */}
          <div className="pt-4 border-t border-[#E6E4DD] space-y-2.5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[13px] font-semibold text-[#1F2328] flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-[#DC2626]" />
                  <span>退出全部设备</span>
                </h3>
                <p className="mt-0.5 text-[11.5px] text-[#57606A]">
                  吊销当前账号在所有设备上的登录会话，并立即退出当前工作台。
                </p>
              </div>
            </div>

            {confirmLogoutAll ? (
              <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-between gap-2">
                <span className="text-[12px] text-[#B91C1C] font-medium">
                  确定退出全部已登录设备？
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={loggingOutAll}
                    onClick={() => void handleConfirmLogoutAll()}
                    className="h-7.5 px-2.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-55 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    {loggingOutAll && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>确认退出</span>
                  </button>
                  <button
                    type="button"
                    disabled={loggingOutAll}
                    onClick={() => setConfirmLogoutAll(false)}
                    className="h-7.5 px-2.5 rounded-md border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12px] text-[#57606A] cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmLogoutAll(true)}
                className="w-full h-9 rounded-lg border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>退出全部设备</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
