import type { ReactNode } from 'react';

/** The same panel as a dialog (from a button) or inline (on the Settings page). */
export function PanelShell({ inline, onClose, label, children }: { inline?: boolean; onClose: () => void; label: string; children: ReactNode }) {
  if (inline) return <div className="set-panel" role="region" aria-label={label}>{children}</div>;
  return (
    <div className="modal-veil" onMouseDown={onClose}>
      <div className="modal" role="dialog" aria-label={label} onMouseDown={(e) => e.stopPropagation()}>{children}</div>
    </div>
  );
}
