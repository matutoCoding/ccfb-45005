import type { MouseEvent, ReactNode } from 'react';

export function Card({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h3>{title}</h3>
        {extra}
      </header>
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Button({ children, onClick, variant = 'default', disabled, title }: {
  children: ReactNode;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button className={`btn btn-${variant}`} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}

export function StatGrid({ items }: { items: { label: string; value: string; tone?: 'ok' | 'warn' | 'bad' }[] }) {
  return (
    <div className="stat-grid">
      {items.map((it) => (
        <div key={it.label} className={`stat ${it.tone ? `stat-${it.tone}` : ''}`}>
          <div className="stat-value">{it.value}</div>
          <div className="stat-label">{it.label}</div>
        </div>
      ))}
    </div>
  );
}

export function Progress({ ratio, label }: { ratio: number; label?: string }) {
  return (
    <div className="progress" title={label}>
      <div className="progress-bar" style={{ width: `${Math.round(ratio * 100)}%` }} />
      {label && <span className="progress-label">{label}</span>}
    </div>
  );
}

export function formatMm(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '—';
  return `${v.toFixed(digits)} mm`;
}

export function formatVolume(mm3: number): string {
  if (!Number.isFinite(mm3)) return '—';
  if (mm3 >= 1e9) return `${(mm3 / 1e9).toFixed(2)} m³`;
  if (mm3 >= 1e3) return `${(mm3 / 1e3).toFixed(1)} cm³`;
  return `${mm3.toFixed(0)} mm³`;
}
