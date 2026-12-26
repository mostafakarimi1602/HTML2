import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Check, Clock3, Copy, ShieldAlert } from 'lucide-react';
import { useLanguage } from '../../hooks/useLanguage';
import { useToast } from '../../hooks/useToast';
import type { PairingCodeResponse } from '../../services/deviceService';
import { formatDateTime } from '../../translations';
import {
  formatCountdown,
  getRemainingValiditySeconds,
  PAIRING_HINT_MAX_LENGTH,
  type PairingErrorKind,
} from '../../utils/pairingCode';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';

interface PairingCodeModalProps {
  open: boolean;
  onClose: () => void;
  deviceNameHint: string;
  ownerLabelHint: string;
  onDeviceNameHintChange: (value: string) => void;
  onOwnerLabelHintChange: (value: string) => void;
  issuing: boolean;
  issuedCode: PairingCodeResponse | null;
  errorKind: PairingErrorKind | null;
  errorMessage: string | null;
  onIssue: () => void;
}

export function PairingCodeModal({
  open,
  onClose,
  deviceNameHint,
  ownerLabelHint,
  onDeviceNameHintChange,
  onOwnerLabelHintChange,
  issuing,
  issuedCode,
  errorKind,
  errorMessage,
  onIssue,
}: PairingCodeModalProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const [copiedCode, setCopiedCode] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open || !issuedCode) {
      setCopiedCode(false);
      return;
    }

    setNowMs(Date.now());
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [open, issuedCode]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const remainingSeconds = issuedCode
    ? getRemainingValiditySeconds(issuedCode.expiresAt, nowMs)
    : 0;
  const isExpired = Boolean(issuedCode) && remainingSeconds <= 0;
  const hintTooLong =
    deviceNameHint.trim().length > PAIRING_HINT_MAX_LENGTH ||
    ownerLabelHint.trim().length > PAIRING_HINT_MAX_LENGTH;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (issuing || hintTooLong) return;
    setCopiedCode(false);
    onIssue();
  };

  const handleCopy = async () => {
    if (!issuedCode || isExpired) return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        showToast(t.devices.pairingCopyFailed, 'error');
        return;
      }
      await navigator.clipboard.writeText(issuedCode.pairingCode);
      setCopiedCode(true);
      showToast(t.devices.pairingCodeCopied, 'success');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedCode(false);
        copyTimerRef.current = null;
      }, 2500);
    } catch {
      showToast(t.devices.pairingCopyFailed, 'error');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t.devices.pairModalTitle}
      subtitle={t.devices.pairModalSubtitle}
      maxWidth="md"
    >
      <form onSubmit={handleSubmit} className="space-y-5" noValidate>
        {issuedCode ? (
          <div className="space-y-3">
            {isExpired ? (
              <div
                role="alert"
                className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 p-4 space-y-2"
              >
                <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
                  <Clock3 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <p className="text-sm font-semibold">{t.devices.pairingCodeExpiredTitle}</p>
                </div>
                <p className="text-xs text-amber-800/90 dark:text-amber-200/90 leading-relaxed">
                  {t.devices.pairingCodeExpiredDesc}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-blue-800 dark:text-blue-300">
                    {t.devices.pairingCodeLabel}
                  </p>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-900 dark:text-blue-200 tabular-nums">
                    <Clock3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{t.devices.pairingCodeRemaining}</span>
                    <span dir="ltr" className="font-mono font-semibold">
                      {formatCountdown(remainingSeconds)}
                    </span>
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <code
                    dir="ltr"
                    className="font-mono text-xl sm:text-2xl font-semibold tracking-widest text-slate-900 dark:text-white select-all break-all"
                  >
                    {issuedCode.pairingCode}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCopy}
                    disabled={isExpired}
                    className="self-start sm:self-auto"
                  >
                    {copiedCode ? (
                      <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                    <span>{copiedCode ? t.common.copied : t.common.copy}</span>
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-blue-200/70 dark:border-blue-900/50 text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                  <span>
                    {t.devices.pairingCodeExpiresAt}{' '}
                    <span className="font-medium text-slate-900 dark:text-white">
                      {formatDateTime(issuedCode.expiresAt, language)}
                    </span>
                  </span>
                </div>

                <p className="text-xs font-medium text-slate-800 dark:text-slate-200 leading-relaxed">
                  {t.devices.pairingNotPairedYet}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {t.devices.pairingOneTimeWarning}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {t.devices.pairingCodeHint}
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pair-device-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  {t.devices.pairingDeviceNameHintLabel} ({t.common.optional})
                </label>
                <span className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">
                  {deviceNameHint.trim().length}/{PAIRING_HINT_MAX_LENGTH}
                </span>
              </div>
              <input
                id="pair-device-name"
                type="text"
                autoComplete="off"
                disabled={issuing}
                maxLength={PAIRING_HINT_MAX_LENGTH}
                value={deviceNameHint}
                onChange={(e) => onDeviceNameHintChange(e.target.value)}
                placeholder={t.devices.pairingDeviceNameHintPlaceholder}
                className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30 disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pair-owner-label"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  {t.devices.pairingOwnerHintLabel} ({t.common.optional})
                </label>
                <span className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">
                  {ownerLabelHint.trim().length}/{PAIRING_HINT_MAX_LENGTH}
                </span>
              </div>
              <input
                id="pair-owner-label"
                type="text"
                autoComplete="off"
                disabled={issuing}
                maxLength={PAIRING_HINT_MAX_LENGTH}
                value={ownerLabelHint}
                onChange={(e) => onOwnerLabelHintChange(e.target.value)}
                placeholder={t.devices.pairingOwnerHintPlaceholder}
                className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30 disabled:opacity-60"
              />
            </div>

            {hintTooLong && (
              <p className="text-xs text-rose-600 dark:text-rose-400">
                {t.devices.pairingHintTooLong}
              </p>
            )}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 p-3.5 flex items-start gap-2.5"
          >
            {errorKind === 'csrf' || errorKind === 'unauthorized' ? (
              <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="space-y-1.5 min-w-0">
              {errorKind === 'unavailable' && (
                <p className="text-xs font-semibold text-rose-800 dark:text-rose-300">
                  {t.devices.pairingUnavailableTitle}
                </p>
              )}
              <p className="text-xs text-rose-700 dark:text-rose-300 leading-relaxed">
                {errorMessage}
              </p>
              {(errorKind === 'unauthorized' || errorKind === 'csrf') && (
                <Link
                  to="/login"
                  className="inline-block text-xs font-medium text-rose-800 dark:text-rose-200 underline hover:opacity-80"
                >
                  {t.devices.pairingSignInAgain}
                </Link>
              )}
            </div>
          </div>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-2 text-xs text-slate-600 dark:text-slate-400">
          <p className="font-semibold text-slate-800 dark:text-slate-200">
            {t.devices.pairingStepsTitle}
          </p>
          <ol className="list-decimal list-inside space-y-1 leading-relaxed">
            <li>{t.devices.pairingStep1}</li>
            <li>{t.devices.pairingStep2}</li>
            <li>{t.devices.pairingStep3}</li>
          </ol>
          <p className="pt-1 text-slate-500 dark:text-slate-400 leading-relaxed">
            {t.devices.pairingAndroidOnlyNote}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
          <Button type="button" variant="outline" onClick={onClose}>
            {t.common.close}
          </Button>
          <Button
            type="submit"
            variant={issuedCode && !isExpired ? 'outline' : 'primary'}
            loading={issuing}
            disabled={hintTooLong}
          >
            {issuedCode ? t.devices.pairingGenerateAnother : t.devices.generateCodeBtn}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
