/**
 * Example pipelines to start from, as pipeline files (what `pipeline import` takes). They name
 * connections by id (`slack`, `github`); make those first, or change the ids after importing.
 * Every pipeline goes into a project when it's made. Steps that branch, push or open pull requests
 * work only in the project's repos: add them to it (Settings → Projects).
 */

export interface Example {
  id: string;
  title: string;
  description: string;
  yaml: string;
}

const ASK_THE_BOT = `nightShift: 2
pipelines:
  - id: ask-the-bot
    name: Ask the bot
    description: >-
      People ask the bot in Slack, and new issues come in from GitHub. Jokes get a punchline;
      bugs and features about App A are checked against what's already reported, then fixed now
      (severe ones) or put on the backlog. Anything else gets a polite "sorry". Its project needs
      org/app-a (its local checkout, up to open PR) and org/app-b, and the Slack connection.
      On a public repo, issues opened by people who can't write to it are skipped unless someone
      who can labels them "needs-triage"; change "From people who can't write to the repo" on the
      GitHub trigger to ask you first or to take them.
    triggers:
      - { id: slack, name: "Slack #ask-bot", kind: connector, connector: slack, query: { channels: ["#ask-bot"] }, x: 0, y: 220 }
      - { id: issues, name: New App A issues, kind: connector, connector: github, query: { search: "repo:org/app-a label:needs-triage" }, x: 0, y: 660 }
    steps:
      - id: what
        name: What is it?
        kind: decision
        method: ai
        prompt: "Someone asked the bot in Slack: {body}\\n\\nIs it a request for a joke, a bug report, a feature idea, or something else?"
        outputs: [joke, bug, feature, other]
        x: 240
        y: 220
      - id: punchline
        name: Write the joke
        kind: build
        mode: text
        prompt: "Write a short, friendly joke for this request: {body}"
        writes: { joke: text }
        x: 480
        y: 0
      - id: tell-joke
        name: Reply with the joke
        kind: action
        function: reply-to-source
        input: { text: "{joke}" }
        x: 720
        y: 0
      - id: cant-help
        name: Sorry
        kind: action
        function: reply-to-source
        input: { text: "Sorry, I don't know what to do with this." }
        x: 720
        y: 110
      - id: which-app
        name: Which app?
        kind: decision
        method: ai
        prompt: "This was reported to the bot: {body}\\n\\nApp A is the game client. App B is the website. Which app is it about?"
        outputs: [app-a, app-b, unknown]
        x: 480
        y: 330
      - id: app-a-kind
        name: App A triage
        kind: decision
        method: ai
        grants: [{ connector: github }]
        prompt: "This is about App A: {title}\\n{body}\\n\\nSearch App A's open issues to see whether it's already reported. Decide whether it's a bug, a feature, or already reported, and rate how severe it is. If it's already reported, give the issue's ref (owner/name#number) as duplicate_of."
        outputs: [bug, feature, already reported]
        writes:
          severity: { enum: [low, medium, high, critical] }
          duplicate_of: text
        x: 720
        y: 440
      - id: severe
        name: Severe?
        kind: decision
        method: rule
        rules: [{ if: "severity in ['high', 'critical']", then: "fix now" }]
        else: backlog
        x: 960
        y: 330
      - id: implement
        name: Implement
        kind: build
        mode: agent
        workspace: { type: git, connector: github, repo: org/app-a, branchPrefix: night-shift/ }
        prompt: "Fix or build this in App A, with tests where the project has them:\\n{title}\\n{body}"
        x: 1200
        y: 220
      - id: check
        name: Check it
        kind: ask
        question: "{title}: the change is ready on {branch}. Ship it?"
        checklist: [The change does what was asked, Tests pass]
        session: implement
        outputs: [approved, changes, drop]
        x: 1440
        y: 220
      - id: push
        name: Push the branch
        kind: action
        function: git-push
        x: 1680
        y: 220
      - id: open-pr
        name: Open the PR
        kind: action
        connector: github
        tool: create_pr
        input: { repo: org/app-a, head: "{branch}", title: "{title}", body: "{result}" }
        save: { pr: ref, pr_url: url }
        x: 1920
        y: 220
      - id: tell-pr
        name: Tell them
        kind: action
        function: reply-to-source
        input: { text: "I'm on it: {pr_url}" }
        x: 2160
        y: 220
      - id: backlog
        name: Backlog ticket
        kind: action
        connector: github
        tool: create_issue
        input: { repo: org/app-a, title: "{title}", body: "{body}\\n\\nSeverity: {severity}. Reported at {url}", labels: [backlog] }
        save: { issue_url: url }
        x: 1200
        y: 440
      - id: tell-backlog
        name: Tell them
        kind: action
        function: reply-to-source
        input: { text: "Thanks! It's on the backlog: {issue_url}" }
        x: 1440
        y: 440
      - id: app-b-ticket
        name: App B ticket
        kind: action
        connector: github
        tool: create_issue
        input: { repo: org/app-b, title: "{title}", body: "{body}\\n\\nReported at {url}" }
        save: { issue_url: url }
        x: 720
        y: 330
      - id: from-github
        name: From GitHub?
        kind: decision
        method: rule
        rules: [{ if: "source == 'issues'", then: "yes" }]
        else: "no"
        x: 960
        y: 660
      - id: merge-dup
        name: Note it on the original
        kind: action
        connector: github
        tool: comment
        input: { ref: "{duplicate_of}", body: "Reported again in {url}:\\n\\n{body}" }
        x: 1200
        y: 600
      - id: point-dup
        name: Point to the original
        kind: action
        function: reply-to-source
        input: { text: "Duplicate of {duplicate_of}." }
        x: 1440
        y: 600
      - id: close-dup
        name: Close the duplicate
        kind: action
        connector: github
        tool: close_issue
        input: { ref: "{ref}", reason: not_planned }
        x: 1680
        y: 600
      - id: tell-dup
        name: Already reported
        kind: action
        function: reply-to-source
        input: { text: "Thanks! That's already reported: {duplicate_of}" }
        x: 1200
        y: 720
    edges:
      - { from: slack, to: what }
      - { from: issues, to: app-a-kind }
      - { from: what, output: joke, to: punchline }
      - { from: punchline, to: tell-joke }
      - { from: what, output: other, to: cant-help }
      - { from: what, output: bug, to: which-app }
      - { from: what, output: feature, to: which-app }
      - { from: which-app, output: unknown, to: cant-help }
      - { from: which-app, output: app-a, to: app-a-kind }
      - { from: which-app, output: app-b, to: app-b-ticket }
      - { from: app-b-ticket, to: tell-backlog }
      - { from: app-a-kind, output: bug, to: severe }
      - { from: app-a-kind, output: feature, to: severe }
      - { from: app-a-kind, output: already reported, to: from-github }
      - { from: severe, output: fix now, to: implement }
      - { from: severe, output: backlog, to: backlog }
      - { from: backlog, to: tell-backlog }
      - { from: implement, to: check }
      - { from: check, output: changes, to: implement }
      - { from: check, output: approved, to: push }
      - { from: push, to: open-pr }
      - { from: open-pr, to: tell-pr }
      - { from: from-github, output: "yes", to: merge-dup }
      - { from: merge-dup, to: point-dup }
      - { from: point-dup, to: close-dup }
      - { from: from-github, output: "no", to: tell-dup }
`;

