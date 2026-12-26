import { useCallback, useMemo, useState } from "react";
import type { EngineCommand, SkillList } from "./entries";
import { exec } from "./exec";
import { COMMANDS } from "./slash";

/** What can be typed after a /: the built-in commands, the owner's skills, and the engine commands /run takes. */
export function useCommands() {
  const [skills, setSkills] = useState<SkillList | null>(null);
  const [commands, setCommands] = useState<EngineCommand[]>([]);
  const loadSkills = useCallback(async () => {
    const s = await exec<SkillList>("assistant.skills");
    setSkills(s);
    return s;
  }, []);
  const loadCommands = useCallback(async () => {
    const c = await exec<EngineCommand[]>("app.commands");
    setCommands(c);
    return c;
  }, []);

  const names = useMemo(
    () => [
      ...COMMANDS.map((c) => ({ name: c.name, usage: c.usage, summary: c.summary })),
      ...(skills?.skills ?? []).filter((s) => !COMMANDS.some((c) => c.name === s.name)).map((s) => ({ name: s.name, usage: s.usage, summary: s.summary, ai: s.kind !== "opens" })),
    ],
    [skills],
  );

  return { skills, commands, loadSkills, loadCommands, names };
}
