/**
 * A large modal on the browser's own <dialog>, for the gallery and import,
 * which need more room than the shared Dialog's header-body-footer layout.
 */

import { useEffect, useRef, type ReactNode } from 'react';
import './templates.css';

export function Modal({
  open,
  onClose,
  label,
  width,
  height,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  width: number;
  height?: number;
  children: ReactNode;
}) {
  const element = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = element.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = element.current;
    if (!dialog) return;
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    dialog.addEventListener('cancel', onCancel);
    return () => dialog.removeEventListener('cancel', onCancel);
  }, [onClose]);

  return (
    <dialog
      ref={element}
      aria-label={label}
      onClick={(event) => {
        if (event.target === element.current) onClose();
      }}
      className="oa-modal oa-pop"
      style={{ width: `min(${width}px, calc(100vw - 32px))`, height: height ? `min(${height}px, calc(100dvh - 48px))` : undefined }}
    >
      {open && children}
    </dialog>
  );
}

export function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Close"
      className="grid size-8 shrink-0 place-items-center rounded-[--radius-sm] text-ink-3 transition-colors hover:bg-sunken hover:text-ink"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
      </svg>
    </button>
  );
}

export function SparkleIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 1.5c.3 0 .55.2.62.49l.5 2.03a3 3 0 0 0 2.19 2.19l2.03.5a.64.64 0 0 1 0 1.24l-2.03.5a3 3 0 0 0-2.19 2.19l-.5 2.03a.64.64 0 0 1-1.24 0l-.5-2.03a3 3 0 0 0-2.19-2.19l-2.03-.5a.64.64 0 0 1 0-1.24l2.03-.5a3 3 0 0 0 2.19-2.19l.5-2.03A.64.64 0 0 1 8 1.5Z" />
    </svg>
  );
}

export function UploadIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 10.5V2.5M4.75 5.75 8 2.5l3.25 3.25M2.5 10.5v1.75c0 .69.56 1.25 1.25 1.25h8.5c.69 0 1.25-.56 1.25-1.25V10.5" />
    </svg>
  );
}

export function DownloadIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.5v8M4.75 7.25 8 10.5l3.25-3.25M2.5 10.5v1.75c0 .69.56 1.25 1.25 1.25h8.5c.69 0 1.25-.56 1.25-1.25V10.5" />
    </svg>
  );
}
