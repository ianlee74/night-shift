import { useMemo, useState } from "react";
import { parse } from "yaml";
import { SAMPLE_DIAGRAMS } from "../../../shared/sample-diagrams";
import { Modal } from "../../components";
import { Markdown } from "../../Markdown";

/** **Documentation** on a sample's or group's page, and on the canvas of a pipeline made from one: opens its documentation, with its drawing if it has one, in a dialog. */
export function DocsButton({ id, title, docs, yamls }: { id: string; title: string; docs?: string; yamls: string[] }) {
  const [open, setOpen] = useState(false);
  if (!docs) return null;
  return (
    <>
      <button onClick={() => setOpen(true)} data-testid={`docs-${id}`}>
        Documentation
      </button>
      {open && <SampleDocs id={id} title={title} docs={docs} yamls={yamls} onClose={() => setOpen(false)} />}
    </>
  );
}

function SampleDocs({ id, title, docs, yamls, onClose }: { id: string; title: string; docs: string; yamls: string[]; onClose(): void }) {
  const diagram = SAMPLE_DIAGRAMS[id];
  const { svg, pills } = useMemo(() => {
    const files = yamls.map((y) => parse(y));
    return { svg: diagram?.draw(files), pills: diagram?.labels?.(files) };
  }, [diagram, yamls]);
  return (
    <Modal title={title} onClose={onClose} full>
      {diagram && svg && (
        <section className="sample-process">
          <h3>{diagram.title}</h3>
          {/* Drawn by src/shared from the bundled sample files, with every text escaped. */}
          <div className="sample-process-scroll" tabIndex={0} role="group" aria-label={`${diagram.title} (scrolls sideways)`} dangerouslySetInnerHTML={{ __html: svg }} />
          <p className="small dim">{diagram.caption}</p>
        </section>
      )}
      <div className="sample-docs">
        <Markdown text={docs} pills={pills} />
      </div>
    </Modal>
  );
}
