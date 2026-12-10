//! The daemon's state: connected windows, runs, and which window reads which thread. Every
//! piece can be rebuilt from cedia's files except the lines of a run in progress.

mod background;
mod prs;

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, mpsc::Sender},
};

use cedian_agent::{Change, Transcript};
use cedian_index::{
    ThreadSummary, list_threads, memory_path, opener_model, project_key, project_outputs,
    read_memory, read_thread, session_cwd, session_lines, session_path, threads_dir,
};
use cedian_protocol::{Line, SessionEvent, ThreadState, VersionInfo};
use cedian_wire::{Build, Notice, PrAction, Request, Status, ThreadInfo};

use crate::{
    Cedia, auto_archive,
    cedia::{Flags, browser_sites, creator_on},
    composer_drafts::ComposerDrafts,
    desktop_settings::{patch_project_layout, read_desktop, set_desktop_key, settings_path},
    flow::{Flow, Held},
    follow::{Offsets, follow},
    keep_awake::KeepAwake,
    ledger::{Ledger, RunRecord, still_running},
    review::{Changes, decide},
    run::{Run, RunId, watch},
    seen::Seen,
    settings_health::{Health, SettingsHealth},
    thread_store::ThreadStore,
    thread_watch::{Fingerprints, fingerprint},
    transcript_search::{SearchJob, SearchQueue},
};

pub type Shared = Arc<Mutex<Daemon>>;
pub type ClientId = u64;

/// The state stays usable after a panic in another thread; each change to it is one step.
pub fn lock(shared: &Shared) -> MutexGuard<'_, Daemon> {
    shared
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct Client {
    tx: Sender<Notice>,
    /// Threads whose lines this client reads.
    open: HashSet<String>,
    /// Projects whose thread lists this client shows: cwd to project key.
    watching: HashMap<PathBuf, String>,
    /// Projects whose Background tasks block this client shows: cwd to project key.
    background: HashMap<PathBuf, String>,
    /// The open threads this client acks, and its credit for each (`flow`).
    flows: HashMap<String, Flow>,
    transcript_search: SearchQueue,
}

pub struct Daemon {
    cedia: Cedia,
    home: PathBuf,
    version: Result<VersionInfo, String>,
    /// This daemon's binary as it was when the daemon started, for `Notice::Welcome`.
    build: Option<Build>,
    /// The models and permission modes this cedia lists, as `Notice::Choices`, sent to each
    /// window that connects.
    choices: Notice,
    clients: HashMap<ClientId, Client>,
    /// Each open thread's lines folded into the agent pane's blocks, while a window reads it.
    folds: HashMap<String, Transcript>,
    runs: HashMap<RunId, Run>,
    /// Each thread's latest run.
    by_thread: HashMap<String, RunId>,
    keep_awake: KeepAwake,
    /// Where the app's cua-driver listens, when computer use is on (crate::computer).
    state_dir: PathBuf,
    ledger: Ledger,
    /// Each thread's hunk decisions, under `<state dir>/review`.
    decisions: ThreadStore<cedian_review::Decisions>,
    drafts: ComposerDrafts,
    /// Each thread's line comments and code review, under `<state dir>/notes`.
    notes: ThreadStore<cedian_wire::Notes>,
    previews: ThreadStore<Option<cedian_wire::PreviewEvidence>>,
    /// The threads directories windows show, as last listed.
    prints: Fingerprints,
    /// Whether cedia's settings file reads, as last looked at.
    settings_health: SettingsHealth,
    seen: Seen,
    /// Queued threads this daemon has started, by project slug and id, so a slow first run
    /// is not started twice.
    started: HashSet<(String, String)>,
    /// Each shown project's scheduled runs, as last listed.
    schedules: background::Schedules,
    /// The native pages windows hold and the CDP bridge to them (`native_browser`).
    pub(crate) native: crate::native_browser::NativePages,
    /// The pull requests followed, by thread (`pr_watch`).
    prs: HashMap<String, crate::pr_watch::Watch>,
    pr_archives: HashMap<(PathBuf, String), prs::PendingArchive>,
    gh: crate::pr_watch::Gh,
    /// The login `gh` acts as, once asked.
    gh_login: Option<String>,
    /// Threads whose PR the person stopped watching.
    pr_unwatched: crate::pr_watch::Unwatched,
    /// Each window's latest tab completion: its id, and what stops it once started (its cedia,
    /// or the ask in `cedia complete --serve`). A newer ask stops the one before.
    completing: HashMap<ClientId, (String, Option<AskStop>)>,
    /// Each window's open side chats (`Request::Side`), with their project: thrown away when it
    /// closes one, and when it goes, so a side chat outlives neither.
    sides: HashMap<ClientId, Vec<(PathBuf, String)>>,
    next_id: u64,
}

/// A thread the person writes in is one they come back to after a pause, often past the
/// five minutes Anthropic keeps a cached prompt by default; an hour costs 2x the input price to
/// write instead of 1.25x and saves rereading the whole thread uncached after each pause.
/// Threads the coordinator queues and scheduled runs keep cedia's default.
const PERSON_CACHE_TTL: &str = "1h";

/// Whether this cedia offers `capability`; one whose version could not be read offers none.
fn offers(version: &Result<VersionInfo, String>, capability: cedian_protocol::Capability) -> bool {
    version
        .as_ref()
        .is_ok_and(|v| v.capabilities.contains(&capability))
}

/// `Notice::Choices` from cedia's `models` and `permissions`, each asked only when this cedia
/// offers it: an older cedia would read the word as a prompt.
fn choices(cedia: &Cedia, version: &Result<VersionInfo, String>) -> Notice {
    let can = |capability| offers(version, capability);
    fn listed<T>(list: Result<T, String>) -> Option<T> {
        list.inspect_err(|e| log::warn!("{e}")).ok()
    }
    Notice::Choices {
        models: can(cedian_protocol::Capability::Models)
            .then(|| listed(cedia.models()))
            .flatten(),
        permissions: can(cedian_protocol::Capability::Permissions)
            .then(|| listed(cedia.permissions()))
            .flatten(),
    }
}

impl Daemon {
    pub fn new(cedia: Cedia, home: PathBuf, state_dir: &Path) -> Self {
        let version = cedia.version();
        match &version {
            Ok(version) => log::info!("cedia {} at {}", version.version, cedia.bin.display()),
            Err(error) => log::warn!("{error}"),
        }
        let choices = choices(&cedia, &version);
        let gh = crate::pr_watch::Gh::of(&cedia.env);
        Self {
            cedia,
            home,
            version,
            build: Build::current(),
            choices,
            clients: HashMap::new(),
            folds: HashMap::new(),
            runs: HashMap::new(),
            by_thread: HashMap::new(),
            keep_awake: KeepAwake::default(),
            state_dir: state_dir.to_path_buf(),
            ledger: Ledger::new(state_dir),
            decisions: ThreadStore::new(state_dir, "review"),
            drafts: ComposerDrafts::new(state_dir),
            notes: ThreadStore::new(state_dir, "notes"),
            previews: ThreadStore::new(state_dir, "preview-evidence"),
            prints: Fingerprints::default(),
            settings_health: SettingsHealth::default(),
            seen: Seen::new(state_dir),
            started: HashSet::new(),
            schedules: background::Schedules::default(),
            native: Default::default(),
            prs: HashMap::new(),
            pr_archives: HashMap::new(),
            gh,
            gh_login: None,
            pr_unwatched: crate::pr_watch::Unwatched::new(state_dir),
            completing: HashMap::new(),
            sides: HashMap::new(),
            next_id: 1,
        }
    }

    /// Takes over the runs a previous daemon left going, following each through its session
    /// logs until its process ends.
    pub fn adopt(shared: &Shared) {
        let mut daemon = lock(shared);
        let mut adopted = Vec::new();
        for record in daemon.ledger.load() {
            if !still_running(record.pid) {
                continue;
            }
            let id = daemon.id();
            log::info!(
                "run {id}: following pid {} of {}",
                record.pid,
                record.thread
            );
            daemon.runs.insert(
                id,
                Run {
                    asked_in: record.cwd.clone(),
                    cwd: record.cwd,
                    slug: record.slug,
                    thread: Some(record.thread.clone()),
                    pid: record.pid,
                    alive: true,
                    lines: Vec::new(),
                    before: record.before.into_iter().collect(),
                    requester: None,
                    stderr: Default::default(),
                    followed: Some(Offsets::default()),
                },
            );
            daemon.by_thread.insert(record.thread, id);
            adopted.push(id);
        }
        daemon.save_ledger();
        let working = !adopted.is_empty();
        daemon.keep_awake.set(working);
        drop(daemon);
        for id in adopted {
            follow(shared.clone(), id);
        }
    }

    /// Writes the live runs with known threads, for the next daemon to adopt.
    fn save_ledger(&self) {
        let records: Vec<RunRecord> = self
            .runs
            .values()
            .filter(|run| run.alive)
            .filter_map(|run| {
                Some(RunRecord {
                    pid: run.pid,
                    thread: run.thread.clone()?,
                    cwd: run.cwd.clone(),
                    slug: run.slug.clone(),
                    before: run.before.iter().cloned().collect(),
                })
            })
            .collect();
        if let Err(error) = self.ledger.save(&records) {
            log::warn!("{error:#}");
        }
    }

    /// One poll of a followed run: new session log lines go to its readers, and a process that
    /// is gone ends the run. Returns whether to poll again.
    pub fn poll_followed(&mut self, id: RunId) -> bool {
        let Some(run) = self.runs.get(&id) else {
            return false;
        };
        let (Some(thread), pid) = (run.thread.clone(), run.pid) else {
            return false;
        };
        let running = still_running(pid);
        let sessions = match self.summary(&run.slug, &thread) {
            Ok(summary) => summary.sessions,
            Err(error) => {
                log::warn!("{error:#}");
                Vec::new()
            }
        };
        let paths: Vec<PathBuf> = sessions
            .iter()
            .filter(|s| !run.before.contains(&s.session_id))
            .map(|s| session_path(&self.home, &run.slug, &s.session_id, s.path.as_deref()))
            .collect();
        let mut lines = Vec::new();
        if let Some(Run {
            followed: Some(offsets),
            ..
        }) = self.runs.get_mut(&id)
        {
            for path in &paths {
                lines.extend(offsets.read_new(path));
            }
        }
        for line in lines {
            self.on_line(id, line);
        }
        if !running {
            self.on_exit(id, "ended while another daemon had it".to_owned());
        }
        running
    }

