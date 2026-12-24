import type {
  ApiResult,
  BillingCycle,
  BillingInvoice,
  PlanId,
  SubscriptionPlan,
  SubscriptionState,
} from '../types';
import { apiRequest } from './apiClient';

/**
 * Static reference tier specifications for informational display only.
 * Commercial pricing and online checkout are not yet active.
 */
export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'free',
    monthlyPriceUsd: 0,
    annualPriceUsd: 0,
    maxDevices: '3',
    retentionDays: 7,
    teamSeats: '1',
    features: ['free1', 'free2', 'free3', 'free4'],
  },
  {
    id: 'pro',
    monthlyPriceUsd: 19,
    annualPriceUsd: 15,
    maxDevices: '25',
    retentionDays: 90,
    teamSeats: '5',
    features: ['pro1', 'pro2', 'pro3', 'pro4'],
    highlighted: true,
  },
  {
    id: 'business',
    monthlyPriceUsd: 69,
    annualPriceUsd: 55,
    maxDevices: '250',
    retentionDays: 365,
    teamSeats: 'unlimited',
    features: ['biz1', 'biz2', 'biz3', 'biz4'],
  },
];

export const billingService = {
  getPlans(): SubscriptionPlan[] {
    return SUBSCRIPTION_PLANS;
  },

  async getSubscription(): Promise<ApiResult<SubscriptionState>> {
    return apiRequest<SubscriptionState>('/api/billing/subscription', {
      method: 'GET',
      credentials: 'include',
    });
  },

  async getInvoices(): Promise<ApiResult<BillingInvoice[]>> {
    return apiRequest<BillingInvoice[]>('/api/billing/invoices', {
      method: 'GET',
      credentials: 'include',
    });
  },

  async changePlan(
    _planId: PlanId,
    _billingCycle: BillingCycle
  ): Promise<ApiResult<SubscriptionState>> {
    return {
      ok: false,
      source: 'api',
      error: {
        code: 'BILLING_UNAVAILABLE',
        message: 'Online billing and plan changes are not yet enabled.',
      },
    };
  },
};
