use std::{
    collections::HashMap,
    os::unix::process::CommandExt as _,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

use anyhow::Context as _;

use crate::desktop_settings::{read_desktop, settings_path};
use cedian_protocol::{
    Capability, CodeReview, CommandList, CommitDraft, Committed, EditableSettings, McpCheck,
    McpList, ModelList, PermissionList, PrOpened, PrPlan, Rating, Restored, ResumeCost,
    RewindResult, Schedule, UsageReport, VersionInfo,
};

/// A run's flags beyond its text: cedia's `--profile`, `--model`, `--permission`, `--effort`,
/// the helper roles (`--plan`, `--review`, `--advisor`, `--goal`), `--ask on`, `--todo on` and
/// `--image`.
#[derive(Clone, Copy, Debug, Default)]
pub struct Flags<'a> {
    pub profile: Option<&'a str>,
    pub model: Option<&'a str>,
    pub permission: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// `--cold-resume keep|fresh`: the person's answer for a thread whose cache expired.
    pub cold_resume: Option<&'a str>,
    pub helpers: Option<&'a cedian_wire::Helpers>,
    /// The run may end on a question for the person, when this cedia can.
    pub ask: bool,
    /// The writer keeps a todo list, when this cedia can.
    pub todo: bool,
    /// The writer may ask for a project to be added and the chat carried to it (`--desktop on`,
    /// cedia's `add_project`), which this daemon carries out on the person's Allow.
    pub desktop: bool,
    /// Creator mode (spec §3.10): the writer may install a plugin it wrote (`--creator on`), when
    /// the owner turned it on and this cedia can.
    pub creator: bool,
    /// The project's page in the shared browser (`--browser`), when it runs and this cedia can
    /// drive it.
    pub browser: Option<&'a str>,
    /// The only sites the browser opens besides localhost (`--browser-sites`): the project's
    /// allowlist, when the run has the browser and this cedia can hold it to one.
    pub sites: Option<&'a [String]>,
    /// The cua-driver's socket (`--computer`), when the owner turned computer use on and this
    /// cedia can drive apps; `computer_allow` are the allow rules for the apps they approved.
    pub computer: Option<&'a Path>,
    pub computer_allow: &'a [String],
    /// Image files shown to the writer with the text (`--image`), when this cedia can.
    pub images: &'a [PathBuf],
    /// How long the writer's cached prompt lasts (`--cache-ttl`), when this cedia can set it.
    pub cache_ttl: Option<&'a str>,
}

/// Whether the owner turned creator mode on: `desktop.creator.enabled` is `true` (spec §3.10).
pub fn creator_on(desktop: &serde_json::Value) -> bool {
    desktop
        .get("creator")
        .and_then(|c| c.get("enabled"))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}

/// A project's site allowlist, from `desktop.browser_sites` (project slug → hosts): the sites
/// besides localhost its browser opens (spec §6.3). Empty when the owner added none.
pub fn browser_sites(desktop: &serde_json::Value, slug: &str) -> Vec<String> {
    desktop
        .get("browser_sites")
        .and_then(|sites| sites.get(slug))
        .and_then(serde_json::Value::as_array)
        .map(|hosts| {
            hosts
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(|h| h.trim().to_ascii_lowercase())
                .filter(|h| !h.is_empty() && !h.contains(','))
                .collect()
        })
        .unwrap_or_default()
}

/// The workspace a project root belongs to, from `desktop.roots` (slug of the primary root →
/// its roots, the primary first; a list from before the primary was kept holds only the
/// others). The primary first; empty when the root is in no workspace.
pub fn workspace_of(desktop: &serde_json::Value, root: &Path) -> Vec<PathBuf> {
    let Some(map) = desktop.get("roots").and_then(serde_json::Value::as_object) else {
        return Vec::new();
    };
    let list = |value: &serde_json::Value| -> Vec<PathBuf> {
        value
            .as_array()
            .map(|roots| {
                roots
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(PathBuf::from)
                    .collect()
            })
            .unwrap_or_default()
    };
    if let Some(value) = map.get(&cedian_index::project_slug(root)) {
        let mut roots = vec![root.to_path_buf()];
        roots.extend(list(value).into_iter().filter(|r| r != root));
        return roots;
    }
    map.iter()
        .map(|(slug, value)| (slug, list(value)))
        .find(|(slug, roots)| {
            roots
                .first()
                .is_some_and(|primary| &cedian_index::project_slug(primary) == *slug)
                && roots.iter().any(|r| r == root)
        })
        .map(|(_, roots)| roots)
        .unwrap_or_default()
}

