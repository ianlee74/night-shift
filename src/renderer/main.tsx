import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import { applyTheme } from "./theme";
import "./styles.css";

// Before the first paint, so a chosen theme never flashes the other one.
applyTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary
      fallback={(error) => (
        <div style={{ padding: 24, fontFamily: "sans-serif", color: "#eee", background: "#111", minHeight: "100vh" }}>
          <h2>Night Shift hit a problem</h2>
          <p>{error.message}</p>
          <button onClick={() => location.reload()}>Reload</button>
        </div>
      )}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
