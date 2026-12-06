use std::{
    io::{BufRead, Write},
    path::PathBuf,
};

use cedian_agent::Block;
use cedian_index::{MemoryNote, Output};
use cedian_protocol::{
    CommandEntry, CommitDraft, Committed, Completion, EditableSettings, InlineEdit, McpCheck,
    McpList, ModelList, PermissionList, PrOpened, PrPlan, Rating, Restored, ResumeCost,
    RewindResult, Schedule, UsageReport, VersionInfo,
};
use cedian_review::Review;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::{
    Build, GitAction, GitState, IssueAction, IssueFilter, IssueSummary, IssueView, LineComment,
    McpAdd, McpServer, NewIssue, Notes, PrAction, PrList, PrView, Status, ThreadInfo,
};

/// Unsent contents of a desktop composer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ComposerDraft {
    pub text: String,
    pub images: Vec<String>,
}

/// A snapshot recorded by the owner from the integrated preview.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PreviewEvidence {
    pub url: String,
    pub worktree: PathBuf,
    pub width: u32,
    pub height: u32,
    pub console_errors: u32,
    /// The visible viewport as base64 JPEG.
    pub screenshot: String,
}

/// A match in the project thread's top-level transcript.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TranscriptHit {
    pub cwd: PathBuf,
    pub thread: String,
    pub title: String,
    pub snippet: String,
    pub block: usize,
}

