'use client';

import type { ReactNode } from 'react';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`card ${className}`}>{children}</div>;
}

export function PageHeader({
  title,
  subtitle,
  action,
  actions,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 20 }}>
      <div>
        <h1 style={{ fontSize: 26, fontWeight: 800, margin: 0 }}>{title}</h1>
        {subtitle && <p style={{ color: 'var(--muted, #9aa0b0)', margin: '6px 0 0' }}>{subtitle}</p>}
      </div>
      {action ?? actions}
    </div>
  );
}

export function Stat({ label, value, hint, icon }: { label: string; value: string; hint?: string; icon?: ReactNode }) {
  return (
    <Card>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, color: 'var(--muted, #9aa0b0)' }}><span>{label}</span>{icon}</div>
      <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{value}</div>
      {hint && <div style={{ fontSize: 12, color: 'var(--muted, #9aa0b0)', marginTop: 2 }}>{hint}</div>}
    </Card>
  );
}

const badgeColors: Record<string, string> = {
  agendado: '#2f9bff',
  concluido: '#34d399',
  cancelado: '#f87171',
  encaixe: '#f59e0b',
};

export function Badge({ children, tone }: { children: ReactNode; tone?: string }) {
  const color = tone ? badgeColors[tone] ?? '#2f9bff' : '#2f9bff';
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '3px 10px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 700,
        color,
        background: `${color}22`,
        border: `1px solid ${color}55`,
      }}
    >
      {children}
    </span>
  );
}

export function EmptyState({ title, text, description }: { title: string; text?: string; description?: string }) {
  const body = text ?? description;
  return (
    <Card>
      <p style={{ fontWeight: 700, margin: '4px 0' }}>{title}</p>
      {body && <p style={{ color: 'var(--muted, #9aa0b0)', margin: 0 }}>{body}</p>}
    </Card>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.7)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        zIndex: 50,
      }}
    >
      <div
        className="card"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: 480, maxHeight: '85vh', overflow: 'auto' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h2 style={{ fontSize: 18, margin: 0 }}>{title}</h2>
          <button className="btn" onClick={onClose} aria-label="Fechar">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
