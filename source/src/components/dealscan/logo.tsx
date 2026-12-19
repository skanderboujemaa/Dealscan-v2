export function LogoMark({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="ds-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--primary)" />
          <stop offset="1" stopColor="var(--primary-glow)" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="14" fill="url(#ds-g)" />
      <path d="M15 11h14l6 6v20l-3-2-3 2-3-2-3 2-3-2-3 2-2-1.5V11z" fill="none" stroke="white" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M12 24h24" stroke="white" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M20 18h6" stroke="white" strokeWidth="2.2" strokeLinecap="round" opacity=".8" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2">
      <LogoMark className="h-8 w-8" />
      <span className="text-lg font-extrabold tracking-tight text-foreground">
        Deal<span className="text-primary">Scan</span>
      </span>
    </span>
  );
}
