//! A thread folded from its append-only file, as cedia folds it (`foldThread` in cedia's
//! `src/core/project/threads.ts`).

use std::path::{Path, PathBuf};

use anyhow::Context as _;
use cedian_protocol::{Rating, ThreadEvent, ThreadState, TodoState};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ThreadSummary {
    pub id: String,
    pub title: String,
    pub task: String,
    /// cedia's last state. A run that died leaves `working`.
    pub state: ThreadState,
    pub result: Option<String>,
    /// The thread that spawned this one as a sub-thread.
    pub parent: Option<String>,
    /// The thread that opened this one with `open_thread` (the project's coordinator), for a
    /// client to run: it waits `queued` until its first run.
    #[serde(default)]
    pub by: Option<String>,
    /// The profile its runs take unless another is named.
    #[serde(default)]
    pub profile: Option<String>,
    /// The workspace root it works in, when `open_thread` named one other than the primary
    /// (a multi-repo project, `desktop.roots`).
    #[serde(default)]
    pub root: Option<String>,
    /// The writer's latest list of steps, whole: the thread's progress.
    #[serde(default)]
    pub todo: Vec<Step>,
    pub archived: bool,
    /// A side chat (`cedia threads fork <id> end --side`): the window that asked shows it and
    /// throws it away, so a thread list leaves it out.
    #[serde(default)]
    pub side: bool,
    pub sessions: Vec<SessionRef>,
    pub messages: Vec<ThreadMessage>,
    /// Messages no session has been shown yet.
    pub pending: Vec<String>,
    /// What the thread asked the person, while it waits in `asking` for the answer.
    #[serde(default)]
    pub question: Option<ThreadQuestion>,
    /// The person's latest 👍 or 👎 on the thread (`cedia threads rate`).
    #[serde(default)]
    pub rating: Option<Rating>,
    /// Sessions a rewind dropped (`cedia rewind`): their logs stay, but they are no longer the
    /// thread's conversation, so they are not in `sessions`.
    #[serde(default)]
    pub rewound: Vec<String>,
    /// The latest run that changed files: the shadow-git trees before its first write and
    /// after its last, what `cedia threads diff|undo|redo` call the thread's turn.
    #[serde(default)]
    pub last_turn: Option<ThreadTurn>,
    /// The thread's runs in order, each with the prompt that started it: where a fork for
    /// edit and resend goes back to (`cedia threads fork`). A rewind's dropped runs are not
    /// here.
    #[serde(default)]
    pub runs: Vec<RunRef>,
    pub updated_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct RunRef {
    pub id: String,
    pub prompt: String,
    /// What the run ran under (`cedia --permission`); none from a cedia that did not record it.
    #[serde(default)]
    pub permission: Option<String>,
}

/// One step of a thread's todo list.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct Step {
    pub text: String,
    pub state: TodoState,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ThreadTurn {
    pub cwd: String,
    pub before: String,
    pub after: String,
    pub sessions: Vec<String>,
    pub at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ThreadQuestion {
    pub question: String,
    /// Two to four choices, the recommended one first; none for a free answer.
    pub options: Vec<String>,
    /// What cedia's `add_project` asks the desktop to do if the person allows it; the options
    /// are then Allow and Deny.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<ProjectAsk>,
}

/// cedia's `ProjectRequest`: add `path` as one of the person's projects, made first (with
/// `git init`) when `create`, and carry the asking chat over to it when `carry`. `why` is the
/// writer's reason. cedia checked the path when the call ran; the daemon checks it again before
/// it acts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ProjectAsk {
    pub path: String,
    pub create: bool,
    pub carry: bool,
    pub why: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct SessionRef {
    pub session_id: String,
    pub model: String,
    /// The session's role: `code` for the writer, else a helper such as `triage`, `explore` or `goal`.
    #[serde(default)]
    pub role: String,
    pub path: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
pub struct ThreadMessage {
    pub id: String,
    pub from: String,
    pub text: String,
    pub at: String,
}

impl ThreadSummary {
    /// The model the thread's writer ran on last (a session whose role is `code`, or none from
    /// an older cedia), as the cedia ref it was given.
    pub fn writer_model(&self) -> Option<&str> {
        self.sessions
            .iter()
            .rev()
            .find(|s| s.role.is_empty() || s.role == "code")
            .map(|s| s.model.as_str())
    }

    /// The permission the thread's latest run had that named one.
    pub fn last_permission(&self) -> Option<String> {
        self.runs
            .iter()
            .rev()
            .find_map(|run| run.permission.clone())
    }
}

/// The model a thread opened by `by` (the coordinator, or any thread with `open_thread`) runs
/// on: its opener's writer model, so the model the person picked in the project chat reaches
/// the threads it opens. None when the opener is not among `threads` or never ran.
pub fn opener_model(threads: &[ThreadSummary], by: Option<&str>) -> Option<String> {
    let by = by?;
    threads
        .iter()
        .find(|t| t.id == by)?
        .writer_model()
        .map(str::to_string)
}

pub fn threads_dir(home: &Path, slug: &str) -> PathBuf {
    home.join("projects").join(slug).join("threads")
}

pub fn fold(id: &str, events: &[ThreadEvent]) -> ThreadSummary {
    let mut thread = ThreadSummary {
        id: id.to_owned(),
        title: id.to_owned(),
        task: String::new(),
        state: ThreadState::Working,
        result: None,
        parent: None,
        by: None,
        profile: None,
        root: None,
        todo: Vec::new(),
        archived: false,
        side: false,
        sessions: Vec::new(),
        messages: Vec::new(),
        pending: Vec::new(),
        question: None,
        rating: None,
        rewound: Vec::new(),
        last_turn: None,
        runs: Vec::new(),
        updated_at: String::new(),
    };
    let mut delivered = std::collections::HashSet::new();
    let mut unsent = std::collections::HashSet::new();
    let mut opened = false;
    let (live, dropped) = rewound(events);
    for event in &dropped {
        if let ThreadEvent::Session { session_id, .. } = event
            && !thread.rewound.contains(session_id)
        {
            thread.rewound.push(session_id.clone());
        }
    }
    for event in live {
        match event {
            ThreadEvent::Open {
                title,
                task,
                parent,
                by,
                profile,
                root,
                side,
                at,
                ..
            } if !opened => {
                thread.side = side.unwrap_or(false);
                opened = true;
                thread.title = title.clone();
                thread.task = task.clone();
                thread.parent = parent.clone();
                thread.by = by.clone();
                thread.profile = profile.clone();
                thread.root = root.clone();
                if by.is_some() {
                    thread.state = ThreadState::Queued;
                }
                thread.updated_at = at.clone();
            }
            ThreadEvent::Open { at, .. } => thread.updated_at = at.clone(),
            ThreadEvent::Session {
                session_id,
                model,
                role,
                path,
                at,
                ..
            } => {
                thread.sessions.push(SessionRef {
                    session_id: session_id.clone(),
                    model: model.clone(),
                    role: role.clone(),
                    path: path.clone(),
                });
                thread.updated_at = at.clone();
            }
            ThreadEvent::Message {
                id, from, text, at, ..
            } => {
                thread.messages.push(ThreadMessage {
                    id: id.clone(),
                    from: from.clone(),
                    text: text.clone(),
                    at: at.clone(),
                });
                thread.updated_at = at.clone();
            }
            ThreadEvent::Delivered { ids, at, .. } => {
                delivered.extend(ids.iter().cloned());
                thread.updated_at = at.clone();
            }
            ThreadEvent::Unsend { ids, at, .. } => {
                unsent.extend(ids.iter().cloned());
                thread.updated_at = at.clone();
            }
            ThreadEvent::Question {
                question,
                options,
                request,
                at,
                ..
            } => {
                thread.question = Some(ThreadQuestion {
                    question: question.clone(),
                    options: options.clone(),
                    request: request
                        .as_ref()
                        .filter(|r| r.kind == "project")
                        .map(|r| ProjectAsk {
                            path: r.path.clone(),
                            create: r.create,
                            carry: r.carry,
                            why: r.why.clone(),
                        }),
                });
                thread.updated_at = at.clone();
            }
            ThreadEvent::State {
                state, result, at, ..
            } => {
                thread.state = *state;
                if *state != ThreadState::Asking {
                    thread.question = None;
                }
                if result.is_some() {
                    thread.result = result.clone();
                }
                thread.updated_at = at.clone();
            }
            ThreadEvent::Archived { archived, at, .. } => {
                thread.archived = *archived;
                thread.updated_at = at.clone();
            }
            ThreadEvent::Title { title, .. } => thread.title = title.clone(),
            ThreadEvent::Rate { rating, at, .. } => {
                thread.rating = Some(*rating);
                thread.updated_at = at.clone();
            }
            // cedia's judge of whether a run helped, read from the follow-up; the window shows the
            // person's own rating, not this.
            ThreadEvent::Satisfaction { .. } => {}
            ThreadEvent::Turn {
                cwd,
                before,
                after,
                sessions,
                at,
                ..
            } => {
                thread.last_turn = Some(ThreadTurn {
                    cwd: cwd.clone(),
                    before: before.clone(),
                    after: after.clone(),
                    sessions: sessions.clone(),
                    at: at.clone(),
                });
                thread.updated_at = at.clone();
            }
            ThreadEvent::Todo { items, at, .. } => {
                thread.todo = items
                    .iter()
                    .map(|item| Step {
                        text: item.text.clone(),
                        state: item.state,
                    })
                    .collect();
                thread.updated_at = at.clone();
            }
            ThreadEvent::Run {
                id,
                prompt,
                permission,
                at,
                ..
            } => {
                thread.runs.push(RunRef {
                    id: id.clone(),
                    prompt: prompt.clone(),
                    permission: permission.as_ref().map(|p| p.to_string()),
                });
                if thread.state == ThreadState::Queued {
                    thread.state = ThreadState::Working;
                }
                thread.updated_at = at.clone();
            }
            ThreadEvent::Handoff { at, .. } | ThreadEvent::Rewind { at, .. } => {
                thread.updated_at = at.clone()
            }
        }
    }
    // The last line's time, as cedia has it, whether or not the fold reads that line.
    if let Some(at) = events.last().map(at_of) {
        thread.updated_at = at.to_owned();
    }
    // A message taken back stays when a session had already been shown it: the model saw it.
    thread
        .messages
        .retain(|m| !unsent.contains(&m.id) || delivered.contains(&m.id));
    thread.pending = thread
        .messages
        .iter()
        .filter(|m| !delivered.contains(&m.id))
        .map(|m| m.id.clone())
        .collect();
    thread
}

/// The events a fold reads after each rewind, and the ones it dropped, as cedia's `rewound`:
/// a rewind drops the events from the run it goes back to up to itself, except messages,
/// unsends, ratings, archiving and renaming, which are not the conversation's, and so does anything a
/// dropped run writes later. A rewind to a run that is not there changes nothing.
fn rewound(events: &[ThreadEvent]) -> (Vec<&ThreadEvent>, Vec<&ThreadEvent>) {
    let keep = |e: &ThreadEvent| {
        matches!(
            e,
            ThreadEvent::Message { .. }
                | ThreadEvent::Unsend { .. }
                | ThreadEvent::Rate { .. }
                | ThreadEvent::Satisfaction { .. }
                | ThreadEvent::Archived { .. }
                | ThreadEvent::Title { .. }
        )
    };
    let mut live: Vec<&ThreadEvent> = Vec::new();
    let mut dropped = Vec::new();
    let mut dropped_runs = std::collections::HashSet::new();
    for event in events {
        let ThreadEvent::Rewind { run, .. } = event else {
            if run_of(event).is_some_and(|r| dropped_runs.contains(r)) && !keep(event) {
                dropped.push(event);
            } else {
                live.push(event);
            }
            continue;
        };
        let Some(from) = live
            .iter()
            .position(|e| matches!(e, ThreadEvent::Run { id, .. } if id == run))
        else {
            continue;
        };
        let tail = live.split_off(from);
        for e in tail {
            if let ThreadEvent::Run { id, .. } = e {
                dropped_runs.insert(id.as_str());
            }
            if keep(e) {
                live.push(e);
            } else {
                dropped.push(e);
            }
        }
        live.push(event);
    }
    (live, dropped)
}

/// The run that wrote the event, when cedia tagged it.
fn run_of(event: &ThreadEvent) -> Option<&str> {
    match event {
        ThreadEvent::Open { run, .. }
        | ThreadEvent::Session { run, .. }
        | ThreadEvent::Handoff { run, .. }
        | ThreadEvent::Message { run, .. }
        | ThreadEvent::Delivered { run, .. }
        | ThreadEvent::Unsend { run, .. }
        | ThreadEvent::Rate { run, .. }
        | ThreadEvent::Satisfaction { run, .. }
        | ThreadEvent::Question { run, .. }
        | ThreadEvent::State { run, .. }
        | ThreadEvent::Turn { run, .. }
        | ThreadEvent::Todo { run, .. }
        | ThreadEvent::Run { run, .. }
        | ThreadEvent::Archived { run, .. }
        | ThreadEvent::Title { run, .. } => run.as_deref(),
        ThreadEvent::Rewind { .. } => None,
    }
}

fn at_of(event: &ThreadEvent) -> &str {
    match event {
        ThreadEvent::Open { at, .. }
        | ThreadEvent::Session { at, .. }
        | ThreadEvent::Handoff { at, .. }
        | ThreadEvent::Message { at, .. }
        | ThreadEvent::Delivered { at, .. }
        | ThreadEvent::Unsend { at, .. }
        | ThreadEvent::Rate { at, .. }
        | ThreadEvent::Satisfaction { at, .. }
        | ThreadEvent::Question { at, .. }
        | ThreadEvent::State { at, .. }
        | ThreadEvent::Turn { at, .. }
        | ThreadEvent::Todo { at, .. }
        | ThreadEvent::Run { at, .. }
        | ThreadEvent::Rewind { at, .. }
        | ThreadEvent::Archived { at, .. }
        | ThreadEvent::Title { at, .. } => at,
    }
}

/// One thread. A line that does not decode (the last one may be mid-write) is skipped.
pub fn read_thread(dir: &Path, id: &str) -> anyhow::Result<ThreadSummary> {
    let path = dir.join(format!("{id}.jsonl"));
    let text =
        std::fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?;
    let mut events = Vec::new();
    for (n, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<ThreadEvent>(line) {
            Ok(event) => events.push(event),
            Err(error) => log::warn!("{} line {}: {error}", path.display(), n + 1),
        }
    }
    Ok(fold(id, &events))
}

/// The project's threads, most recently changed first. No directory means no threads yet.
pub fn list_threads(dir: &Path) -> anyhow::Result<Vec<ThreadSummary>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).with_context(|| format!("listing {}", dir.display())),
    };
    let mut threads = Vec::new();
    for entry in entries {
        let path = entry?.path();
        let Some(id) = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_suffix(".jsonl"))
        else {
            continue;
        };
        match read_thread_cached(dir, id, &path) {
            Ok(thread) => threads.push(thread),
            Err(error) => log::warn!("{error:#}"),
        }
    }
    threads.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(threads)
}

