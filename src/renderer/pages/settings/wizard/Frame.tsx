import type { ReactNode } from "react";
import { cls } from "../../../lib";
import { ConnectorIcon } from "../ConnectorIcon";
import { WizardCancel, WizardCancelContext } from "./cancel";
import "./wizard.css";

export { WizardCancel, WizardCancelContext };

/**
 * The frame every connector's guided setup shares: where you are, the step rail, the step's own
 * content with its help beside it, and Back / Next. The Slack guide sits in the same frame.
 */

export function WizardShell({
  title,
  type,
  onClose,
  children,
  crumb = "Connectors",
  icon,
  testId = "wizard",
  className,
}: {
  title: string;
  type: string;
  onClose(): void;
  children: ReactNode;
  /** The page the first crumb goes back to (Connectors for the connector guides). */
  crumb?: string;
  /** Beside the title; a connector's icon by default. */
  icon?: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <section className={cls("card wiz", className)} aria-label={title} data-testid={testId} data-type={type}>
      <header className="wiz-head">
        <nav className="wiz-crumbs small dim" aria-label="Where you are">
          <button className="link" onClick={onClose}>
            {crumb}
          </button>
          <span aria-hidden="true"> › </span>
          <span>{title}</span>
        </nav>
        <div className="row">
          <span className="connector-badge">{icon ?? <ConnectorIcon type={type} size={20} />}</span>
          <h2>{title}</h2>
        </div>
      </header>
      <WizardCancelContext.Provider value={onClose}>
        <div className="wizard">{children}</div>
      </WizardCancelContext.Provider>
    </section>
  );
}

/** The steps across the top: done ones ticked, the current one marked. Done steps can be gone back to. */
export function StepRail({ steps, at, onGo }: { steps: { id: string; label: string }[]; at: number; onGo?(i: number): void }) {
  return (
    <ol className="wizard-progress" aria-label="Steps" data-testid="wizard-steps">
      {steps.map((s, i) => (
        <li key={s.id} className={cls(i === at && "on", i < at && "done")} aria-current={i === at ? "step" : undefined} data-testid={`wizard-step-${s.id}`}>
          {i < at && onGo ? (
            <button className="link" onClick={() => onGo(i)}>
              ✓ {s.label}
            </button>
          ) : (
            <>
              {i < at ? "✓ " : `${i + 1}. `}
              {s.label}
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

/** A step's two columns: its fields, and the help that goes with them. */
export function StepBody({ children, help }: { children: ReactNode; help?: ReactNode }) {
  return (
    <div className={cls("wiz-body", !!help && "with-help")}>
      <div className="wiz-main">{children}</div>
      {help && <aside className="wiz-help">{help}</aside>}
    </div>
  );
}

export function WizardNav({
  onBack,
  onNext,
  nextLabel = "Next",
  nextDisabled,
  busy,
  busyLabel = "Saving…",
  nextTestId = "wizard-next",
  children,
}: {
  onBack?(): void;
  onNext(): void;
  nextLabel?: string;
  nextDisabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  nextTestId?: string;
  children?: ReactNode;
}) {
  return (
    <div className="wizard-nav">
      {onBack && (
        <button className="ghost" onClick={onBack} disabled={busy} data-testid="wizard-back">
          ← Back
        </button>
      )}
      <WizardCancel />
      <span className="grow" />
      {children}
      <button className="primary" disabled={nextDisabled || busy} onClick={onNext} data-testid={nextTestId}>
        {busy ? busyLabel : nextLabel}
      </button>
    </div>
  );
}
