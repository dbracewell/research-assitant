import type { ReactNode } from 'react';

export function LoadingState({ label }: { label: string }) {
  return (
    <div className="state state--loading" role="status">
      <strong className="state__label">Loading:</strong>
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="state state--empty" role="status">
      <strong className="state__label">Empty:</strong>
      <div>
        <p className="state__title">{title}</p>
        {children ? <div className="state__body">{children}</div> : null}
      </div>
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  retrying = false,
}: {
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="state state--error" role="alert">
      <strong className="state__label">Error:</strong>
      <div>
        <p>{message}</p>
        {onRetry ? (
          <button type="button" className="button button--small" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Retrying…' : 'Retry'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function SuccessState({ children }: { children: ReactNode }) {
  return (
    <div className="state state--success" role="status">
      <strong className="state__label">Success:</strong>
      <span>{children}</span>
    </div>
  );
}

export function InlineError({ message }: { message: string }) {
  return (
    <p className="inline-error" role="alert">
      <strong>Error:</strong> {message}
    </p>
  );
}
