import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Search } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';

export function HelpCenterPage() {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');

  const articles = [
    {
      id: 'a1',
      category: t.help.categories.gettingStarted,
      title: t.help.articles.a1Title,
      body: t.help.articles.a1Body,
    },
    {
      id: 'a2',
      category: t.help.categories.permissions,
      title: t.help.articles.a2Title,
      body: t.help.articles.a2Body,
    },
    {
      id: 'a3',
      category: t.help.categories.security,
      title: t.help.articles.a3Title,
      body: t.help.articles.a3Body,
    },
    {
      id: 'a4',
      category: t.help.categories.cloudflare,
      title: t.help.articles.a4Title,
      body: t.help.articles.a4Body,
    },
    {
      id: 'a5',
      category: t.help.categories.gettingStarted,
      title: t.help.articles.a5Title,
      body: t.help.articles.a5Body,
    },
  ];

  const q = query.trim().toLowerCase();
  const filtered = articles.filter(
    (item) =>
      !q ||
      item.title.toLowerCase().includes(q) ||
      item.body.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q)
  );

  return (
    <DashboardLayout pageTitle={t.help.title}>
      <div className="space-y-6 max-w-4xl">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.help.title}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.help.subtitle}
          </p>
        </div>

        <div className="relative max-w-md">
          <Search className="pointer-events-none h-4 w-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.help.searchPlaceholder}
            className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 ps-9 pe-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30"
          />
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={BookOpen}
            title={t.activity.emptyTitle}
            description={t.activity.emptyDesc}
          />
        ) : (
          <div className="space-y-4">
            {filtered.map((item) => (
              <Card key={item.id} padding="lg" className="space-y-2">
                <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                  {item.category}
                </p>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {item.title}
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {item.body}
                </p>
              </Card>
            ))}
          </div>
        )}

        <Card padding="lg" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.help.supportBoxTitle}
            </h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t.help.supportBoxDesc}
            </p>
          </div>
          <Link to="/#contact">
            <Button variant="outline">{t.help.supportAction}</Button>
          </Link>
        </Card>
      </div>
    </DashboardLayout>
  );
}
