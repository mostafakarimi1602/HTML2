import { useState } from 'react';
import { Smartphone } from 'lucide-react';

interface SafeImageProps {
  src: string;
  alt: string;
  className?: string;
  aspectClass?: string;
}

/**
 * Resilient image component enforcing referrerPolicy="no-referrer" and a styled fallback.
 */
export function SafeImage({
  src,
  alt,
  className = '',
  aspectClass = 'aspect-video',
}: SafeImageProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-200 via-slate-100 to-blue-100/60 dark:from-slate-800 dark:via-slate-900 dark:to-indigo-950/60 text-slate-500 dark:text-slate-400 ${aspectClass} ${className}`}
        role="img"
        aria-label={alt}
      >
        <Smartphone className="h-8 w-8 text-blue-600/70 dark:text-blue-400/70" />
        <span className="text-xs font-medium px-4 text-center">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-cover ${className}`}
    />
  );
}
