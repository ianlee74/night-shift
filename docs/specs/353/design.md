# Design for #353: List project on pipeline page

## Screen: a pipeline's canvas, top bar

Today:

```
← Pipelines   Nightly triage   ● Running   v12            [Live|Edit]  Stop  Pause  Test item…  …
```

After:

```
← Pipelines   Nightly triage   [AC] Acme   ● Running   v12   [Live|Edit]  Stop  Pause  Test item…  …
```

`[AC]` is the project's icon, or its initials when it has none, as in the headings of the pipeline
list. It is 20px here, between the 16px base size and the headings' 24px. The project's name is
14px in the normal text color, so it reads clearly but stays below the 18px pipeline name.

## States

| State | Shows | On hover |
| --- | --- | --- |
| In a project | Icon and **Acme** | Project: Acme |
| Project with a blank name | Icon and its id | Project: my-game |
| In no project | **No project** (dim, no icon) | This pipeline isn't in a project |
| Project not found | The project's id (dim, no icon) | Project not found: my-game |
| Projects still loading | Nothing, then the label | |
| Long name | Cut with … at 260px (icon included) | The full name |
| Unsaved **Project** change | The newly picked project | Project: the new name |

It looks the same in **Live** and **Edit**, with anything selected, and with one project or all
projects chosen in the side menu. It is plain text: no pointer cursor, no focus stop, no click.

The page header above ("Pipelines", with "· Acme" when a project is chosen) doesn't change.

## docs/USER-GUIDE.md

In "### The canvas", the first paragraph lists the top bar's contents. Change its start from

> The top bar has **← Pipelines**, the name, Running or Stopped, the **Live** and **Edit** modes,

to

> The top bar has **← Pipelines**, the name, the project the pipeline belongs to (its icon or
> initials and its name, whichever project is chosen in the side menu; **No project** when it has
> none), Running or Stopped, the **Live** and **Edit** modes,

and add at the end of that paragraph:

> While you edit, the project shown is the one picked in the **Project** field, even before you
> save.
