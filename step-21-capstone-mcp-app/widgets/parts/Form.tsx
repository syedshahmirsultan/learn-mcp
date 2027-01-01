import type { FormEvent, ReactNode } from "react";
import { Part, type PartProps } from "./Part";

export interface FormProps extends PartProps {
  children: ReactNode;
  onSubmit: () => void;
  submitLabel: string;
  /** false while something needed is missing. */
  ready: boolean;
  saving: boolean;
  /** Why the last try failed. What was filled in stays. (error, from PartProps, replaces the whole form.) */
  saveError?: string | null;
  /** Leaves the form without saving, when there is something to go back to. */
  onBack?: () => void;
}

/**
 * Something the user fills in and sends. It saves nothing by itself: the widget
 * calls a tool through the host, as the signed-in user, and the server checks it.
 */
export function Form({ children, onSubmit, submitLabel, ready, saving, saveError, onBack, ...props }: FormProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <Part kind="form" {...props}>
      <form className="form" onSubmit={submit}>
        {children}
        {saveError && <p className="w-error">{saveError}</p>}
        <div className="actions">
          <button type="submit" className="primary" disabled={!ready || saving}>
            {saving ? "Saving…" : submitLabel}
          </button>
          {onBack && (
            <button type="button" onClick={onBack} disabled={saving}>
              Go back
            </button>
          )}
        </div>
      </form>
    </Part>
  );
}

/** One labelled input. */
export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field">
    <span>{label}</span>
    {children}
  </label>
);

export interface ConfirmProps {
  /** The server's own summary of what will be saved. */
  summary: string;
  confirmLabel: string;
  onConfirm: () => void;
  onBack: () => void;
  saving: boolean;
  saveError?: string | null;
}

/** The question before something is saved. */
export const Confirm = ({ summary, confirmLabel, onConfirm, onBack, saving, saveError }: ConfirmProps) => (
  <div className="form">
    <p style={{ whiteSpace: "pre-line" }}>{summary}</p>
    {saveError && <p className="w-error">{saveError}</p>}
    <div className="actions">
      <button type="button" className="primary" onClick={onConfirm} disabled={saving}>
        {saving ? "Saving…" : confirmLabel}
      </button>
      <button type="button" onClick={onBack} disabled={saving}>
        Go back
      </button>
    </div>
  </div>
);
