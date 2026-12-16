import { createContext, useContext } from "react";

/** What Cancel does: the wizard shell's onClose. Null outside a shell (a dialog has its own close). */
export const WizardCancelContext = createContext<(() => void) | null>(null);

/** A Cancel button for the wizard it is in; nothing outside a shell. */
export function WizardCancel() {
  const onClose = useContext(WizardCancelContext);
  if (!onClose) return null;
  return (
    <button className="ghost" onClick={onClose} title="Close without finishing. Anything already saved stays." data-testid="wizard-cancel">
      Cancel
    </button>
  );
}
