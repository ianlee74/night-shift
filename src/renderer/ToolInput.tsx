import { useMemo, useState, type ReactNode } from "react";
import { FieldOffers, JsonField, SchemaForm, type JsonSchema } from "./components";
import { useCall } from "./lib";
import { SlackChannels } from "./pages/settings/shared";
import { groupLabel, type FieldOffer } from "./template";
import { toolInputView } from "../shared/form";
import type { Tool } from "./pages/pipeline/types";

/**
 * A tool's input as a form, wherever a tool is given its input: an Action or Monitor step, a
 * schedule trigger, and Settings → App → Also message me. The form is drawn from the tool's own
 * input description, with each field's help and a mark for required and optional ones. JSON is only
 * for a tool that doesn't describe its input.
 */

/** The tools a connection offers (with their input descriptions). */
export function useTools(connector: string | undefined) {
  return useCall<Tool[]>(connector ? "connector.tools" : null, { id: connector }, []);
}

export interface ToolInputFields {
  offered: FieldOffer[];
  known: Set<string>;
}

/** A tool's input: the tool's own form when it has one, JSON otherwise. `{field}` fills in fields when `fields` is given. */
export function ToolInput(props: { connector?: string; type?: string; tool?: string; value: unknown; onChange(v: unknown): void; fields?: ToolInputFields; help?: ReactNode }) {
  // A new connection starts from its own tool list, never the last one's.
  return <ToolInputFor key={props.connector ?? ""} {...props} />;
}

function ToolInputFor({ connector, type, tool, value, onChange, fields, help }: { connector?: string; type?: string; tool?: string; value: unknown; onChange(v: unknown): void; fields?: ToolInputFields; help?: ReactNode }) {
  const tools = useTools(connector);
  const [copied, setCopied] = useState("");
  const offers = useMemo(() => (fields ? { offers: fields.offered, known: fields.known } : null), [fields]);
  const view = toolInputView({ loading: tools.loading && !tools.data, error: tools.error, tools: tools.data, tool });
  const schema = (tools.data?.find((t) => t.name === tool)?.input ?? null) as JsonSchema | null;
  switch (view) {
    case "none":
      return null;
    case "loading":
      return <p className="dim small">Loading the tool's fields…</p>;
    case "error":
      return <p className="bad small">{tools.error}</p>;
    case "missing":
      return <p className="dim small">This connection doesn't list {tool} now; its saved input is kept.</p>;
    case "empty":
      return <p className="dim small">This tool takes no input.</p>;
    case "form":
      return (
        <>
          <SlackChannels key={connector} connector={connector ?? null} type={type}>
            <FieldOffers.Provider value={offers}>
              <SchemaForm schema={schema} value={value ?? {}} onChange={onChange} />
            </FieldOffers.Provider>
          </SlackChannels>
          <p className="dim small">* required</p>
          {help && <p className="dim small">{help}</p>}
        </>
      );
    case "json":
      return (
        <>
          <p className="dim small">This tool doesn't describe its input. Enter it as JSON if its instructions say how.</p>
          {fields && (
            <>
              <select
                className="small"
                value=""
                aria-label="Insert field"
                data-testid="json-insert-field"
                onChange={(e) => {
                  const name = e.target.value;
                  if (!name) return;
                  void navigator.clipboard?.writeText(`"{{${name}}}"`);
                  setCopied(name);
                }}
              >
                <option value="">Insert field…</option>
                {(["item", "trigger", "step", "ask"] as const).map((g) => {
                  const rows = fields.offered.filter((o) => o.group === g);
                  return (
                    rows.length > 0 && (
                      <optgroup key={g} label={groupLabel(g)}>
                        {rows.map((o) => (
                          <option key={o.name} value={o.name}>{`{{${o.name}}} ${o.hint}`}</option>
                        ))}
                      </optgroup>
                    )
                  );
                })}
              </select>
              {copied && <span className="dim small"> Copied {`{{${copied}}}`}: paste it as a string value</span>}
            </>
          )}
          <JsonField value={value ?? {}} onChange={onChange} rows={4} label="Input" />
          {help && <p className="dim small">{help}</p>}
        </>
      );
  }
}