/// How the daemon starts cedia: which binary, with which environment.
#[derive(Clone, Debug)]
pub struct Cedia {
    pub bin: PathBuf,
    pub env: HashMap<String, String>,
}

impl Cedia {
    /// `$CEDIAN_CEDIA_BIN`, else a `cedia` next to the daemon (the bundled build), else `cedia`
    /// on the login shell's PATH.
    pub fn find(env: HashMap<String, String>) -> Self {
        let bundled = std::env::current_exe()
            .ok()
            .and_then(|exe| Some(exe.parent()?.join("cedia")))
            .filter(|path| path.is_file());
        let bin = env
            .get("CEDIAN_CEDIA_BIN")
            .map(PathBuf::from)
            .or(bundled)
            .unwrap_or_else(|| PathBuf::from("cedia"));
        Self { bin, env }
    }

    fn command(&self, cwd: &Path) -> Command {
        let mut command = Command::new(&self.bin);
        command
            .env_clear()
            .envs(&self.env)
            .current_dir(cwd)
            .stdin(Stdio::null());
        if let Some(roots) = self.workspace(cwd) {
            command.env("CEDIA_ROOTS", roots);
        }
        command
    }

    /// `CEDIA_ROOTS` for a run in `cwd`: its project's roots from `desktop.roots`, primary
    /// first, when the project has more than one.
    fn workspace(&self, cwd: &Path) -> Option<String> {
        if cwd == Path::new("/") {
            return None;
        }
        let home = self.env.get("CEDIA_HOME").map(PathBuf::from).or_else(|| {
            self.env
                .get("HOME")
                .map(|home| Path::new(home).join(".cedia"))
        })?;
        let desktop = read_desktop(&settings_path(&home)).ok()?;
        let roots = workspace_of(&desktop, &cedian_index::project_root(cwd));
        (roots.len() > 1).then(|| {
            roots
                .iter()
                .map(|root| root.to_string_lossy())
                .collect::<Vec<_>>()
                .join(":")
        })
    }

