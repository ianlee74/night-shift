import fs from "node:fs";

/** The window's last size and place, kept in the home folder so a restart opens where you left it. */
export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export const DEFAULT_STATE: WindowState = { width: 1280, height: 820 };

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Reads the saved state. A position that no longer lands on any display (a monitor was unplugged) is dropped. */
export function loadWindowState(file: string, displays: Area[]): WindowState {
  let s: WindowState;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof raw?.width !== "number" || typeof raw?.height !== "number") return { ...DEFAULT_STATE };
    s = { width: Math.max(900, raw.width), height: Math.max(600, raw.height), maximized: !!raw.maximized };
    if (typeof raw.x === "number" && typeof raw.y === "number") {
      // Keep it only if a good part of the title bar is on some display.
      const onScreen = displays.some((d) => raw.x + 100 > d.x && raw.x + 100 < d.x + d.width && raw.y >= d.y && raw.y + 30 <= d.y + d.height);
      if (onScreen) Object.assign(s, { x: raw.x, y: raw.y });
    }
  } catch {
    return { ...DEFAULT_STATE };
  }
  return s;
}

export function saveWindowState(file: string, s: WindowState) {
  try {
    fs.writeFileSync(file, JSON.stringify(s));
  } catch {
    // Not worth failing a quit over.
  }
}
