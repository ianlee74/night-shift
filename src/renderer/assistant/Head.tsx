import { AssistantIcon } from "../icons";
import { cls, type ProjectScope } from "../lib";
import { REPORT_REPO } from "../../shared/report";

/** The top of the panel: its buttons, the project it looks at, and whether what's typed goes to an issue report or the designer. */
export function Head({ project, full, browsing, reporting, designing, asking, onNew, onHistory, onFull, onClose, onStopReporting, onStopDesigning }: {
  project: ProjectScope;
  full: boolean;
  browsing: boolean;
  reporting: boolean;
  designing: boolean;
  asking: boolean;
  onNew(): void;
  onHistory(): void;
  onFull(): void;
  onClose(): void;
  onStopReporting(): void;
  onStopDesigning(): void;
}) {
  return (
    <>
      <header className="as-head">
        <h2>
          <AssistantIcon size={16} />
          Assistant
        </h2>
        <span className="grow" />
        <button className="ghost small" data-testid="assistant-new" onClick={onNew} title="Start a new conversation (/clear). This one stays in History.">
          New
        </button>
        <button className={cls("ghost small", browsing && "on")} data-testid="assistant-history-toggle" aria-pressed={browsing} onClick={onHistory} title="Your earlier conversations">
          History
        </button>
        <button className="ghost small" data-testid="assistant-expand" aria-pressed={full} onClick={onFull} title={full ? "Back to the side panel" : "Use the whole window"}>
          {full ? "Side panel" : "Full screen"}
        </button>
        <button className="ghost" data-testid="assistant-close" aria-label="Close the Assistant" title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </header>
      {project.id && (
        <p className="as-project small dim" data-testid="assistant-project" title="Chosen in the side menu. /status, /work, /needs and the figures sent with a question follow it; a pipeline you name is used whatever its project.">
          Looking at {project.name}
        </p>
      )}
      {reporting && (
        <p className="as-project small row" data-testid="assistant-reporting">
          <span className="grow">Reporting an issue to {REPORT_REPO}</span>
          <button className="link small" data-testid="assistant-stop-reporting" disabled={asking} onClick={onStopReporting} title="Back to asking the Assistant questions, in this same conversation">
            Stop reporting
          </button>
        </p>
      )}
      {designing && (
        <p className="as-project small row" data-testid="assistant-designing">
          <span className="grow">Designing a pipeline: what you type goes to the designer.</span>
          <button className="link small" data-testid="assistant-stop-designing" disabled={asking} onClick={onStopDesigning} title="Back to asking the Assistant questions, in this same conversation">
            Stop designing
          </button>
        </p>
      )}
    </>
  );
}
