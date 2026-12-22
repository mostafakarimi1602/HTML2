import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { billingService } from '../../services/billingService';
import { deviceService } from '../../services/deviceService';
import { formatCurrencyUsd, formatDate } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { StateLabel } from '../../components/ui/StateLabel';
import { Modal } from '../../components/ui/Modal';
import type { BillingCycle, BillingInvoice, PlanId, SubscriptionState } from '../../types';

export function SubscriptionPage() {
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const { showToast } = useToast();

  const plans = billingService.getPlans();
  const [subscription, setSubscription] = useState<SubscriptionState | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [targetPlan, setTargetPlan] = useState<PlanId | null>(null);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    Promise.all([billingService.getSubscription(), billingService.getInvoices()]).then(
      ([subRes, invRes]) => {
        if (subRes.ok && subRes.data) {
          setSubscription(subRes.data);
          setCycle(subRes.data.billingCycle);
        }
        if (invRes.ok && invRes.data) setInvoices(invRes.data);
      }
    );
  }, []);

  const planMeta = (id: PlanId) => {
    if (id === 'free') return { name: t.landing.planFreeName, desc: t.landing.planFreeDesc };
    if (id === 'pro') return { name: t.landing.planProName, desc: t.landing.planProDesc };
    return { name: t.landing.planBusinessName, desc: t.landing.planBusinessDesc };
  };

  const handleConfirmUpgrade = async () => {
    if (!targetPlan) return;
    setUpdating(true);
    const res = await billingService.changePlan(targetPlan, cycle);
    setUpdating(false);
    if (res.ok && res.data) {
      setSubscription(res.data);
      deviceService.logAccountEvent(
        'planUpdated',
        `Selected ${targetPlan} (${cycle}) in preview mode`,
        'billing',
        user?.fullName || 'Workspace Owner'
      );
      showToast(t.subscription.upgradeSuccess, 'success');
    }
    setTargetPlan(null);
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

        {/* Plans grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {plans.map((plan) => {
            const info = planMeta(plan.id);
            const price = cycle === 'monthly' ? plan.monthlyPriceUsd : plan.annualPriceUsd;
            const isCurrent = subscription?.planId === plan.id && subscription?.billingCycle === cycle;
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
                  <Button
                    fullWidth
                    disabled={isCurrent}
                    variant={isCurrent ? 'outline' : plan.highlighted ? 'primary' : 'outline'}
                    onClick={() => setTargetPlan(plan.id)}
                  >
                    {isCurrent ? t.subscription.currentButton : t.subscription.upgradePlan}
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
        </Card>
      </div>

      <Modal
        open={Boolean(targetPlan)}
        onClose={() => setTargetPlan(null)}
        title={t.subscription.upgradeModalTitle}
        maxWidth="sm"
      >
        <div className="space-y-5">
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {t.subscription.upgradeModalDesc}
          </p>
          {targetPlan && (
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              {planMeta(targetPlan).name} ·{' '}
              {cycle === 'monthly' ? t.landing.monthly : t.landing.annual}
            </p>
          )}
          <div className="flex justify-end gap-2.5">
            <Button variant="outline" onClick={() => setTargetPlan(null)}>
              {t.common.cancel}
            </Button>
            <Button loading={updating} onClick={handleConfirmUpgrade}>
              {t.common.confirm}
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardLayout>
  );
}
