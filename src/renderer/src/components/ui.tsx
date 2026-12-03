import React from 'react'

import { useState } from 'react'

type ButtonVariant = 'primary' | 'ghost' | 'subtle' | 'danger' | 'outline'
type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  icon?: React.ReactNode
}

export function Button({
  variant = 'subtle',
  size = 'md',
  loading = false,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps): React.JSX.Element {
  return (
    <button
      className={['btn', `btn-${variant}`, `btn-${size}`, className].filter(Boolean).join(' ')}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children ? <span>{children}</span> : null}
    </button>
  )
}

export function Spinner({ small = false }: { small?: boolean }): React.JSX.Element {
  return <span className={small ? 'spinner spinner-sm' : 'spinner'} aria-hidden="true" />
}

type BadgeVariant = 'default' | 'success' | 'warning' | 'danger' | 'info' | 'violet' | 'outline'

export function Badge({
  variant = 'default',
  children,
  icon
}: {
  variant?: BadgeVariant
  children: React.ReactNode
  icon?: React.ReactNode
}): React.JSX.Element {
  return (
    <span className={`badge badge-${variant}`}>
      {icon}
      {children}
    </span>
  )
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: React.ReactNode
  description?: React.ReactNode
  disabled?: boolean
}): React.JSX.Element {
  return (
    <div className={disabled ? 'switch-row switch-row-disabled' : 'switch-row'}>
      <div className="switch-copy">
        <div className="switch-label">{label}</div>
        {description ? <div className="switch-desc">{description}</div> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={typeof label === 'string' ? label : 'switch'}
        className={checked ? 'switch-track switch-on' : 'switch-track'}
        onClick={() => !disabled && onChange(!checked)}
        disabled={disabled}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  )
}

export function Field({
  label,
  hint,
  error,
  required,
  children,
  className
}: {
  label: React.ReactNode
  hint?: React.ReactNode
  error?: React.ReactNode
  required?: boolean
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <label className={['field', className].filter(Boolean).join(' ')}>
      <span className="field-label">
        {label}
        {required ? <span className="field-required"> *</span> : null}
      </span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  )
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = 'md'
}: {
  options: Array<{ value: T; label: React.ReactNode; icon?: React.ReactNode }>
  value: T
  onChange: (value: T) => void
  size?: 'sm' | 'md'
}): React.JSX.Element {
  return (
    <div className={`segmented segmented-${size}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={option.value === value ? 'segmented-item segmented-active' : 'segmented-item'}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  )
}

export function ProgressBar({
  value,
  indeterminate = false
}: {
  value?: number
  indeterminate?: boolean
}): React.JSX.Element {
  return (
    <div className={indeterminate ? 'progress progress-indeterminate' : 'progress'}>
      <div
        className="progress-fill"
        style={indeterminate ? undefined : { width: `${Math.max(0, Math.min(100, value ?? 0))}%` }}
      />
    </div>
  )
}

export function LogoMark({ size = 34 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="zsg-logo-gradient" x1="6" y1="2" x2="42" y2="46" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7FA2FF" />
          <stop offset="0.52" stopColor="#8B6DFF" />
          <stop offset="1" stopColor="#C86BFF" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="44" height="44" rx="13" fill="url(#zsg-logo-gradient)" />
      <rect x="2" y="2" width="44" height="44" rx="13" fill="url(#zsg-logo-gradient)" opacity="0.35" />
      <path
        d="M15 16.5C15 15.12 16.12 14 17.5 14H31L20.5 24H30.5C31.88 24 33 25.12 33 26.5V31.5C33 32.88 31.88 34 30.5 34H16L27 24H17.5C16.12 24 15 22.88 15 21.5V16.5Z"
        fill="white"
        fillOpacity="0.95"
      />
      <path d="M15.5 14.5H32.5" stroke="white" strokeOpacity="0.35" strokeLinecap="round" />
    </svg>
  )
}

export function AppIcon({
  src,
  name,
  size = 64
}: {
  src?: string
  name?: string
  size?: number
}): React.JSX.Element {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (src && failedSrc !== src) {
    return (
      <img
        className="app-icon"
        src={src}
        alt={name ?? '应用图标'}
        style={{ width: size, height: size, borderRadius: Math.round(size * 0.24) }}
        onError={() => setFailedSrc(src)}
      />
    )
  }
  const letter = (name?.trim()?.[0] ?? 'A').toUpperCase()
  return (
    <div
      className="app-icon app-icon-fallback"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.24), fontSize: size * 0.42 }}
    >
      {letter}
    </div>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  compact = false
}: {
  icon: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  compact?: boolean
}): React.JSX.Element {
  return (
    <div className={compact ? 'empty-state empty-state-compact' : 'empty-state'}>
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {actions ? <div className="empty-actions">{actions}</div> : null}
    </div>
  )
}
