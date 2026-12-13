import { useState } from 'react';

export function MenuItemImage({ src, className, alt = '' }: { src?: string | null; className: string; alt?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return <img className={className} src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />;
  }

  return <div className={`${className} menu-item-image-fallback`} aria-hidden="true">
    <svg viewBox="0 0 64 64" focusable="false">
      <circle cx="32" cy="32" r="26" />
      <circle cx="32" cy="32" r="20" />
      <path d="M13 15v12m-4-12v8m8-8v8m-4 4v21m36-33c-5 4-7 10-7 16h7m-3-16v33" />
      <path d="M27 34c3-6 8-8 13-7-1 6-5 10-12 11m-4 7c4-6 8-10 15-14" />
    </svg>
  </div>;
}