    /// `cedia --version --json`.
    pub fn version(&self) -> Result<VersionInfo, String> {
        let output = self
            .command(Path::new("/"))
            .args(["--version", "--json"])
            .output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        if !output.status.success() {
            return Err(format!(
                "{} --version --json exited with {}: {}",
                self.bin.display(),
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        known_capabilities(&output.stdout).map_err(|e| format!("cedia's version: {e}"))
    }

    /// `cedia models --json`: the models a run can take, and which one it takes by default.
    pub fn models(&self) -> Result<ModelList, String> {
        self.list(None, "models")
    }

    /// `cedia permissions --json`: the modes a run can be given.
    pub fn permissions(&self) -> Result<PermissionList, String> {
        self.list(None, "permissions")
    }

    /// `cedia commands --json --cwd <cwd>`: the project's `/` commands.
    pub fn commands(&self, cwd: &Path) -> Result<CommandList, String> {
        self.list(Some(cwd), "commands")
    }

    /// `cedia schedules --json --cwd <cwd>`: the project's scheduled runs.
    pub fn schedules(&self, cwd: &Path) -> Result<Vec<Schedule>, String> {
        self.list(Some(cwd), "schedules")
    }

    /// `cedia schedules <verb> [<id>] --json --cwd <cwd>`: `due` lists the runs due now,
    /// `fire <id>` marks one started, `pause <id>` and `resume <id>` turn one off and on.
    /// `fire` and `due` print the schedules they touch; the others print a line, not read.
    pub fn schedule(
        &self,
        cwd: &Path,
        verb: &str,
        id: Option<&str>,
    ) -> Result<Vec<Schedule>, String> {
        let mut run = self.command(cwd);
        run.args(["schedules", verb]).args(id).arg("--cwd").arg(cwd);
        if matches!(verb, "due" | "fire") {
            run.arg("--json");
        }
        let output = run
            .output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        if !output.status.success() {
            return Err(format!(
                "{} schedules {verb} exited with {}: {}",
                self.bin.display(),
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        if !matches!(verb, "due" | "fire") {
            return Ok(Vec::new());
        }
        serde_json::from_slice(&output.stdout).map_err(|e| format!("cedia schedules {verb}: {e}"))
    }

    /// `cedia usage --json --since <since> (--cwd <cwd> | --all)`: the spend in the range, in
    /// one project or every one.
    pub fn usage(&self, cwd: Option<&Path>, since: &str) -> Result<UsageReport, String> {
        let range = ["--since", since];
        match cwd {
            Some(_) => self.list_with(cwd, "usage", &range),
            None => self.list_with(None, "usage", &[range[0], range[1], "--all"]),
        }
    }

    /// `cedia commit --thread <id> --cwd <cwd> --json`: the files the thread changed and a message
    /// its writer model drafted for them. Commits nothing.
    pub fn commit_draft(&self, cwd: &Path, thread: &str) -> Result<CommitDraft, String> {
        self.answer(cwd, "commit", &[format!("--thread={thread}")])
    }

    /// `cedia commit --thread <id> --cwd <cwd> --message=<m> --file=<f>... --json`.
    pub fn commit(
        &self,
        cwd: &Path,
        thread: &str,
        message: &str,
        files: &[String],
    ) -> Result<Committed, String> {
        let mut args = vec![format!("--thread={thread}"), format!("--message={message}")];
        args.extend(files.iter().map(|file| format!("--file={file}")));
        self.answer(cwd, "commit", &args)
    }

    /// `cedia review --thread <id> --cwd <cwd> --json`: a read-only review of what the thread
    /// changed, its findings by file and line. Writes nothing.
    pub fn code_review(&self, cwd: &Path, thread: &str) -> Result<CodeReview, String> {
        self.answer(cwd, "review", &[format!("--thread={thread}")])
    }

    /// `cedia threads resume-cost <id> [--model=<ref>] --cwd <cwd> --json`: what the thread's
    /// next prompt costs each way; none when it opens a new session anyway. Reads only.
    pub fn resume_cost(
        &self,
        cwd: &Path,
        thread: &str,
        model: Option<&str>,
    ) -> Result<Option<ResumeCost>, String> {
        let mut args = vec!["resume-cost".to_owned(), thread.to_owned()];
        args.extend(model.map(|model| format!("--model={model}")));
        self.answer(cwd, "threads", &args)
    }

    /// `cedia pr --check --cwd <cwd> --json`: the branch, the base, or why not. Pushes nothing.
    pub fn pr_check(&self, cwd: &Path) -> Result<PrPlan, String> {
        self.answer(cwd, "pr", &["--check".to_owned()])
    }

    /// `cedia pr --cwd <cwd> --json`: pushes the branch and opens its pull request.
    pub fn pr(&self, cwd: &Path) -> Result<PrOpened, String> {
        self.answer(cwd, "pr", &[])
    }

    /// `cedia <command> <args> --cwd <cwd> --json`, read as `T` whether or not it succeeded: a
    /// refusal is an answer (`{error}`, or a plan that says why not) with exit 1.
    fn answer<T: serde::de::DeserializeOwned>(
        &self,
        cwd: &Path,
        command: &str,
        args: &[String],
    ) -> Result<T, String> {
        let output = self
            .command(cwd)
            .arg(command)
            .args(args)
            .arg("--cwd")
            .arg(cwd)
            .arg("--json")
            .output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        serde_json::from_slice(&output.stdout).map_err(|_| {
            format!(
                "cedia {command} exited with {}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            )
        })
    }

    /// `cedia mcp list --json`: the person's MCP servers, without the values of their
    /// environments and headers.
    pub fn mcp_list(&self) -> Result<McpList, String> {
        self.list_with(None, "mcp", &["list"])
    }

    /// `cedia mcp check <name> --json`: starts the server, lists its tools and stops it. A
    /// server that did not start is an answer too (exit 1 with `ok: false`).
    pub fn mcp_check(&self, name: &str) -> Result<McpCheck, String> {
        let output = self
            .command(Path::new("/"))
            .args(["mcp", "check", "--json", "--", name])
            .output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        serde_json::from_slice(&output.stdout).map_err(|_| {
            format!(
                "cedia mcp check exited with {}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            )
        })
    }

    /// `cedia mcp add <name> (--command <c> --arg=<a>... --env=<K=V>... | --url <u>
    /// --header=<K=V>...) [--read-only]`. `--arg=` keeps an argument that starts with `-` from
    /// reading as a flag.
    pub fn mcp_add(&self, name: &str, server: &cedian_wire::McpAdd) -> Result<(), String> {
        let mut run = self.command(Path::new("/"));
        run.args(["mcp", "add"]);
        let pair = match &server.target {
            cedian_wire::McpTarget::Command { command, args } => {
                run.arg(format!("--command={command}"));
                run.args(args.iter().map(|arg| format!("--arg={arg}")));
                "env"
            }
            cedian_wire::McpTarget::Url { url } => {
                run.arg(format!("--url={url}"));
                "header"
            }
        };
        run.args(
            server
                .pairs
                .iter()
                .map(|(key, value)| format!("--{pair}={key}={value}")),
        );
        if server.read_only {
            run.arg("--read-only");
        }
        self.change(run.arg("--").arg(name), "mcp add")
    }

    /// `cedia mcp remove <name>`.
    pub fn mcp_remove(&self, name: &str) -> Result<(), String> {
        let mut run = self.command(Path::new("/"));
        self.change(run.args(["mcp", "remove", "--", name]), "mcp remove")
    }

    /// `cedia settings get --json`: the model settings a settings page edits.
    pub fn settings_get(&self) -> Result<EditableSettings, String> {
        self.list_with(None, "settings", &["get"])
    }

    /// `cedia settings set <key> <value>`, or `unset <key>` with no value. cedia checks the
    /// value as a run would read it; its refusal is the error.
    pub fn settings_set(&self, key: &str, value: Option<&str>) -> Result<(), String> {
        let mut run = self.command(Path::new("/"));
        match value {
            Some(value) => run.args(["settings", "set", "--", key, value]),
            None => run.args(["settings", "unset", "--", key]),
        };
        self.change(&mut run, "settings")
    }

    /// Runs a change to cedia's settings; cedia's refusal is its last line on stderr.
    fn change(&self, run: &mut Command, verb: &str) -> Result<(), String> {
        let output = run
            .output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        if output.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        let line = stderr.trim().lines().last().unwrap_or_default();
        Err(match line.strip_prefix("cedia: ") {
            Some(reason) => reason.to_owned(),
            None => format!("cedia {verb} exited with {}: {line}", output.status),
        })
    }

    /// `cedia <command> --json [--cwd <cwd>]`, read as `T`.
    fn list<T: serde::de::DeserializeOwned>(
        &self,
        cwd: Option<&Path>,
        command: &str,
    ) -> Result<T, String> {
        self.list_with(cwd, command, &[])
    }

    /// `cedia <command> --json <args> [--cwd <cwd>]`, read as `T`.
    fn list_with<T: serde::de::DeserializeOwned>(
        &self,
        cwd: Option<&Path>,
        command: &str,
        args: &[&str],
    ) -> Result<T, String> {
        let mut run = self.command(cwd.unwrap_or(Path::new("/")));
        run.args([command, "--json"]).args(args);
        if let Some(cwd) = cwd {
            run.arg("--cwd").arg(cwd);
        }
        let output = run
            .output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        if !output.status.success() {
            return Err(format!(
                "{} {command} --json exited with {}: {}",
                self.bin.display(),
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        serde_json::from_slice(&output.stdout).map_err(|e| format!("cedia {command}: {e}"))
    }

    /// One run: `cedia --print=<text> --output-format stream-json --cwd <cwd> [--thread <id>]
    /// [--profile <name>] [--model <ref>] [--permission <mode>] [--effort <level>] [--ask on]
    /// [--todo on] [--browser <page>] [--cache-ttl <ttl>] [--image <file>]...`. `--print=`
    /// keeps a prompt that starts with `-` from reading as a flag.
    /// `ask` lets the run end on a question for the person, when this cedia can.
    pub fn prompt(
        &self,
        cwd: &Path,
        text: &str,
        thread: Option<&str>,
        flags: Flags,
    ) -> anyhow::Result<Child> {
        let mut command = self.command(cwd);
        command
            .arg(format!("--print={text}"))
            .args(["--output-format", "stream-json", "--cwd"])
            .arg(cwd)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // Its own process group, so the run outlives a daemon that launchd restarts.
            .process_group(0);
        if let Some(thread) = thread {
            command.args(["--thread", thread]);
        }
        if let Some(profile) = flags.profile {
            command.args(["--profile", profile]);
        }
        if let Some(model) = flags.model {
            command.args(["--model", model]);
        }
        if let Some(permission) = flags.permission {
            command.args(["--permission", permission]);
        }
        if let Some(effort) = flags.effort {
            command.args(["--effort", effort]);
        }
        if let Some(cold_resume) = flags.cold_resume {
            command.args(["--cold-resume", cold_resume]);
        }
        if let Some(helpers) = flags.helpers {
            for (flag, value) in [
                ("--plan", &helpers.plan),
                ("--review", &helpers.review),
                ("--advisor", &helpers.advisor),
                ("--goal", &helpers.goal),
            ] {
                if let Some(value) = value {
                    command.arg(flag).arg(value);
                }
            }
        }
        if flags.ask {
            command.args(["--ask", "on"]);
        }
        // The writer's todo list is the thread's progress in the window.
        if flags.todo {
            command.args(["--todo", "on"]);
        }
        if flags.creator {
            command.args(["--creator", "on"]);
        }
        if flags.desktop {
            command.args(["--desktop", "on"]);
        }
        // The page the person sees in the Browser block (core/tools/browser.ts in cedia).
        if let Some(page) = flags.browser {
            command.args(["--browser", page]);
            if let Some(sites) = flags.sites {
                let list = if sites.is_empty() {
                    "none".to_owned()
                } else {
                    sites.join(",")
                };
                command.args(["--browser-sites", &list]);
            }
        }
        // The owner's apps, through the daemon's cua-driver (core/tools/computer.ts in cedia).
        if let Some(socket) = flags.computer {
            command.arg("--computer").arg(socket);
            for rule in flags.computer_allow {
                command.args(["--allow", rule]);
            }
        }
        if let Some(ttl) = flags.cache_ttl {
            command.args(["--cache-ttl", ttl]);
        }
        for image in flags.images {
            command.arg("--image").arg(image);
        }
        command
            .spawn()
            .with_context(|| format!("starting {}", self.bin.display()))
    }

    /// `cedia threads send <id> [--image <file>]... -- <text>`: the thread sees it, and its
    /// images, at its next turn.
    pub fn send(
        &self,
        cwd: &Path,
        thread: &str,
        text: &str,
        images: &[PathBuf],
    ) -> anyhow::Result<()> {
        let images: Vec<String> = images
            .iter()
            .map(|image| image.to_string_lossy().into_owned())
            .collect();
        let mut args = vec!["send", thread];
        for image in &images {
            args.extend(["--image", image.as_str()]);
        }
        args.extend(["--", text]);
        self.threads(cwd, &args)
    }

    /// `cedia inline-edit --file <f> --range <l:c-l:c> --instruction <text> [--stdin] [--model
    /// <ref>] --cwd <cwd> --json`: a selection's new text and its patch. `text`, the editor's,
    /// goes on stdin. A refusal is an answer too.
    pub fn inline_edit(
        &self,
        cwd: &Path,
        file: &Path,
        range: &cedian_wire::Selection,
        instruction: &str,
        text: Option<&str>,
        model: Option<&str>,
    ) -> Result<cedian_protocol::InlineEdit, String> {
        let mut command = self.command(cwd);
        command
            .arg("inline-edit")
            .arg("--file")
            .arg(file)
            .arg(format!("--range={}", range.arg()))
            .arg(format!("--instruction={instruction}"))
            .arg("--cwd")
            .arg(cwd)
            .arg("--json")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(model) = model {
            command.arg(format!("--model={model}"));
        }
        if text.is_some() {
            command.arg("--stdin").stdin(Stdio::piped());
        } else {
            command.stdin(Stdio::null());
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        if let (Some(text), Some(mut stdin)) = (text, child.stdin.take()) {
            use std::io::Write as _;
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("writing the file to cedia inline-edit: {e}"))?;
        }
        let output = child
            .wait_with_output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        serde_json::from_slice(&output.stdout).map_err(|_| {
            format!(
                "cedia inline-edit exited with {}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            )
        })
    }

    /// `cedia complete --file <f> --at <l:c> [--stdin] [--model <ref>] --cwd <cwd> --json`: the
    /// text tab completion offers at the cursor. `text`, the editor's, goes on stdin. `started`
    /// is told the child's pid before it is waited on, so a newer ask can stop it.
    pub fn complete(
        &self,
        cwd: &Path,
        file: &Path,
        at: &cedian_wire::Position,
        text: Option<&str>,
        model: Option<&str>,
        started: impl FnOnce(u32),
    ) -> Result<cedian_protocol::Completion, String> {
        let mut command = self.command(cwd);
        command
            .arg("complete")
            .arg("--file")
            .arg(file)
            .arg(format!("--at={}:{}", at.line, at.column))
            .arg("--cwd")
            .arg(cwd)
            .arg("--json")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(model) = model {
            command.arg(format!("--model={model}"));
        }
        if text.is_some() {
            command.arg("--stdin").stdin(Stdio::piped());
        } else {
            command.stdin(Stdio::null());
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        started(child.id());
        if let (Some(text), Some(mut stdin)) = (text, child.stdin.take()) {
            use std::io::Write as _;
            // A child stopped by a newer ask closes its stdin; that is no error worth reporting.
            let _ = stdin.write_all(text.as_bytes());
        }
        let output = child
            .wait_with_output()
            .map_err(|e| format!("running {}: {e}", self.bin.display()))?;
        serde_json::from_slice(&output.stdout).map_err(|_| {
            format!(
                "cedia complete exited with {}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            )
        })
    }

    /// The same completion through the one `cedia complete --serve` for this cedia and the
    /// project's roots (`complete_serve.rs`), started on the first ask. `id` names the ask, so
    /// `cancel_complete` can stop it.
    #[allow(clippy::too_many_arguments)]
    pub fn complete_served(
        &self,
        id: &str,
        cwd: &Path,
        file: &Path,
        at: &cedian_wire::Position,
        text: Option<&str>,
        model: Option<&str>,
        started: impl FnOnce(std::sync::Arc<crate::complete_serve::CompleteServe>),
    ) -> Result<cedian_protocol::Completion, String> {
        let serve = crate::complete_serve::server((self.bin.clone(), self.workspace(cwd)), || {
            let mut command = self.command(cwd);
            command.arg("complete").arg("--serve").arg("--cwd").arg(cwd);
            command
        })?;
        started(serve.clone());
        serve.ask(&crate::complete_serve::Ask {
            id,
            file,
            at,
            text,
            cwd,
            model,
        })
    }

    /// `cedia threads unsend <id> <message>...`: the messages leave the thread's queue.
    pub fn unsend(&self, cwd: &Path, thread: &str, ids: &[String]) -> anyhow::Result<()> {
        let mut args = vec!["unsend", thread];
        args.extend(ids.iter().map(String::as_str));
        self.threads(cwd, &args)
    }

    /// `cedia threads archive|unarchive <id>`.
    pub fn archive(&self, cwd: &Path, thread: &str, archived: bool) -> anyhow::Result<()> {
        let verb = if archived { "archive" } else { "unarchive" };
        self.threads(cwd, &[verb, thread])
    }

    /// `cedia threads rename <id> <title>`.
    pub fn rename(&self, cwd: &Path, thread: &str, title: &str) -> anyhow::Result<()> {
        self.threads(cwd, &["rename", thread, "--", title])
    }

    /// `cedia threads delete <id>`: the thread, its sub-threads and their session logs.
    pub fn delete(&self, cwd: &Path, thread: &str) -> anyhow::Result<()> {
        self.threads(cwd, &["delete", thread])
    }

    /// `cedia threads delete <id> --force`: a side chat thrown away, even while its run ends.
    pub fn discard(&self, cwd: &Path, thread: &str) -> anyhow::Result<()> {
        self.threads(cwd, &["delete", thread, "--force"])
    }

    /// `cedia threads rate <id> up|down`.
    pub fn rate(&self, cwd: &Path, thread: &str, rating: Rating) -> anyhow::Result<()> {
        let word = match rating {
            Rating::Up => "up",
            Rating::Down => "down",
        };
        self.threads(cwd, &["rate", thread, word])
    }

    /// `cedia threads fork <id> <run> --json`: a new thread whose conversation is `thread`'s
    /// just before `run`, for the person's message there sent again, edited. Its id, and the
    /// images the forked run was shown, each as `sha256:<hex>` for `--image`.
    pub fn fork(
        &self,
        cwd: &Path,
        thread: &str,
        run: &str,
    ) -> anyhow::Result<(String, Vec<PathBuf>)> {
        #[derive(serde::Deserialize)]
        struct Image {
            sha256: String,
        }
        #[derive(serde::Deserialize)]
        struct Forked {
            thread: String,
            #[serde(default)]
            images: Vec<Image>,
        }
        let output = self.threads_output(cwd, &["fork", thread, run, "--json"])?;
        let forked: Forked =
            serde_json::from_slice(&output).context("reading cedia threads fork --json")?;
        let images = forked
            .images
            .into_iter()
            .map(|image| PathBuf::from(format!("sha256:{}", image.sha256)))
            .collect();
        Ok((forked.thread, images))
    }

    /// `cedia threads carry <id> --to <dir> --json`: the chat goes on in a new thread of the
    /// project of `to`; this one is archived. The new thread's id and its folder.
    pub fn carry(&self, cwd: &Path, thread: &str, to: &Path) -> anyhow::Result<(String, PathBuf)> {
        #[derive(serde::Deserialize)]
        struct Carried {
            thread: String,
            cwd: PathBuf,
        }
        let to = to.to_string_lossy();
        let output = self.threads_output(cwd, &["carry", thread, "--to", &to, "--json"])?;
        let carried: Carried =
            serde_json::from_slice(&output).context("reading cedia threads carry --json")?;
        Ok((carried.thread, carried.cwd))
    }

    /// `cedia threads fork <id> end --side --json`: a side chat on `thread` as it stands now. Its
    /// id.
    pub fn side(&self, cwd: &Path, thread: &str) -> anyhow::Result<String> {
        #[derive(serde::Deserialize)]
        struct Forked {
            thread: String,
        }
        let output = self.threads_output(cwd, &["fork", thread, "end", "--side", "--json"])?;
        let forked: Forked =
            serde_json::from_slice(&output).context("reading cedia threads fork --side --json")?;
        Ok(forked.thread)
    }

    /// `cedia threads undo|redo <id> --json [--force]`: the files of the thread's last turn that
    /// changed files it moved, and the ones it left because they changed since.
    pub fn restore(
        &self,
        cwd: &Path,
        thread: &str,
        redo: bool,
        force: bool,
    ) -> anyhow::Result<Restored> {
        let mut args = vec![if redo { "redo" } else { "undo" }, thread, "--json"];
        if force {
            args.push("--force");
        }
        let output = self.threads_output(cwd, &args)?;
        serde_json::from_slice(&output).context("reading cedia threads undo --json")
    }

    /// `cedia threads diff <id>`: the patch of the thread's latest turn that changed files.
    pub fn turn_diff(&self, cwd: &Path, thread: &str) -> anyhow::Result<String> {
        let output = self.threads_output(cwd, &["diff", thread])?;
        Ok(String::from_utf8_lossy(&output).into_owned())
    }

    /// `cedia threads rewind <id> <n> --json [--force]`: what it put back, or why it did not.
    /// cedia prints a refusal too, and exits 1.
    pub fn rewind(
        &self,
        cwd: &Path,
        thread: &str,
        n: u32,
        force: bool,
    ) -> anyhow::Result<RewindResult> {
        let n = n.to_string();
        let mut args = vec!["rewind", thread, n.as_str(), "--json"];
        if force {
            args.push("--force");
        }
        let output = self
            .command(cwd)
            .args(["threads", "--cwd"])
            .arg(cwd)
            .args(&args)
            .output()
            .with_context(|| format!("running {}", self.bin.display()))?;
        serde_json::from_slice(&output.stdout).with_context(|| {
            format!(
                "cedia threads rewind exited with {}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            )
        })
    }

    /// `cedia threads --cwd <cwd> <args>`, which writes one event to a thread's file.
    fn threads(&self, cwd: &Path, args: &[&str]) -> anyhow::Result<()> {
        self.threads_output(cwd, args).map(drop)
    }

    /// `cedia threads --cwd <cwd> <args>`, and what it printed.
    fn threads_output(&self, cwd: &Path, args: &[&str]) -> anyhow::Result<Vec<u8>> {
        let output = self
            .command(cwd)
            .args(["threads", "--cwd"])
            .arg(cwd)
            .args(args)
            .output()
            .with_context(|| format!("running {}", self.bin.display()))?;
        anyhow::ensure!(
            output.status.success(),
            "cedia threads {} exited with {}: {}",
            args.first().copied().unwrap_or_default(),
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        );
        Ok(output.stdout)
    }
}

/// cedia's version, without the capabilities this pin does not know: a cedia newer than the pin
/// still runs, with only what cedian can use.
fn known_capabilities(json: &[u8]) -> serde_json::Result<VersionInfo> {
    let mut version: serde_json::Value = serde_json::from_slice(json)?;
    if let Some(capabilities) = version
        .get_mut("capabilities")
        .and_then(serde_json::Value::as_array_mut)
    {
        capabilities.retain(|capability| {
            let known = serde_json::from_value::<Capability>(capability.clone()).is_ok();
            if !known {
                log::info!("cedia offers {capability}, which this pin does not know");
            }
            known
        });
    }
    serde_json::from_value(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_capability_newer_than_the_pin_is_left_out() {
        let version = known_capabilities(
            br#"{"name":"cedia","version":"0.1.0","protocol":"x","capabilities":["ask","from-the-future"]}"#,
        )
        .expect("version");
        assert_eq!(version.capabilities, vec![Capability::Ask]);
    }

    #[test]
    fn a_workspace_is_found_from_any_of_its_roots() {
        let desktop = serde_json::json!({ "roots": {
            "r-app": ["/r/app", "/r/lib"],
            "r-old": ["/r/docs"],
        }});
        let roots = |path: &str| workspace_of(&desktop, Path::new(path));
        let app = [PathBuf::from("/r/app"), PathBuf::from("/r/lib")];
        assert_eq!(roots("/r/app"), app);
        assert_eq!(roots("/r/lib"), app, "from another root");
        // A list written before the primary was kept still works from the primary.
        assert_eq!(
            roots("/r/old"),
            [PathBuf::from("/r/old"), PathBuf::from("/r/docs")]
        );
        assert!(
            roots("/r/docs").is_empty(),
            "its primary is not in the list"
        );
        assert!(roots("/r/else").is_empty());
    }
}
