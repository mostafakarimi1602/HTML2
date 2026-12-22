import type { Language } from '../types';
import { en, type TranslationSchema } from './en';
import { fa } from './fa';

export const translations: Record<Language, TranslationSchema> = { en, fa };

export function getDirection(lang: Language): 'ltr' | 'rtl' {
  return lang === 'fa' ? 'rtl' : 'ltr';
}

export function formatRelativeTime(isoDate: string, lang: Language): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.round(diffMs / 60000);
  const locale = lang === 'fa' ? 'fa-IR' : 'en-US';
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

  if (Math.abs(diffMin) < 1) {
    return lang === 'fa' ? 'لحظاتی پیش' : 'Just now';
  }
  if (Math.abs(diffMin) < 60) {
    return rtf.format(-diffMin, 'minute');
  }
  const diffHr = Math.round(diffMin / 60);
  if (Math.abs(diffHr) < 24) {
    return rtf.format(-diffHr, 'hour');
  }
  const diffDay = Math.round(diffHr / 24);
  if (Math.abs(diffDay) < 30) {
    return rtf.format(-diffDay, 'day');
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date);
}

export function formatDateTime(isoDate: string, lang: Language): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  const locale = lang === 'fa' ? 'fa-IR' : 'en-US';
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatDate(isoDate: string, lang: Language): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  const locale = lang === 'fa' ? 'fa-IR' : 'en-US';
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
  }).format(date);
}

export function formatNumber(value: number, lang: Language): string {
  const locale = lang === 'fa' ? 'fa-IR' : 'en-US';
  return new Intl.NumberFormat(locale).format(value);
}

export function formatCurrencyUsd(value: number, lang: Language): string {
  const locale = lang === 'fa' ? 'fa-IR' : 'en-US';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value);
}
