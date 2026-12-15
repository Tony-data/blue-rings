"use client";

/**
 * Light/dark switch. The theme lives on <html class="dark">, set before paint by the
 * script in app/layout.tsx (saved choice, else the system setting). The icon swaps via
 * CSS, so there's no state to hydrate.
 */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const flip = () => {
    const dark = document.documentElement.classList.toggle("dark");
    try {
      localStorage.setItem("theme", dark ? "dark" : "light");
    } catch {}
  };
  return (
    <button type="button" onClick={flip} aria-label="Switch light or dark theme" title="Light / dark"
      className={`inline-grid size-8 place-items-center rounded-full text-muted transition-colors hover:text-ink ${className}`}>
      {/* moon in light mode, sun in dark mode */}
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" className="size-4 dark:hidden" aria-hidden>
        <path d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z" strokeLinejoin="round" />
      </svg>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" className="hidden size-4 dark:block" aria-hidden>
        <circle cx="8" cy="8" r="2.8" />
        <path d="M8 1.5v1.3M8 13.2v1.3M1.5 8h1.3M13.2 8h1.3M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" />
      </svg>
    </button>
  );
}
