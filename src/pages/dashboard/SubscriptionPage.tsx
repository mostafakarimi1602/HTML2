import { useEffect, useState } from 'react';
import { Check, CreditCard, ServerOff } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { isUnavailableApiError } from '../../services/apiClient';
import { billingService } from '../../services/billingService';
import { formatCurrencyUsd, formatDate } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { StateLabel } from '../../components/ui/StateLabel';
import { EmptyState, SkeletonRow } from '../../components/ui/EmptyState';
import type { BillingCycle, BillingInvoice, PlanId, SubscriptionState } from '../../types';

type LoadState = 'loading' | 'ready' | 'unavailable' | 'networkError' | 'error';

function classifyError(code?: string): LoadState {
  if (code === 'NETWORK_ERROR') return 'networkError';
  if (isUnavailableApiError(code)) return 'unavailable';
  return 'error';
}

export function SubscriptionPage() {
  const { t, language } = useLanguage();

  const plans = billingService.getPlans();
  const [subscription, setSubscription] = useState<SubscriptionState | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [subState, setSubState] = useState<LoadState>('loading');
  const [invState, setInvState] = useState<LoadState>('loading');
  const [cycle, setCycle] = useState<BillingCycle>('monthly');

  useEffect(() => {
    let active = true;
    Promise.allSettled([billingService.getSubscription(), billingService.getInvoices()]).then(
      ([subSettled, invSettled]) => {
        if (!active) return;
        if (subSettled.status === 'fulfilled' && subSettled.value.ok && subSettled.value.data) {
          setSubscription(subSettled.value.data);
          setCycle(subSettled.value.data.billingCycle);
          setSubState('ready');
        } else {
          setSubscription(null);
          const code = subSettled.status === 'fulfilled' ? subSettled.value.error?.code : 'NETWORK_ERROR';
          setSubState(classifyError(code));
        }

        if (invSettled.status === 'fulfilled' && invSettled.value.ok && invSettled.value.data) {
          setInvoices(invSettled.value.data);
          setInvState('ready');
        } else {
          setInvoices([]);
          const code = invSettled.status === 'fulfilled' ? invSettled.value.error?.code : 'NETWORK_ERROR';
          setInvState(classifyError(code));
        }
      }
    );
    return () => {
      active = false;
    };
  }, []);

  const planMeta = (id: PlanId) => {
    if (id === 'free') return { name: t.landing.planFreeName, desc: t.landing.planFreeDesc };
    if (id === 'pro') return { name: t.landing.planProName, desc: t.landing.planProDesc };
    return { name: t.landing.planBusinessName, desc: t.landing.planBusinessDesc };
  };

  const comparisonRows = [
    {
      label: t.subscription.rows.maxDevices,
      free: t.subscription.values.upTo3,
      pro: t.subscription.values.upTo25,
      biz: t.subscription.values.upTo250,
    },
    {
      label: t.subscription.rows.seats,
      free: t.subscription.values.oneSeat,
      pro: t.subscription.values.fiveSeats,
      biz: t.subscription.values.unlimitedSeats,
    },
    {
      label: t.subscription.rows.auditRetention,
      free: t.subscription.values.days7,
      pro: t.subscription.values.days90,
      biz: t.subscription.values.days365,
    },
    {
      label: t.subscription.rows.pairingCodes,
      free: t.subscription.values.included,
      pro: t.subscription.values.included,
      biz: t.subscription.values.included,
    },
    {
      label: t.subscription.rows.screenMirroring,
      free: t.subscription.values.limited,
      pro: t.subscription.values.included,
      biz: t.subscription.values.included,
    },
    {
      label: t.subscription.rows.storage,
      free: t.subscription.values.r2_1gb,
      pro: t.subscription.values.r2_25gb,
      biz: t.subscription.values.r2_250gb,
    },
    {
      label: t.subscription.rows.sso,
      free: t.subscription.values.notIncluded,
      pro: t.subscription.values.notIncluded,
      biz: t.subscription.values.included,
    },
  ];

  return (
    <DashboardLayout pageTitle={t.subscription.title}>
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
              {t.subscription.title}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t.subscription.subtitle}
            </p>
          </div>

          <div className="inline-flex self-start items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 p-1">
            <button
              type="button"
              onClick={() => setCycle('monthly')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                cycle === 'monthly'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t.landing.monthly}
            </button>
            <button
              type="button"
              onClick={() => setCycle('annual')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                cycle === 'annual'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t.landing.annual} · {t.landing.annualSavings}
            </button>
          </div>
        </div>

        {/* Billing availability notice */}
        {subState !== 'ready' && subState !== 'loading' && (
          <Card padding="md" className="border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {subState === 'networkError'
                  ? t.common.networkErrorTitle
                  : t.subscription.billingUnavailableTitle}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {subState === 'networkError'
                  ? t.common.networkErrorDesc
                  : t.subscription.billingUnavailableDesc}
              </p>
            </div>
          </Card>
        )}

        {/* Current subscription summary when available from API */}
        {subState === 'ready' && subscription && (
          <Card padding="md" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {t.subscription.currentPlanLabel}
              </p>
              <p className="text-lg font-semibold text-slate-900 dark:text-white">
                {planMeta(subscription.planId).name}
              </p>
            </div>
            <div className="text-sm text-slate-600 dark:text-slate-400 tabular-nums">
              {t.subscription.renewsOn}: {formatDate(subscription.renewsAt, language)}
            </div>
          </Card>
        )}

        {/* Reference plans grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {plans.map((plan) => {
            const info = planMeta(plan.id);
            const price = cycle === 'monthly' ? plan.monthlyPriceUsd : plan.annualPriceUsd;
            const isCurrent =
              subState === 'ready' &&
              subscription?.planId === plan.id &&
              subscription?.billingCycle === cycle;
            return (
              <Card
                key={plan.id}
                padding="lg"
                className={`flex flex-col justify-between ${
                  plan.highlighted
                    ? 'border-blue-600 dark:border-blue-500 ring-1 ring-blue-600/20'
                    : ''
                }`}
              >
                <div className="space-y-5">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                        {info.name}
                      </h2>
                      {isCurrent && (
                        <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          {t.subscription.currentPlanLabel}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-slate-500 dark:text-slate-400">{info.desc}</p>
                  </div>

                  <div className="flex items-baseline gap-1.5">
                    <span className="text-3xl font-semibold tracking-tight text-slate-900 dark:text-white tabular-nums">
                      {formatCurrencyUsd(price, language)}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {t.landing.perMonth}
                    </span>
                  </div>

                  <ul className="space-y-2.5 border-t border-slate-200 dark:border-slate-800 pt-4">
                    {plan.features.map((featKey) => (
                      <li
                        key={featKey}
                        className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300"
                      >
                        <Check className="h-4 w-4 shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
                        <span>
                          {t.subscription.planFeatures[featKey as keyof typeof t.subscription.planFeatures]}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="pt-6">
                  <Button fullWidth disabled variant="outline">
                    {isCurrent ? t.subscription.currentButton : t.subscription.billingDisabledBtn}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">{t.meta.placeholderPricing}</p>

        {/* Feature comparison */}
        <Card padding="none">
          <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.subscription.comparisonTitle}
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-6 text-start font-medium">
                    {t.subscription.comparisonFeature}
                  </th>
                  <th className="py-3 px-4 text-start font-medium">{t.landing.planFreeName}</th>
                  <th className="py-3 px-4 text-start font-medium text-blue-700 dark:text-blue-400">
                    {t.landing.planProName}
                  </th>
                  <th className="py-3 px-6 text-start font-medium">{t.landing.planBusinessName}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {comparisonRows.map((row) => (
                  <tr key={row.label}>
                    <td className="py-3.5 px-6 font-medium text-slate-800 dark:text-slate-200">
                      {row.label}
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 dark:text-slate-400">{row.free}</td>
                    <td className="py-3.5 px-4 text-slate-900 dark:text-white font-medium">
                      {row.pro}
                    </td>
                    <td className="py-3.5 px-6 text-slate-600 dark:text-slate-400">{row.biz}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Billing history */}
        <Card padding="none">
          <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.subscription.billingHistoryTitle}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t.subscription.billingHistorySubtitle}
            </p>
          </div>
          {invState === 'loading' ? (
            <div>
              <SkeletonRow />
              <SkeletonRow />
            </div>
          ) : invState !== 'ready' ? (
            <div className="p-8">
              <EmptyState
                icon={ServerOff}
                title={
                  invState === 'networkError'
                    ? t.common.networkErrorTitle
                    : t.subscription.billingUnavailableTitle
                }
                description={
                  invState === 'networkError'
                    ? t.common.networkErrorDesc
                    : t.subscription.billingHistoryUnavailableDesc
                }
              />
            </div>
          ) : invoices.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={CreditCard}
                title={t.subscription.noInvoicesTitle}
                description={t.subscription.noInvoicesDesc}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-6 text-start font-medium">
                      {t.subscription.invoiceColumns.invoice}
                    </th>
                    <th className="py-3 px-4 text-start font-medium">
                      {t.subscription.invoiceColumns.date}
                    </th>
                    <th className="py-3 px-4 text-start font-medium">
                      {t.subscription.invoiceColumns.plan}
                    </th>
                    <th className="py-3 px-4 text-end font-medium">
                      {t.subscription.invoiceColumns.amount}
                    </th>
                    <th className="py-3 px-6 text-end font-medium">
                      {t.subscription.invoiceColumns.status}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-3.5 px-6 font-mono text-xs text-slate-800 dark:text-slate-200">
                        {inv.referenceCode}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                        {formatDate(inv.date, language)}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                        {inv.planName}
                      </td>
                      <td className="py-3.5 px-4 text-end text-slate-900 dark:text-white font-medium tabular-nums">
                        {formatCurrencyUsd(inv.amountUsd, language)}
                      </td>
                      <td className="py-3.5 px-6 text-end">
                        <StateLabel state={inv.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </DashboardLayout>
  );
}