/// A thread file's size and change time when it was last read, and what it said.
type Cached = (u64, Option<std::time::SystemTime>, ThreadSummary);

/// [`read_thread`], reusing the last read while the file's size and change time are the same:
/// the list is read again on every change to any thread, and a project with many long threads
/// otherwise parses every line of every file each time.
fn read_thread_cached(dir: &Path, id: &str, path: &Path) -> anyhow::Result<ThreadSummary> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<PathBuf, Cached>>,
    > = std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    let meta = std::fs::metadata(path).ok();
    let key = meta.as_ref().map(|m| (m.len(), m.modified().ok()));
    if let Some((len, modified)) = key
        && let Some((l, m, thread)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(path)
        && *l == len
        && *m == modified
        && modified.is_some()
    {
        return Ok(thread.clone());
    }
    let thread = read_thread(dir, id)?;
    if let Some((len, modified)) = key {
        cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(path.to_path_buf(), (len, modified, thread.clone()));
    }
    Ok(thread)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(lines: &[&str]) -> Vec<ThreadEvent> {
        lines
            .iter()
            .map(|l| serde_json::from_str(l).expect("event"))
            .collect()
    }

    #[test]
    fn a_rename_is_the_title_and_a_rewind_keeps_it() {
        let events = events(&[
            r#"{"kind":"open","title":"Fix the login bug","task":"t","at":"1"}"#,
            r#"{"kind":"run","id":"r1","prompt":"a","cwd":"/r","at":"2"}"#,
            r#"{"kind":"state","state":"done","at":"3","run":"r1"}"#,
            r#"{"kind":"title","title":"Login redirect","at":"4"}"#,
            r#"{"kind":"rewind","run":"r1","at":"5"}"#,
        ]);
        let thread = fold("t-1", &events);
        assert_eq!(thread.title, "Login redirect", "a rewind keeps it");
    }

    #[test]
    fn runs_keep_their_permission_and_sessions_their_role() {
        let events = events(&[
            r#"{"kind":"open","title":"t","task":"t","at":"1"}"#,
            r#"{"kind":"run","id":"r1","prompt":"a","cwd":"/r","permission":"workspace","at":"2"}"#,
            r#"{"kind":"session","sessionId":"s0","model":"cheap","role":"triage","why":"start","at":"3","run":"r1"}"#,
            r#"{"kind":"session","sessionId":"s1","model":"opus","role":"code","why":"start","at":"4","run":"r1"}"#,
            r#"{"kind":"run","id":"r2","prompt":"b","cwd":"/r","at":"5"}"#,
        ]);
        let thread = fold("t-1", &events);
        let permissions: Vec<_> = thread
            .runs
            .iter()
            .map(|r| r.permission.as_deref())
            .collect();
        assert_eq!(
            permissions,
            [Some("workspace"), None],
            "an older cedia records none"
        );
        let roles: Vec<_> = thread.sessions.iter().map(|s| s.role.as_str()).collect();
        assert_eq!(roles, ["triage", "code"]);
        assert_eq!(thread.writer_model(), Some("opus"), "not the triage model");
        let opened = fold(
            "t-2",
            &self::events(&[r#"{"kind":"open","title":"u","task":"u","by":"t-1","at":"6"}"#]),
        );
        assert_eq!(opened.by.as_deref(), Some("t-1"));
        assert!(!opened.side);
        let side = fold(
            "t-3",
            &self::events(&[
                r#"{"kind":"open","title":"side chat: u","task":"u","side":true,"forkOf":{"thread":"t-2"},"at":"7"}"#,
            ]),
        );
        assert!(side.side, "a side chat says so");
        let threads = [thread, opened.clone()];
        assert_eq!(
            opener_model(&threads, opened.by.as_deref()).as_deref(),
            Some("opus")
        );
        assert_eq!(opener_model(&threads, Some("gone")), None);
        assert_eq!(opener_model(&threads, None), None);
    }

    #[test]
    fn a_rewind_drops_the_runs_it_goes_back_over_but_not_the_messages() {
        let events = events(&[
            r#"{"kind":"open","title":"t","task":"t","at":"1"}"#,
            r#"{"kind":"run","id":"r1","prompt":"a","cwd":"/r","at":"2"}"#,
            r#"{"kind":"session","sessionId":"s1","model":"m","role":"code","why":"start","at":"3","run":"r1"}"#,
            r#"{"kind":"state","state":"done","result":"one","at":"4","run":"r1"}"#,
            r#"{"kind":"run","id":"r2","prompt":"b","cwd":"/r","at":"5"}"#,
            r#"{"kind":"session","sessionId":"s2","model":"m","role":"code","why":"resume","at":"6","run":"r2"}"#,
            r#"{"kind":"message","id":"m1","from":"user","text":"hi","at":"7","run":"r2"}"#,
            r#"{"kind":"rewind","run":"r2","at":"8"}"#,
            // A dropped run that was still going writes its end after the rewind.
            r#"{"kind":"state","state":"failed","result":"two","at":"9","run":"r2"}"#,
        ]);
        let thread = fold("t-1", &events);
        assert_eq!(thread.state, ThreadState::Done);
        assert_eq!(thread.result.as_deref(), Some("one"));
        assert_eq!(
            thread
                .sessions
                .iter()
                .map(|s| s.session_id.as_str())
                .collect::<Vec<_>>(),
            ["s1"]
        );
        assert_eq!(thread.rewound, ["s2"]);
        assert_eq!(
            thread.runs,
            [RunRef {
                id: "r1".into(),
                prompt: "a".into(),
                permission: None,
            }]
        );
        assert_eq!(thread.messages.len(), 1);
        assert_eq!(thread.pending, ["m1"]);
        assert_eq!(thread.updated_at, "9");
        // A rewind to a run an earlier rewind dropped changes nothing.
        let mut again = events.clone();
        again.push(
            serde_json::from_str(r#"{"kind":"rewind","run":"r2","at":"10"}"#).expect("event"),
        );
        assert_eq!(fold("t-1", &again).sessions, thread.sessions);
    }

    #[test]
    fn an_opened_thread_waits_queued_until_its_first_run_and_keeps_its_todo() {
        let opened = [
            r#"{"kind":"open","title":"t","task":"t","by":"t-0","profile":"code","at":"1"}"#,
            r#"{"kind":"run","id":"r1","prompt":"t","cwd":"/r","at":"2"}"#,
            r#"{"kind":"todo","items":[{"text":"read","state":"done"},{"text":"fix","state":"doing"}],"at":"3"}"#,
        ];
        let queued = fold("t-1", &events(&opened[..1]));
        assert_eq!(queued.state, ThreadState::Queued);
        assert_eq!(queued.by.as_deref(), Some("t-0"));
        assert_eq!(queued.profile.as_deref(), Some("code"));
        let running = fold("t-1", &events(&opened));
        assert_eq!(running.state, ThreadState::Working);
        assert_eq!(
            running.todo,
            [
                Step {
                    text: "read".into(),
                    state: TodoState::Done
                },
                Step {
                    text: "fix".into(),
                    state: TodoState::Doing
                },
            ]
        );
        // A thread nobody opened for someone else starts working, as before.
        let own = fold(
            "t-2",
            &events(&[r#"{"kind":"open","title":"t","task":"t","at":"1"}"#]),
        );
        assert_eq!(own.state, ThreadState::Working);
    }

    #[test]
    fn a_message_taken_back_after_a_session_saw_it_stays() {
        let events = events(&[
            r#"{"kind":"open","title":"t","task":"t","at":"1"}"#,
            r#"{"kind":"message","id":"m1","from":"user","text":"a","at":"2"}"#,
            r#"{"kind":"message","id":"m2","from":"user","text":"b","at":"3"}"#,
            r#"{"kind":"delivered","ids":["m1"],"sessionId":"s1","at":"4"}"#,
            r#"{"kind":"unsend","ids":["m1","m2"],"at":"5"}"#,
        ]);
        let thread = fold("t-1", &events);
        assert_eq!(
            thread
                .messages
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["m1"]
        );
        assert!(thread.pending.is_empty());
    }
}

#[cfg(test)]
mod cache_tests {
    use super::*;

    #[test]
    fn the_list_sees_a_thread_change_after_reading_it_once() {
        let dir = std::env::temp_dir().join(format!("cedian-list-cache-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("t-1.jsonl");
        std::fs::write(
            &file,
            "{\"kind\":\"open\",\"title\":\"One\",\"task\":\"t\",\"at\":\"1\"}\n",
        )
        .unwrap();
        assert_eq!(list_threads(&dir).unwrap()[0].title, "One");
        assert_eq!(
            list_threads(&dir).unwrap()[0].title,
            "One",
            "read from the cache"
        );
        let mut text = std::fs::read_to_string(&file).unwrap();
        text.push_str("{\"kind\":\"title\",\"title\":\"Two\",\"at\":\"2\"}\n");
        std::fs::write(&file, text).unwrap();
        assert_eq!(list_threads(&dir).unwrap()[0].title, "Two");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod queue_properties {
    use super::*;

    /// Every history of up to 5 events over two messages (sent, shown to a session, taken back):
    /// the queue holds only messages the thread kept, none a session was shown, in the order sent;
    /// a message a session was shown is never taken back (the model saw it).
    #[test]
    fn every_short_history_keeps_a_consistent_queue() {
        let kinds = [
            r#"{"kind":"message","id":"m1","from":"user","text":"a","at":"1"}"#,
            r#"{"kind":"message","id":"m2","from":"user","text":"b","at":"1"}"#,
            r#"{"kind":"delivered","ids":["m1"],"sessionId":"s","at":"1"}"#,
            r#"{"kind":"delivered","ids":["m2"],"sessionId":"s","at":"1"}"#,
            r#"{"kind":"unsend","ids":["m1"],"at":"1"}"#,
            r#"{"kind":"unsend","ids":["m2"],"at":"1"}"#,
        ];
        let open = r#"{"kind":"open","title":"t","task":"t","at":"0"}"#;
        let mut checked = 0;
        for len in 0..=5u32 {
            for n in 0..kinds.len().pow(len) {
                let mut lines = vec![open];
                let mut k = n;
                for _ in 0..len {
                    lines.push(kinds[k % kinds.len()]);
                    k /= kinds.len();
                }
                // cedia writes each message once, under a new id (`threads send`); a file with an
                // id twice shows it twice, in cedia's fold as in this one, so such files are left out.
                if ["m1", "m2"].iter().any(|id| {
                    lines
                        .iter()
                        .filter(|l| l.contains("\"message\"") && l.contains(&format!("\"{id}\"")))
                        .count()
                        > 1
                }) {
                    checked += 1;
                    continue;
                }
                let events: Vec<ThreadEvent> = lines
                    .iter()
                    .map(|l| serde_json::from_str(l).expect("event"))
                    .collect();
                let thread = fold("t-1", &events);
                let has = |kind: &str, id: &str| {
                    lines
                        .iter()
                        .any(|l| l.contains(kind) && l.contains(&format!("\"{id}\"")))
                };
                let ids: Vec<&str> = thread.messages.iter().map(|m| m.id.as_str()).collect();
                for id in ["m1", "m2"] {
                    let sent = has("\"message\"", id);
                    let shown = has("\"delivered\"", id);
                    let taken = has("\"unsend\"", id);
                    let kept = ids.contains(&id);
                    let waiting = thread.pending.iter().any(|p| p == id);
                    assert!(!waiting || kept, "{lines:?}: {id} waits but is not kept");
                    assert!(
                        !(waiting && shown),
                        "{lines:?}: {id} waits though a session was shown it"
                    );
                    if sent {
                        assert_eq!(kept, !taken || shown, "{lines:?}: {id}");
                    }
                }
                // In the order sent, each once.
                let mut sorted = ids.clone();
                sorted.dedup();
                assert_eq!(sorted.len(), ids.len(), "{lines:?}");
                checked += 1;
            }
        }
        assert_eq!(checked, 1 + 6 + 36 + 216 + 1296 + 7776);
    }
}
