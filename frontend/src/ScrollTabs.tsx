import { useEffect, useRef, useState, type ReactNode } from 'react';

/** A horizontally scrollable tab row that keeps its selected option in view. */
export function ScrollTabs({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const reveal = () => {
      const active = row.querySelector<HTMLElement>('[aria-current="location"]') || row.querySelector<HTMLElement>('[aria-pressed="true"], .active');
      if (!active) return;
      const box = row.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.left < box.left) row.scrollLeft -= box.left - item.left + 8;
      else if (item.right > box.right) row.scrollLeft += item.right - box.right + 8;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    return () => observer.disconnect();
  }, [children]);
  return <nav ref={ref} aria-label={label} className={`scroll-tabs ${className}`}>{children}</nav>;
}

export function returnToMenu(anchor: HTMLElement | null) {
  if (!anchor || anchor.getBoundingClientRect().top >= 0) return;
  anchor.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

/** Keeps report filters reachable after scrolling through results. */
export function ReturnToFilters({ target }: { target: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const update = () => {
      const element = document.getElementById(target);
      setVisible(!!element && element.getBoundingClientRect().bottom < 0);
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [target]);
  if (!visible) return null;
  return <button className="return-to-filters" type="button" onClick={() => {
    const element = document.getElementById(target);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }}>Report filters ↑</button>;
}
