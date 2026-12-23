# Design for #344

No new screens, controls or labels. Only the starting values of existing fields change, in
**New pipeline → Start from a sample**, step 4 (**Set up**).

## States of the fields

Labels come from the sample; these are **Issue to PR**'s.

| Situation | **GitHub connection** | **Repo** | **Local checkout** |
|---|---|---|---|
| One repo in the project, its connection fits | selected | filled in | filled in when known, else empty |
| Several repos, one on the selected connection | as picked, or the only one | filled in | filled in when known, else empty |
| Several repos on the selected connection | as picked, or the only one | empty, repos suggested | empty until there is a repo |
| Several connections, and no only repo to go by | **Pick a connection** | empty | empty |
| No repos, no boundary, or a new project | the only one, or **Pick a connection** | empty; suggestions as today | empty until there is a repo |
| The user cleared the repo | unchanged | empty, repos suggested | emptied if it was filled in, kept if typed |

- A filled-in repo is ordinary text in the box: it can be edited, cleared or replaced from the
  suggestions, which still show `owner/name` as the placeholder when it is empty.
- If the project loads after Set up is shown, the fields fill in when it arrives. Focus doesn't move.
- **Next** works as now: it waits for the check of the answers, filled in or typed.
- **Ask the bot**: **App A repo** is filled in and **App B repo** is empty.

## Changes in docs/USER-GUIDE.md

In the **Set up** field list, replace the connection, repo and local checkout bullets with:

> - a connection: a list of your connections of that type, preselected when there is only one, or
>   when the project has only one repo and it is on that connection. With none it says "No Slack
>   connection yet." and offers **Set one up in Settings → Connectors**, which closes the wizard
>   (nothing was made) and opens Connectors;
> - a repo: `owner/name` (Azure DevOps: `project/repo`), filled in when the project has only one repo
>   on that connection. Otherwise it is suggested from the project's repos, or, when the project has
>   no boundary, from what the connection's account can reach. A sample that asks for two repos
>   (**Ask the bot**) gets only the first filled in;
> - a local checkout: where the repo is checked out on this computer, filled in when Night Shift
>   knows it. It must be a git checkout; the pipeline works in worktrees made from it;

After the list, add:

> You can change or clear anything that was filled in, and it stays as you leave it. If you go back
> and choose another project, what was filled in is worked out again for that project; what you typed
> stays.
