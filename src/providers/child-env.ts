/**
 * The environment an AI program (Claude Code, Codex) starts with. The agent's shell commands inherit
 * it, so it is an allow-list: what Windows programs, git and the usual build tools need, and nothing
 * else from Night Shift's own environment. A key or token there can't switch an account's billing,
 * and an unrelated one never reaches an agent. An account's "Also pass these variables" adds names.
 */

const KEEP = new Set(
  [
    // The operating system
    "path pathext systemroot windir comspec systemdrive temp tmp tmpdir userprofile homedrive homepath home appdata localappdata programdata allusersprofile public",
    "programfiles programfiles(x86) programw6432 commonprogramfiles commonprogramfiles(x86) commonprogramw6432 psmodulepath driverdata",
    "number_of_processors processor_architecture processor_architew6432 processor_identifier processor_level processor_revision os computername userdomain userdomain_roamingprofile sessionname",
    "lang language tz term colorterm shell user username logname ci no_color force_color",
    "display wayland_display dbus_session_bus_address xdg_runtime_dir xdg_config_home xdg_data_home xdg_cache_home xdg_state_home",
    "msystem mingw_prefix msys msys2_path_type chere_invoking",
    // Proxies and certificates
    "http_proxy https_proxy all_proxy ftp_proxy no_proxy",
    "node_extra_ca_certs node_use_system_ca ssl_cert_file ssl_cert_dir requests_ca_bundle curl_ca_bundle git_ssl_cainfo git_ssl_capath codex_ca_certificate",
    // git, ssh and gh
    "git_ssh git_ssh_command git_ssh_variant git_exec_path git_config_global git_config_system git_config_nosystem git_terminal_prompt git_lfs_skip_smudge gcm_interactive",
    "ssh_auth_sock ssh_agent_pid gh_token github_token gh_host gh_repo gh_config_dir gh_enterprise_token github_enterprise_token",
    // Build tools: where they are and where they keep their caches
    "java_home jdk_home java_opts java_tool_options maven_home m2_home maven_opts gradle_home gradle_user_home gradle_opts android_home android_sdk_root android_ndk_home",
    "gopath goroot gobin gocache gomodcache goproxy gosumdb gonosumdb goprivate goflags cargo_home rustup_home rustup_toolchain rustflags",
    "dotnet_root dotnet_root_x64 dotnet_cli_home dotnet_cli_telemetry_optout nuget_packages msbuildsdkspath vcpkg_root vsinstalldir vcinstalldir vctoolsinstalldir windowssdkdir include lib libpath cc cxx",
    "pythonhome pythonpath pythonutf8 pythonioencoding virtual_env conda_prefix conda_default_env pipx_home pip_index_url pip_cache_dir uv_cache_dir uv_python poetry_home pyenv pyenv_root pyenv_home",
    "nvm_home nvm_symlink nvm_dir nvm_bin volta_home fnm_dir fnm_multishell_path pnpm_home yarn_cache_folder corepack_home corepack_enable_download_prompt bun_install deno_dir electron_cache playwright_browsers_path puppeteer_cache_dir puppeteer_executable_path chrome_bin",
    "npm_config_registry npm_config_cache npm_config_prefix npm_config_userconfig npm_config_globalconfig npm_config_arch npm_config_platform npm_config_python npm_config_msvs_version",
    "gem_home gem_path rbenv_root chocolateyinstall scoop asdf_dir asdf_data_dir mise_data_dir homebrew_prefix homebrew_cellar homebrew_repository pkg_config_path cmake_generator cmake_prefix_path docker_host docker_context docker_config",
  ].flatMap((l) => l.split(" ")),
);
const KEEP_LIKE = /^(lc_\w+|git_(author|committer)_(name|email|date))$/i;

/** Never inherited, whatever the owner lists: they change what a child process is. */
const NEVER = /^(electron_run_as_node|claudecode|night_shift_bridge_token)$/i;

const kept = (name: string) => KEEP.has(name.toLowerCase()) || KEEP_LIKE.test(name);

/** Whether a variable's name is on a list of names, where a name ending in * covers all that start with it. */
function listed(name: string, list: readonly string[]): boolean {
  const n = name.toLowerCase();
  return list.some((l) => (l.endsWith("*") ? n.startsWith(l.slice(0, -1).toLowerCase()) : n === l.toLowerCase()));
}

/**
 * Environments merged, a later one's value winning. Windows' names have no case (Path is PATH), so
 * there an earlier spelling is dropped instead of sent twice.
 */
export function mergeEnv(...envs: (NodeJS.ProcessEnv | undefined)[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of envs)
    for (const [k, v] of Object.entries(e ?? {})) {
      if (v === undefined) continue;
      if (process.platform === "win32") for (const x of Object.keys(out)) if (x !== k && x.toLowerCase() === k.toLowerCase()) delete out[x];
      out[k] = v;
    }
  return out;
}

export interface ChildEnvOptions {
  /** Names this program needs besides the shared list (its own settings, its sign-in folder). */
  also?: readonly string[];
  /** The owner's "Also pass these variables". */
  pass?: readonly string[];
  /** Names that never go in, whoever lists them (a key that would switch the account's billing). */
  never?: RegExp;
}

/** What Night Shift's own environment gives an AI program. */
export function childEnv(o: ChildEnvOptions = {}, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) {
    if (v === undefined || NEVER.test(k) || o.never?.test(k)) continue;
    if (kept(k) || listed(k, o.also ?? []) || listed(k, o.pass ?? [])) out[k] = v;
  }
  return out;
}

/** Variables set here that look meant for this program but aren't passed, so the owner can be told. */
export function notPassed(like: RegExp, o: ChildEnvOptions = {}, from: NodeJS.ProcessEnv = process.env): string[] {
  const given = childEnv(o, from);
  return Object.keys(from).filter((k) => like.test(k) && !(k in given) && !NEVER.test(k) && !o.never?.test(k));
}

/**
 * A project's variables for a run, without those that would send the account's sign-in somewhere
 * else or replace it (`reserved`): those belong to the account, not the project.
 */
export function projectEnv(env: Record<string, string> | undefined, reserved: RegExp, log: (m: string) => void): Record<string, string> {
  const out: Record<string, string> = {};
  const left: string[] = [];
  for (const [k, v] of Object.entries(env ?? {})) {
    if (reserved.test(k) || NEVER.test(k)) left.push(k);
    else out[k] = v;
  }
  if (left.length) log(`the project's ${left.join(", ")} ${left.length === 1 ? "isn't" : "aren't"} given to this run: ${left.length === 1 ? "it" : "they"} would change which account it uses`);
  return out;
}
