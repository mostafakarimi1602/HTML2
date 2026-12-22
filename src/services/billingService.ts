import { APP_CONFIG } from '../config/app';
import type {
  ApiResult,
  BillingCycle,
  BillingInvoice,
  PlanId,
  SubscriptionPlan,
  SubscriptionState,
} from '../types';
import { apiRequest, shouldUseMockAdapter } from './apiClient';
import {
  defaultSubscription,
  readStorage,
  SAMPLE_INVOICES,
  SUBSCRIPTION_PLANS,
  writeStorage,
} from './mockAdapters';

export const billingService = {
  getPlans(): SubscriptionPlan[] {
    return SUBSCRIPTION_PLANS;
  },

  async getSubscription(): Promise<ApiResult<SubscriptionState>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<SubscriptionState>('/api/billing/subscription');
    }
    const state = readStorage<SubscriptionState>(
      APP_CONFIG.storageKeys.subscription,
      defaultSubscription
    );
    return { ok: true, source: 'mock', data: state };
  },

  async getInvoices(): Promise<ApiResult<BillingInvoice[]>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<BillingInvoice[]>('/api/billing/invoices');
    }
    return { ok: true, source: 'mock', data: SAMPLE_INVOICES };
  },

  async changePlan(planId: PlanId, billingCycle: BillingCycle): Promise<ApiResult<SubscriptionState>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<SubscriptionState>('/api/billing/subscription', {
        method: 'POST',
        body: { planId, billingCycle },
      });
    }
    await new Promise((r) => setTimeout(r, 240));
    const updated: SubscriptionState = {
      planId,
      billingCycle,
      renewsAt: new Date(Date.now() + (billingCycle === 'annual' ? 365 : 30) * 86400000).toISOString(),
      status: 'demo',
      updatedAt: new Date().toISOString(),
    };
    writeStorage(APP_CONFIG.storageKeys.subscription, updated);
    return { ok: true, source: 'mock', data: updated };
  },
};
