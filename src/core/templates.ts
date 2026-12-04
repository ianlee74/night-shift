import type { ConnectorConfig, PipelineConfig, WorkerConfig } from "./config.js";

/**
 * Pipeline templates: a starting set of connector, workers and pipeline, filled from a few values
 * and then edited like any other config. Everything a template makes starts with automation off.
 * Templates only suggest a layout; nothing in Night Shift depends on it.
 */

export interface TemplateField {
  name: string;
  label: string;
  required?: boolean;
  default?: string;
  help?: string;
}

export interface TemplateConfigs {
  connectors: Partial<ConnectorConfig>[];
  workers: Partial<WorkerConfig>[];
  pipelines: Partial<PipelineConfig>[];
}

export interface PipelineTemplate {
  id: string;
  title: string;
  description: string;
  fields: TemplateField[];
  /** `id` prefixes every config it makes, so one template can be used several times. */
  build(id: string, values: Record<string, string>): TemplateConfigs;
}

export const TEMPLATES: PipelineTemplate[] = [
  {
    id: "folder-to-documents",
    title: "Folder to documents",
    description:
      "Watches a folder. Triage decides what each new file needs, a document builder writes a document from it, and the file outlet moves the original. Suggested layout: documents go to out/, originals to done/ (both can be changed).",
    fields: [
      { name: "dir", label: "Folder", required: true, help: "The folder to watch." },
      { name: "name", label: "Name", default: "Folder to documents" },
      { name: "outDir", label: "Documents go to", default: "out" },
      { name: "doneDir", label: "Originals move to", default: "done" },
    ],
    build(id, v) {
      const name = v.name || "Folder to documents";
      const out = (v.outDir || "out").replace(/[\\/]+$/, "");
      const done = (v.doneDir || "done").replace(/[\\/]+$/, "");
      const folder = `${id}-folder`;
      const write = [{ connector: folder, access: "write" as const }];
      return {
        connectors: [{ id: folder, name: `${name}: folder`, type: "folder", config: { dir: v.dir }, enabled: true }],
        workers: [
          {
            id: `${id}-triage`,
            name: `${name}: triage`,
            role: "triage",
            module: "generic-triage",
            grants: [{ connector: folder, access: "read" }],
            config: {
              instructions: [
                "Each item is a file that arrived in a folder. Its title is the file's path in the folder.",
                "Decide which kind of work it needs from the kinds listed, and describe the work in a few sentences: what the file is and what the result should be.",
                "Close files that need nothing: empty or nearly empty files, temporary or lock files, and exact duplicates.",
                "Ask only when you can't tell what the file is for.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-builder`,
            name: `${name}: document builder`,
            role: "builder",
            module: "document-builder",
            grants: write,
            accepts: [{ type: "document", description: "Write a document from a file in the folder" }],
            config: {
              instructions: [
                "Read the file this work item is about.",
                `Write a clear Markdown document from it to ${out}/<the file's path without its extension>.md: a one-line summary, then the key points, then any actions or open questions.`,
                "Don't change or move the original file.",
              ].join("\n"),
            },
          },
          {
            id: `${id}-outlet`,
            name: `${name}: file outlet`,
            role: "outlet",
            module: "file-outlet",
            grants: write,
            accepts: [{ type: "document" }],
            config: { steps: [{ do: "move", path: "{path}", to: `${done}/{path}` }] },
          },
        ],
        pipelines: [
          {
            id,
            name,
            // Files the pipeline itself writes or moves aren't new work. A new file at a path already
            // taken in is ignored too (the path is the file's identity); use a new name for new work.
            intake: [{ connector: folder, query: { exclude: [`${out}/**`, `${done}/**`] }, intervalSec: 60 }],
            triage: `${id}-triage`,
            routes: [{ type: "document", builder: `${id}-builder`, outlet: `${id}-outlet` }],
          },
        ],
      };
    },
  },
];
