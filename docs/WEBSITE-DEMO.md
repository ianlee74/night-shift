# Recreating the website demo

Re-record the website video from the release checkout whenever the app UI changes for a release.
Do this before merging the release PR, so the video and screenshots ship with the UI they show.
The Pages workflow builds the website from committed files; it does not record a video.

## What the recording shows

The 60–90 second walkthrough starts on a Pipelines overview with invented existing pipelines.
It clicks **New pipeline** and **Describe it to the Assistant**, describes an Acme Bikes folder
organizer, asks the Assistant to add AI Decide, and opens that step's prompt and outputs.
Three ordinary files move automatically. An ambiguous archive goes to **Ask me**; choosing
Documents finishes the fourth item. Narration and optional captions explain the actions.

The recording uses a local, deterministic AI stand-in in `scripts/site/demo-provider.mjs` and
invented files in a fresh temporary folder under `C:\Users\Public`. It does not call a paid AI
service or display a maintainer's real work. The website labels the responses as simulated.

## Record from the release checkout

Use an interactive Windows desktop with permission to write under `C:\Users\Public`, Node 22.13+
and the repository's dependencies. Run from the repository root:

```powershell
npm ci
npm run site:demo
npm run site
```

`site:demo` builds the desktop app, launches it with a fresh demo profile, creates the fictional
project and pipelines, drives the Assistant and file processing, and records video and narration.
It replaces these files:

| File | Use |
| --- | --- |
| `site/media/demo.webm` | Website video; the recorder checks it is at most 10 MB. |
| `site/media/demo-poster.png` | First frame from the Pipelines overview. |
| `site/media/shots/*.png` | Screenshots from the walkthrough, including `needs-you.png` for the site. |
| `build/demo-assistant-overview-review.webm` | Review copy; do not commit it. |

The caption file, `site/media/demo.vtt`, is maintained by hand. The site builder uses its text
for the transcript below the video. Update its words and timings whenever the narration changes.
The current narration text and timing are in `scripts/site/make-demo-voice.ps1` and
`scripts/site/record-demo.mjs`. The Windows desktop voice is temporary; if a different narrator
is used, replace the voice source, align the audio to the on-screen actions, and revise the VTT.
Changes to the fictional AI replies or file destinations belong in
`scripts/site/demo-provider.mjs` and `samples/folder-organizer.yaml`.

## Review before committing

Play the **new file**, not a cached browser tab. The review copy has a distinct name for this
reason. The owner must inspect the entire clip, including transitions, before it is committed.

- Confirm the first frame is the populated Pipelines overview and that the video visibly chooses
  **New pipeline → Describe it to the Assistant**. The sample option must not be selected.
- Confirm the prompt, Assistant draft, AI Decide configuration, three automatic moves, rare
  **Ask me** card, and all-four-done result appear in that order without long idle stretches.
- Confirm every frame contains only invented information and no private paths, account names,
  notifications, or desktop content.
- Listen through the narration. Check `demo.vtt` against what is said, and confirm captions can
  be turned on but do not appear by default. The page must not autoplay the video.
- Confirm the video is 60–90 seconds and no more than 10 MB. Open `site/dist/index.html` after
  `npm run site` to inspect the generated page, poster, transcript, and control screenshot.

The site build adds a content hash to the video URL, so each newly recorded file gets a fresh
browser URL without a manual version change.

Commit `site/media/`, the recorder and site changes with the release PR after review. Do not
commit the review copy, the generated `site/dist/` directory, or temporary demo profiles. A push
to `main` runs the Pages workflow and updates the live website. The release workflow also starts
Pages after publishing, so the Download button updates to that release.