const STUCK_PRS = `nightShift: 2
pipelines:
  - id: stuck-prs
    name: Stuck pull requests
    description: >-
      Every weekday morning, open PRs with merge conflicts come to you, one item per PR. Closing one
      needs org/app-a in the pipeline's project, allowed up to open PR.
    triggers:
      - id: morning
        name: Weekday mornings
        kind: schedule
        at: ["09:00"]
        days: [mon, tue, wed, thu, fri]
        connector: github
        tool: list_prs
        input: { repo: org/app-a }
        filter: "mergeable == 'CONFLICTING'"
        key: "{ref}"
        title: "Conflicts: {title}"
        save: { pr: ref }
        repeat: { mode: cooldown, cooldownMin: 1440 }
        x: 0
        y: 0
    steps:
      - id: decide
        name: What now?
        kind: ask
        question: "{title} has merge conflicts. Nudge its author, close it, or leave it?"
        outputs: [nudge, close, leave]
        x: 240
        y: 0
      - id: nudge
        name: Nudge
        kind: action
        connector: github
        tool: comment
        input: { ref: "{pr}", body: "This has merge conflicts with the base branch. Could you take a look?" }
        x: 480
        y: -60
      - id: close
        name: Close it
        kind: action
        connector: github
        tool: close_pr
        input: { ref: "{pr}", comment: "Closing for now. Reopen any time." }
        x: 480
        y: 60
    edges:
      - { from: morning, to: decide }
      - { from: decide, output: nudge, to: nudge }
      - { from: decide, output: close, to: close }
`;

export const EXAMPLES: Example[] = [
  { id: "ask-the-bot", title: "Ask the bot (Slack and GitHub)", description: "Jokes, bugs and features from Slack and GitHub: punchlines, duplicate checks, fixes and backlog tickets.", yaml: ASK_THE_BOT },
  { id: "stuck-prs", title: "Stuck pull requests", description: "Every weekday morning, open PRs with merge conflicts come to you one at a time: nudge the author, close it, or leave it.", yaml: STUCK_PRS },
];
