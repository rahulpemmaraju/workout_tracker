import type { ReactNode } from 'react'

const tones = {
  error: 'bg-danger-soft text-ink',
  warn: 'bg-pop text-on-pop',
  info: 'bg-soft text-on-soft',
}

export function Banner({ tone, children, action }: { tone: keyof typeof tones; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`mb-4 flex items-center gap-3 rounded-2xl border-2 border-line px-3 py-2 text-sm font-medium shadow-toon-sm ${tones[tone]}`}>
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  )
}

export function Button({
  children,
  onClick,
  variant = 'primary',
  disabled,
  className = '',
  type = 'button',
  'aria-label': ariaLabel,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'secondary' | 'ghost'
  disabled?: boolean
  className?: string
  type?: 'button' | 'submit'
  'aria-label'?: string
}) {
  const v = {
    primary: 'press border-2 border-line bg-accent text-on-accent shadow-toon-sm hover:brightness-110',
    secondary: 'press border-2 border-line bg-card text-ink shadow-toon-sm hover:bg-well',
    ghost: 'border-2 border-transparent text-current hover:bg-black/5 dark:hover:bg-white/10',
  }[variant]
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className={`rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50 ${v} ${className}`}
    >
      {children}
    </button>
  )
}