/// From the window to the daemon.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    RecordPreview {
        thread: String,
        preview: Option<PreviewEvidence>,
    },
    LoadDraft {
        cwd: PathBuf,
        slot: String,
    },
    SaveDraft {
        cwd: PathBuf,
        slot: String,
        draft: Option<ComposerDraft>,
    },
    /// The project's threads, answered with `Notice::Threads`, and again whenever one changes.
    Threads {
        cwd: PathBuf,
    },
    /// Search the saved conversation history in the registered projects.
    SearchTranscripts {
        id: String,
        query: String,
        cwd: Option<PathBuf>,
    },
    CancelTranscriptSearch {
        id: String,
    },
    /// A thread's history so far, then its lines as they arrive.
    Open {
        cwd: PathBuf,
        thread: String,
    },
    /// The window drew one blocks or text notice of the thread. From a window's first ack of a
    /// thread on, the daemon keeps at most two of its notices undrawn there, merging the rest
    /// (spec §3.9); notices sent before that first ack are not counted.
    Ack {
        thread: String,
    },
    /// No more lines for this thread.
    Close {
        thread: String,
    },
    /// One cedia run. With no thread it opens a new one, and the client is sent `Started` and
    /// then the run's lines.
    Prompt {
        cwd: PathBuf,
        text: String,
        thread: Option<String>,
        /// For a new thread: run it in a new git worktree of the project.
        #[serde(default)]
        worktree: bool,
        /// For a new thread: the cedia profile its runs take (`coordinator` for the project
        /// chat).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        profile: Option<String>,
        /// The model this run's writer takes (`cedia -m`); none keeps cedia's choice.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        /// What the run may do (`cedia --permission`): a mode from `Notice::Choices`; none
        /// keeps cedia's default.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        permission: Option<String>,
        /// How hard the writer starts thinking (`cedia --effort`): a level the model lists;
        /// none keeps the model's own.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        #[serde(default, skip_serializing_if = "Helpers::is_empty")]
        helpers: Helpers,
        /// Image files shown to the writer with the text (`cedia --image`), when cedia lists
        /// `images`. cedia stores each by its hash when the run starts, so a pasted image's
        /// file needs to last only until then.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<PathBuf>,
        /// The person's answer to `Notice::ResumeCost` (`cedia --cold-resume`): `keep` goes on
        /// with the thread's whole context, `fresh` in a new session from where it stopped;
        /// none lets cedia take the cheaper.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cold_resume: Option<String>,
    },
    /// What `thread`'s next prompt costs with its whole context and from a new session
    /// (`cedia threads resume-cost`), asked before a prompt goes to a thread at rest and
    /// answered with `Notice::ResumeCost` when this cedia offers `threads.resume-cost`.
    ResumeCost {
        cwd: PathBuf,
        thread: String,
        /// The model the prompt would run on, when the person picked one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// The `/` commands a run in the project can take (`cedia commands`), answered with
    /// `Notice::Commands` when this cedia lists them.
    Commands {
        cwd: PathBuf,
    },
    /// Where the spend went since `since` (`7d`, `30d` or a day, `YYYY-MM-DD`), in the project
    /// at `cwd` or, with none, every project (`cedia usage --json --since`), answered with
    /// `Notice::Usage` when this cedia offers `usage`.
    Usage {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<PathBuf>,
        since: String,
    },
    /// Puts the files of `thread`'s last turn that changed files back (`cedia threads undo`),
    /// or forward again with `redo`; `force` also moves a file changed since. The client is
    /// sent `Restored`, when this cedia offers `threads.restore-json`.
    Restore {
        cwd: PathBuf,
        thread: String,
        #[serde(default)]
        redo: bool,
        #[serde(default)]
        force: bool,
    },
    /// Takes `thread` back to just before its run `n`, from 1, conversation and files
    /// together (`cedia threads rewind`); `force` goes past a refusal that allows it. The
    /// client is sent `Rewound`.
    Rewind {
        cwd: PathBuf,
        thread: String,
        n: u32,
        #[serde(default)]
        force: bool,
    },
    /// Edit and resend: a new thread whose conversation is `thread`'s just before `run`
    /// (`cedia threads fork`), then `text` as its next run. The client is sent `Forked`, then
    /// the run's lines as for an open thread.
    Fork {
        cwd: PathBuf,
        thread: String,
        run: String,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        permission: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        #[serde(default, skip_serializing_if = "Helpers::is_empty")]
        helpers: Helpers,
        /// The images the resent message carries, each a file or `sha256:<hex>` for one cedia
        /// stored. None keeps the forked run's own (cedia names them in its fork); an empty list
        /// sends none.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        images: Option<Vec<PathBuf>>,
    },
    /// A side chat on `thread` (`cedia threads fork <id> end --side`), when cedia lists
    /// `threads.side`: a new thread whose conversation is `thread`'s as it stands now, even while
    /// it works, for asking about it without adding to it. Nothing runs until the person sends to
    /// it. The client is sent `SideChat`; it deletes the side chat when it closes it.
    Side {
        cwd: PathBuf,
        thread: String,
    },
    /// A message the running thread sees at its next turn, with its images (`cedia threads send
    /// --image`), when cedia lists `threads.send-images`.
    Send {
        cwd: PathBuf,
        thread: String,
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<PathBuf>,
    },
    /// Tab completion: the text to insert at `at` in `file` (`cedia complete --json`), answered
    /// with `Notice::Completion` carrying the same `id`, when cedia lists `complete`. A newer
    /// ask from the same window stops the one before, which gets no answer. Nothing is written;
    /// the editor shows the text as ghost text.
    Complete {
        id: String,
        cwd: PathBuf,
        file: PathBuf,
        at: Position,
        /// The file as the editor has it, unsaved changes included; none reads it from disk.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// Cmd+K: the new text for a selection of `file` and the patch it makes (`cedia inline-edit
    /// --json`), answered with `Notice::InlineEdit` carrying the same `id`, when cedia lists
    /// `inline-edit`. Nothing is written; the window shows the patch for the person to accept.
    InlineEdit {
        id: String,
        cwd: PathBuf,
        file: PathBuf,
        range: Selection,
        instruction: String,
        /// The file as the editor has it, unsaved changes included; none reads it from disk.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// Ends the thread's run.
    Stop {
        thread: String,
    },
    /// Takes back messages the thread has not seen yet, through `cedia threads unsend`.
    Unsend {
        cwd: PathBuf,
        thread: String,
        ids: Vec<String>,
    },
    /// The person's 👍 or 👎 on the thread, through `cedia threads rate`.
    Rate {
        cwd: PathBuf,
        thread: String,
        rating: Rating,
    },
    /// Hides the thread from the list, or brings it back, through `cedia threads
    /// archive|unarchive`. Archiving a thread whose worktree has uncommitted changes answers
    /// `Notice::ArchiveGuard` and archives nothing, unless `force` (the person said Archive
    /// anyway).
    Archive {
        cwd: PathBuf,
        thread: String,
        archived: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        force: bool,
    },
    /// Stops following the thread's pull request, or follows it again (Stop watching, Watch PR).
    /// Kept across restarts.
    PrWatch {
        cwd: PathBuf,
        thread: String,
        watch: bool,
    },
    /// Gives the thread the person's title, through `cedia threads rename`.
    Rename {
        cwd: PathBuf,
        thread: String,
        title: String,
    },
    /// Deletes the thread for good, its sub-threads and their logs, through `cedia threads
    /// delete`. Refused by cedia while it runs.
    Delete {
        cwd: PathBuf,
        thread: String,
    },
    /// The project's memory (`~/.cedia/projects/<slug>/memory.jsonl`), answered with
    /// `Notice::Memory`.
    Memory {
        cwd: PathBuf,
    },
    /// The files the project's threads changed, answered with `Notice::Outputs`.
    Outputs {
        cwd: PathBuf,
    },
    /// The thread's changes since its first snapshot, answered with `Notice::Review`.
    Review {
        cwd: PathBuf,
        thread: String,
    },
    /// The files the thread's latest turn changed (`cedia threads diff`), answered with
    /// `Notice::Turn`: the edited-files card under the turn, with Undo.
    Turn {
        cwd: PathBuf,
        thread: String,
    },
    /// A decision on one hunk of the thread's review, answered with the review again.
    Decide {
        cwd: PathBuf,
        thread: String,
        hunk: String,
        decision: Decision,
    },
    /// Replaces the line comments the person has left on the thread's diff, sent or not (a
    /// Resolve or Reopen is a change of one comment's state). Every window with the thread open
    /// gets `Notice::Notes`.
    Comments {
        thread: String,
        comments: Vec<LineComment>,
    },
    /// Sends the thread's draft and still-open line comments as one message (queued when it
    /// runs, else a run) and marks them sent; the run's end marks each open or resolved.
    SendComments {
        cwd: PathBuf,
        thread: String,
    },
    /// Reviews what the thread changed (`cedia review --thread --json`), when this cedia offers
    /// `code-review`. The review lands in the thread's `Notice::Notes`.
    CodeReview {
        cwd: PathBuf,
        thread: String,
    },
    /// Dismisses one finding of the thread's review, or takes the dismissal back.
    Dismiss {
        thread: String,
        finding: String,
        dismissed: bool,
    },
    /// Asks the thread to fix these findings of its review (all of the open ones when empty),
    /// as its next message.
    FixFindings {
        cwd: PathBuf,
        thread: String,
        #[serde(default)]
        findings: Vec<String>,
    },
    /// What the Background tasks block lists beside the threads: the project's scheduled runs
    /// and the MCP servers cedia's settings name. Answered with `Notice::Background`, and again
    /// whenever the schedules change.
    Background {
        cwd: PathBuf,
    },
    /// Pauses or resumes one scheduled run (`cedia schedules pause|resume`); every window
    /// showing the project's background gets `Notice::Background`.
    Schedule {
        cwd: PathBuf,
        id: String,
        enabled: bool,
    },
    /// Where the thread's folder (its worktree, else the project) stands in git, answered with
    /// `Notice::Git`.
    Git {
        cwd: PathBuf,
        thread: String,
        /// Fetch from the remote first (the person opened the Git card), so behind counts
        /// what the remote has now.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        fetch: bool,
    },
    /// Pull or push the thread's folder, then answers `Notice::Git` with where it stands after;
    /// a git that fails answers `Notice::Error` for the thread.
    GitAction {
        cwd: PathBuf,
        thread: String,
        action: GitAction,
    },
    /// The thread's pull request for the PR block, answered with `Notice::PrView`.
    PrView {
        cwd: PathBuf,
        thread: String,
    },
    /// Does `action` on the thread's pull request through `gh`, then answers `Notice::PrView`
    /// with `acted`; a refusal answers `Notice::Error` for the thread first.
    PrAct {
        cwd: PathBuf,
        thread: String,
        action: PrAction,
    },
    /// The repository's open pull requests, answered with `Notice::Prs`.
    Prs {
        cwd: PathBuf,
    },
    /// Starts a thread that reviews PR `number`: a new worktree with the PR checked out
    /// (`gh pr checkout`), and a first run that reads it and says what it changes. The PR watch
    /// never acts on someone else's PR, so the thread does not push to it.
    ReviewPr {
        cwd: PathBuf,
        number: u64,
    },
    /// The repository's issues that `filter` picks, answered with `Notice::Issues`.
    Issues {
        cwd: PathBuf,
        filter: IssueFilter,
    },
    /// One issue, answered with `Notice::Issue`.
    Issue {
        cwd: PathBuf,
        number: u64,
    },
    /// Does `action` on issue `number` through `gh`, then answers `Notice::Issue` with it after.
    IssueAct {
        cwd: PathBuf,
        number: u64,
        action: IssueAction,
    },
    /// Opens a new issue (`gh issue create`), answered with `Notice::Issue` for it.
    NewIssue {
        cwd: PathBuf,
        issue: NewIssue,
    },
    /// The end of a failed Actions run's log, answered with `Notice::PrLog`.
    PrLog {
        cwd: PathBuf,
        thread: String,
        run: String,
    },
    /// The window holds the project in `cwd`'s page in its native browser (`open`), or no longer
    /// does. While it does, the project's runs drive that page through the daemon's CDP bridge
    /// (`Notice::BrowserCdpOpen`). Unanswered.
    BrowserNative {
        cwd: PathBuf,
        open: bool,
    },
    /// A DevTools message from the native page to bridge socket `conn`, or none when the page
    /// went and the socket should close. Unanswered.
    BrowserCdp {
        conn: u64,
        #[serde(default)]
        data: Option<String>,
    },
    /// A message for the files `thread` changed in `cwd` (its worktree, else the project),
    /// drafted by its writer model (`cedia commit --thread --json`), answered with
    /// `Notice::CommitDraft`, when this cedia offers `commit`. Nothing is committed.
    CommitDraft {
        cwd: PathBuf,
        thread: String,
    },
    /// Commits `files` of `thread` with the person's `message` (`cedia commit --message
    /// --file`), answered with `Notice::Committed`.
    Commit {
        cwd: PathBuf,
        thread: String,
        message: String,
        files: Vec<String>,
    },
    /// Where a pull request from `cwd` would go, or why it cannot (`cedia pr --check`),
    /// answered with `Notice::PrPlan`, when this cedia offers `pr`.
    PrCheck {
        cwd: PathBuf,
        thread: String,
    },
    /// Pushes `cwd`'s branch and opens its pull request (`cedia pr`), answered with
    /// `Notice::PrOpened`. Sent only after the person said yes to the plan.
    Pr {
        cwd: PathBuf,
        thread: String,
    },
    /// The person's MCP servers (`cedia mcp list --json`), answered with `Notice::Mcp`, when
    /// this cedia offers `mcp.manage`.
    McpList,
    /// Starts one server as a run would and lists its tools (`cedia mcp check`), answered with
    /// `Notice::McpChecked`.
    McpCheck {
        name: String,
    },
    /// Adds a server, or replaces the one of that name (`cedia mcp add`), answered with
    /// `Notice::Mcp`.
    McpAdd {
        name: String,
        server: McpAdd,
    },
    /// Removes a server (`cedia mcp remove`), answered with `Notice::Mcp`.
    McpRemove {
        name: String,
    },
    /// cedia's model settings (`cedia settings get --json`): roles, fallback, media, efforts,
    /// quota and planning, answered with `Notice::CediaSettings`, when this cedia offers
    /// `settings.edit`.
    CediaSettings,
    /// Sets one of them (`cedia settings set <key> <value>`), or unsets it when `value` is
    /// none; cedia checks the value before it writes. Every window gets `Notice::CediaSettings`.
    SetCedia {
        key: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<String>,
    },
    /// The `desktop` key of cedia's settings file, answered with `Notice::Settings` and then
    /// `Notice::Choices` again (the settings window opens after the window connected).
    Settings,
    /// Sets one key of `desktop`; `null` removes it. Every window gets `Notice::Settings`.
    SetDesktop {
        key: String,
        value: serde_json::Value,
    },
    /// The person allowed what the thread's `add_project` question asks (cedia's
    /// `ProjectRequest`, read again from the thread file, never from the window): the daemon
    /// makes the folder when it is new, adds it to `desktop.projects`, then either carries the
    /// chat over (`cedia threads carry`, answered with `Notice::Carried`) or sends the thread
    /// its answer. Deny is an ordinary `Prompt` with the answer text.
    AllowProject {
        cwd: PathBuf,
        thread: String,
    },
    /// Changes fields of one project's desktop layout. Null fields are removed.
    PatchProjectLayout {
        cwd: PathBuf,
        changes: std::collections::BTreeMap<String, serde_json::Value>,
    },
}

/// The roles a run adds around its writer, each cedia's flag: a model ref, `claude-code[:<model>]`
/// or `none`; none keeps cedia's setting (`roles` in its settings).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Helpers {
    /// `--plan`: a model plans before the writer starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    /// `--review`: a model reviews the change once the done gate passes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<String>,
    /// `--advisor`: a model reads each writer turn and may leave a note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advisor: Option<String>,
    /// `--goal`: the run goes on until a judge finds this holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal: Option<String>,
}

impl Helpers {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// A selection in a file, as cedia's `InlineEditRange`: lines and columns from 1, columns in
/// UTF-16 units as the editor counts them; `end` is just past the last character, and an empty
/// selection asks for text inserted there.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub start: Position,
    pub end: Position,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub line: u32,
    pub column: u32,
}

impl Selection {
    /// `line:col-line:col`, as `cedia inline-edit --range` takes it.
    pub fn arg(&self) -> String {
        format!(
            "{}:{}-{}:{}",
            self.start.line, self.start.column, self.end.line, self.end.column
        )
    }
}

/// What the person decided about a hunk.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "decision", rename_all = "snake_case", deny_unknown_fields)]
pub enum Decision {
    Accept,
    /// Takes back an accept.
    Undo,
    /// Puts the old lines back in the thread's worktree and tells the thread why.
    Reject {
        reason: String,
    },
}

/// From the daemon to the window.
#[derive(Clone, Debug, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Notice {
    PreviewEvidence {
        thread: String,
        preview: Option<PreviewEvidence>,
    },
    ComposerDraft {
        cwd: PathBuf,
        slot: String,
        draft: Option<ComposerDraft>,
    },
    /// The first notice on every connection.
    Welcome {
        daemon: String,
        /// The cedia build the daemon runs, or why it could not be asked.
        cedia: Result<VersionInfo, String>,
        /// The daemon's own build; none from a daemon older than this field.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        build: Option<Build>,
        /// The cedia protocol the daemon was built on (the pin's schema hash), to hold against
        /// `cedia`'s; none from a daemon older than this field.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        protocol: Option<String>,
    },
    Threads {
        cwd: PathBuf,
        threads: Vec<ThreadInfo>,
    },
    TranscriptSearch {
        id: String,
        hits: Vec<TranscriptHit>,
        partial: bool,
        error: Option<String>,
    },
    /// A step before a new thread's run starts, such as creating its worktree.
    Preparing {
        cwd: PathBuf,
        step: String,
    },
    /// A prompt with no thread got one.
    Started {
        cwd: PathBuf,
        thread: String,
    },
    /// The agent pane's blocks, folded by the daemon (`cedian_agent`) from cedia's stream-json
    /// lines and, for history, its session logs. The blocks replace the view's from index
    /// `from` on; opening a thread sends them all from 0.
    Blocks {
        thread: String,
        /// The sub-thread these blocks are of, started from `thread`; none for its own.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sub: Option<String>,
        from: usize,
        blocks: Vec<Block>,
        /// Tokens in the context after the latest turn, for the header's meter.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<u64>,
        /// What the run in flight has cost so far; 0 once its receipt lands.
        run_cost: f64,
    },
    /// The streaming text or thinking block `index` grew by `append`, the only change since the
    /// last notice; the rest of the view stays as it is (spec §3.9).
    Text {
        thread: String,
        /// The sub-thread the block is of; none for the thread's own.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sub: Option<String>,
        index: usize,
        append: String,
    },
    /// The thread's history is all sent; what follows is live.
    Caught {
        thread: String,
    },
    Status {
        thread: String,
        status: Status,
    },
    Review {
        thread: String,
        review: Review,
    },
    /// The thread's line comments and code review, on open and whenever they change.
    Notes {
        thread: String,
        notes: Notes,
    },
    /// The project's memory notes, oldest first.
    Memory {
        cwd: PathBuf,
        notes: Vec<MemoryNote>,
    },
    /// The files the project's threads changed, the most recent first.
    Outputs {
        cwd: PathBuf,
        outputs: Vec<Output>,
    },
    Settings {
        path: PathBuf,
        desktop: serde_json::Value,
    },
    /// What a run can be given, when this cedia lists it: the models (`cedia models`) and the
    /// permission modes (`cedia permissions`). Sent after `Welcome`.
    Choices {
        models: Option<ModelList>,
        permissions: Option<PermissionList>,
    },
    /// `thread` was forked from `from` and its run is starting.
    Forked {
        cwd: PathBuf,
        from: String,
        thread: String,
    },
    /// `thread` is a side chat on `from`, asked for by this client (`Request::Side`).
    SideChat {
        cwd: PathBuf,
        from: String,
        thread: String,
    },
    /// The project's `/` commands: its skills and the person's.
    Commands {
        cwd: PathBuf,
        commands: Vec<CommandEntry>,
    },
    /// The project's scheduled runs (`cedia schedules`), `None` when this cedia has none, and
    /// the MCP servers in cedia's settings.
    Background {
        cwd: PathBuf,
        schedules: Option<Vec<Schedule>>,
        mcp: Vec<McpServer>,
    },
    /// The files the thread's latest turn changed; empty when it changed none.
    Turn {
        thread: String,
        files: Vec<crate::TurnFile>,
    },
    /// What `Request::Restore` moved, and what it left.
    Restored {
        cwd: PathBuf,
        thread: String,
        result: Restored,
    },
    /// What `Request::Rewind` did, or why it did not.
    Rewound {
        cwd: PathBuf,
        thread: String,
        n: u32,
        result: RewindResult,
    },
    /// The answer to `Request::Usage`, with the request's `cwd` and `since`.
    Usage {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<PathBuf>,
        since: String,
        report: Box<UsageReport>,
    },
    /// The answer to `Request::CommitDraft`.
    CommitDraft {
        thread: String,
        draft: CommitDraft,
    },
    /// The answer to `Request::Commit`.
    Committed {
        thread: String,
        result: Committed,
    },
    /// The answer to `Request::ResumeCost`: both prices, and whether they differ enough to ask
    /// the person (`cost.ask`). None when the next prompt opens a new session whatever they
    /// say, or this cedia cannot tell: the window then just sends.
    ResumeCost {
        thread: String,
        cost: Option<ResumeCost>,
    },
    /// The answer to `Request::PrCheck`.
    PrPlan {
        thread: String,
        plan: PrPlan,
    },
    /// The answer to `Request::Pr`.
    PrOpened {
        thread: String,
        result: PrOpened,
    },
    /// The person's MCP servers, and why the change asked for last was refused, if it was.
    Mcp {
        list: McpList,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        refused: Option<String>,
    },
    /// The answer to `Request::Complete`.
    Completion {
        id: String,
        completion: Completion,
    },
    /// The answer to `Request::InlineEdit`.
    InlineEdit {
        id: String,
        edit: InlineEdit,
    },
    /// cedia's model settings, none when this cedia cannot list them, and why the change asked
    /// for last was refused (or why there are none), if it was.
    CediaSettings {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        settings: Option<Box<EditableSettings>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        refused: Option<String>,
    },
    /// The answer to `Request::McpCheck`.
    McpChecked {
        check: McpCheck,
    },
    /// A run opened bridge socket `conn` to the native page of the project in `cwd` that this
    /// window holds: the window speaks to the page for it (`Request::BrowserCdp`).
    BrowserCdpOpen {
        conn: u64,
        cwd: PathBuf,
    },
    /// A DevTools message from a run for the page on bridge socket `conn`.
    BrowserCdp {
        conn: u64,
        data: String,
    },
    /// The run closed bridge socket `conn`.
    BrowserCdpClose {
        conn: u64,
    },
    /// The answer to `Request::Git` and `Request::GitAction`: the thread's folder in git, or why
    /// there is none (not a git repository).
    Git {
        thread: String,
        state: Result<GitState, String>,
        /// The action this answers, once it has finished; none for a plain read.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        after: Option<GitAction>,
        /// It fetched first (`Request::Git` `fetch`), so behind is current.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        fetched: bool,
    },
    /// The answer to `Request::PrView` and `Request::PrAct`: the thread's PR, none when its branch
    /// has none, or why it could not be read (`gh` missing or signed out).
    PrView {
        thread: String,
        view: Result<Option<PrView>, String>,
        /// It answers a `Request::PrAct`, which has finished.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        acted: bool,
    },
    /// The answer to `Request::Prs`, or why there is none (`gh` missing or signed out, or no
    /// GitHub remote).
    Prs {
        cwd: PathBuf,
        list: Result<PrList, String>,
    },
    /// The answer to `Request::Issues`, or why there is none (`gh` missing or signed out, or no
    /// GitHub remote).
    Issues {
        cwd: PathBuf,
        filter: IssueFilter,
        list: Result<Vec<IssueSummary>, String>,
    },
    /// The answer to `Request::Issue`, `Request::IssueAct` and `Request::NewIssue`: the issue as
    /// it stands, read again after an action. `number` is none when a new issue was not opened.
    Issue {
        cwd: PathBuf,
        number: Option<u64>,
        view: Result<IssueView, String>,
        /// It answers an action (or a new issue) that `gh` did.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        acted: bool,
        /// Why the action failed; the view is still the issue as it stands.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        failed: Option<String>,
    },
    /// The answer to `Request::PrLog`.
    PrLog {
        thread: String,
        run: String,
        log: String,
    },
    /// The thread was not archived: its worktree has uncommitted changes in `files`, which go
    /// when the worktree is removed after archive (spec §8.4). The window asks Archive anyway?
    ArchiveGuard {
        cwd: PathBuf,
        thread: String,
        files: Vec<String>,
    },
    /// A chat carried over to another project (`Request::AllowProject` with `carry`): `thread`
    /// of `cwd` is archived and goes on as `to_thread` in the project of `to`, which the
    /// window opens.
    Carried {
        cwd: PathBuf,
        thread: String,
        to: PathBuf,
        to_thread: String,
    },
    /// An ask that failed, and why. `thread`: the thread it was about, so the agent pane shows
    /// it only there; `settings`: the settings window asked, so it shows there and not in the
    /// pane (spec §8.4: inline where it happened).
    Error {
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thread: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        settings: bool,
    },
}

