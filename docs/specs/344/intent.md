# Intent for #344: Auto-select the repo when creating a new pipeline

## Summary

In **New pipeline → Start from a sample**, step 4 (**Set up**) fills in the **Repo** answer when the
chosen project has exactly one repo. The user can still change or clear it.

## Type and rationale

Feature. The repo field works as documented today: it only suggests repos. A lone connection is
already preselected and a known checkout is already filled in; the repo between them isn't.

## Problem

The Project step says the setup questions "are filled in from" the project, yet a user whose project
has one repo must still type or pick it. Once the repo is filled in, its checkout can follow, so a
one-repo project may need no typing for these questions.

## Acceptance

- With one repo in the project, on the selected connection, **Repo** is filled in on reaching
  Set up, and its checkout follows when known.
- With no repos or several, nothing is selected and suggestions work as now.
- The user can clear or replace the filled-in repo without it coming back while they type.
- Existing answers are kept, including those carried over by **New from latest**.
- Going back and choosing another project doesn't leave the first project's repo in place.
- It works for shared answers and for **Answer differently for one of them**.

## Open questions, and the assumptions used

Nobody has answered the intent comment's three questions. The spec uses the answers it suggested.
They are assumptions to confirm in review:

1. **Several connections fit.** The project's only repo also selects its connection, if that
   connection fits the question. Otherwise the user picks one.
2. **The project has no boundary**, so no repo list. The repo stays empty, even if the connection's
   account reaches only one repo.
3. **Several repos in the project, but one on the chosen connection.** It is filled in, since it is
   the only one offered. This is wider than the issue's wording.

One more decision, which the intent didn't cover: when a sample asks for two repos on the same
connection (**Ask the bot**: App A and App B), only the first is filled in.
