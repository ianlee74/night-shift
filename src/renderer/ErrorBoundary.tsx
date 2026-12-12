import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Replaces the page-level panel. */
  fallback?: (error: Error, reset: () => void) => ReactNode;
  /** The "Go to Home" button of the page-level panel. */
  onHome?: () => void;
}

/** Catches an error thrown while rendering below it, so one failing page can't blank the whole app. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Render error:", error, info.componentStack);
  }

  reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset);
    return (
      <div className="page-error" role="alert" data-testid="page-error">
        <h2 className="bad">Something went wrong on this page.</h2>
        <p>{error.message}</p>
        {error.stack && (
          <details>
            <summary>Details</summary>
            <pre>{error.stack}</pre>
          </details>
        )}
        <div className="row">
          <button onClick={this.reset} data-testid="page-error-retry">
            Try again
          </button>
          {this.props.onHome && <button onClick={this.props.onHome}>Go to Home</button>}
          <button onClick={() => location.reload()}>Reload</button>
        </div>
      </div>
    );
  }
}
