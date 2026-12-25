export function LogoMark({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <rect x="1.5" y="1.5" width="45" height="45" rx="14" fill="var(--ds-violet)" stroke="var(--ds-violet-dark)" strokeWidth="3" />
      <path d="M15 11h18v26l-3-2-3 2-3-2-3 2-3-2-3 2V11z" fill="#fff" stroke="#1b1640" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M19 27h10M19 32h6" stroke="#bdb5ee" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="20.5" cy="19" r="1.8" fill="#1b1640" />
      <circle cx="27.5" cy="19" r="1.8" fill="#1b1640" />
      <circle cx="37" cy="12" r="6" fill="var(--ds-yellow)" stroke="#1b1640" strokeWidth="2.2" />
      <text x="37" y="15.2" textAnchor="middle" fontSize="8.5" fontWeight="800" fill="#1b1640" fontFamily="var(--ds-font-display)">$</text>
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2">
      <LogoMark className="h-9 w-9" />
      <span className="font-display text-lg text-foreground">
        Deal<span className="text-primary">Scan</span>
      </span>
    </span>
  );
}
