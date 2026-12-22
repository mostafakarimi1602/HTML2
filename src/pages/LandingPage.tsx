import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Lock,
  ShieldCheck,
  Eye,
  FileCheck2,
  CheckCircle2,
} from 'lucide-react';
import { MarketingLayout } from '../layouts/MarketingLayout';
import { APP_CONFIG } from '../config/app';
import { useLanguage } from '../hooks/useLanguage';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { billingService } from '../services/billingService';
import { formatCurrencyUsd } from '../translations';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Input, Textarea } from '../components/ui/Input';
import { SafeImage } from '../components/ui/SafeImage';
import type { BillingCycle } from '../types';

export function LandingPage() {
  const { t, language, isRtl } = useLanguage();
  const { loginDemo } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [contactForm, setContactForm] = useState({
    name: '',
    email: '',
    topic: 'general',
    message: '',
  });
  const [contactErrors, setContactErrors] = useState<Record<string, string>>({});
  const [contactSubmitted, setContactSubmitted] = useState(false);

  const ArrowIcon = isRtl ? ArrowLeft : ArrowRight;
  const plans = billingService.getPlans();

  const handleOpenDemo = async () => {
    await loginDemo();
    navigate('/dashboard');
  };

  const handleContactSubmit = (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!contactForm.name.trim()) errs.name = t.auth.errors.requiredName;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactForm.email.trim())) {
      errs.email = t.auth.errors.invalidEmail;
    }
    if (contactForm.message.trim().length < 10) {
      errs.message = language === 'fa' ? 'لطفاً حداقل ۱۰ کاراکتر بنویسید.' : 'Please enter at least 10 characters.';
    }
    setContactErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setContactSubmitted(true);
    showToast(t.landing.contactSuccessTitle, 'success');
  };

  const features = [
    { title: t.landing.feature1Title, desc: t.landing.feature1Desc, span: 'lg:col-span-2' },
    { title: t.landing.feature2Title, desc: t.landing.feature2Desc, span: 'lg:col-span-1' },
    { title: t.landing.feature3Title, desc: t.landing.feature3Desc, span: 'lg:col-span-1' },
    { title: t.landing.feature4Title, desc: t.landing.feature4Desc, span: 'lg:col-span-2' },
    { title: t.landing.feature5Title, desc: t.landing.feature5Desc, span: 'lg:col-span-2' },
    { title: t.landing.feature6Title, desc: t.landing.feature6Desc, span: 'lg:col-span-1' },
  ];

  const securityPoints = [
    { icon: Eye, title: t.landing.securityPoint1Title, desc: t.landing.securityPoint1Desc },
    { icon: Lock, title: t.landing.securityPoint2Title, desc: t.landing.securityPoint2Desc },
    { icon: ShieldCheck, title: t.landing.securityPoint3Title, desc: t.landing.securityPoint3Desc },
    { icon: FileCheck2, title: t.landing.securityPoint4Title, desc: t.landing.securityPoint4Desc },
  ];

  const steps = [
    { num: '01', title: t.landing.step1Title, desc: t.landing.step1Desc },
    { num: '02', title: t.landing.step2Title, desc: t.landing.step2Desc },
    { num: '03', title: t.landing.step3Title, desc: t.landing.step3Desc },
    { num: '04', title: t.landing.step4Title, desc: t.landing.step4Desc },
  ];

  const faqs = [
    { q: t.landing.faq1Q, a: t.landing.faq1A },
    { q: t.landing.faq2Q, a: t.landing.faq2A },
    { q: t.landing.faq3Q, a: t.landing.faq3A },
    { q: t.landing.faq4Q, a: t.landing.faq4A },
    { q: t.landing.faq5Q, a: t.landing.faq5A },
    { q: t.landing.faq6Q, a: t.landing.faq6A },
  ];

  const metrics = [
    { value: t.landing.metric1Value, label: t.landing.metric1Label },
    { value: t.landing.metric2Value, label: t.landing.metric2Label },
    { value: t.landing.metric3Value, label: t.landing.metric3Label },
    { value: t.landing.metric4Value, label: t.landing.metric4Label },
  ];

  const planMeta = (id: string) => {
    if (id === 'free') return { name: t.landing.planFreeName, desc: t.landing.planFreeDesc };
    if (id === 'pro') return { name: t.landing.planProName, desc: t.landing.planProDesc };
    return { name: t.landing.planBusinessName, desc: t.landing.planBusinessDesc };
  };

  return (
    <MarketingLayout>
      {/* Hero section */}
      <section className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-12 pb-12 lg:pt-16 lg:pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                {t.landing.heroKicker}
              </p>
              <h1
                className="font-semibold tracking-tight text-slate-950 dark:text-white text-balance leading-[1.12]"
                style={{ fontSize: 'clamp(2.1rem, 4vw, 3.4rem)' }}
              >
                {t.landing.heroTitle}
              </h1>
              <p className="max-w-xl text-base sm:text-[17px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {t.landing.heroSubtitle}
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link to="/register">
                  <Button size="lg">
                    <span>{t.landing.heroPrimaryCta}</span>
                    <ArrowIcon className="h-4 w-4 shrink-0" />
                  </Button>
                </Link>
                <Button size="lg" variant="outline" onClick={handleOpenDemo}>
                  {t.landing.heroPreviewLink}
                </Button>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{t.landing.heroNote}</span>
              </div>
            </div>

            <div className="lg:col-span-6 flex">
              <div className="relative w-full overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-900 min-h-[280px] sm:min-h-[360px]">
                <SafeImage
                  src={APP_CONFIG.images.heroWorkspace}
                  alt={t.landing.heroTitle}
                  className="h-full w-full lg:h-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/75 via-slate-950/25 to-transparent p-5 sm:p-6">
                  <p className="text-xs font-medium text-blue-200">
                    {t.meta.brand} · {t.meta.demoBadge}
                  </p>
                  <p className="mt-1 text-sm text-white/95 max-w-md">
                    {t.landing.introSubtitle}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Full-width 4-column metric strip */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 gap-6 border-t border-slate-200 dark:border-slate-800 pt-8">
            {metrics.map((metric) => (
              <div key={metric.label} className="space-y-1">
                <p className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-white tabular-nums">
                  {metric.value}
                </p>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                  {metric.label}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Product intro & asymmetric feature bento */}
      <section id="features" className="py-16 sm:py-24 bg-slate-50 dark:bg-slate-950">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl space-y-3 mb-12">
            <h2 className="text-2xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
              {t.landing.featuresTitle}
            </h2>
            <p className="text-base text-slate-600 dark:text-slate-400 leading-relaxed">
              {t.landing.featuresSubtitle}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {features.map((feat) => (
              <Card
                key={feat.title}
                padding="lg"
                className={`${feat.span} flex flex-col justify-between transition-colors hover:border-blue-300 dark:hover:border-blue-800`}
              >
                <div className="space-y-3">
                  <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                    {feat.title}
                  </h3>
                  <p className="text-sm sm:text-[15px] text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
                    {feat.desc}
                  </p>
                </div>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* Security & privacy section */}
      <section
        id="security"
        className="py-16 sm:py-24 border-y border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
            <div className="lg:col-span-5 flex">
              <div className="w-full overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 min-h-[280px]">
                <SafeImage
                  src={APP_CONFIG.images.securityVisual}
                  alt={t.landing.securityTitle}
                  aspectClass="aspect-[4/3]"
                  className="h-full w-full object-cover"
                />
              </div>
            </div>

            <div className="lg:col-span-7 flex flex-col justify-center space-y-8">
              <div className="space-y-3">
                <h2 className="text-2xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
                  {t.landing.securityTitle}
                </h2>
                <p className="text-base text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
                  {t.landing.securitySubtitle}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-2">
                {securityPoints.map((pt) => {
                  const Icon = pt.icon;
                  return (
                    <div key={pt.title} className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-4">
                      <Icon className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {pt.title}
                      </h3>
                      <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                        {pt.desc}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="how-it-works" className="py-16 sm:py-24 bg-slate-50 dark:bg-slate-950">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
            <div className="lg:col-span-7 space-y-8">
              <div className="space-y-3 max-w-xl">
                <h2 className="text-2xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
                  {t.landing.howTitle}
                </h2>
                <p className="text-base text-slate-600 dark:text-slate-400 leading-relaxed">
                  {t.landing.howSubtitle}
                </p>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
                {steps.map((step) => (
                  <div key={step.num} className="grid grid-cols-1 sm:grid-cols-12 gap-3 py-6">
                    <span className="sm:col-span-2 font-mono text-sm font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                      {step.num}
                    </span>
                    <div className="sm:col-span-10 space-y-1.5">
                      <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        {step.title}
                      </h3>
                      <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                        {step.desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 lg:sticky lg:top-24">
              <div className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                <SafeImage
                  src={APP_CONFIG.images.devicePairing}
                  alt={t.landing.howTitle}
                  aspectClass="aspect-[4/3]"
                  className="w-full h-full object-cover"
                />
                <div className="p-6 space-y-3 border-t border-slate-200 dark:border-slate-800">
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {t.landing.introTitle}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {t.meta.demoBanner}
                  </p>
                  <Link to="/register" className="inline-block pt-1">
                    <Button size="sm">{t.landing.heroPrimaryCta}</Button>
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section
        id="pricing"
        className="py-16 sm:py-24 border-y border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-12">
            <div className="max-w-xl space-y-3">
              <h2 className="text-2xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
                {t.landing.pricingTitle}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t.landing.pricingSubtitle}
              </p>
            </div>

            <div className="inline-flex self-start items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 p-1">
              <button
                type="button"
                onClick={() => setBillingCycle('monthly')}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  billingCycle === 'monthly'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t.landing.monthly}
              </button>
              <button
                type="button"
                onClick={() => setBillingCycle('annual')}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  billingCycle === 'annual'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t.landing.annual} · {t.landing.annualSavings}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {plans.map((plan) => {
              const info = planMeta(plan.id);
              const price = billingCycle === 'monthly' ? plan.monthlyPriceUsd : plan.annualPriceUsd;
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
                  <div className="space-y-6">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                          {info.name}
                        </h3>
                        {plan.highlighted && (
                          <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
                            {t.landing.recommended}
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-slate-500 dark:text-slate-400">{info.desc}</p>
                    </div>

                    <div className="flex items-baseline gap-1.5">
                      <span className="text-4xl font-semibold tracking-tight text-slate-900 dark:text-white tabular-nums">
                        {formatCurrencyUsd(price, language)}
                      </span>
                      <span className="text-sm text-slate-500 dark:text-slate-400">
                        {t.landing.perMonth}
                      </span>
                    </div>

                    <ul className="space-y-3 border-t border-slate-200 dark:border-slate-800 pt-5">
                      {plan.features.map((featKey) => (
                        <li
                          key={featKey}
                          className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300"
                        >
                          <Check className="h-4 w-4 shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
                          <span>
                            {t.subscription.planFeatures[featKey as keyof typeof t.subscription.planFeatures]}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="pt-8">
                    <Link to="/register">
                      <Button
                        fullWidth
                        variant={plan.highlighted ? 'primary' : 'outline'}
                      >
                        {t.landing.selectPlan}
                      </Button>
                    </Link>
                  </div>
                </Card>
              );
            })}
          </div>
          <p className="mt-6 text-xs text-slate-500 dark:text-slate-400">
            {t.meta.placeholderPricing}
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="py-16 sm:py-24 bg-slate-50 dark:bg-slate-950">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <div className="space-y-3 mb-10">
            <h2 className="text-2xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
              {t.landing.faqTitle}
            </h2>
            <p className="text-base text-slate-600 dark:text-slate-400">
              {t.landing.faqSubtitle}
            </p>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
            {faqs.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    aria-expanded={isOpen}
                    className="flex w-full items-center justify-between gap-4 py-5 text-start cursor-pointer"
                  >
                    <span className="text-sm sm:text-base font-medium text-slate-900 dark:text-slate-100">
                      {item.q}
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 ${
                        isOpen ? 'rotate-180 text-blue-600 dark:text-blue-400' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="pb-5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-3xl">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Contact section */}
      <section
        id="contact"
        className="py-16 sm:py-24 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/40"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12">
            <div className="lg:col-span-5 space-y-4">
              <h2 className="text-2xl sm:text-4xl font-semibold tracking-tight text-slate-900 dark:text-white text-balance">
                {t.landing.contactTitle}
              </h2>
              <p className="text-base text-slate-600 dark:text-slate-400 leading-relaxed">
                {t.landing.contactSubtitle}
              </p>
              <div className="pt-4 space-y-2 text-sm text-slate-600 dark:text-slate-400">
                <p className="font-mono text-xs">{APP_CONFIG.supportEmail}</p>
                <p className="font-mono text-xs">{APP_CONFIG.securityEmail}</p>
              </div>
            </div>

            <div className="lg:col-span-7">
              <Card padding="lg">
                {contactSubmitted ? (
                  <div className="py-8 text-center space-y-3">
                    <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600 dark:text-emerald-400" />
                    <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                      {t.landing.contactSuccessTitle}
                    </h3>
                    <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
                      {t.landing.contactSuccessDesc}
                    </p>
                    <div className="pt-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setContactSubmitted(false);
                          setContactForm({ name: '', email: '', topic: 'general', message: '' });
                        }}
                      >
                        {t.common.retry}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleContactSubmit} className="space-y-4" noValidate>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <Input
                        label={t.landing.contactName}
                        value={contactForm.name}
                        onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })}
                        error={contactErrors.name}
                        placeholder={t.auth.fullNamePlaceholder}
                      />
                      <Input
                        label={t.landing.contactEmail}
                        type="email"
                        value={contactForm.email}
                        onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                        error={contactErrors.email}
                        placeholder={t.auth.emailPlaceholder}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="contact-topic"
                        className="block text-sm font-medium text-slate-700 dark:text-slate-200"
                      >
                        {t.landing.contactTopic}
                      </label>
                      <select
                        id="contact-topic"
                        value={contactForm.topic}
                        onChange={(e) => setContactForm({ ...contactForm, topic: e.target.value })}
                        className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30"
                      >
                        <option value="general">{t.landing.contactTopicGeneral}</option>
                        <option value="enterprise">{t.landing.contactTopicEnterprise}</option>
                        <option value="security">{t.landing.contactTopicSecurity}</option>
                        <option value="support">{t.landing.contactTopicSupport}</option>
                      </select>
                    </div>
                    <Textarea
                      label={t.landing.contactMessage}
                      rows={4}
                      value={contactForm.message}
                      onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })}
                      error={contactErrors.message}
                    />
                    <div className="pt-1 flex justify-end">
                      <Button type="submit">{t.landing.contactSend}</Button>
                    </div>
                  </form>
                )}
              </Card>
            </div>
          </div>
        </div>
      </section>
    </MarketingLayout>
  );
}
