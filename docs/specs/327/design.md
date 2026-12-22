# Design for #327: `{{me}}` field

The change on screen is small: one more field in the field pickers. There are no new screens,
buttons or settings.

## Insert field / Fields at this step

- **Where:** every step text box with **Insert field** (or `{{` typed), and the **Fields at this
  step** list on Decide rule, Action, Monitor and Wait steps.
- **What's new:** in the **Item** group, a row `me` with the hint
  **the login the connection is signed in as**, sorted with `body`, `connector`, `id`… (so it
  comes after `id` and before `pipeline`).
- Picking it puts `{{me}}` at the caret, as for any field. In **Fields at this step** rules use the
  bare `me`.
- A `{{me}}` in a text box never shows the "nothing before it writes" warning.

## Action input form

- The **Logins** field of the GitHub and Azure DevOps **assign** / **unassign** tools gets the help:
  "The people to assign, by login, e.g. octocat. `{{me}}` is the connection's own login. Leave
  empty for the connection's own login." (and "remove" for unassign).

## Pipeline check

- New error, shown on the step or trigger box and in the check list:
  `"<name>" writes {{me}}, which is built in: give the field another name.`

## Run errors (shown on the item and the step run)

- `{{me}} isn't available for "<connection>": its connection can't say who it's signed in as`
- `Couldn't find out who "<connection>" is signed in as, for {{me}}: <reason>`
- `{{me}} needs the login of "<connection>", but <reason>`
- `{{me}} couldn't be filled in here`

## Changes to docs/USER-GUIDE.md

- **Configuring pipelines in depth → Item fields:**
  - add `me` to **Always there**;
  - a new bullet: **`me`:** the login the connection is signed in as. In an Action or Monitor that
    calls a tool, it is that tool's connection; everywhere else it is the item's own connection
    (`connector`). When the connection signs in as a GitHub App, it is the app's bot login, not
    yours. GitHub and Azure DevOps connections can say who they are; using `{{me}}` with another
    connection (Slack, a folder) fails the step with a clear message. It is looked up once per
    connection and kept until the connection's settings change; if the lookup fails, the step
    fails. It isn't stored on the item, and a step can't write a field called `me`.
  - in **Templates**, examples: `logins: ["{{me}}", "octocat"]` on an `assign` Action, and the
    rule `data.assignees contains me`.
- Wherever the guide describes **assign** / **unassign** with an empty **Logins**, add that
  `{{me}}` names the same login inside a list.
