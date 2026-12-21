# Quick start

This takes you from nothing to your first result: Night Shift reads the files in a folder, writes a
short summary of each, and saves it only when you say so. You don't need a terminal or any coding.
It takes about ten minutes.

## 1. Before you start

You need:

- a Windows 10 or 11 PC;
- an AI to do the summaries. The easiest path: a **Claude subscription** and **Claude Code** installed
  and signed in on this computer. (A ChatGPT subscription with Codex works too, and so does an API
  key; the Install section of the [user guide](USER-GUIDE.md#install) has the details.)

## 2. Download and install

1. Open the [latest release](https://github.com/ianlee74/night-shift/releases/latest) and download
   `Night-Shift-Setup-<version>.exe`.
2. Run it. Windows may warn that it doesn't know the publisher (the installer isn't signed yet).
   Press **More info**, then **Run anyway**.
3. Click through the pages: **Welcome**, **Install**, **AI programs**, **Finish**. It installs for
   you only, with no administrator rights. The **AI programs** page shows whether Claude Code and
   Codex are installed. If Claude Code isn't, press **Install instructions**, install it, then press
   **Check again**.
4. **Finish** starts Night Shift.

## 3. Make a practice folder

Create an empty folder, for example `Documents\Night Shift test`, and put one or two short text
files in it. **Every file already in the folder gets summarized**, so don't point Night Shift at a
big folder.

## 4. Add an AI provider

On Home, under **Three things before the first shift**, press **Set up a provider**. This opens
Settings → AI → Accounts & models. Pick **Claude Code** (signed in on this computer) and check that it
shows as ready. If it doesn't, sign in to Claude Code, then press **Check again**.

## 5. Add the sample pipeline

1. On Home, press **Start from a sample or design one**.
2. It asks for a project. You have none yet, so it offers a new one, **My pipelines**. Press **Next**.
3. Press **Start from a sample**, then **Next**. Pick **Folder summarizer** in the list, press
   **Add to cart**, then **Next: set up 1 pipeline**.
4. It asks one question, **Folder to watch**. Choose your practice folder, then **Next: review**.
5. Read the review, then press **Create 1 pipeline, stopped**. Night Shift makes your first project,
   **My pipelines**, and adds the pipeline to it. A new pipeline always arrives **Stopped**, so
   nothing runs yet. It also shows **Not reviewed**: look over its steps on its canvas, then press
   **Mark reviewed** beside the badge. It can't be started until you do.

## 6. Start it

Press **Start** (it stays off until you have pressed **Mark reviewed**). (To look first, press **Test item…** and read how it goes. It stops before anything
is written. See [A safe way to bring a pipeline up](USER-GUIDE.md#a-safe-way-to-bring-a-pipeline-up).)

## 7. See the result

In a minute or so, **Work** shows an item for each file. Each one waits on a question, **Save the
summary?**, which appears under Needs you (the amber count on Work).

1. Open the item and read the summary.
2. Pick **save**. A new file, `<name>.summary.md`, appears next to the original.
3. Or pick **skip**, and nothing is written.

That's the whole idea: the AI reads, you decide, and only then is anything saved.

## 8. What next

- Drop another file into the folder and watch it get picked up.
- Press **Stop** on the pipeline when you've seen enough.
- Read about [pipelines](USER-GUIDE.md#pipelines) and [connectors](USER-GUIDE.md#connectors), and try the
  other samples under **Start from a sample**.

## If something goes wrong

- **The provider isn't ready:** sign in to Claude Code (or Codex) on this computer, then press
  **Check again**.
- **Nothing appears:** check that the pipeline says Running, not Stopped or paused, and that
  **Folder to watch** is the folder you put the files in.
- **Worried about cost:** the Spend page shows what each run cost. With a subscription there is no
  per-run charge, but your plan's limits apply.