    fn id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn connect(&mut self, tx: Sender<Notice>) -> ClientId {
        let id = self.id();
        self.clients.insert(
            id,
            Client {
                tx,
                open: HashSet::new(),
                watching: HashMap::new(),
                background: HashMap::new(),
                flows: HashMap::new(),
                transcript_search: SearchQueue::default(),
            },
        );
        self.send(
            id,
            Notice::Welcome {
                daemon: env!("CARGO_PKG_VERSION").to_owned(),
                cedia: self.version.clone(),
                build: self.build.clone(),
                protocol: Some(cedian_protocol::PROTOCOL_HASH.trim().to_owned()),
            },
        );
        self.send(id, self.choices.clone());
        if let Some(problem) = self.settings_health.broken().map(str::to_owned) {
            self.settings_error(id, problem);
        }
        id
    }

    /// The window `id` went: what it held goes with it, its side chats too.
    pub fn gone(shared: &Shared, id: ClientId) {
        let sides = {
            let mut daemon = lock(shared);
            daemon.disconnect(id);
            daemon.native.gone(id);
            daemon.sides.remove(&id).unwrap_or_default()
        };
        if !sides.is_empty() {
            Self::discard(shared, sides);
        }
    }

    /// Throws side chats away: stops each one's run, then, once it has ended (or after a few
    /// seconds), deletes the thread and its sessions (`cedia threads delete --force`).
    fn discard(shared: &Shared, sides: Vec<(PathBuf, String)>) {
        let shared = shared.clone();
        std::thread::spawn(move || {
            for (cwd, thread) in sides {
                {
                    let daemon = lock(&shared);
                    if let Some(run) = daemon
                        .by_thread
                        .get(&thread)
                        .and_then(|id| daemon.runs.get(id))
                        && run.alive
                        && let Ok(pid) = libc::pid_t::try_from(run.pid)
                    {
                        // SAFETY: kill only sends a signal; the run is alive, so the pid is still
                        // its child.
                        unsafe { libc::kill(pid, libc::SIGTERM) };
                    }
                }
                for _ in 0..50 {
                    if !lock(&shared).running(&thread) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                let cedia = lock(&shared).cedia.clone();
                if let Err(error) = cedia.discard(&cwd, &thread) {
                    log::warn!("throwing away side chat {thread}: {error:#}");
                }
            }
        });
    }

    pub fn disconnect(&mut self, id: ClientId) {
        self.clients.remove(&id);
        if let Some((ask, Some(stop))) = self.completing.remove(&id) {
            stop.stop(&ask);
        }
        for run in self.runs.values_mut() {
            if run.requester == Some(id) {
                run.requester = None;
            }
        }
    }

    /// Sends `notice` to window `id`, for the daemon's other modules.
    pub(crate) fn send_to(&mut self, id: ClientId, notice: Notice) {
        self.send(id, notice);
    }

    fn send(&mut self, id: ClientId, notice: Notice) {
        let gone = match self.clients.get(&id) {
            Some(client) => client.tx.send(notice).is_err(),
            None => false,
        };
        if gone {
            self.disconnect(id);
        }
    }

    /// An error for the client that asked, or the log when the daemon asked itself.
    fn error_to(&mut self, id: Option<ClientId>, message: String) {
        match id {
            Some(id) => self.error(id, message),
            None => log::warn!("{message}"),
        }
    }

    fn error(&mut self, id: ClientId, message: String) {
        log::warn!("client {id}: {message}");
        self.send(
            id,
            Notice::Error {
                message,
                thread: None,
                settings: false,
            },
        );
    }

    /// An error about one thread, shown in the pane only while that thread is open.
    fn thread_error(&mut self, id: ClientId, thread: &str, message: String) {
        log::warn!("client {id}, {thread}: {message}");
        self.send(
            id,
            Notice::Error {
                message,
                thread: Some(thread.to_owned()),
                settings: false,
            },
        );
    }

    /// An error for the settings window, shown there.
    fn settings_error(&mut self, id: ClientId, message: String) {
        log::warn!("client {id}, settings: {message}");
        self.send(
            id,
            Notice::Error {
                message,
                thread: None,
                settings: true,
            },
        );
    }

    /// The projects windows show, once each by slug, with the first of their folders.
    fn watched_projects(&self) -> Vec<(PathBuf, String)> {
        let mut projects: Vec<(PathBuf, String)> = self
            .clients
            .values()
            .flat_map(|client| {
                client
                    .watching
                    .iter()
                    .map(|(cwd, slug)| (cwd.clone(), slug.clone()))
            })
            .collect();
        projects.sort();
        projects.dedup_by(|a, b| a.1 == b.1);
        projects
    }

    /// The clients that have the thread open.
    fn readers(&self, thread: &str) -> Vec<ClientId> {
        self.clients
            .iter()
            .filter(|(_, client)| client.open.contains(thread))
            .map(|(id, _)| *id)
            .collect()
    }

    fn read_by_anyone(&self, thread: &str) -> bool {
        self.clients.values().any(|c| c.open.contains(thread))
    }

    /// Sends a notice to every client that has the thread open.
    fn tell_readers(&mut self, thread: &str, notice: &Notice) {
        for id in self.readers(thread) {
            self.send(id, notice.clone());
        }
    }

    /// The thread's summary from cedia's threads directory for the project `slug`.
    fn summary(&self, slug: &str, thread: &str) -> anyhow::Result<ThreadSummary> {
        read_thread(&threads_dir(&self.home, slug), thread)
    }

    /// Whether this cedia offers `capability`: a word an older cedia would take as a prompt.
    fn offers(&self, capability: cedian_protocol::Capability) -> bool {
        offers(&self.version, capability)
    }

    fn running(&self, thread: &str) -> bool {
        self.by_thread
            .get(thread)
            .and_then(|id| self.runs.get(id))
            .is_some_and(|run| run.alive)
    }

    pub(crate) fn threads(&mut self, slug: &str) -> anyhow::Result<Vec<ThreadInfo>> {
        let mut threads = Vec::new();
        for mut thread in list_threads(&threads_dir(&self.home, slug))? {
            // A side chat is shown only by the window that asked for it, beside its thread.
            if thread.side {
                continue;
            }
            // The list sends what is still waiting (the queue); a delivered message is in the
            // thread's log, and every message of every thread made the list grow with each turn.
            thread.messages.retain(|m| thread.pending.contains(&m.id));
            // A window showing the thread as it changes counts as seeing it.
            if self.read_by_anyone(&thread.id) {
                self.seen.mark(slug, &thread.id, &thread.updated_at);
            }
            let status = Status::of(thread.state, self.running(&thread.id));
            threads.push(ThreadInfo {
                needs_you: self
                    .seen
                    .needs_you(slug, &thread.id, &thread.updated_at, status),
                status,
                cwd: self.thread_cwd(slug, &thread),
                pr: self
                    .prs
                    .get(&thread.id)
                    .and_then(crate::pr_watch::Watch::chip),
                pr_unwatched: self.pr_unwatched.contains(slug, &thread.id),
                thread,
            });
        }
        Ok(threads)
    }

    /// The directory the thread's latest session ran in, if it is still there.
    fn thread_cwd(&self, slug: &str, thread: &ThreadSummary) -> Option<PathBuf> {
        let session = thread.sessions.last()?;
        let path = session_path(
            &self.home,
            slug,
            &session.session_id,
            session.path.as_deref(),
        );
        session_cwd(&path).filter(|cwd| cwd.is_dir())
    }

    fn status(&self, slug: &str, thread: &str) -> Status {
        match self.summary(slug, thread) {
            Ok(summary) => Status::of(summary.state, self.running(thread)),
            Err(_) if self.running(thread) => Status::Working,
            Err(error) => {
                log::warn!("{error:#}");
                Status::Failed
            }
        }
    }

    /// The threads directory of each project some window shows.
    pub fn shown_thread_dirs(&self) -> Vec<(String, PathBuf)> {
        let mut slugs: Vec<String> = self
            .clients
            .values()
            .flat_map(|client| client.watching.values().cloned())
            .collect();
        slugs.sort();
        slugs.dedup();
        slugs
            .into_iter()
            .map(|slug| {
                let dir = threads_dir(&self.home, &slug);
                (slug, dir)
            })
            .collect()
    }

    /// Tells every window when cedia's settings file stops reading, and when it reads again
    /// (the settings it holds then, which drop the warning).
    pub fn check_settings(&mut self) {
        let path = settings_path(&self.home);
        let clients: Vec<ClientId> = self.clients.keys().copied().collect();
        match self.settings_health.look(&path) {
            Some(Health::Broken(problem)) => {
                for id in clients {
                    self.settings_error(id, problem.clone());
                }
            }
            Some(Health::Fixed) => {
                let result = read_desktop(&path);
                if let Some(&id) = clients.first() {
                    self.updated_desktop(id, path, result);
                }
            }
            None => {}
        }
    }

    /// Refreshes each project whose threads directory changed since it was last listed.
    pub fn threads_seen(&mut self, prints: Vec<(String, u64)>) {
        let shown: Vec<String> = prints.iter().map(|(slug, _)| slug.clone()).collect();
        self.prints.retain(&shown);
        for (slug, print) in prints {
            if self.prints.changed(&slug, print) {
                self.refresh(&slug);
            }
        }
    }

    /// Sends the project's thread list to every client showing it.
    fn refresh(&mut self, slug: &str) {
        let watchers: Vec<(ClientId, PathBuf)> = self
            .clients
            .iter()
            .flat_map(|(id, client)| {
                client
                    .watching
                    .iter()
                    .filter(|(_, key)| key.as_str() == slug)
                    .map(|(cwd, _)| (*id, cwd.clone()))
            })
            .collect();
        if watchers.is_empty() {
            return;
        }
        match self.threads(slug) {
            Ok(threads) => {
                for (id, cwd) in watchers {
                    self.send(
                        id,
                        Notice::Threads {
                            cwd,
                            threads: threads.clone(),
                        },
                    );
                }
            }
            Err(error) => log::warn!("{error:#}"),
        }
    }

    pub fn handle(shared: &Shared, client: ClientId, request: Request) {
        match request {
            Request::RecordPreview { thread, preview } => {
                let mut daemon = lock(shared);
                if !daemon
                    .clients
                    .get(&client)
                    .is_some_and(|c| c.open.contains(&thread))
                {
                    daemon.thread_error(
                        client,
                        &thread,
                        "Open the thread before recording a preview".into(),
                    );
                } else if preview
                    .as_ref()
                    .is_some_and(|p| !crate::preview_evidence::valid(p))
                {
                    daemon.thread_error(client, &thread, "Could not record the preview. Open a localhost page and try a smaller viewport".into());
                } else if let Err(error) = daemon.previews.save(&thread, &preview) {
                    daemon.thread_error(
                        client,
                        &thread,
                        format!("Could not save preview evidence: {error:#}"),
                    );
                } else {
                    daemon.tell_readers(
                        &thread,
                        &Notice::PreviewEvidence {
                            thread: thread.clone(),
                            preview,
                        },
                    );
                }
            }
            Request::LoadDraft { cwd, slot } => {
                let mut daemon = lock(shared);
                match daemon.drafts.load(&cwd, &slot) {
                    Ok(draft) => daemon.send(client, Notice::ComposerDraft { cwd, slot, draft }),
                    Err(error) => {
                        daemon.error(client, format!("Could not restore chat draft: {error:#}"))
                    }
                }
            }
            Request::SaveDraft { cwd, slot, draft } => {
                let mut daemon = lock(shared);
                if let Err(error) = daemon.drafts.save(&cwd, &slot, draft) {
                    daemon.error(client, format!("Could not save chat draft: {error:#}"));
                }
            }
            Request::Threads { cwd } => {
                let mut daemon = lock(shared);
                let slug = project_key(&cwd);
                let print = fingerprint(&threads_dir(&daemon.home, &slug));
                daemon.prints.changed(&slug, print);
                match daemon.threads(&slug) {
                    Ok(threads) => {
                        if let Some(c) = daemon.clients.get_mut(&client) {
                            c.watching.insert(cwd.clone(), slug);
                        }
                        daemon.send(client, Notice::Threads { cwd, threads });
                    }
                    Err(error) => daemon.error(client, format!("{error:#}")),
                }
            }
            Request::SearchTranscripts { id, query, cwd } => {
                let daemon = lock(shared);
                if let Some(window) = daemon.clients.get(&client) {
                    window.transcript_search.submit(SearchJob {
                        id,
                        query,
                        cwd: cwd.filter(|cwd| window.watching.contains_key(cwd)),
                        home: daemon.home.clone(),
                        reply: window.tx.clone(),
                    });
                }
            }
            Request::CancelTranscriptSearch { id } => {
                if let Some(window) = lock(shared).clients.get(&client) {
                    window.transcript_search.cancel(&id);
                }
            }
            Request::Open { cwd, thread } => lock(shared).open(client, &cwd, &thread),
            Request::Ack { thread } => lock(shared).ack(client, &thread),
            Request::Close { thread } => {
                let mut daemon = lock(shared);
                if let Some(c) = daemon.clients.get_mut(&client) {
                    c.open.remove(&thread);
                    c.flows.remove(&thread);
                }
                if !daemon.read_by_anyone(&thread) {
                    daemon.folds.remove(&thread);
                }
            }
            Request::Prompt {
                cwd,
                text,
                thread,
                worktree,
                profile,
                model,
                permission,
                effort,
                helpers,
                images,
                cold_resume,
            } => {
                // Only the two answers cedia takes; anything else leaves the choice to cedia.
                let cold_resume = cold_resume
                    .as_deref()
                    .filter(|answer| matches!(*answer, "keep" | "fresh"));
                let with = Flags {
                    profile: profile.as_deref(),
                    model: model.as_deref(),
                    permission: permission.as_deref(),
                    effort: effort.as_deref(),
                    cold_resume,
                    helpers: Some(&helpers),
                    images: &images,
                    cache_ttl: Some(PERSON_CACHE_TTL),
                    ..Flags::default()
                };
                let running = thread.as_deref().is_some_and(|t| lock(shared).running(t));
                match thread {
                    // A cedia older than `threads.send-images` sends text only; an image then
                    // goes with the next run.
                    Some(_)
                        if running
                            && !images.is_empty()
                            && !Self::can(
                                shared,
                                cedian_protocol::Capability::ThreadsSendImages,
                            )
                            .1 =>
                    {
                        lock(shared).thread_error(
                            client,
                            thread.as_deref().unwrap_or_default(),
                            "an image goes with a new run: send it once this one ends".into(),
                        )
                    }
                    // A run is already working on it: the text joins at its next turn.
                    Some(thread) if running => {
                        Self::message(shared, client, &cwd, &thread, &text, &images)
                    }
                    None if worktree => Self::prompt_in_worktree(shared, client, cwd, &text, with),
                    thread => {
                        Self::prompt(shared, Some(client), cwd.clone(), cwd, &text, thread, with)
                    }
                }
            }
            Request::Commands { cwd } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::Commands);
                // An older cedia would read the word as a prompt.
                if !can {
                    return;
                }
                match cedia.commands(&cwd) {
                    Ok(list) => lock(shared).send(
                        client,
                        Notice::Commands {
                            cwd,
                            commands: list.commands,
                        },
                    ),
                    Err(error) => log::warn!("{error}"),
                }
            }
            Request::Background { cwd } => Self::background(shared, client, cwd),
            Request::Schedule { cwd, id, enabled } => {
                Self::set_schedule(shared, client, &cwd, &id, enabled)
            }
            Request::Usage { cwd, since } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::Usage);
                if !can {
                    lock(shared).error(client, "this cedia does not split its usage yet".into());
                    return;
                }
                match cedia.usage(cwd.as_deref(), &since) {
                    Ok(report) => lock(shared).send(
                        client,
                        Notice::Usage {
                            cwd,
                            since,
                            report: Box::new(report),
                        },
                    ),
                    Err(error) => lock(shared).error(client, error),
                }
            }
            Request::Fork {
                cwd,
                thread,
                run,
                text,
                model,
                permission,
                effort,
                helpers,
                images,
            } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::ThreadsFork);
                if !can {
                    return lock(shared).thread_error(
                        client,
                        &thread,
                        "this cedia cannot fork a thread".into(),
                    );
                }
                match cedia.fork(&cwd, &thread, &run) {
                    Ok((forked, kept)) => {
                        // Unnamed, the resent message keeps the forked run's images, when this
                        // cedia shows images at all.
                        let images = images.unwrap_or_else(|| {
                            if Self::can(shared, cedian_protocol::Capability::Images).1 {
                                kept
                            } else {
                                Vec::new()
                            }
                        });
                        lock(shared).send(
                            client,
                            Notice::Forked {
                                cwd: cwd.clone(),
                                from: thread,
                                thread: forked.clone(),
                            },
                        );
                        let with = Flags {
                            model: model.as_deref(),
                            permission: permission.as_deref(),
                            effort: effort.as_deref(),
                            helpers: Some(&helpers),
                            images: &images,
                            cache_ttl: Some(PERSON_CACHE_TTL),
                            ..Flags::default()
                        };
                        // No requester: the window opens the fork itself, for the history the
                        // fork copied, and then reads the run as any open thread's.
                        Self::prompt(shared, None, cwd.clone(), cwd, &text, Some(forked), with);
                    }
                    Err(error) => lock(shared).thread_error(client, &thread, format!("{error:#}")),
                }
            }
            Request::Side { cwd, thread } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::ThreadsSide);
                if !can {
                    return lock(shared).thread_error(
                        client,
                        &thread,
                        "this cedia cannot open a side chat".into(),
                    );
                }
                match cedia.side(&cwd, &thread) {
                    Ok(side) => {
                        let mut daemon = lock(shared);
                        daemon
                            .sides
                            .entry(client)
                            .or_default()
                            .push((cwd.clone(), side.clone()));
                        daemon.send(
                            client,
                            Notice::SideChat {
                                cwd,
                                from: thread,
                                thread: side,
                            },
                        );
                    }
                    Err(error) => lock(shared).thread_error(client, &thread, format!("{error:#}")),
                }
            }
            Request::Restore {
                cwd,
                thread,
                redo,
                force,
            } => {
                let (cedia, can) =
                    Self::can(shared, cedian_protocol::Capability::ThreadsRestoreJson);
                if !can {
                    return lock(shared).thread_error(
                        client,
                        &thread,
                        "this cedia cannot undo a turn here".into(),
                    );
                }
                match cedia.restore(&cwd, &thread, redo, force) {
                    Ok(result) => lock(shared).send(
                        client,
                        Notice::Restored {
                            cwd,
                            thread,
                            result,
                        },
                    ),
                    Err(error) => lock(shared).thread_error(client, &thread, format!("{error:#}")),
                }
            }
            Request::Rewind {
                cwd,
                thread,
                n,
                force,
            } => {
                let (cedia, can) =
                    Self::can(shared, cedian_protocol::Capability::ThreadsRestoreJson);
                if !can {
                    return lock(shared).thread_error(
                        client,
                        &thread,
                        "this cedia cannot rewind here".into(),
                    );
                }
                match cedia.rewind(&cwd, &thread, n, force) {
                    Ok(result) => lock(shared).send(
                        client,
                        Notice::Rewound {
                            cwd,
                            thread,
                            n,
                            result,
                        },
                    ),
                    Err(error) => lock(shared).thread_error(client, &thread, format!("{error:#}")),
                }
            }
            Request::Send {
                cwd,
                thread,
                text,
                images,
            } => {
                if !images.is_empty()
                    && !Self::can(shared, cedian_protocol::Capability::ThreadsSendImages).1
                {
                    return lock(shared).thread_error(
                        client,
                        &thread,
                        "this cedia sends text only to a running thread".into(),
                    );
                }
                Self::message(shared, client, &cwd, &thread, &text, &images)
            }
            Request::InlineEdit {
                id,
                cwd,
                file,
                range,
                instruction,
                text,
                model,
            } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::InlineEdit);
                // The refusal answers the ask, so the window's wait for it ends.
                if !can {
                    let edit = cedian_protocol::InlineEdit::Variant1 {
                        error: "this cedia has no inline edit".into(),
                    };
                    return lock(shared).send(client, Notice::InlineEdit { id, edit });
                }
                // A model answers it: it holds none of the window's other asks.
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let edit = cedia
                        .inline_edit(
                            &cwd,
                            &file,
                            &range,
                            &instruction,
                            text.as_deref(),
                            model.as_deref(),
                        )
                        .unwrap_or_else(|error| cedian_protocol::InlineEdit::Variant1 { error });
                    lock(&shared).send(client, Notice::InlineEdit { id, edit });
                });
            }
            Request::Complete {
                id,
                cwd,
                file,
                at,
                text,
                model,
            } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::Complete);
                // Answered like any completion, not as an error in the agent pane on every pause.
                if !can {
                    let completion = cedian_protocol::Completion::Variant1 {
                        error: "this cedia has no tab completion".into(),
                    };
                    return lock(shared).send(client, Notice::Completion { id, completion });
                }
                // The window typed on: the ask before this one is stale, so its cedia stops.
                if let Some((ask, Some(stop))) =
                    lock(shared).completing.insert(client, (id.clone(), None))
                {
                    stop.stop(&ask);
                }
                // One `cedia complete --serve` for every ask when this cedia has it, else a
                // `cedia complete` per ask.
                let served = Self::can(shared, cedian_protocol::Capability::CompleteServe).1;
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let mine =
                        |d: &Daemon| d.completing.get(&client).is_some_and(|(i, _)| *i == id);
                    let started = |stop: AskStop| {
                        let mut d = lock(&shared);
                        if mine(&d) {
                            d.completing.insert(client, (id.clone(), Some(stop)));
                        } else {
                            stop.stop(&id);
                        }
                    };
                    let completion = if served {
                        cedia.complete_served(
                            &id,
                            &cwd,
                            &file,
                            &at,
                            text.as_deref(),
                            model.as_deref(),
                            |serve| started(AskStop::Serve(serve)),
                        )
                    } else {
                        cedia.complete(&cwd, &file, &at, text.as_deref(), model.as_deref(), |pid| {
                            started(AskStop::Pid(pid))
                        })
                    };
                    let mut d = lock(&shared);
                    // A stopped ask gets no answer: the window has moved on to a newer one.
                    if !mine(&d) {
                        return;
                    }
                    d.completing.remove(&client);
                    let completion = completion
                        .unwrap_or_else(|error| cedian_protocol::Completion::Variant1 { error });
                    d.send(client, Notice::Completion { id, completion });
                });
            }
            Request::Stop { thread } => lock(shared).stop(client, &thread),
            Request::Unsend { cwd, thread, ids } => {
                let cedia = lock(shared).cedia.clone();
                if let Err(error) = cedia.unsend(&cwd, &thread, &ids) {
                    lock(shared).thread_error(client, &thread, format!("{error:#}"));
                }
            }
            Request::Rate {
                cwd,
                thread,
                rating,
            } => {
                let cedia = lock(shared).cedia.clone();
                if let Err(error) = cedia.rate(&cwd, &thread, rating) {
                    lock(shared).thread_error(client, &thread, format!("{error:#}"));
                }
            }
            Request::PrWatch { cwd, thread, watch } => Self::watch_pr(shared, &cwd, &thread, watch),
            Request::Archive {
                cwd,
                thread,
                archived,
                force,
            } => {
                let (cedia, quiet, files) = {
                    let daemon = lock(shared);
                    let files = if archived && !force {
                        daemon.uncommitted(&cwd, &thread)
                    } else {
                        Vec::new()
                    };
                    (
                        daemon.cedia.clone(),
                        !daemon.needs_you(&cwd, &thread),
                        files,
                    )
                };
                if !files.is_empty() {
                    lock(shared).send(client, Notice::ArchiveGuard { cwd, thread, files });
                    return;
                }
                match cedia.archive(&cwd, &thread, archived) {
                    // Archiving is the person's own change: a thread that did not need them
                    // still does not.
                    Ok(()) if quiet => lock(shared).mark_seen(&cwd, &thread),
                    Ok(()) => {}
                    Err(error) => lock(shared).thread_error(client, &thread, format!("{error:#}")),
                }
            }
            Request::Rename { cwd, thread, title } => {
                let cedia = lock(shared).cedia.clone();
                if let Err(error) = cedia.rename(&cwd, &thread, &title) {
                    lock(shared).thread_error(client, &thread, format!("{error:#}"));
                }
            }
            Request::Delete { cwd, thread } => {
                // A side chat goes even while it works: it is the window's, not the person's work.
                let side = {
                    let mut daemon = lock(shared);
                    let list = daemon.sides.entry(client).or_default();
                    let at = list.iter().position(|(_, t)| *t == thread);
                    at.map(|i| list.remove(i))
                };
                if let Some(side) = side {
                    return Self::discard(shared, vec![side]);
                }
                let cedia = lock(shared).cedia.clone();
                if let Err(error) = cedia.delete(&cwd, &thread) {
                    lock(shared).thread_error(client, &thread, format!("{error:#}"));
                }
            }
            Request::Git { cwd, thread, fetch } => {
                let dir = lock(shared).folder(&cwd, &thread);
                // A fetch talks to the remote: it holds none of the window's other asks.
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let state = crate::git_state::read(&dir, fetch).map_err(|e| format!("{e:#}"));
                    let after = None;
                    lock(&shared).send(
                        client,
                        Notice::Git {
                            thread,
                            state,
                            after,
                            fetched: fetch,
                        },
                    );
                });
            }
            Request::GitAction {
                cwd,
                thread,
                action,
            } => {
                let dir = lock(shared).folder(&cwd, &thread);
                let shared = shared.clone();
                std::thread::spawn(move || {
                    if let Err(error) = crate::git_state::act(&dir, action) {
                        lock(&shared).thread_error(client, &thread, format!("{error:#}"));
                    }
                    let state = crate::git_state::read(&dir, false).map_err(|e| format!("{e:#}"));
                    let after = Some(action);
                    lock(&shared).send(
                        client,
                        Notice::Git {
                            thread,
                            state,
                            after,
                            fetched: false,
                        },
                    );
                });
            }
            Request::PrView { cwd, thread } => {
                let (gh, dir) = {
                    let daemon = lock(shared);
                    (daemon.gh.clone(), daemon.folder(&cwd, &thread))
                };
                // gh asks GitHub: it holds none of the window's other asks.
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let view = crate::pr_view::read(&gh, &dir).map_err(|e| format!("{e:#}"));
                    if matches!(&view, Ok(Some(v)) if v.state == cedian_wire::PrViewState::Open) {
                        Self::start_pr_watch(&shared, &cwd, &thread);
                    }
                    let notice = Notice::PrView {
                        thread,
                        view,
                        acted: false,
                    };
                    lock(&shared).send(client, notice);
                });
            }
            Request::PrAct {
                cwd,
                thread,
                action,
            } => {
                let (gh, dir) = {
                    let daemon = lock(shared);
                    (daemon.gh.clone(), daemon.folder(&cwd, &thread))
                };
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let acted = crate::pr_view::act(&gh, &dir, &action);
                    if let Err(error) = &acted {
                        lock(&shared).thread_error(client, &thread, format!("{error:#}"));
                    }
                    let view = crate::pr_view::read(&gh, &dir).map_err(|e| format!("{e:#}"));
                    let confirmed_merge = acted.is_ok()
                        && matches!(action, PrAction::Merge { .. })
                        && matches!(&view, Ok(Some(v)) if v.state == cedian_wire::PrViewState::Merged);
                    if confirmed_merge {
                        Self::queue_pr_archive(&shared, &cwd, &thread);
                        let mut daemon = lock(&shared);
                        for reader in daemon
                            .readers(&thread)
                            .into_iter()
                            .filter(|reader| *reader != client)
                        {
                            daemon.send(
                                reader,
                                Notice::PrView {
                                    thread: thread.clone(),
                                    view: view.clone(),
                                    acted: false,
                                },
                            );
                        }
                    }
                    // gh can exit 0 having asked no one (a login that is not a collaborator).
                    if let Ok(Some(v)) = &view
                        && let Some(missing) = crate::pr_view::not_asked(v, &action)
                    {
                        let message = format!(
                            "GitHub did not ask {missing} to review: only the repository's collaborators can be asked"
                        );
                        lock(&shared).thread_error(client, &thread, message);
                    }
                    let notice = Notice::PrView {
                        thread,
                        view,
                        acted: true,
                    };
                    lock(&shared).send(client, notice);
                });
            }
            Request::Prs { cwd } => {
                let gh = lock(shared).gh.clone();
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let list = crate::pr_view::list(&gh, &cwd).map_err(|e| format!("{e:#}"));
                    lock(&shared).send(client, Notice::Prs { cwd, list });
                });
            }
            Request::ReviewPr { cwd, number } => {
                let gh = lock(shared).gh.clone();
                let shared = shared.clone();
                std::thread::spawn(move || Self::review_pr(&shared, client, cwd, &gh, number));
            }
            Request::Issues { cwd, filter } => {
                let gh = lock(shared).gh.clone();
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let list =
                        crate::issues::list(&gh, &cwd, &filter).map_err(|e| format!("{e:#}"));
                    lock(&shared).send(client, Notice::Issues { cwd, filter, list });
                });
            }
            Request::Issue { cwd, number } => {
                let gh = lock(shared).gh.clone();
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let view = crate::issues::read(&gh, &cwd, number).map_err(|e| format!("{e:#}"));
                    let notice = Notice::Issue {
                        cwd,
                        number: Some(number),
                        view,
                        acted: false,
                        failed: None,
                    };
                    lock(&shared).send(client, notice);
                });
            }
            Request::IssueAct {
                cwd,
                number,
                action,
            } => {
                let gh = lock(shared).gh.clone();
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let failed = crate::issues::act(&gh, &cwd, number, &action)
                        .err()
                        .map(|e| format!("{e:#}"));
                    let mut view =
                        crate::issues::read(&gh, &cwd, number).map_err(|e| format!("{e:#}"));
                    // GitHub's read can lag its write by a moment: read once more before the
                    // card shows the issue as it was.
                    if failed.is_none()
                        && view
                            .as_ref()
                            .is_ok_and(|v| !crate::issues::reflects(v, &action))
                    {
                        std::thread::sleep(std::time::Duration::from_millis(1500));
                        view = crate::issues::read(&gh, &cwd, number).map_err(|e| format!("{e:#}"));
                    }
                    let notice = Notice::Issue {
                        cwd,
                        number: Some(number),
                        view,
                        acted: true,
                        failed,
                    };
                    lock(&shared).send(client, notice);
                });
            }
            Request::NewIssue { cwd, issue } => {
                let gh = lock(shared).gh.clone();
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let notice = match crate::issues::create(&gh, &cwd, &issue) {
                        Ok(number) => Notice::Issue {
                            view: crate::issues::read(&gh, &cwd, number)
                                .map_err(|e| format!("{e:#}")),
                            cwd,
                            number: Some(number),
                            acted: true,
                            failed: None,
                        },
                        Err(error) => Notice::Issue {
                            cwd,
                            number: None,
                            view: Err(format!("{error:#}")),
                            acted: true,
                            failed: Some(format!("{error:#}")),
                        },
                    };
                    lock(&shared).send(client, notice);
                });
            }
            Request::PrLog { cwd, thread, run } => {
                let (gh, dir) = {
                    let daemon = lock(shared);
                    (daemon.gh.clone(), daemon.folder(&cwd, &thread))
                };
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let log = gh.failed_log(&dir, &run);
                    lock(&shared).send(client, Notice::PrLog { thread, run, log });
                });
            }
            Request::BrowserNative { cwd, open } => {
                if open {
                    crate::native_browser::listen(shared);
                }
                lock(shared)
                    .native
                    .set(&project_key(&cwd), &cwd, client, open);
            }
            Request::BrowserCdp { conn, data } => {
                lock(shared).native.forward(client, conn, data);
            }
            Request::ResumeCost { cwd, thread, model } => {
                let (cedia, can) =
                    Self::can(shared, cedian_protocol::Capability::ThreadsResumeCost);
                // A cedia that cannot say, or that fails to, is no reason to hold the prompt: the
                // window sends on a `None`, and cedia takes the cheaper way as it always did.
                if !can {
                    return lock(shared).send(client, Notice::ResumeCost { thread, cost: None });
                }
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let cost = cedia
                        .resume_cost(&cwd, &thread, model.as_deref())
                        .unwrap_or(None);
                    lock(&shared).send(client, Notice::ResumeCost { thread, cost });
                });
            }
            Request::CommitDraft { .. }
            | Request::Commit { .. }
            | Request::PrCheck { .. }
            | Request::Pr { .. } => {
                let (cedia, can_commit, can_pr) = {
                    let daemon = lock(shared);
                    let can = |capability| daemon.offers(capability);
                    (
                        daemon.cedia.clone(),
                        can(cedian_protocol::Capability::Commit),
                        can(cedian_protocol::Capability::Pr),
                    )
                };
                let can = match request {
                    Request::CommitDraft { .. } | Request::Commit { .. } => can_commit,
                    _ => can_pr,
                };
                if !can {
                    lock(shared).error(client, "this cedia does not commit or open PRs yet".into());
                    return;
                }
                // A draft asks a model and a PR pushes: neither holds the window's other asks.
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let notice = match request {
                        Request::CommitDraft { cwd, thread } => cedia
                            .commit_draft(&cwd, &thread)
                            .map(|draft| Notice::CommitDraft { thread, draft }),
                        Request::Commit {
                            cwd,
                            thread,
                            message,
                            files,
                        } => cedia
                            .commit(&cwd, &thread, &message, &files)
                            .map(|result| Notice::Committed { thread, result }),
                        Request::PrCheck { cwd, thread } => cedia
                            .pr_check(&cwd)
                            .map(|plan| Notice::PrPlan { thread, plan }),
                        Request::Pr { cwd, thread } => cedia.pr(&cwd).map(|result| {
                            if matches!(&result, cedian_protocol::PrOpened::Variant0 { .. }) {
                                let project = {
                                    let daemon = lock(&shared);
                                    daemon.clients.get(&client).and_then(|window| {
                                        window.watching.iter().find_map(|(project, slug)| {
                                            daemon
                                                .summary(slug, &thread)
                                                .ok()
                                                .map(|_| project.clone())
                                        })
                                    })
                                }
                                .unwrap_or_else(|| cedian_index::project_root(&cwd));
                                Self::start_pr_watch(&shared, &project, &thread);
                            }
                            Notice::PrOpened { thread, result }
                        }),
                        _ => return,
                    };
                    match notice {
                        Ok(notice) => lock(&shared).send(client, notice),
                        Err(error) => lock(&shared).error(client, error),
                    }
                });
            }
            Request::McpList
            | Request::McpCheck { .. }
            | Request::McpAdd { .. }
            | Request::McpRemove { .. } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::McpManage);
                if !can {
                    lock(shared).settings_error(
                        client,
                        "this cedia does not manage MCP servers yet".into(),
                    );
                    return;
                }
                let refused = match request {
                    Request::McpCheck { name } => {
                        match cedia.mcp_check(&name) {
                            Ok(check) => lock(shared).send(client, Notice::McpChecked { check }),
                            Err(error) => lock(shared).settings_error(client, error),
                        }
                        return;
                    }
                    Request::McpAdd { name, server } => cedia.mcp_add(&name, &server).err(),
                    Request::McpRemove { name } => cedia.mcp_remove(&name).err(),
                    _ => None,
                };
                match cedia.mcp_list() {
                    Ok(list) => lock(shared).send(client, Notice::Mcp { list, refused }),
                    Err(error) => lock(shared).settings_error(client, error),
                }
            }
            Request::CediaSettings | Request::SetCedia { .. } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::SettingsEdit);
                if !can {
                    let refused = Some("this cedia does not edit its model settings yet".into());
                    lock(shared).send(
                        client,
                        Notice::CediaSettings {
                            settings: None,
                            refused,
                        },
                    );
                    return;
                }
                let (refused, changed) = match &request {
                    Request::SetCedia { key, value } => {
                        match cedia.settings_set(key, value.as_deref()) {
                            Ok(()) => (None, true),
                            Err(error) => (Some(error), false),
                        }
                    }
                    _ => (None, false),
                };
                let settings = match cedia.settings_get() {
                    Ok(settings) => settings,
                    Err(error) => {
                        let notice = Notice::CediaSettings {
                            settings: None,
                            refused: Some(error),
                        };
                        lock(shared).send(client, notice);
                        return;
                    }
                };
                // A change reaches every window, and the model picker's default may have moved
                // with roles.code; a refusal only the window that asked.
                let fresh = changed.then(|| {
                    let version = lock(shared).version.clone();
                    choices(&cedia, &version)
                });
                let mut daemon = lock(shared);
                if let Some(fresh) = fresh {
                    daemon.choices = fresh;
                    let clients: Vec<ClientId> = daemon.clients.keys().copied().collect();
                    for id in clients {
                        let notice = Notice::CediaSettings {
                            settings: Some(Box::new(settings.clone())),
                            refused: None,
                        };
                        daemon.send(id, notice);
                        let choices = daemon.choices.clone();
                        daemon.send(id, choices);
                    }
                } else {
                    let settings = Some(Box::new(settings));
                    daemon.send(client, Notice::CediaSettings { settings, refused });
                }
            }
            Request::Settings => lock(shared).settings(client),
            Request::SetDesktop { key, value } => lock(shared).set_desktop(client, &key, value),
            Request::AllowProject { cwd, thread } => {
                Self::allow_project(shared, client, cwd, &thread)
            }
            Request::PatchProjectLayout { cwd, changes } => {
                let mut daemon = lock(shared);
                let path = settings_path(&daemon.home);
                let result = patch_project_layout(&path, &cwd, changes);
                daemon.updated_desktop(client, path, result);
            }
            Request::Review { cwd, thread } => {
                lock(shared).review(client, &cwd, &thread, None);
            }
            // Read without the lock: Outputs reads every session log of the project.
            Request::Memory { cwd } => {
                let home = lock(shared).home.clone();
                let notes = read_memory(&memory_path(&home, &project_key(&cwd)));
                let mut daemon = lock(shared);
                match notes {
                    Ok(notes) => daemon.send(client, Notice::Memory { cwd, notes }),
                    Err(error) => daemon.error(client, format!("{error:#}")),
                }
            }
            Request::Turn { cwd, thread } => {
                let cedia = lock(shared).cedia.clone();
                // A thread whose turns changed no file has nothing to show: cedia says so and
                // exits 1, which is an empty card here, not an error.
                let files = match cedia.turn_diff(&cwd, &thread) {
                    Ok(patch) => cedian_wire::turn_files(&patch),
                    Err(error) => {
                        log::info!("no turn diff for {thread}: {error:#}");
                        Vec::new()
                    }
                };
                lock(shared).send(client, Notice::Turn { thread, files });
            }
            Request::Outputs { cwd } => {
                let home = lock(shared).home.clone();
                let outputs = project_outputs(&home, &project_key(&cwd));
                let mut daemon = lock(shared);
                match outputs {
                    Ok(outputs) => daemon.send(client, Notice::Outputs { cwd, outputs }),
                    Err(error) => daemon.error(client, format!("{error:#}")),
                }
            }
            Request::Comments { thread, comments } => {
                lock(shared).change_notes(client, &thread, |notes| {
                    notes.comments = comments;
                    Ok(())
                });
            }
            Request::Dismiss {
                thread,
                finding,
                dismissed,
            } => {
                lock(shared).change_notes(client, &thread, |notes| {
                    notes.dismissed.retain(|id| *id != finding);
                    if dismissed {
                        notes.dismissed.push(finding);
                    }
                    Ok(())
                });
            }
            Request::SendComments { cwd, thread } => {
                let mut text = None;
                lock(shared).change_notes(client, &thread, |notes| {
                    // Where each line is now, so the message names lines the agent can find.
                    crate::notes::follow_comments(&mut notes.comments, &cwd, false);
                    let next: Vec<_> = notes
                        .comments
                        .iter()
                        .filter(|c| c.state.goes_next())
                        .collect();
                    if next.is_empty() {
                        return Err("no line comments to send".into());
                    }
                    text = Some(crate::notes::comments_message(&next));
                    for comment in &mut notes.comments {
                        if comment.state.goes_next() {
                            comment.state = cedian_wire::CommentState::Sent;
                        }
                    }
                    Ok(())
                });
                if let Some(text) = text {
                    Self::deliver(shared, client, cwd, &thread, &text);
                }
            }
            Request::FixFindings {
                cwd,
                thread,
                findings,
            } => {
                let notes = lock(shared).notes.load(&thread);
                let text = notes.review.as_ref().and_then(|review| {
                    let open = crate::notes::open_findings(review, &notes.dismissed, &findings);
                    (!open.is_empty()).then(|| crate::notes::fix_message(review, &open))
                });
                match text {
                    Some(text) => Self::deliver(shared, client, cwd, &thread, &text),
                    None => {
                        lock(shared).thread_error(client, &thread, "no open finding to fix".into())
                    }
                }
            }
            Request::CodeReview { cwd, thread } => {
                let (cedia, can) = Self::can(shared, cedian_protocol::Capability::CodeReview);
                if !can {
                    lock(shared).thread_error(
                        client,
                        &thread,
                        "this cedia does not review a thread yet".into(),
                    );
                    return;
                }
                let mut busy = false;
                lock(shared).change_notes(client, &thread, |notes| {
                    busy = notes.reviewing;
                    notes.reviewing = true;
                    Ok(())
                });
                if busy {
                    return;
                }
                // A review asks a model: it holds none of the window's other asks.
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let review = cedia
                        .code_review(&cwd, &thread)
                        .unwrap_or_else(|error| cedian_protocol::CodeReview::Variant1 { error });
                    lock(&shared).change_notes(client, &thread, |notes| {
                        notes.review = Some(review);
                        notes.dismissed.clear();
                        notes.reviewing = false;
                        Ok(())
                    });
                });
            }
            Request::Decide {
                cwd,
                thread,
                hunk,
                decision,
            } => {
                let told = lock(shared).review(client, &cwd, &thread, Some((&hunk, &decision)));
                match told {
                    Some((work_tree, text)) => {
                        Self::message(shared, client, &work_tree, &thread, &text, &[])
                    }
                    // The last hunk decided may leave nothing owed.
                    None => Self::archive_if_done(shared, &cwd, &thread),
                }
            }
        }
    }

    /// Changes the thread's notes, saves them and tells every window that has it open. An
    /// error from `change` goes to the client and changes nothing.
    fn change_notes(
        &mut self,
        client: ClientId,
        thread: &str,
        change: impl FnOnce(&mut cedian_wire::Notes) -> Result<(), String>,
    ) {
        let mut notes = self.notes.load(thread);
        if let Err(error) = change(&mut notes) {
            return self.thread_error(client, thread, error);
        }
        if let Err(error) = self.notes.save(thread, &notes) {
            return self.thread_error(client, thread, format!("{error:#}"));
        }
        self.tell_readers(
            thread,
            &Notice::Notes {
                thread: thread.to_owned(),
                notes,
            },
        );
    }

    /// After a run of the thread ends: its line comments move to where their code is now, and
    /// each one it was sent says whether the run changed that code.
    fn follow_comments(&mut self, thread: &str, cwd: &Path) {
        let mut notes = self.notes.load(thread);
        if !crate::notes::follow_comments(&mut notes.comments, cwd, true) {
            return;
        }
        if let Err(error) = self.notes.save(thread, &notes) {
            log::warn!("{thread}: {error:#}");
            return;
        }
        self.tell_readers(
            thread,
            &Notice::Notes {
                thread: thread.to_owned(),
                notes,
            },
        );
    }

    /// The settings window's first ask: the `desktop` key, then the models and modes, which the
    /// window was sent on connecting, before the settings view was there to hear them.
    fn settings(&mut self, client: ClientId) {
        let path = settings_path(&self.home);
        match read_desktop(&path) {
            Ok(desktop) => self.send(client, Notice::Settings { path, desktop }),
            Err(error) => self.settings_error(client, format!("{error:#}")),
        }
        self.send(client, self.choices.clone());
    }

    fn set_desktop(&mut self, client: ClientId, key: &str, value: serde_json::Value) {
        let path = settings_path(&self.home);
        let result = set_desktop_key(&path, key, value);
        self.updated_desktop(client, path, result);
    }

    fn updated_desktop(
        &mut self,
        client: ClientId,
        path: PathBuf,
        result: anyhow::Result<serde_json::Value>,
    ) {
        match result {
            Ok(desktop) => {
                let clients: Vec<ClientId> = self.clients.keys().copied().collect();
                for id in clients {
                    let notice = Notice::Settings {
                        path: path.clone(),
                        desktop: desktop.clone(),
                    };
                    self.send(id, notice);
                }
            }
            Err(error) => self.settings_error(client, format!("{error:#}")),
        }
    }

    /// Sends the thread's review, after applying a decision if there is one. A reject returns
    /// the worktree and the message for the thread.
    fn review(
        &mut self,
        client: ClientId,
        cwd: &Path,
        thread: &str,
        decision: Option<(&str, &cedian_wire::Decision)>,
    ) -> Option<(PathBuf, String)> {
        let slug = project_key(cwd);
        let result = (|| {
            let summary = self.summary(&slug, thread)?;
            // A thread that has not run yet (queued, or just opened) has changed nothing: an empty
            // review, not an error the pane would show in red.
            if decision.is_none() && summary.sessions.is_empty() {
                return anyhow::Ok((cedian_review::Review::default(), None));
            }
            let changes = Changes::of(&self.home, &slug, &summary)?;
            let mut decisions = self.decisions.load(thread);
            let mut review = changes.review(&self.home, &decisions)?;
            let mut told = None;
            if let Some((hunk, decision)) = decision {
                let text = decide(&review, &changes.work_tree, &mut decisions, hunk, decision)?;
                self.decisions.save(thread, &decisions)?;
                told = text.map(|text| (changes.work_tree.clone(), text));
                review = changes.review(&self.home, &decisions)?;
            }
            anyhow::Ok((review, told))
        })();
        match result {
            Ok((review, told)) => {
                self.send(
                    client,
                    Notice::Review {
                        thread: thread.to_owned(),
                        review,
                    },
                );
                told
            }
            Err(error) => {
                self.thread_error(client, thread, format!("{error:#}"));
                None
            }
        }
    }

    /// Whether nothing is owed on the thread, so it archives itself (`auto_archive`). The cheap
    /// checks go first: the review walks cedia's shadow git.
    fn nothing_owed(&self, cwd: &Path, thread: &str) -> bool {
        let slug = project_key(cwd);
        let Ok(summary) = self.summary(&slug, thread) else {
            return false;
        };
        let status = Status::of(summary.state, self.running(thread));
        if !auto_archive::nothing_owed(&summary, status, true, 0)
            || !auto_archive::verified(&self.home, &slug, &summary)
        {
            return false;
        }
        let review = Changes::of(&self.home, &slug, &summary)
            .and_then(|changes| changes.review(&self.home, &self.decisions.load(thread)));
        match review {
            Ok(review) => auto_archive::waiting(&review) == 0,
            Err(error) => {
                log::info!("not archiving {thread}: {error:#}");
                false
            }
        }
    }

    /// Archives the thread when nothing is owed on it, and marks the change seen. cedia runs
    /// outside the lock.
    pub fn archive_if_done(shared: &Shared, cwd: &Path, thread: &str) {
        let cedia = {
            let daemon = lock(shared);
            if !daemon.nothing_owed(cwd, thread) {
                return;
            }
            // Its worktree goes some time after archive, and uncommitted work with it.
            let files = daemon.uncommitted(cwd, thread);
            if !files.is_empty() {
                log::info!("not archiving {thread}: {} uncommitted files", files.len());
                return;
            }
            daemon.cedia.clone()
        };
        match cedia.archive(cwd, thread, true) {
            Ok(()) => {
                log::info!("archived {thread}: nothing owed");
                lock(shared).mark_seen(cwd, thread);
            }
            Err(error) => log::warn!("archiving {thread}: {error:#}"),
        }
    }

    /// The folder the thread's latest session ran in (its worktree), else the project's.
    fn folder(&self, cwd: &Path, thread: &str) -> PathBuf {
        let slug = project_key(cwd);
        self.summary(&slug, thread)
            .and_then(|summary| Changes::of(&self.home, &slug, &summary))
            .map_or_else(|_| cwd.to_owned(), |changes| changes.work_tree)
    }

    /// The uncommitted files in the worktree the thread's latest session ran in; none when it
    /// ran in the project itself, or has no session yet.
    fn uncommitted(&self, cwd: &Path, thread: &str) -> Vec<String> {
        let slug = project_key(cwd);
        let work_tree = self
            .summary(&slug, thread)
            .and_then(|summary| Changes::of(&self.home, &slug, &summary));
        let Ok(changes) = work_tree else {
            return Vec::new();
        };
        crate::worktree::uncommitted(&changes.work_tree).unwrap_or_else(|error| {
            log::warn!("{thread}: {error:#}");
            Vec::new()
        })
    }

    /// Whether the thread needs the person now, as the list would say.
    fn needs_you(&self, cwd: &Path, thread: &str) -> bool {
        let slug = project_key(cwd);
        self.summary(&slug, thread).is_ok_and(|summary| {
            let status = Status::of(summary.state, self.running(thread));
            self.seen
                .needs_you(&slug, thread, &summary.updated_at, status)
        })
    }

    /// Marks the thread's latest change seen, and sends the list again when that changed it.
    fn mark_seen(&mut self, cwd: &Path, thread: &str) {
        let slug = project_key(cwd);
        if let Ok(summary) = self.summary(&slug, thread)
            && self.seen.mark(&slug, thread, &summary.updated_at)
        {
            self.refresh(&slug);
        }
    }

    fn open(&mut self, client: ClientId, cwd: &Path, thread: &str) {
        let slug = project_key(cwd);
        let summary = match self.summary(&slug, thread) {
            Ok(summary) => summary,
            // A thread this project has no record of says so (spec §8.3); other reads say why.
            Err(error) if !threads_dir(&self.home, &slug).join(thread).exists() => {
                log::warn!("client {client}: {error:#}");
                return self.thread_error(
                    client,
                    thread,
                    format!("no thread {thread} in this project"),
                );
            }
            Err(error) => return self.thread_error(client, thread, format!("{error:#}")),
        };
        if self.seen.mark(&slug, thread, &summary.updated_at) {
            self.refresh(&slug);
        }
        // A running cedia's sessions are read from what it printed so far; once it has exited,
        // its session files are whole and win: what it printed can be cut short (a reader slower
        // than cedia's exit lost the end of a long answer, audit 2026-12-03).
        let run = self
            .by_thread
            .get(thread)
            .and_then(|id| self.runs.get(id))
            .filter(|run| run.alive);
        let mut lines = Vec::new();
        for session in &summary.sessions {
            if run.is_some_and(|run| !run.before.contains(&session.session_id)) {
                continue;
            }
            let path = session_path(
                &self.home,
                &slug,
                &session.session_id,
                session.path.as_deref(),
            );
            match session_lines(&path) {
                Ok(more) => lines.extend(more),
                Err(error) => log::warn!("{error:#}"),
            }
        }
        if let Some(run) = run {
            lines.extend(run.lines.iter().cloned());
        }
        let mut fold = Transcript::default();
        for line in &lines {
            fold_line(&mut fold, thread, line);
        }
        let mut history = 0;
        for notice in blocks(thread, fold.take_changes()) {
            self.send(client, notice);
            history += 1;
        }
        // A window that acks this thread acks its history too.
        self.folds.insert(thread.to_owned(), fold);
        let status = Status::of(summary.state, self.running(thread));
        self.send(
            client,
            Notice::Caught {
                thread: thread.to_owned(),
            },
        );
        self.send(
            client,
            Notice::Status {
                thread: thread.to_owned(),
                status,
            },
        );
        let notes = self.notes.load(thread);
        if crate::notes::any(&notes) {
            self.send(
                client,
                Notice::Notes {
                    thread: thread.to_owned(),
                    notes,
                },
            );
        }
        if let Some(preview) = self.previews.load(thread) {
            self.send(
                client,
                Notice::PreviewEvidence {
                    thread: thread.to_owned(),
                    preview: Some(preview),
                },
            );
        }
        if let Some(c) = self.clients.get_mut(&client) {
            c.open.insert(thread.to_owned());
            if let Some(flow) = c.flows.get_mut(thread) {
                flow.sent(history);
            }
        }
    }

    /// The client drew one of the thread's notices: what was held for it goes now, rebuilt
    /// from the fold, one notice for each view.
    fn ack(&mut self, client: ClientId, thread: &str) {
        let Some(held) = self
            .clients
            .get_mut(&client)
            .filter(|c| c.open.contains(thread))
            .map(|c| c.flows.entry(thread.to_owned()).or_default().ack())
        else {
            return;
        };
        let Some(fold) = self.folds.get(thread) else {
            return;
        };
        let notices: Vec<Notice> = held
            .into_iter()
            .filter_map(|(sub, held)| {
                let view = match &sub {
                    None => fold,
                    Some(sub) => fold.subthreads().get(sub)?,
                };
                Some(match held {
                    Held::Append { index, text } => Notice::Text {
                        thread: thread.to_owned(),
                        sub,
                        index,
                        append: text,
                    },
                    Held::From(from) => {
                        let from = from.min(view.blocks().len());
                        Notice::Blocks {
                            thread: thread.to_owned(),
                            sub,
                            from,
                            blocks: view.blocks()[from..].to_vec(),
                            context: view.context(),
                            run_cost: view.run_cost(),
                        }
                    }
                })
            })
            .collect();
        for notice in notices {
            self.send(client, notice);
        }
    }

    /// A thread's live notice to each client that has it open, through the credit of those
    /// that ack.
    fn tell_paced(&mut self, thread: &str, notice: &Notice) {
        for id in self.readers(thread) {
            let now = match self
                .clients
                .get_mut(&id)
                .and_then(|c| c.flows.get_mut(thread))
            {
                Some(flow) => flow.offer(notice.clone()),
                None => Some(notice.clone()),
            };
            if let Some(notice) = now {
                self.send(id, notice);
            }
        }
    }

    /// A new thread in a new worktree. Creating it runs git, so the daemon is not locked
    /// meanwhile.
    /// Starts each thread the project's coordinator opened (`open_thread`) and that waits
    /// `queued`, in a worktree of its own: `cedia -p <task> --thread <id>`. Only projects a
    /// window shows are looked at, and each thread once per daemon. It runs on the model of the
    /// thread that opened it, so the model picked in the project chat reaches the work.
    pub fn start_queued(shared: &Shared) {
        let queued: Vec<(PathBuf, PathBuf, String, String, String, Option<String>)> = {
            let mut daemon = lock(shared);
            if !daemon.offers(cedian_protocol::Capability::OpenThread) {
                return;
            }
            let projects = daemon.watched_projects();
            let mut found = Vec::new();
            for (cwd, slug) in projects {
                let threads = match list_threads(&threads_dir(&daemon.home, &slug)) {
                    Ok(threads) => threads,
                    Err(error) => {
                        log::warn!("{error:#}");
                        continue;
                    }
                };
                for thread in &threads {
                    if thread.state == ThreadState::Queued
                        && thread.by.is_some()
                        && !thread.archived
                        && !daemon.running(&thread.id)
                        && daemon.started.insert((slug.clone(), thread.id.clone()))
                    {
                        let model = opener_model(&threads, thread.by.as_deref());
                        // The worktree is named from the title the coordinator gave, which tells
                        // threads apart better than the task's opening words.
                        let name = if thread.title.trim().is_empty() {
                            &thread.task
                        } else {
                            &thread.title
                        };
                        // A thread opened in another root of the workspace gets its worktree
                        // there; the run's environment names the whole workspace either way.
                        let root = thread
                            .root
                            .as_deref()
                            .map(PathBuf::from)
                            .filter(|root| root.is_dir())
                            .unwrap_or_else(|| cwd.clone());
                        found.push((
                            cwd.clone(),
                            root,
                            thread.id.clone(),
                            thread.task.clone(),
                            name.clone(),
                            model,
                        ));
                    }
                }
            }
            found
        };
        for (cwd, root, thread, task, name, model) in queued {
            log::info!("starting queued {thread}");
            match crate::worktree::create(&root, &name) {
                Ok((dir, branch)) => {
                    log::info!("worktree {} on {branch}", dir.display());
                    Self::prompt(
                        shared,
                        None,
                        cwd,
                        dir,
                        &task,
                        Some(thread),
                        Flags {
                            model: model.as_deref(),
                            ..Flags::default()
                        },
                    );
                }
                Err(error) => log::warn!("starting {thread}: {error:#}"),
            }
        }
    }

    /// A thread that reviews someone's PR: a worktree with the PR checked out, and a first run
    /// that reads it. Its task says not to push or post: the review is the person's to send,
    /// from the PR block.
    fn review_pr(
        shared: &Shared,
        client: ClientId,
        asked_in: PathBuf,
        gh: &crate::pr_watch::Gh,
        number: u64,
    ) {
        let text = format!(
            "Review pull request #{number}, which is checked out here. Read its diff against its \
             base (gh pr diff {number}), then say what it changes, what looks risky or wrong, \
             and what to ask its author, with file and line. Change nothing, and do not push, \
             comment or review on GitHub: the person sends the review."
        );
        lock(shared).send(
            client,
            Notice::Preparing {
                cwd: asked_in.clone(),
                step: format!("checking out PR #{number}"),
            },
        );
        let made = crate::worktree::create_for_review(&asked_in, &format!("review pr {number}"))
            .and_then(|(dir, _)| crate::pr_view::checkout(gh, &dir, number).map(|()| dir));
        match made {
            Ok(dir) => {
                let with = Flags {
                    permission: Some("read-only"),
                    cache_ttl: Some(PERSON_CACHE_TTL),
                    ..Flags::default()
                };
                Self::prompt(shared, Some(client), asked_in, dir, &text, None, with);
            }
            Err(error) => lock(shared).error(client, format!("{error:#}")),
        }
    }

    fn prompt_in_worktree(
        shared: &Shared,
        client: ClientId,
        asked_in: PathBuf,
        text: &str,
        with: Flags,
    ) {
        lock(shared).send(
            client,
            Notice::Preparing {
                cwd: asked_in.clone(),
                step: "creating a worktree".into(),
            },
        );
        match crate::worktree::create(&asked_in, text) {
            Ok((dir, branch)) => {
                log::info!("worktree {} on {branch}", dir.display());
                lock(shared).send(
                    client,
                    Notice::Preparing {
                        cwd: asked_in.clone(),
                        step: format!("starting on {branch}"),
                    },
                );
                Self::prompt(shared, Some(client), asked_in, dir, text, None, with);
            }
            Err(error) => lock(shared).error(client, format!("{error:#}")),
        }
    }

    /// The person allowed the thread's `add_project` question. The request is read from the
    /// thread file, so a window can only allow what cedia asked; the thread must still be
    /// asking it. The folder is made or checked, joins `desktop.projects` (every window gets
    /// `Notice::Settings`), and then either the chat is carried over (`Notice::Carried`) or the
    /// thread gets its answer as its next prompt.
    fn allow_project(shared: &Shared, client: ClientId, cwd: PathBuf, thread: &str) {
        let (ask, cedia, home) = {
            let mut daemon = lock(shared);
            if !daemon.offers(cedian_protocol::Capability::DesktopProjects) {
                return daemon.thread_error(
                    client,
                    thread,
                    "this cedia cannot add projects".into(),
                );
            }
            let summary = match daemon.summary(&project_key(&cwd), thread) {
                Ok(summary) => summary,
                Err(error) => return daemon.thread_error(client, thread, format!("{error:#}")),
            };
            let ask = (summary.state == ThreadState::Asking)
                .then_some(summary.question)
                .flatten()
                .and_then(|q| q.request);
            let Some(ask) = ask else {
                return daemon.thread_error(
                    client,
                    thread,
                    "the thread no longer asks to add a project".into(),
                );
            };
            if ask.carry && !daemon.offers(cedian_protocol::Capability::ThreadsCarry) {
                return daemon.thread_error(
                    client,
                    thread,
                    "this cedia cannot carry a chat over".into(),
                );
            }
            (ask, daemon.cedia.clone(), daemon.home.clone())
        };
        let person = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default();
        let path = match crate::project_request::prepare(&ask, &person, &home) {
            Ok(path) => path,
            Err(error) => return lock(shared).thread_error(client, thread, format!("{error:#}")),
        };
        {
            let mut daemon = lock(shared);
            let desktop = read_desktop(&settings_path(&daemon.home)).unwrap_or_default();
            if let Some(projects) = crate::project_request::with_project(&desktop, &path) {
                daemon.set_desktop(client, "projects", projects);
            }
        }
        if ask.carry {
            match cedia.carry(&cwd, thread, &path) {
                Ok((to_thread, to)) => lock(shared).send(
                    client,
                    Notice::Carried {
                        cwd,
                        thread: thread.to_owned(),
                        to,
                        to_thread,
                    },
                ),
                Err(error) => lock(shared).thread_error(client, thread, format!("{error:#}")),
            }
            return;
        }
        let text = crate::project_request::allowed_text(&ask, &path);
        let with = Flags {
            cache_ttl: Some(PERSON_CACHE_TTL),
            ..Flags::default()
        };
        Self::prompt(
            shared,
            Some(client),
            cwd.clone(),
            cwd,
            &text,
            Some(thread.to_owned()),
            with,
        );
    }

    /// One run. `asked_in` is the window's project directory, which notices name; the run
    /// itself goes in `cwd`, or in a resumed thread's own directory.
    fn prompt(
        shared: &Shared,
        client: Option<ClientId>,
        asked_in: PathBuf,
        cwd: PathBuf,
        text: &str,
        thread: Option<String>,
        with: Flags,
    ) {
        let mut daemon = lock(shared);
        // The window's project: a run in another root of a multi-repo workspace still files
        // its thread under the primary root (cedia's `CEDIA_ROOTS`).
        let slug = project_key(&asked_in);
        let (before, cwd) = match &thread {
            Some(thread) => match daemon.summary(&slug, thread) {
                Ok(summary) => {
                    let own = daemon.thread_cwd(&slug, &summary).unwrap_or(cwd);
                    let before = summary.sessions.into_iter().map(|s| s.session_id).collect();
                    (before, own)
                }
                Err(error) => return daemon.error_to(client, format!("{error:#}")),
            },
            None => (HashSet::new(), cwd),
        };
        // Computer use: off until the owner turns it on (desktop.computer.enabled), and only
        // while the app has its cua-driver running.
        let computer = if daemon.offers(cedian_protocol::Capability::Computer) {
            read_desktop(&settings_path(&daemon.home))
                .map(|d| crate::computer::computer_settings(&d))
                .unwrap_or_default()
        } else {
            Default::default()
        };
        let computer_allow = crate::computer::allow_rules(&computer.apps);
        let computer_socket = computer
            .enabled
            .then(|| crate::computer::driver_socket(&daemon.state_dir))
            .flatten();
        let can = |capability| daemon.offers(capability);
        // The project's page: the native view a window holds for it, through the bridge. A run
        // opens none; with no window holding one, it has no browser. Nor does a cedia that cannot
        // hold the project's allowlist: it would use the page under its general web rules.
        let page = (can(cedian_protocol::Capability::Browser)
            && can(cedian_protocol::Capability::BrowserSites))
        .then(|| daemon.native.url(&slug))
        .flatten();
        let shows_images = can(cedian_protocol::Capability::Images);
        // The project's allowlist holds for the agent too.
        let sites = page.is_some().then(|| {
            read_desktop(&settings_path(&daemon.home))
                .map(|desktop| browser_sites(&desktop, &slug))
                .unwrap_or_default()
        });
        let with = Flags {
            ask: can(cedian_protocol::Capability::Ask),
            todo: can(cedian_protocol::Capability::Todo),
            desktop: can(cedian_protocol::Capability::DesktopProjects)
                && can(cedian_protocol::Capability::ThreadsCarry),
            creator: can(cedian_protocol::Capability::Creator)
                && read_desktop(&settings_path(&daemon.home)).is_ok_and(|d| creator_on(&d)),
            browser: page.as_deref(),
            sites: sites.as_deref(),
            computer: computer_socket.as_deref(),
            computer_allow: &computer_allow,
            cache_ttl: with
                .cache_ttl
                .filter(|_| can(cedian_protocol::Capability::CacheTtl)),
            ..with
        };
        if !with.images.is_empty() && !shows_images {
            return daemon.error_to(client, "this cedia cannot show the model images".into());
        }
        let child = match daemon.cedia.prompt(&cwd, text, thread.as_deref(), with) {
            Ok(child) => child,
            Err(error) => return daemon.error_to(client, format!("{error:#}")),
        };
        let id = daemon.id();
        log::info!("run {id}: pid {} in {}", child.id(), cwd.display());
        daemon.runs.insert(
            id,
            Run {
                asked_in,
                cwd,
                slug,
                thread: None,
                pid: child.id(),
                alive: true,
                lines: Vec::new(),
                before,
                requester: client,
                stderr: Default::default(),
                followed: None,
            },
        );
        if let Some(thread) = thread {
            daemon.claim(id, thread);
        }
        daemon.keep_awake.set(true);
        drop(daemon);
        watch(shared.clone(), id, child);
    }

    /// Makes the run its thread's latest, dropping the thread's finished run before it.
    fn claim(&mut self, id: RunId, thread: String) {
        if let Some(old) = self.by_thread.insert(thread.clone(), id)
            && old != id
            && self.runs.get(&old).is_some_and(|run| !run.alive)
        {
            self.runs.remove(&old);
        }
        let Some(run) = self.runs.get_mut(&id) else {
            return;
        };
        run.thread = Some(thread.clone());
        let requester = run.requester;
        let cwd = run.asked_in.clone();
        let slug = run.slug.clone();
        self.save_ledger();
        if let Some(requester) = requester
            && let Some(client) = self.clients.get_mut(&requester)
            && client.open.insert(thread.clone())
        {
            self.send(
                requester,
                Notice::Started {
                    cwd,
                    thread: thread.clone(),
                },
            );
        }
        self.tell_readers(
            &thread,
            &Notice::Status {
                thread: thread.clone(),
                status: Status::Working,
            },
        );
        self.refresh(&slug);
    }

    /// cedia, and whether it offers `capability`.
    fn can(shared: &Shared, capability: cedian_protocol::Capability) -> (Cedia, bool) {
        let daemon = lock(shared);
        (daemon.cedia.clone(), daemon.offers(capability))
    }

    /// The person's next message to the thread, written by the daemon (line comments, a fix):
    /// queued for its next turn when it runs, else its next run, under the permission its
    /// latest run had, so a thread that could edit still can.
    fn deliver(shared: &Shared, client: ClientId, cwd: PathBuf, thread: &str, text: &str) {
        let (running, permission) = {
            let daemon = lock(shared);
            let permission = daemon
                .summary(&project_key(&cwd), thread)
                .ok()
                .and_then(|summary| summary.last_permission());
            (daemon.running(thread), permission)
        };
        if running {
            return Self::message(shared, client, &cwd, thread, text, &[]);
        }
        let with = Flags {
            permission: permission.as_deref(),
            cache_ttl: Some(PERSON_CACHE_TTL),
            ..Flags::default()
        };
        Self::prompt(
            shared,
            Some(client),
            cwd.clone(),
            cwd,
            text,
            Some(thread.to_owned()),
            with,
        );
    }

    fn message(
        shared: &Shared,
        client: ClientId,
        cwd: &Path,
        thread: &str,
        text: &str,
        images: &[PathBuf],
    ) {
        let cedia = lock(shared).cedia.clone();
        if let Err(error) = cedia.send(cwd, thread, text, images) {
            lock(shared).thread_error(client, thread, format!("{error:#}"));
        }
    }

    fn stop(&mut self, client: ClientId, thread: &str) {
        let Some(run) = self.by_thread.get(thread).and_then(|id| self.runs.get(id)) else {
            return self.thread_error(client, thread, format!("{thread} has no run"));
        };
        if !run.alive {
            return;
        }
        let Ok(pid) = libc::pid_t::try_from(run.pid) else {
            return;
        };
        // SAFETY: kill only sends a signal; the run is alive, so the pid is still its child.
        if unsafe { libc::kill(pid, libc::SIGTERM) } != 0 {
            let error = std::io::Error::last_os_error();
            self.thread_error(client, thread, format!("stopping {thread}: {error}"));
        }
    }

    pub fn on_line(&mut self, id: RunId, line: String) {
        let Some(run) = self.runs.get_mut(&id) else {
            return;
        };
        run.lines.push(line.clone());
        let thread = match &run.thread {
            Some(thread) => thread.clone(),
            None => match Line::parse(&line) {
                Ok(Line::Event(SessionEvent::Session {
                    thread: Some(thread),
                    ..
                })) => {
                    self.claim(id, thread.clone());
                    thread
                }
                Ok(_) => return,
                Err(error) => {
                    log::warn!("run {id}: {error}");
                    return;
                }
            },
        };
        let read = self.read_by_anyone(&thread);
        if !read {
            self.folds.remove(&thread);
            return;
        }
        let fold = self.folds.entry(thread.clone()).or_default();
        fold_line(fold, &thread, &line);
        for notice in blocks(&thread, fold.take_changes()) {
            self.tell_paced(&thread, &notice);
        }
    }

    pub fn on_stderr(&mut self, id: RunId, line: String) {
        log::debug!("run {id}: {line}");
        if let Some(run) = self.runs.get_mut(&id) {
            run.push_stderr(line);
        }
    }

    /// Marks the run ended, and returns its project and thread to check for auto-archive.
    pub fn on_exit(&mut self, id: RunId, how: String) -> Option<(PathBuf, String)> {
        let run = self.runs.get_mut(&id)?;
        run.alive = false;
        log::info!("run {id}: {how}");
        self.save_ledger();
        let working = self.runs.values().any(|run| run.alive);
        self.keep_awake.set(working);
        let run = self.runs.get(&id)?;
        let (thread, slug, requester) = (run.thread.clone(), run.slug.clone(), run.requester);
        let asked_in = run.asked_in.clone();
        let stderr = run.stderr.iter().cloned().collect::<Vec<_>>().join("\n");
        match thread {
            Some(thread) => {
                let cwd = run.cwd.clone();
                self.follow_comments(&thread, &cwd);
                let status = self.status(&slug, &thread);
                self.tell_readers(
                    &thread.clone(),
                    &Notice::Status {
                        thread: thread.clone(),
                        status,
                    },
                );
                self.refresh(&slug);
                Some((asked_in, thread))
            }
            None => {
                self.runs.remove(&id);
                if let Some(requester) = requester {
                    self.error(
                        requester,
                        format!("cedia {how} before it started a thread:\n{stderr}"),
                    );
                }
                None
            }
        }
    }
}

