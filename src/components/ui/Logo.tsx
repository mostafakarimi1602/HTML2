import { Link } from 'react-router-dom';

interface LogoProps {
  to?: string;
  compact?: boolean;
}

export function Logo({ to = '/', compact = false }: LogoProps) {
  const content = (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 select-none">
      <svg
        width="28"
        height="28"
        viewBox="0 0 28 28"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="28" height="28" rx="7" className="fill-blue-600 dark:fill-blue-500" />
        <path
          d="M8.5 19.5V8.5L19.5 19.5V8.5"
          stroke="white"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="19.5" cy="8.5" r="2" className="fill-indigo-200" />
      </svg>
      {!compact && (
        <span className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
          NexaControl
        </span>
      )}
    </span>
  );

  if (!to) return content;

  return (
    <Link to={to} className="inline-flex items-center whitespace-nowrap shrink-0 focus-visible:outline-blue-600 rounded-md">
      {content}
    </Link>
  );
}
