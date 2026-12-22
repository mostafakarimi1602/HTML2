import { CheckCircle2, Clock3, Slash, Wifi, WifiOff, FileText } from 'lucide-react';
import { useLanguage } from '../../hooks/useLanguage';
import type { CapabilityStatus, DeviceOnlineStatus } from '../../types';

type StateKey = DeviceOnlineStatus | CapabilityStatus | 'paid' | 'pending' | 'demo' | 'active' | 'trial';

interface StateLabelProps {
  state: StateKey;
  className?: string;
}

/**
 * Unboxed icon + text semantic status indicator.
 * Always pairs color with explicit icon and localized text for accessibility.
 */
export function StateLabel({ state, className = '' }: StateLabelProps) {
  const { t } = useLanguage();

  const config: Record<StateKey, { icon: typeof CheckCircle2; color: string; label: string }> = {
    online: {
      icon: Wifi,
      color: 'text-emerald-700 dark:text-emerald-400',
      label: t.status.online,
    },
    offline: {
      icon: WifiOff,
      color: 'text-slate-500 dark:text-slate-400',
      label: t.status.offline,
    },
    connected: {
      icon: CheckCircle2,
      color: 'text-emerald-700 dark:text-emerald-400',
      label: t.status.connected,
    },
    awaiting_permission: {
      icon: Clock3,
      color: 'text-amber-700 dark:text-amber-400',
      label: t.status.awaiting_permission,
    },
    unavailable: {
      icon: Slash,
      color: 'text-slate-500 dark:text-slate-400',
      label: t.status.unavailable,
    },
    paid: {
      icon: CheckCircle2,
      color: 'text-emerald-700 dark:text-emerald-400',
      label: t.status.paid,
    },
    active: {
      icon: CheckCircle2,
      color: 'text-emerald-700 dark:text-emerald-400',
      label: t.status.active,
    },
    pending: {
      icon: Clock3,
      color: 'text-amber-700 dark:text-amber-400',
      label: t.status.pending,
    },
    trial: {
      icon: Clock3,
      color: 'text-blue-700 dark:text-blue-400',
      label: t.status.trial,
    },
    demo: {
      icon: FileText,
      color: 'text-indigo-700 dark:text-indigo-400',
      label: t.status.demo,
    },
  };

  const entry = config[state];
  const Icon = entry.icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${entry.color} ${className}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{entry.label}</span>
    </span>
  );
}
