import { useRef, useState, type ReactNode } from "react";
import { Field, FieldGroup } from "../../../components";
import { cls } from "../../../lib";
import { appsSettingsUrl, looksLikePem, newAppUrl } from "../../../../shared/github-app-setup";

/**
 * The GitHub connector's sign-in step, when Sign-in is "A GitHub App": either enter the App ID and
 * private key of an app you have, or be walked through making one. The walkthrough opens GitHub's
 * "Register new GitHub App" page with the name, permissions and no webhook already filled in, then
 * says where to find the App ID, how to get the private key (which can be picked as a file) and how
 * to install the app on your repos.
 */

type Way = "have" | "guide";

export function GitHubAppSetup({
  config,
  appIdField,
  keyInput,
  onKeyFile,
}: {
  config: Record<string, unknown>;
  /** The App ID field, drawn by the wizard. */
  appIdField: ReactNode;
  /** The private key's secret field, drawn by the wizard. */
  keyInput: ReactNode;
  /** Puts a key read from a .pem file into the secret field. */
  onKeyFile(text: string): void;
}) {
  const [way, setWay] = useState<Way | null>(config.appId ? "have" : null);
  const [owner, setOwner] = useState<"me" | "org">("me");
  const [org, setOrg] = useState("");
  const [appName, setAppName] = useState("Night Shift");
  const picker = useRef<HTMLInputElement>(null);
  const [fileNote, setFileNote] = useState<{ ok: boolean; text: string } | null>(null);
  const apiBase = typeof config.apiBase === "string" ? config.apiBase : undefined;
  const where = { org: owner === "org" ? org : undefined, apiBase };
  const ownerReady = owner === "me" || !!org.trim();

  async function readKey(file: File | undefined) {
    if (!file) return;
    const text = await file.text();
    if (!looksLikePem(text)) return setFileNote({ ok: false, text: `${file.name} isn't a private key. Pick the .pem file GitHub downloaded.` });
    onKeyFile(text);
    setFileNote({ ok: true, text: `Read ${file.name}. It's saved when you click Next.` });
  }

  const keyFile = (
    <>
      <span className="row">
        <button onClick={() => picker.current?.click()} data-testid="github-app-key-file">
          Choose the .pem file…
        </button>
        <input ref={picker} type="file" accept=".pem" hidden onChange={(e) => (void readKey(e.target.files?.[0]), (e.target.value = ""))} />
      </span>
      <p role="status" className={cls("small", fileNote?.ok ? "ok-text" : "bad")}>
        {fileNote?.text}
      </p>
    </>
  );

  return (
    <div className="gh-app" data-testid="github-app">
      <div className="gallery">
        <button className={cls("tile", way === "have" && "on")} aria-pressed={way === "have"} onClick={() => setWay("have")} data-testid="github-app-have">
          <b>I have a GitHub App</b>
          <span className="dim small">Enter its App ID and private key.</span>
        </button>
        <button className={cls("tile", way === "guide" && "on")} aria-pressed={way === "guide"} onClick={() => setWay("guide")} data-testid="github-app-guide">
          <b>Walk me through making one</b>
          <span className="dim small">Opens GitHub with the app filled in, and shows each click. About two minutes.</span>
        </button>
      </div>

      {way === "have" && (
        <>
          {appIdField}
          {keyInput}
          {keyFile}
          <p className="dim small">
            The app needs Issues, Pull requests and Contents (read and write), no webhook, and to be installed on the repos Night Shift works in.
          </p>
        </>
      )}

      {way === "guide" && (
        <ol className="gh-app-steps">
          <li>
            <b>Make the app on GitHub</b>
            <FieldGroup label="Who owns the app?">
              <span className="row">
                <label className="row">
                  <input type="radio" name="gh-app-owner" checked={owner === "me"} onChange={() => setOwner("me")} /> My account
                </label>
                <label className="row">
                  <input type="radio" name="gh-app-owner" checked={owner === "org"} onChange={() => setOwner("org")} /> An organization
                </label>
              </span>
            </FieldGroup>
            {owner === "org" && (
              <Field label="Organization" help="Its name as in its GitHub address, e.g. acme for github.com/acme. You must be an owner of it.">
                <input value={org} onChange={(e) => setOrg(e.target.value.trim())} placeholder="acme" data-testid="github-app-org" />
              </Field>
            )}
            <Field label="App name" help="The bot's name on GitHub (its comments show as <name>[bot]). It must be unique on GitHub: if it's taken, GitHub says so and you can change it there.">
              <input value={appName} onChange={(e) => setAppName(e.target.value)} maxLength={34} data-testid="github-app-name" />
            </Field>
            <p>
              <button className="primary" disabled={!ownerReady} onClick={() => window.open(newAppUrl({ name: appName, ...where }), "_blank")} data-testid="github-app-open">
                Open GitHub with the app filled in
              </button>
            </p>
            <p className="small">
              Sign in if GitHub asks. The name, permissions (Issues, Pull requests and Contents: read and write) and "no webhook" are already set. Scroll to the bottom and click <b>Create GitHub App</b>.
            </p>
          </li>
          <li>
            <b>Copy the App ID</b>
            <p className="small">GitHub opens the new app's settings. Copy the number next to <b>App ID</b> at the top (not the Client ID).</p>
            {appIdField}
          </li>
          <li>
            <b>Get its private key</b>
            <p className="small">
              On the same page, scroll to <b>Private keys</b> and click <b>Generate a private key</b>. Your browser downloads a .pem file: pick it here, or open it and paste all of it.
            </p>
            {keyFile}
            {keyInput}
          </li>
          <li>
            <b>Install it on your repos</b>
            <p className="small">
              In the app's left menu click <b>Install App</b>, then <b>Install</b> next to the account that owns your repos. Choose <b>Only select repositories</b>, pick the repos Night Shift should work in, and click <b>Install</b>.
            </p>
            <p className="small">
              Lost the page?{" "}
              <button className="link" onClick={() => window.open(appsSettingsUrl(where), "_blank")}>
                Open your GitHub Apps
              </button>{" "}
              and click the app's <b>Edit</b>.
            </p>
          </li>
          <li>
            <b>Click Next</b>
            <p className="small">Night Shift can reach only the repos you install it on. Add the ones a project works in under Projects → Settings. The Test step checks that Night Shift can sign in as the app.</p>
          </li>
        </ol>
      )}
    </div>
  );
}
