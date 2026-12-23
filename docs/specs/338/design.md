# Design for #338

There are no new screens, buttons or fields. The owner types a question in the Assistant, and the
answer is an ordinary answer. What changes on screen is what the answer can say and what **Sent
with** lists.

## Questions and answers

| The owner asks | State | The answer | **Sent with** also lists |
| --- | --- | --- | --- |
| "Review my changes" | Unsaved changes | What was added, removed and changed against the saved version (named, e.g. 1.2.17), with old and new values, then likely problems | `editor.changes` |
| "Review my changes" | Nothing edited | There are no unsaved changes | `editor.changes` |
| "Review my changes" | Only boxes moved | Only the layout changed | `editor.changes` |
| "Review my changes" | Draft too large, or holds something like a key | The draft couldn't be sent whole and why; then the review of the listed changes | `editor.changes`, `pipeline.show` |
| "Review my changes" | More changes than fit | The review, and that the comparison is incomplete | `editor.changes (cut short)` |
| "Compare 1.2.3 and 1.2.7" | Both exist | What changed from 1.2.3 to 1.2.7 | `pipeline.diff` |
| "Compare my changes with 1.2.3" | Unsaved changes | What the draft changes since 1.2.3 | `pipeline.diff`, `editor.changes`, `editor.changes-since` |
| "What changed since 1.2.3?" | No unsaved changes | What changed from 1.2.3 to the saved version | `pipeline.diff` |
| "Compare 1.2.3 and 1.2.99" | 1.2.99 doesn't exist | The pipeline has no version 1.2.99, and the range it has | nothing more |
| "Compare 1.2.3 and 1.2.7 of Support" | From any page | As above, for Support | `pipeline.diff` |

A review shows no change buttons unless the owner also asks for a fix ("review my changes and fix
what's wrong"). The canvas, its **Save** and **Discard**, and the draft stay as they are.

## docs/USER-GUIDE.md

- **The Assistant**, after the paragraph that ends "**Sent with** lists what went.": one sentence
  that the question also carries what your unsaved changes are, with a link to the new section.
- **New section "Comparing versions of a pipeline"** (`###`), after "Making changes to a pipeline":
  - Reviewing unsaved changes: open the pipeline, ask "review my changes". It compares with the saved
    version and reports old and new values and likely problems. Nothing is saved, and the draft
    isn't touched.
  - Comparing saved versions: name two by label ("compare 1.2.3 and 1.2.7") or build number
    ("versions 12 and 15"), from the canvas or by naming the pipeline from any page. Up to three
    versions are compared in one question, oldest first. With one version named, it is compared
    with the saved pipeline, and with your unsaved changes if there are any.
  - What isn't reported: box positions, descriptions, the order of boxes, and Running. If nothing
    else changed, the answer says so.
  - Limits: long values may be shortened, and the answer then says the comparison is incomplete.
    Anything shaped like a key or token is replaced with `[secret]`. A version that doesn't exist is
    said not to exist. In a follow-up, name the versions again to have them compared again.
  - Settings only: for cost and time, use **Compare** in **Versions…**.
- **"Making changes to a pipeline":** one sentence that asking for a review doesn't offer a
  change button unless you ask for a fix.
- **Pipeline versions**, after the **Compare** bullet: "To have the differences explained, ask the
  Assistant", with a link to the new section.