/// Writes one message and its newline, then flushes.
pub fn write_message<T: Serialize>(out: &mut impl Write, message: &T) -> anyhow::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    out.write_all(&line)?;
    out.flush()?;
    Ok(())
}

/// The next message, or `None` at the end of the stream.
pub fn read_message<T: DeserializeOwned>(input: &mut impl BufRead) -> anyhow::Result<Option<T>> {
    let mut line = String::new();
    if input.read_line(&mut line)? == 0 {
        return Ok(None);
    }
    Ok(Some(serde_json::from_str(&line)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        let request = Request::Prompt {
            cwd: "/repo".into(),
            text: "fix it".into(),
            thread: None,
            worktree: false,
            profile: None,
            model: None,
            permission: None,
            effort: None,
            helpers: Helpers::default(),
            images: Vec::new(),
            cold_resume: None,
        };
        let mut buffer = Vec::new();
        write_message(&mut buffer, &request).expect("write");
        assert_eq!(
            String::from_utf8_lossy(&buffer),
            "{\"op\":\"prompt\",\"cwd\":\"/repo\",\"text\":\"fix it\",\"thread\":null,\"worktree\":false}\n"
        );
        let back: Request = read_message(&mut buffer.as_slice())
            .expect("read")
            .expect("one");
        assert_eq!(back, request);
    }
}
