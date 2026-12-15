# Intent for #266: Pipeline configuration setup

Taken from the intent comment on #266. Nobody answered its open questions, so the answers below are
the defaults this spec assumes. They are marked **Assumed** so the owner can override any of them in
review.

## Summary

A pipeline should say what has to exist outside Night Shift before it can run, such as GitHub labels
and Azure DevOps tags or work item types. Night Shift works that list out from the pipeline, shows it
with the pipeline, and checks it against the connection. Then it helps the user set up what is
missing, either with a script to run against the connection or, where the connection can write, by
creating it after the user confirms.

## Type

Feature. Nothing detects, records or creates a pipeline's prerequisites today.

## Problem

Pipelines depend on labels that already exist in the repo:

- trigger searches (`label:ready`);
- `add_labels` / `remove_label` / `create_issue` Action steps;
- rules such as `data.labels contains 'bug'`;
- the SDLC pipelines' `stage:*` and `sdlc:*` labels.

When a label is missing, a trigger that searches for it quietly never finds anything, and nobody can
pick the label from GitHub's label menu to start the pipeline. GitHub's add-labels call makes a
missing label on the fly, but with a default color and no description. Today the user has to read the
pipeline and create the labels by hand.

## Goals

1. Work out a pipeline's external requirements automatically.
2. Show them with the pipeline, and with a sample when it is imported.
3. Compare them with what the connection has (`list_labels`, `list_issue_types`) and report what is
   missing.
4. Give a setup script the user can run, and offer to create the missing labels directly when the
   connection can write, after the user confirms.

## Open questions and the answers assumed

1. **Inferred, declared, or both?** **Assumed:** both. Requirements are inferred from the pipeline,
   and an optional hand-written `requirements` list in the pipeline file adds ones inference can't
   see, along with a color and description.
2. **What counts besides labels?** **Assumed:** GitHub labels and issue types, and Azure DevOps tags
   and work item types. Branches, repo permissions and Slack channels are left for later.
3. **Script format?** **Assumed:** `gh label create` commands for GitHub, shown as copyable text with
   a **Bash** / **PowerShell** choice. The same list is available from `ns pipeline requirements
   --script`. Azure DevOps tags are made the first time they are used, and work item types and GitHub
   issue types need admin setup, so for those the script carries a comment rather than a command.
4. **When does the check run?** **Assumed:** on demand from the pipeline page (**Setup…**), and right
   after a sample is imported and after Start. It warns and never blocks.
5. **Names from templates or inputs?** **Assumed:** a sample's `${input}` values are filled in when it
   is imported, so a saved pipeline already holds the real label. A name that still holds an item
   field such as `{data.kind}` can't be known ahead of time, so it is listed as **Can't tell** rather
   than guessed.

## Acceptance hints

- A pipeline whose trigger searches `label:ready` and that has an `add_labels` step adding `built`
  lists both labels.
- The requirements show on the pipeline's page and are flagged when the connection lacks them.
- A copyable script creates the missing labels on the right repo.
- With a connection that can write, one action creates them, after the user confirms.
- The user guide describes all of this.
