/**
 * The release-note workflow the app installs by PR (SPEC §10). The app dispatches it with the note
 * text; the workflow posts it to Discord with the webhook from an Actions secret, so no machine
 * running Night Shift ever holds the webhook. Inputs reach the shell only through env vars, never
 * through `${{ }}` inside the script, so note text can't inject commands.
 */
export function releaseNoteWorkflow(secret: string): string {
  if (!/^[A-Z][A-Z0-9_]*$/.test(secret)) throw new Error("bad secret name");
  return `# Installed by Night Shift. Posts a player-facing release note to Discord.
name: NightShift release note

on:
  workflow_dispatch:
    inputs:
      tag:
        description: "Release tag the note is for (merge-<sha> or test)"
        required: true
        type: string
      note:
        description: "Note text (Discord markdown, up to 2000 characters)"
        required: true
        type: string
      test:
        description: "Test post (prefixed so it is easy to spot and delete)"
        required: false
        default: "false"
        type: string

permissions:
  contents: read

concurrency:
  group: nightshift-release-note
  cancel-in-progress: false

jobs:
  post:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Post to Discord
        env:
          WEBHOOK: \${{ secrets.${secret} }}
          NOTE: \${{ inputs.note }}
          TAG: \${{ inputs.tag }}
          TEST: \${{ inputs.test }}
        run: |
          set -euo pipefail
          if [ -z "\${WEBHOOK:-}" ]; then
            echo "::error::The ${secret} secret is not set."
            exit 1
          fi
          if [ "$TEST" = "true" ]; then NOTE="[test] $NOTE"; fi
          BODY=$(jq -n --arg content "\${NOTE:0:2000}" '{content: $content, allowed_mentions: {parse: []}}')
          curl -fsS -X POST -H "Content-Type: application/json" --data "$BODY" "$WEBHOOK" > /dev/null
          echo "Posted the note for $TAG."
`;
}