/// Applies one of cedia's lines to a thread's fold; a line that does not parse is logged and
/// skipped, as the window would have had to.
fn fold_line(fold: &mut Transcript, thread: &str, line: &str) {
    match Line::parse(line) {
        Ok(line) => fold.apply(&line),
        Err(error) => log::warn!("{thread}: {error}"),
    }
}

/// A fold's changes as the notices a window reads.
fn blocks(thread: &str, changes: Vec<Change>) -> impl Iterator<Item = Notice> + '_ {
    changes.into_iter().map(move |change| match change.append {
        Some(append) => Notice::Text {
            thread: thread.to_owned(),
            sub: change.sub,
            index: change.from,
            append,
        },
        None => Notice::Blocks {
            thread: thread.to_owned(),
            sub: change.sub,
            from: change.from,
            blocks: change.blocks,
            context: change.context,
            run_cost: change.run_cost,
        },
    })
}

/// Stops a cedia the daemon started for an ask that is no longer wanted.
/// What stops a tab completion ask that a newer one made stale: its own `cedia complete`, or
/// the ask in the `cedia complete --serve` that has it.
#[derive(Debug)]
enum AskStop {
    Pid(u32),
    Serve(std::sync::Arc<crate::complete_serve::CompleteServe>),
}

impl AskStop {
    fn stop(self, ask: &str) {
        match self {
            Self::Pid(pid) => stop_child(pid),
            Self::Serve(serve) => serve.cancel(ask),
        }
    }
}

fn stop_child(pid: u32) {
    if let Ok(pid) = libc::pid_t::try_from(pid) {
        // SAFETY: kill only sends a signal. The pid is a child of this daemon whose ask is still
        // open; only in the moment between its exit and its thread clearing the entry could the
        // pid be reused, and a SIGTERM is all that could stray.
        unsafe { libc::kill(pid, libc::SIGTERM) };
    }
}
