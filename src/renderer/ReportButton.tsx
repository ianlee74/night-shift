import { BugIcon } from "./icons.js";

const LABEL = "Report a bug or request a feature";

/**
 * The title bar's bug icon: starts an issue report. It starts something rather than switching it on,
 * so it has no pressed state. The second click of a double-click is ignored: it would start another
 * conversation while the first report is still taking its screenshot.
 */
export function ReportButton({ onReport }: { onReport: () => void }) {
  return (
    <button
      className="tb-btn"
      onClick={(e) => {
        if (e.detail > 1) return;
        onReport();
      }}
      aria-label={LABEL}
      title={LABEL}
      data-testid="report-issue"
    >
      <BugIcon size={16} />
    </button>
  );
}
