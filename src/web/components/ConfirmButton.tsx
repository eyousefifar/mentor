import { useEffect, useState } from "react";

/**
 * Two-step delete control. The first click arms the button; the second
 * click runs the action. Cancel, or a few seconds of silence, disarms it.
 * No browser alert or confirm dialog.
 */
export function ConfirmButton(props: {
  testId: string;
  idleLabel: string;
  armedLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        data-testid={props.testId}
        data-armed={armed ? "true" : "false"}
        disabled={props.disabled}
        onClick={() => {
          if (!armed) {
            setArmed(true);
            return;
          }
          setArmed(false);
          props.onConfirm();
        }}
        className={
          props.className ??
          `flex items-center gap-1 rounded border px-2 py-1 text-xs focus-visible:outline focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 ${
            armed
              ? "border-red-700 bg-red-950/40 text-red-300"
              : "border-line text-muted hover:border-red-900/60 hover:text-red-400"
          }`
        }
      >
        {armed ? props.armedLabel : props.idleLabel}
      </button>
      {armed && (
        <button
          type="button"
          data-testid={`${props.testId}-cancel`}
          onClick={() => setArmed(false)}
          className="rounded border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
        >
          cancel
        </button>
      )}
    </span>
  );
}
