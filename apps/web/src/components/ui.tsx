import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { AgentStatus, RiskLevel } from '@agenthub/shared';
import { Icon } from './Icon';
import { levelBadge, statusBadge } from '../format';

export function Badge({ tone = 'slate', children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: AgentStatus }) {
  const badge = statusBadge(status);
  return (
    <Badge tone={badge.tone}>
      <i className="dot" aria-hidden="true" />
      {badge.label}
    </Badge>
  );
}

export function LevelBadge({ level }: { level: RiskLevel }) {
  const badge = levelBadge(level);
  return (
    <Badge tone={badge.tone}>
      <i className="dot" aria-hidden="true" />
      {badge.label}
    </Badge>
  );
}

export function PageHead({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h2>{title}</h2>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="actions">{actions}</div> : null}
    </div>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  required,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`field ${error ? 'invalid' : ''}`}>
      <label htmlFor={htmlFor}>
        {label}
        {required ? (
          <span aria-hidden="true" style={{ color: 'var(--red)' }}>
            {' '}
            *
          </span>
        ) : null}
      </label>
      {children}
      {hint ? <div className="hint">{hint}</div> : null}
      {error ? (
        <div className="err" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

export function LoadingBlock({ lines = 3, label = '読み込み中...' }: { lines?: number; label?: string }) {
  return (
    <div className="card" aria-busy="true">
      <div className="card-body">
        <div className="loading-line">
          <span className="spinner" /> {label}
        </div>
        <div className="stack" aria-hidden="true">
          {Array.from({ length: lines }).map((_, index) => (
            <div key={index} className="skeleton" style={{ width: `${92 - index * 12}%` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function EmptyState({
  icon = 'catalog',
  title,
  description,
  action,
}: {
  icon?: string;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="big" aria-hidden="true">
        <Icon name={icon} size={30} />
      </div>
      <div style={{ fontWeight: 700, color: 'var(--fg)' }}>{title}</div>
      {description ? <div className="small" style={{ marginTop: 4 }}>{description}</div> : null}
      {action ? <div style={{ marginTop: 12 }}>{action}</div> : null}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  const status = (error as { status?: number }).status;
  const message = error.message || '通信に失敗しました';
  return (
    <div className="error-state" role="alert">
      <div className="big" aria-hidden="true">
        <Icon name="alert" size={26} />
      </div>
      <div style={{ fontWeight: 700 }}>読み込みに失敗しました</div>
      <div className="small" style={{ marginTop: 4 }}>
        {message}
        {status ? `（HTTP ${status}）` : ''}
      </div>
      {onRetry ? (
        <div style={{ marginTop: 12 }}>
          <button type="button" className="btn sm" onClick={onRetry}>
            <Icon name="refresh" size={14} /> 再試行
          </button>
        </div>
      ) : null}
    </div>
  );
}

function useDialogFocus(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const element = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(
        element?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((node) => node.offsetParent !== null);

    focusable()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const nodes = focusable();
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, [ref]);
}

export function Modal({
  title,
  children,
  footer,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, onClose);
  return createPortal(
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={wide ? { width: 'min(760px, 100%)' } : undefined}
      >
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn right" aria-label="閉じる" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  title,
  children,
  footer,
  onClose,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, onClose);
  return createPortal(
    <div
      className="overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="drawer-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn right" aria-label="閉じる" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer ? <div className="drawer-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function JsonBlock({ value }: { value: unknown }) {
  return <pre className="pre">{JSON.stringify(value, null, 2)}</pre>;
}
