//! Runs the daemon on a socket in a temporary directory against a fake cedia that plays
//! cedia's recorded fixtures, and talks to it as a window does.

use std::{
    collections::HashMap,
    io::BufReader,
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    time::Duration,
};

use cedian_daemon::{Cedia, Config, serve};
use cedian_protocol::{RewindResult, fixtures_dir};
use cedian_wire::{
    CommentState, Decision, HunkState, Notice, Request, Status, read_message, write_message,
};

struct Harness {
    _dir: tempfile::TempDir,
    socket: PathBuf,
    home: PathBuf,
    cwd: PathBuf,
    threads: PathBuf,
    /// The fixture's stream folded into the agent pane's blocks, as JSON.
    blocks: Vec<serde_json::Value>,
    /// The daemon's wire recording (`CEDIAN_WIRE_RECORD`).
    record: PathBuf,
}

fn start(fixture: &str) -> Harness {
    start_with(fixture, "")
}

/// `caps`: capabilities the fake cedia adds to its version, as JSON strings with commas.
fn start_with(fixture: &str, caps: &str) -> Harness {
    start_with_env(fixture, caps, [])
}

fn start_with_env<const N: usize>(fixture: &str, caps: &str, more: [(&str, String); N]) -> Harness {
    let dir = tempfile::tempdir().expect("tempdir");
    let home = dir.path().join("home");
    // Canonical, as the window passes it: macOS's temp dir is under the /var -> /private/var
    // symlink, and a worktree's project key is taken from its real path.
    let cwd = dir.path().canonicalize().expect("tempdir").join("repo");
    std::fs::create_dir_all(&cwd).expect("repo");
    let slug = cedian_index::project_key(&cwd);
    let threads = cedian_index::threads_dir(&home, &slug);
    let fixture = fixtures_dir().join(fixture);
    let stream = std::fs::read_to_string(fixture.join("stream.jsonl")).expect("stream");
    let env = HashMap::from([
        ("PATH".to_owned(), std::env::var("PATH").unwrap_or_default()),
        ("CEDIA_HOME".to_owned(), home.display().to_string()),
        ("FAKE_FIXTURE".to_owned(), fixture.display().to_string()),
        ("FAKE_THREADS".to_owned(), threads.display().to_string()),
        ("FAKE_CAPS".to_owned(), caps.to_owned()),
        (
            "CEDIAN_GH".to_owned(),
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fake/gh")
                .display()
                .to_string(),
        ),
        (
            "FAKE_SESSIONS".to_owned(),
            home.join("sessions").join(&slug).display().to_string(),
        ),
    ]);
    let env = env
        .into_iter()
        .chain(more.into_iter().map(|(k, v)| (k.to_owned(), v)))
        .collect();
    let socket = dir.path().join("state/daemon.sock");
    let record = dir.path().join("wire.jsonl");
    let config = Config {
        socket: socket.clone(),
        cedia: Cedia {
            bin: Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake/cedia"),
            env,
        },
        home: home.clone(),
        record: Some(record.clone()),
    };
    std::thread::spawn(move || serve(config).expect("serve"));
    for _ in 0..100 {
        if UnixStream::connect(&socket).is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Harness {
        _dir: dir,
        socket,
        home,
        cwd,
        threads,
        blocks: fold(&stream),
        record,
    }
}

/// A stream folded the way the daemon folds it, each block as the window reads it.
fn fold(stream: &str) -> Vec<serde_json::Value> {
    let mut transcript = cedian_agent::Transcript::default();
    for line in stream.lines().filter(|l| !l.trim().is_empty()) {
        transcript.apply(&cedian_protocol::Line::parse(line).expect("fixture line"));
    }
    transcript
        .blocks()
        .iter()
        .map(|b| serde_json::to_value(b).expect("block"))
        .collect()
}

struct Window {
    writer: UnixStream,
    reader: BufReader<UnixStream>,
    /// The models and modes the daemon sent after its welcome.
    choices: Notice,
}

impl Window {
    fn connect(harness: &Harness) -> Self {
        let stream = UnixStream::connect(&harness.socket).expect("connect");
        stream
            .set_read_timeout(Some(Duration::from_secs(20)))
            .expect("timeout");
        let mut reader = BufReader::new(stream.try_clone().expect("clone"));
        let mut next = || read_message(&mut reader).expect("read").expect("a notice");
        match next() {
            Notice::Welcome {
                cedia, protocol, ..
            } => {
                assert_eq!(cedia.expect("fake version").version, "0.0.0-fake");
                // The pin's hash, for the window to hold against cedia's.
                assert_eq!(
                    protocol.as_deref(),
                    Some(cedian_protocol::PROTOCOL_HASH.trim())
                );
            }
            other => panic!("expected welcome, got {other:?}"),
        }
        let choices = next();
        Self {
            writer: stream,
            reader,
            choices,
        }
    }

    fn ask(&mut self, request: Request) {
        write_message(&mut self.writer, &request).expect("write");
    }

    fn next(&mut self) -> Notice {
        read_message(&mut self.reader)
            .expect("read")
            .expect("a notice")
    }

    /// Notices until one matches, with the thread's own blocks as the notices on the way
    /// left them.
    fn until(&mut self, done: impl Fn(&Notice) -> bool) -> (Vec<serde_json::Value>, Vec<Notice>) {
        let mut view = Vec::new();
        let mut seen = Vec::new();
        loop {
            let notice = self.next();
            if let Notice::Blocks {
                sub: None,
                from,
                blocks,
                ..
            } = &notice
            {
                view.truncate(*from);
                view.extend(
                    blocks
                        .iter()
                        .map(|b| serde_json::to_value(b).expect("block")),
                );
            }
            if let Notice::Text {
                sub: None,
                index,
                append,
                ..
            } = &notice
            {
                grow(&mut view, *index, append);
            }
            let stop = done(&notice);
            seen.push(notice);
            if stop {
                return (view, seen);
            }
        }
    }
}

/// A text notice applied as the window applies it: the block's text grows. A block from before
/// this `until` began is not in its view.
fn grow(view: &mut [serde_json::Value], index: usize, append: &str) {
    if index >= view.len() {
        return;
    }
    let text = view[index]["text"]
        .as_str()
        .expect("a text block")
        .to_owned()
        + append;
    view[index]["text"] = serde_json::json!(text);
}

fn status_is(want: Status) -> impl Fn(&Notice) -> bool {
    move |notice| matches!(notice, Notice::Status { status, .. } if *status == want)
}

#[test]
fn a_cedia_without_the_lists_sends_no_choices() {
    let harness = start("edit-and-check");
    let window = Window::connect(&harness);
    assert!(
        matches!(
            window.choices,
            Notice::Choices {
                models: None,
                permissions: None
            }
        ),
        "{:?}",
        window.choices
    );
}

#[test]
fn the_window_gets_cedias_models_and_modes() {
    let harness = start_with("edit-and-check", "\"models\",\"permissions\"");
    let window = Window::connect(&harness);
    let Notice::Choices {
        models: Some(models),
        permissions: Some(permissions),
    } = &window.choices
    else {
        panic!("{:?}", window.choices)
    };
    assert_eq!(models.default, "faux/a");
    assert_eq!(models.models.len(), 2);
    assert_eq!(models.models[1].reason.as_deref(), Some("no key"));
    assert_eq!(permissions.modes.len(), 2);
    assert_eq!(permissions.default.to_string(), "read-only");
}

#[test]
fn the_settings_window_gets_the_models_again() {
    let harness = start_with("edit-and-check", "\"models\",\"permissions\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::Settings);
    assert!(matches!(window.next(), Notice::Settings { .. }));
    match window.next() {
        Notice::Choices {
            models: Some(models),
            ..
        } => assert_eq!(models.default, "faux/a"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn the_window_gets_the_projects_commands() {
    let harness = start_with("edit-and-check", "\"commands\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::Commands {
        cwd: harness.cwd.clone(),
    });
    match window.next() {
        Notice::Commands { cwd, commands } => {
            assert_eq!(cwd, harness.cwd);
            assert_eq!(commands.len(), 1);
            assert_eq!(commands[0].name, "repo-review");
            assert_eq!(commands[0].argument_hint.as_deref(), Some("<pr>"));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn the_window_gets_the_projects_memory_and_outputs() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    let memory = harness.threads.with_file_name("memory.jsonl");
    std::fs::create_dir_all(&harness.threads).expect("project dir");
    std::fs::write(
        &memory,
        concat!(
            r#"{"kind":"note","id":"a1","text":"f.txt is the fixture","from":"user","at":"2026-10-22T09:00:00Z"}"#,
            "\n",
            r#"{"kind":"note","id":"b2","text":"stale","from":"s-1","at":"2026-10-22T09:01:00Z"}"#,
            "\n",
            r#"{"kind":"forget","id":"b2","at":"2026-10-22T09:02:00Z"}"#,
            "\n",
        ),
    )
    .expect("memory");
    window.ask(Request::Memory {
        cwd: harness.cwd.clone(),
    });
    match window.next() {
        Notice::Memory { cwd, notes } => {
            assert_eq!(cwd, harness.cwd);
            let ids: Vec<&str> = notes.iter().map(|n| n.id.as_str()).collect();
            assert_eq!(ids, ["a1"]);
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    window.ask(Request::Outputs {
        cwd: harness.cwd.clone(),
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::Outputs { .. }));
    let Some(Notice::Outputs { outputs, .. }) = seen.last() else {
        panic!("{seen:?}")
    };
    // The fixture ran in /fixture/repo, which is not here.
    let files: Vec<(&str, &str, bool)> = outputs
        .iter()
        .map(|o| (o.path.as_str(), o.thread.as_str(), o.exists))
        .collect();
    assert_eq!(files, [("f.txt", "t-00000001", false)]);
}

#[test]
fn the_window_gets_the_usage_of_one_project_or_all() {
    let harness = start_with("edit-and-check", "\"usage\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::Usage {
        cwd: Some(harness.cwd.clone()),
        since: "7d".into(),
    });
    match window.next() {
        Notice::Usage { cwd, since, report } => {
            assert_eq!(cwd.as_ref(), Some(&harness.cwd));
            assert_eq!(since, "7d");
            assert_eq!(report.threads[0].title, "7d repo");
            assert_eq!(report.days.len(), 1);
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::Usage {
        cwd: None,
        since: "30d".into(),
    });
    match window.next() {
        Notice::Usage {
            cwd: None, report, ..
        } => assert_eq!(report.threads[0].title, "30d all"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn mcp_servers_are_listed_checked_added_and_removed_through_cedia() {
    let harness = start_with("edit-and-check", "\"mcp.manage\"");
    let mut window = Window::connect(&harness);
    let calls = harness.threads.join("../mcp-calls");
    window.ask(Request::McpList);
    match window.next() {
        Notice::Mcp { list, refused } => assert!(list.servers.is_empty() && refused.is_none()),
        other => panic!("{other:?}"),
    }
    window.ask(Request::McpAdd {
        name: "gh".into(),
        server: cedian_wire::McpAdd {
            target: cedian_wire::McpTarget::Command {
                command: "npx".into(),
                args: vec!["-y".into(), "server github".into()],
            },
            pairs: vec![("TOKEN".into(), "s=cret".into())],
            read_only: true,
        },
    });
    match window.next() {
        Notice::Mcp { list, refused } => {
            assert_eq!(refused, None);
            assert_eq!(list.servers[0].name, "gh");
            assert_eq!(list.servers[0].env, ["TOKEN"]);
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::McpAdd {
        name: "bad".into(),
        server: cedian_wire::McpAdd {
            target: cedian_wire::McpTarget::Url {
                url: "https://mcp.example.com".into(),
            },
            pairs: vec![("Authorization".into(), "Bearer k".into())],
            read_only: false,
        },
    });
    match window.next() {
        Notice::Mcp { list, refused } => {
            assert_eq!(
                refused.as_deref(),
                Some("mcpServers.bad: needs a command or a url")
            );
            assert_eq!(list.servers.len(), 1);
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::McpCheck { name: "gh".into() });
    match window.next() {
        Notice::McpChecked {
            check: cedian_protocol::McpCheck::Variant0 { name, tools, .. },
        } => assert_eq!((name.as_str(), tools.len()), ("gh", 1)),
        other => panic!("{other:?}"),
    }
    window.ask(Request::McpRemove { name: "gh".into() });
    match window.next() {
        Notice::Mcp { list, .. } => assert!(list.servers.is_empty()),
        other => panic!("{other:?}"),
    }
    let calls = std::fs::read_to_string(calls).expect("calls");
    assert_eq!(
        calls.lines().collect::<Vec<_>>(),
        [
            "mcp --json list",
            "mcp add --command=npx --arg=-y --arg=server github --env=TOKEN=s=cret --read-only -- gh",
            "mcp --json list",
            "mcp add --url=https://mcp.example.com --header=Authorization=Bearer k -- bad",
            "mcp --json list",
            "mcp check --json -- gh",
            "mcp remove -- gh",
            "mcp --json list",
        ]
    );
}

#[test]
fn model_settings_are_read_set_and_unset_through_cedia() {
    let harness = start_with("edit-and-check", "\"settings.edit\"");
    let mut window = Window::connect(&harness);
    let calls = harness.threads.join("../settings-calls");
    window.ask(Request::CediaSettings);
    match window.next() {
        Notice::CediaSettings { settings, refused } => {
            let settings = settings.expect("settings");
            assert!(settings.roles.plan.is_none() && refused.is_none());
            assert_eq!(settings.defaults.code, "opencode-go/claude-haiku-5-5");
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::SetCedia {
        key: "roles.plan".into(),
        value: Some("opus@high".into()),
    });
    match window.next() {
        Notice::CediaSettings { settings, refused } => {
            assert_eq!(refused, None);
            assert_eq!(
                settings.expect("settings").roles.plan.as_deref(),
                Some("opus@high")
            );
        }
        other => panic!("{other:?}"),
    }
    // A change also sends the model picker again: roles.code may have moved its default.
    match window.next() {
        Notice::Choices { .. } => {}
        other => panic!("{other:?}"),
    }
    window.ask(Request::SetCedia {
        key: "roles.plan".into(),
        value: Some("bad-model".into()),
    });
    match window.next() {
        Notice::CediaSettings { settings, refused } => {
            assert_eq!(
                refused.as_deref(),
                Some("roles.plan: unknown model \"bad-model\"")
            );
            assert_eq!(
                settings.expect("settings").roles.plan.as_deref(),
                Some("opus@high")
            );
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::SetCedia {
        key: "roles.plan".into(),
        value: None,
    });
    match window.next() {
        Notice::CediaSettings { settings, .. } => {
            assert!(settings.expect("settings").roles.plan.is_none())
        }
        other => panic!("{other:?}"),
    }
    let calls = std::fs::read_to_string(calls).expect("calls");
    assert_eq!(
        calls.lines().collect::<Vec<_>>(),
        [
            "settings --json get",
            "settings set -- roles.plan opus@high",
            "settings --json get",
            "settings set -- roles.plan bad-model",
            "settings --json get",
            "settings unset -- roles.plan",
            "settings --json get",
        ]
    );
}

#[test]
fn a_cedia_without_settings_edit_says_so() {
    let harness = start_with("edit-and-check", "");
    let mut window = Window::connect(&harness);
    window.ask(Request::CediaSettings);
    match window.next() {
        Notice::CediaSettings { settings, refused } => {
            assert!(settings.is_none() && refused.is_some_and(|r| r.contains("model settings")))
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_commit_is_drafted_then_made_and_a_pr_is_checked_then_opened_through_cedia() {
    let harness = start_with("edit-and-check", "\"commit\",\"pr\"");
    let mut window = Window::connect(&harness);
    let cwd = harness.cwd.clone();
    let thread = || "t-1".to_owned();
    window.ask(Request::CommitDraft {
        cwd: cwd.clone(),
        thread: thread(),
    });
    match window.next() {
        Notice::CommitDraft {
            thread,
            draft: cedian_protocol::CommitDraft::Variant0 { files, message, .. },
        } => {
            assert_eq!(thread, "t-1");
            assert_eq!(files, ["f.txt"]);
            assert!(message.starts_with("Make f.txt say good"));
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::Commit {
        cwd: cwd.clone(),
        thread: thread(),
        message: "-Make it\n\nso".into(),
        files: vec!["f.txt".into()],
    });
    assert!(matches!(
        window.next(),
        Notice::Committed {
            result: cedian_protocol::Committed::Variant0 { .. },
            ..
        }
    ));
    window.ask(Request::PrCheck {
        cwd: cwd.clone(),
        thread: thread(),
    });
    match window.next() {
        Notice::PrPlan { plan, .. } => {
            assert_eq!(
                (plan.branch.as_deref(), plan.base.as_deref()),
                (Some("work"), Some("main"))
            )
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::Pr {
        cwd: cwd.clone(),
        thread: thread(),
    });
    match window.next() {
        Notice::PrOpened {
            result: cedian_protocol::PrOpened::Variant0 { url, .. },
            ..
        } => assert_eq!(url.as_deref(), Some("https://example.test/pr/7")),
        other => panic!("{other:?}"),
    }
    let calls = std::fs::read_to_string(harness.threads.join("../ship-calls")).expect("calls");
    let at = cwd.display();
    assert_eq!(
        calls.lines().collect::<Vec<_>>(),
        [
            format!("commit --thread=t-1 --cwd {at} --json"),
            "commit --thread=t-1 --message=-Make it".to_string(),
            String::new(),
            format!("so --file=f.txt --cwd {at} --json"),
            format!("pr --check --cwd {at} --json"),
            format!("pr --cwd {at} --json"),
        ]
    );
}

#[test]
fn line_comments_and_a_code_review_are_kept_for_the_thread_and_sent_as_its_next_run() {
    let harness = start_with("edit-and-check", "\"code-review\"");
    let mut window = Window::connect(&harness);
    let cwd = harness.cwd.clone();
    window.ask(Request::Prompt {
        cwd: cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    let thread = || "t-00000001".to_owned();
    let notes = |want: fn(&cedian_wire::Notes) -> bool| move |n: &Notice| matches!(n, Notice::Notes { notes, .. } if want(notes));
    let last_notes = |seen: Vec<Notice>| match seen.last() {
        Some(Notice::Notes { notes, .. }) => notes.clone(),
        other => panic!("{other:?}"),
    };

    window.ask(Request::CodeReview {
        cwd: cwd.clone(),
        thread: thread(),
    });
    window.until(notes(|n| n.reviewing));
    let (_, seen) = window.until(notes(|n| !n.reviewing && n.review.is_some()));
    match last_notes(seen).review {
        Some(cedian_protocol::CodeReview::Variant0 { findings, .. }) => {
            assert_eq!(findings.len(), 2)
        }
        other => panic!("{other:?}"),
    }
    window.ask(Request::Dismiss {
        thread: thread(),
        finding: "f2".into(),
        dismissed: true,
    });
    let (_, seen) = window.until(notes(|n| !n.dismissed.is_empty()));
    assert_eq!(last_notes(seen).dismissed, ["f2"]);

    // Another window that opens the thread is shown the same notes.
    let mut other = Window::connect(&harness);
    other.ask(Request::Open {
        cwd: cwd.clone(),
        thread: thread(),
    });
    let (_, seen) = other.until(notes(|n| n.review.is_some()));
    assert_eq!(last_notes(seen).dismissed, ["f2"]);

    let args_file = harness.threads.join("../args");
    let args_with = |text: &str| {
        for _ in 0..100 {
            if std::fs::read_to_string(&args_file).is_ok_and(|a| a.contains(text)) {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        std::fs::read_to_string(&args_file).expect("args")
    };
    window.ask(Request::FixFindings {
        cwd: cwd.clone(),
        thread: thread(),
        findings: Vec::new(),
    });
    let args = args_with("A code review (faux/review)");
    assert!(args.contains("- f.txt:1 says good, not great"), "{args}");
    assert!(!args.contains("no newline"), "{args}");
    // The thread goes on under the permission its last run had.
    assert!(args.contains("--thread\nt-00000001\n"), "{args}");
    assert!(args.contains("--permission\nworkspace\n"), "{args}");
    window.until(status_is(Status::Done));

    // A comment anchored on line 2, as the window anchors it.
    std::fs::write(cwd.join("f.txt"), "intro\ngood\nend\n").expect("f.txt");
    window.ask(Request::Comments {
        thread: thread(),
        comments: vec![cedian_wire::LineComment {
            id: "c1".into(),
            path: "f.txt".into(),
            line: 2,
            quote: Some("good".into()),
            before: vec!["intro".into()],
            after: vec!["end".into()],
            state: CommentState::Draft,
            text: "say great".into(),
        }],
    });
    window.until(notes(|n| n.comments.len() == 1));
    window.ask(Request::SendComments {
        cwd: cwd.clone(),
        thread: thread(),
    });
    window.until(notes(|n| n.comments[0].state == CommentState::Sent));
    let args = args_with("I left comments");
    assert!(args.contains("- `f.txt:2` (`good`): say great"), "{args}");
    // The run left the line as it was: the comment is still open after it.
    window.until(notes(|n| n.comments[0].state == CommentState::Open));
    window.until(status_is(Status::Done));

    // The code moved down; the next batch finds it there and says it is still open.
    std::fs::write(cwd.join("f.txt"), "new\nintro\ngood\nend\n").expect("f.txt");
    window.ask(Request::SendComments {
        cwd: cwd.clone(),
        thread: thread(),
    });
    let (_, seen) = window.until(notes(|n| n.comments[0].state == CommentState::Sent));
    assert_eq!(last_notes(seen).comments[0].line, 3);
    let args = args_with("f.txt:3");
    assert!(args.contains("- `f.txt:3` (`good`) (still open"), "{args}");
    let (_, seen) = window.until(notes(|n| n.comments[0].state == CommentState::Open));
    window.until(status_is(Status::Done));

    // Resolved by the person: nothing goes next, and saying so.
    let mut resolved = last_notes(seen).comments;
    resolved[0].state = CommentState::Resolved;
    window.ask(Request::Comments {
        thread: thread(),
        comments: resolved,
    });
    window.until(notes(|n| n.comments[0].state == CommentState::Resolved));
    window.ask(Request::SendComments {
        cwd: cwd.clone(),
        thread: thread(),
    });
    window.until(
        |n| matches!(n, Notice::Error { message, .. } if message == "no line comments to send"),
    );
}

#[test]
fn a_cedia_without_code_review_says_so() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::CodeReview {
        cwd: harness.cwd.clone(),
        thread: "t-1".into(),
    });
    // About that thread, so the pane shows it only there.
    assert!(
        matches!(window.next(), Notice::Error { thread: Some(t), settings: false, .. } if t == "t-1")
    );
}

#[test]
fn opening_a_thread_the_project_has_no_record_of_says_so() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Open {
        cwd: harness.cwd.clone(),
        thread: "t-nope".into(),
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::Error { .. }));
    let notice = seen.last().expect("an error");
    assert!(
        matches!(notice, Notice::Error { message, thread: Some(t), .. } if message == "no thread t-nope in this project" && t == "t-nope"),
        "{notice:?}"
    );
}

#[test]
fn a_cedia_without_commit_says_so() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::PrCheck {
        cwd: harness.cwd.clone(),
        thread: "t-1".into(),
    });
    assert!(matches!(window.next(), Notice::Error { .. }));
}

#[test]
fn a_cold_thread_is_priced_before_the_prompt_and_the_answer_goes_with_the_run() {
    let harness = start_with("edit-and-check", "\"threads.resume-cost\"");
    std::fs::create_dir_all(harness.threads.join("..")).expect("state");
    let mut window = Window::connect(&harness);
    window.ask(Request::ResumeCost {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        model: Some("faux/a".into()),
    });
    match window.next() {
        Notice::ResumeCost {
            thread,
            cost: Some(cost),
        } => {
            assert_eq!(thread, "t-00000001");
            assert!(cost.ask && cost.cold);
            assert_eq!(cost.context_tokens, 150000.0);
        }
        other => panic!("{other:?}"),
    }
    // Nothing to ask is an answer too: the window sends without a question.
    window.ask(Request::ResumeCost {
        cwd: harness.cwd.clone(),
        thread: "t-warm".into(),
        model: None,
    });
    assert!(matches!(
        window.next(),
        Notice::ResumeCost { cost: None, .. }
    ));
    let calls = std::fs::read_to_string(harness.threads.join("../resume-calls")).expect("calls");
    assert!(
        calls.starts_with("threads resume-cost t-00000001 --model=faux/a --cwd"),
        "{calls}"
    );
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "go on".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: Some("keep".into()),
    });
    let args_file = harness.threads.join("../args");
    for _ in 0..100 {
        if std::fs::read_to_string(&args_file).is_ok_and(|a| a.contains("go on")) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let args = std::fs::read_to_string(&args_file).expect("args");
    let args: Vec<&str> = args.lines().collect();
    assert!(
        args.windows(2).any(|w| w == ["--cold-resume", "keep"]),
        "{args:?}"
    );
}

#[test]
fn a_cedia_without_resume_cost_answers_none_so_the_window_just_sends() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::ResumeCost {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        model: None,
    });
    assert!(matches!(
        window.next(),
        Notice::ResumeCost { cost: None, .. }
    ));
}

#[test]
fn a_cedia_without_mcp_manage_says_so() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::McpList);
    // The settings window asked, so it shows there and not in the agent pane.
    assert!(matches!(
        window.next(),
        Notice::Error {
            settings: true,
            thread: None,
            ..
        }
    ));
}

#[test]
fn a_cedia_without_usage_says_so() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Usage {
        cwd: None,
        since: "7d".into(),
    });
    assert!(matches!(window.next(), Notice::Error { .. }));
}

#[test]
fn undo_and_rewind_answer_with_what_cedia_moved_or_why_not() {
    let harness = start_with("edit-and-check", "\"threads.restore-json\"");
    let mut window = Window::connect(&harness);
    let restore = |force| Request::Restore {
        cwd: harness.cwd.clone(),
        thread: "t-1".into(),
        redo: false,
        force,
    };
    window.ask(restore(false));
    let (_, seen) = window.until(|n| matches!(n, Notice::Restored { .. }));
    let notice = seen.last().expect("notice");
    assert!(
        matches!(notice, Notice::Restored { result, .. }
            if result.restored.is_empty() && result.skipped == ["f.txt"]),
        "{notice:?}"
    );
    window.ask(restore(true));
    let (_, seen) = window.until(|n| matches!(n, Notice::Restored { .. }));
    let notice = seen.last().expect("notice");
    assert!(
        matches!(notice, Notice::Restored { result, .. } if result.restored == ["f.txt"]),
        "{notice:?}"
    );
    let rewind = |force| Request::Rewind {
        cwd: harness.cwd.clone(),
        thread: "t-1".into(),
        n: 2,
        force,
    };
    // A refusal is an answer, with whether --force goes past it.
    window.ask(rewind(false));
    let (_, seen) = window.until(|n| matches!(n, Notice::Rewound { .. }));
    let notice = seen.last().expect("notice");
    assert!(
        matches!(
            notice,
            Notice::Rewound {
                n: 2,
                result: RewindResult::Variant1 {
                    force: Some(true),
                    ..
                },
                ..
            }
        ),
        "{notice:?}"
    );
    window.ask(rewind(true));
    let (_, seen) = window.until(|n| matches!(n, Notice::Rewound { .. }));
    let notice = seen.last().expect("notice");
    assert!(
        matches!(notice, Notice::Rewound { result: RewindResult::Variant0 { run, .. }, .. } if run == "r-2"),
        "{notice:?}"
    );
}

#[test]
fn an_older_cedia_is_not_asked_to_undo() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Restore {
        cwd: harness.cwd.clone(),
        thread: "t-1".into(),
        redo: false,
        force: false,
    });
    assert!(matches!(window.next(), Notice::Error { .. }));
}

#[test]
fn an_edited_message_forks_the_thread_and_runs_there() {
    let harness = start_with("edit-and-check", "\"threads.fork\",\"images\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    window.ask(Request::Fork {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        run: "r-1".into(),
        text: "make f.txt say better".into(),
        model: Some("sonnet".into()),
        permission: None,
        effort: Some("high".into()),
        helpers: cedian_wire::Helpers {
            review: Some("none".into()),
            goal: Some("f.txt says better".into()),
            ..Default::default()
        },
        images: None,
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::Forked { .. }));
    assert!(
        matches!(seen.last(), Some(Notice::Forked { from, thread, .. })
            if from == "t-00000001" && thread == "t-0000fork"),
        "{seen:?}"
    );
    // The fixture's run ends a thread that is done already, so wait on what it was given.
    let args_file = harness.threads.join("../args");
    for _ in 0..100 {
        if std::fs::read_to_string(&args_file).is_ok_and(|a| a.contains("better")) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let args = std::fs::read_to_string(&args_file).expect("args");
    let args: Vec<&str> = args.lines().collect();
    assert!(args.contains(&"--print=make f.txt say better"), "{args:?}");
    assert!(
        args.windows(2).any(|w| w == ["--thread", "t-0000fork"]),
        "{args:?}"
    );
    assert!(
        args.windows(2).any(|w| w == ["--model", "sonnet"]),
        "{args:?}"
    );
    assert!(
        args.windows(2).any(|w| w == ["--effort", "high"]),
        "{args:?}"
    );
    assert!(
        args.windows(2).any(|w| w == ["--review", "none"]),
        "{args:?}"
    );
    assert!(
        args.windows(2)
            .any(|w| w == ["--goal", "f.txt says better"]),
        "{args:?}"
    );
    assert!(!args.contains(&"--plan"), "{args:?}");
    // Unnamed, the resent message keeps the forked run's images, by their hash.
    let kept = format!("sha256:{}", "a".repeat(64));
    assert!(
        args.windows(2).any(|w| w == ["--image", kept.as_str()]),
        "{args:?}"
    );
}

#[test]
fn a_cedia_that_cannot_fork_says_so() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Fork {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        run: "r-1".into(),
        text: "again".into(),
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: None,
    });
    assert!(matches!(window.next(), Notice::Error { .. }));
}

#[test]
fn a_side_chat_forks_the_thread_as_it_stands_and_runs_nothing() {
    let harness = start_with("edit-and-check", "\"threads.side\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::Side {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::SideChat { .. }));
    assert!(
        matches!(seen.last(), Some(Notice::SideChat { from, thread, .. })
            if from == "t-00000001" && thread == "t-0000side"),
        "{seen:?}"
    );
    assert!(harness.threads.join("t-0000side.jsonl").exists());
    // The list leaves it out: only the window that asked shows it.
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::Threads { .. }));
    assert!(
        matches!(seen.last(), Some(Notice::Threads { threads, .. })
            if threads.iter().all(|t| t.thread.id != "t-0000side")),
        "{seen:?}"
    );
    // Nothing ran: the person sends to it.
    assert!(!harness.threads.join("../args").exists());
}

#[test]
fn a_side_chat_goes_when_its_window_closes_it_or_goes() {
    let harness = start_with("edit-and-check", "\"threads.side\"");
    let side = harness.threads.join("t-0000side.jsonl");
    let gone = |path: &Path| {
        for _ in 0..100 {
            if !path.exists() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    };
    let mut window = Window::connect(&harness);
    let ask = |window: &mut Window| {
        window.ask(Request::Side {
            cwd: harness.cwd.clone(),
            thread: "t-00000001".into(),
        });
        window.until(|n| matches!(n, Notice::SideChat { .. }));
    };
    ask(&mut window);
    window.ask(Request::Delete {
        cwd: harness.cwd.clone(),
        thread: "t-0000side".into(),
    });
    assert!(gone(&side), "closed, the side chat is deleted");
    ask(&mut window);
    assert!(side.exists());
    drop(window);
    assert!(
        gone(&side),
        "with its window gone, the side chat is deleted"
    );
}

#[test]
fn a_cedia_without_side_chats_says_so() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Side {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
    });
    assert!(matches!(window.next(), Notice::Error { .. }));
}

#[test]
fn a_cedia_without_commands_is_not_asked() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Commands {
        cwd: harness.cwd.clone(),
    });
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    assert!(matches!(window.next(), Notice::Threads { .. }));
}

#[test]
fn a_run_whose_output_was_cut_short_reopens_whole_from_cedias_files() {
    let harness = start_with_env("edit-and-check", "", [("FAKE_CUT", "20".to_owned())]);
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    let (live, _) = window.until(status_is(Status::Done));
    assert_ne!(
        live, harness.blocks,
        "the cut should lose the end of the run"
    );

    let mut other = Window::connect(&harness);
    other.ask(Request::Open {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
    });
    let (view, seen) = other.until(|n| matches!(n, Notice::Caught { .. }));
    assert_eq!(view, harness.blocks, "{seen:?}");
}

#[test]
fn a_prompt_runs_and_a_second_window_rebuilds_it() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    assert!(matches!(window.next(), Notice::Threads { threads, .. } if threads.is_empty()));

    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    let (view, seen) = window.until(status_is(Status::Done));
    assert!(
        matches!(&seen[0], Notice::Started { thread, .. } if thread == "t-00000001"),
        "{seen:?}"
    );
    assert_eq!(view, harness.blocks);
    assert!(
        seen.iter()
            .any(|n| matches!(n, Notice::Threads { threads, .. }
        if threads.len() == 1 && threads[0].status == Status::Working))
    );

    // The recording has the window's prompt and every notice it was sent, in order, by client.
    use std::os::unix::fs::PermissionsExt as _;
    let mode = std::fs::metadata(&harness.record)
        .expect("recorded")
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    let recorded: Vec<serde_json::Value> = std::fs::read_to_string(&harness.record)
        .expect("record")
        .lines()
        .map(|l| serde_json::from_str(l).expect("a JSON line"))
        .collect();
    let prompt = recorded
        .iter()
        .position(|e| e["request"]["op"] == "prompt")
        .expect("the prompt");
    let client = recorded[prompt]["client"].clone();
    let notices: Vec<&serde_json::Value> = recorded
        .iter()
        .filter(|e| e["client"] == client && e.get("notice").is_some())
        .collect();
    assert_eq!(notices[0]["notice"]["kind"], "welcome");
    let blocks =
        |e: &&&serde_json::Value| e["notice"]["kind"] == "blocks" || e["notice"]["kind"] == "text";
    let sent = seen
        .iter()
        .filter(|n| matches!(n, Notice::Blocks { .. } | Notice::Text { .. }))
        .count();
    assert_eq!(notices.iter().filter(blocks).count(), sent);
    assert!(
        notices
            .windows(2)
            .all(|w| w[0]["ms"].as_u64() <= w[1]["ms"].as_u64())
    );

    // The run's lines are kept; a window that opens the thread now gets all their blocks.
    let mut other = Window::connect(&harness);
    other.ask(Request::Open {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
    });
    let (view, seen) = other.until(|n| matches!(n, Notice::Caught { .. }));
    assert_eq!(view, harness.blocks, "{seen:?}");
    assert!(matches!(
        other.next(),
        Notice::Status {
            status: Status::Done,
            ..
        }
    ));
}

#[test]
fn a_window_that_acks_has_at_most_two_notices_undrawn_and_the_rest_merged() {
    let harness = start("edit-and-check");
    let gate = harness.threads.join("../gate");
    std::fs::create_dir_all(&harness.threads).expect("threads");
    std::fs::write(&gate, "").expect("gate");
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    let paced = |n: &Notice| matches!(n, Notice::Blocks { .. } | Notice::Text { .. });
    let (mut view, _) = window.until(paced);
    // The first ack starts the credit; from here on the window draws nothing more.
    window.ask(Request::Ack {
        thread: "t-00000001".into(),
    });
    // The ack reaches the daemon before the rest of the run does.
    std::thread::sleep(Duration::from_millis(200));
    std::fs::remove_file(&gate).expect("open the gate");
    let (_, seen) = window.until(status_is(Status::Done));
    let undrawn: Vec<&Notice> = seen.iter().filter(|n| paced(n)).collect();
    assert_eq!(undrawn.len(), 2, "{seen:?}");
    for notice in undrawn {
        apply(&mut view, notice);
    }
    assert_ne!(view, harness.blocks, "something was held");
    // One ack sends what was held, merged into one notice for the thread's view.
    window.ask(Request::Ack {
        thread: "t-00000001".into(),
    });
    let merged = window.next();
    assert!(paced(&merged), "{merged:?}");
    apply(&mut view, &merged);
    assert_eq!(view, harness.blocks);
}

/// A blocks or text notice applied to the thread's own view.
fn apply(view: &mut Vec<serde_json::Value>, notice: &Notice) {
    match notice {
        Notice::Blocks {
            sub: None,
            from,
            blocks,
            ..
        } => {
            view.truncate(*from);
            view.extend(
                blocks
                    .iter()
                    .map(|b| serde_json::to_value(b).expect("block")),
            );
        }
        Notice::Text {
            sub: None,
            index,
            append,
            ..
        } => grow(view, *index, append),
        _ => {}
    }
}

#[test]
fn stop_ends_a_run_and_send_reaches_the_thread() {
    let harness = start("edit-and-check");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(harness.threads.join("../hold"), "").expect("hold");
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(|n| matches!(n, Notice::Blocks { .. }));

    // A prompt to a working thread is a message for its next turn.
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "also say why".into(),
        thread: Some("t-00000001".into()),
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.ask(Request::Stop {
        thread: "t-00000001".into(),
    });
    window.until(status_is(Status::Stopped));
    let thread = std::fs::read_to_string(harness.threads.join("t-00000001.jsonl")).expect("thread");
    assert!(thread.contains("also say why"), "{thread}");
}

#[test]
fn a_rating_reaches_the_thread_and_the_list() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    window.ask(Request::Rate {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        rating: cedian_protocol::Rating::Up,
    });
    // The thread watch sees the file change and sends the list again.
    window.until(|n| {
        matches!(n, Notice::Threads { threads, .. }
            if threads.first().is_some_and(|t| t.thread.rating == Some(cedian_protocol::Rating::Up)))
    });
}

#[test]
fn a_queued_message_can_be_taken_back() {
    let harness = start("edit-and-check");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(harness.threads.join("../hold"), "").expect("hold");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(|n| matches!(n, Notice::Blocks { .. }));
    window.ask(Request::Send {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        text: "also say why".into(),
        images: Vec::new(),
    });
    let queued = |want: bool| {
        move |n: &Notice| {
            matches!(n, Notice::Threads { threads, .. }
                if threads.first().is_some_and(|t| t.thread.pending.is_empty() != want))
        }
    };
    window.until(queued(true));
    window.ask(Request::Unsend {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        ids: vec!["m-1".into()],
    });
    window.until(queued(false));
    window.ask(Request::Stop {
        thread: "t-00000001".into(),
    });
    window.until(status_is(Status::Stopped));
}

#[test]
fn a_thread_archives_and_comes_back() {
    let harness = start("edit-and-check");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(
        harness.threads.join("t-0000000c.jsonl"),
        "{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"x\",\"task\":\"x\"}\n\
         {\"at\":\"2026-10-22T03:00:01.000Z\",\"kind\":\"state\",\"state\":\"done\"}\n",
    )
    .expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let archived = |want: bool| {
        move |n: &Notice| {
            matches!(n, Notice::Threads { threads, .. }
                if threads.first().is_some_and(|t| t.thread.archived == want && !t.needs_you))
        }
    };
    window.until(archived(false));
    // Seen once, so a change it did not make itself would make it need the person.
    window.ask(Request::Open {
        cwd: harness.cwd.clone(),
        thread: "t-0000000c".into(),
    });
    window.ask(Request::Close {
        thread: "t-0000000c".into(),
    });
    for want in [true, false] {
        window.ask(Request::Archive {
            cwd: harness.cwd.clone(),
            thread: "t-0000000c".into(),
            archived: want,
            force: false,
        });
        window.until(archived(want));
    }
}

#[test]
fn archiving_a_worktree_with_uncommitted_changes_asks_first() {
    let harness = start("edit-and-check");
    git(&harness.cwd, &["init", "-q"]);
    git(
        &harness.cwd,
        &["commit", "-q", "--allow-empty", "-m", "start"],
    );
    let tree = harness.cwd.join(".cedian/worktrees/fix-it");
    git(
        &harness.cwd,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "fix-it",
            tree.to_str().expect("path"),
        ],
    );
    std::fs::write(tree.join("login.js"), "left over\n").expect("write");
    let session = harness.home.join("s-fix-it.jsonl");
    std::fs::write(
        &session,
        format!(
            "{{\"kind\":\"session\",\"cwd\":{:?}}}\n",
            tree.to_str().expect("path")
        ),
    )
    .expect("session");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(
        harness.threads.join("t-0000000w.jsonl"),
        format!(
            "{{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"x\",\"task\":\"x\"}}\n\
             {{\"at\":\"2026-10-22T03:00:00.500Z\",\"run\":\"r-1\",\"kind\":\"session\",\"sessionId\":\"s-fix-it\",\"model\":\"faux/scripted\",\"role\":\"code\",\"why\":\"start\",\"path\":{:?}}}\n\
             {{\"at\":\"2026-10-22T03:00:01.000Z\",\"kind\":\"state\",\"state\":\"done\"}}\n",
            session.to_str().expect("path")
        ),
    )
    .expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let archive = |force: bool| Request::Archive {
        cwd: harness.cwd.clone(),
        thread: "t-0000000w".into(),
        archived: true,
        force,
    };
    window.ask(archive(false));
    let (_, seen) = window.until(|n| matches!(n, Notice::ArchiveGuard { .. }));
    match seen.last() {
        Some(Notice::ArchiveGuard { thread, files, .. }) => {
            assert_eq!(thread, "t-0000000w");
            assert_eq!(files, &["login.js"]);
        }
        other => panic!("{other:?}"),
    }
    // Archive anyway.
    window.ask(archive(true));
    window.until(|n| {
        matches!(n, Notice::Threads { threads, .. }
            if threads.first().is_some_and(|t| t.thread.archived))
    });
}

#[test]
fn a_thread_left_working_reads_as_interrupted() {
    let harness = start("edit-and-check");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(
        harness.threads.join("t-0000000a.jsonl"),
        "{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"x\",\"task\":\"x\"}\n",
    )
    .expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    match window.next() {
        Notice::Threads { threads, .. } => assert_eq!(threads[0].status, Status::Interrupted),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_thread_made_outside_the_daemon_reaches_the_list() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    assert!(matches!(window.next(), Notice::Threads { threads, .. } if threads.is_empty()));

    // As `cedia -p` in a terminal would.
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    let path = harness.threads.join("t-0000000b.jsonl");
    std::fs::write(
        &path,
        "{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"from a terminal\",\"task\":\"x\"}\n",
    )
    .expect("thread");
    let (_, seen) =
        window.until(|n| matches!(n, Notice::Threads { threads, .. } if !threads.is_empty()));
    match seen.last() {
        Some(Notice::Threads { threads, .. }) => {
            assert_eq!(threads[0].thread.title, "from a terminal")
        }
        other => panic!("{other:?}"),
    }

    // And it is archived from the terminal too.
    let mut text = std::fs::read_to_string(&path).expect("read");
    text.push_str(
        "{\"at\":\"2026-10-22T03:01:00.000Z\",\"kind\":\"archived\",\"archived\":true}\n",
    );
    std::fs::write(&path, text).expect("append");
    window.until(|n| matches!(n, Notice::Threads { threads, .. } if threads[0].thread.archived));
}

#[test]
fn a_failed_thread_needs_you_until_a_window_opens_it() {
    let harness = start("edit-and-check");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(
        harness.threads.join("t-0000000c.jsonl"),
        "{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"x\",\"task\":\"x\"}\n\
         {\"at\":\"2026-10-22T03:01:00.000Z\",\"kind\":\"state\",\"state\":\"failed\"}\n",
    )
    .expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    match window.next() {
        Notice::Threads { threads, .. } => assert!(threads[0].needs_you),
        other => panic!("{other:?}"),
    }
    window.ask(Request::Open {
        cwd: harness.cwd.clone(),
        thread: "t-0000000c".into(),
    });
    window.until(|n| matches!(n, Notice::Threads { threads, .. } if !threads[0].needs_you));

    // Seen stays seen for the next window.
    let mut other = Window::connect(&harness);
    other.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    match other.next() {
        Notice::Threads { threads, .. } => assert!(!threads[0].needs_you),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_socket_path_too_long_fails_with_the_reason() {
    let config = Config {
        socket: PathBuf::from(format!("/tmp/{}/daemon.sock", "x".repeat(120))),
        cedia: Cedia {
            bin: PathBuf::from("cedia"),
            env: HashMap::new(),
        },
        home: PathBuf::from("/nonexistent"),
        record: None,
    };
    let error = serve(config).expect_err("too long");
    assert!(
        format!("{error:#}").contains("CEDIAN_STATE_DIR"),
        "{error:#}"
    );
}

fn git(dir: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args([
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(args)
        .current_dir(dir)
        .status()
        .expect("git");
    assert!(status.success(), "git {args:?}");
}

#[test]
fn a_new_thread_can_run_in_its_own_worktree() {
    let harness = start("edit-and-check");
    git(&harness.cwd, &["init", "-q"]);
    git(
        &harness.cwd,
        &["commit", "-q", "--allow-empty", "-m", "start"],
    );
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "Make f.txt say good".into(),
        thread: None,
        worktree: true,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    let (_, seen) = window.until(status_is(Status::Done));
    assert!(
        seen.iter().any(|n| matches!(n, Notice::Preparing { step, .. } if step == "starting on cedian/make-f-txt-say-good")),
        "{seen:?}"
    );
    let ran_in = std::fs::read_to_string(harness.threads.join("../cwd")).expect("cwd");
    let worktree = harness
        .cwd
        .canonicalize()
        .expect("repo")
        .join(".cedian/worktrees/make-f-txt-say-good");
    assert_eq!(Path::new(ran_in.trim()), worktree);
    let exclude = std::fs::read_to_string(harness.cwd.join(".git/info/exclude")).expect("exclude");
    assert!(exclude.contains("/.cedian/"));
    git(
        &harness.cwd,
        &["rev-parse", "-q", "--verify", "cedian/make-f-txt-say-good"],
    );
}

/// A snapshot the way cedia takes one, into the shadow git cedia keeps for `work`.
fn snapshot(home: &Path, work: &Path) -> String {
    let shadow = home
        .join("snapshots")
        .join(cedian_index::project_slug(work));
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .args(args)
            .env("GIT_DIR", &shadow)
            .env("GIT_WORK_TREE", work)
            .env("GIT_INDEX_FILE", shadow.join("cedia-index"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .current_dir(work)
            .output()
            .expect("git");
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).expect("utf8")
    };
    if !shadow.join("HEAD").exists() {
        std::fs::create_dir_all(&shadow).expect("shadow");
        git(&["init", "-q"]);
    }
    git(&["add", "-A", "."]);
    git(&["write-tree"]).trim().to_owned()
}

#[test]
fn rejecting_a_hunk_puts_the_file_back_and_tells_the_thread() {
    let harness = start("edit-and-check");
    let home = harness.home.clone();
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    let (_, seen) = window.until(status_is(Status::Done));
    let thread = seen
        .iter()
        .find_map(|n| match n {
            Notice::Started { thread, .. } => Some(thread.clone()),
            _ => None,
        })
        .expect("started");

    // The fixture ran in /fixture/repo; move its log to this repo and rebuild its snapshots,
    // which are content-addressed, so the trees it logged are the trees git writes here.
    let sessions = home
        .join("sessions")
        .join(cedian_index::project_key(&harness.cwd));
    for entry in std::fs::read_dir(&sessions).expect("sessions") {
        let path = entry.expect("entry").path();
        let text = std::fs::read_to_string(&path).expect("log");
        let here = harness.cwd.display().to_string();
        std::fs::write(&path, text.replace("/fixture/repo", &here)).expect("log");
    }
    std::fs::write(harness.cwd.join("f.txt"), "bad\n").expect("write");
    assert_eq!(
        snapshot(&home, &harness.cwd),
        "5f443e10ae5374c7c54f6caa2d73aa39e2872d6f"
    );
    std::fs::write(harness.cwd.join("f.txt"), "good\n").expect("write");
    assert_eq!(
        snapshot(&home, &harness.cwd),
        "99f8c32e405deb9aaa1ecb9d26171f9c8936cfcf"
    );

    let review_of =
        |notice: &Notice| matches!(notice, Notice::Review { .. } | Notice::Error { .. });
    window.ask(Request::Review {
        cwd: harness.cwd.clone(),
        thread: thread.clone(),
    });
    let (_, seen) = window.until(review_of);
    let Some(Notice::Review { review, .. }) = seen.last() else {
        panic!("{seen:?}");
    };
    assert_eq!(review.files.len(), 1, "{review:?}");
    let hunk = review.files[0].hunks[0].clone();
    assert_eq!(
        (review.files[0].path.as_str(), hunk.state),
        ("f.txt", HunkState::Pending)
    );
    assert_eq!(hunk.lines, ["+good"]);

    window.ask(Request::Decide {
        cwd: harness.cwd.clone(),
        thread: thread.clone(),
        hunk: hunk.id.clone(),
        decision: Decision::Reject {
            reason: "keep the file out".into(),
        },
    });
    let (_, seen) = window.until(review_of);
    let Some(Notice::Review { review, .. }) = seen.last() else {
        panic!("{seen:?}");
    };
    assert_eq!(review.files[0].hunks[0].state, HunkState::Rejected);
    assert!(!harness.cwd.join("f.txt").exists());
    let sent = harness.threads.join("../sent");
    for _ in 0..100 {
        if sent.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let text = std::fs::read_to_string(sent).expect("sent");
    assert!(text.contains("rejected your change to f.txt"), "{text}");
    assert!(
        text.contains("Why: keep the file out") && text.contains("+good"),
        "{text}"
    );

    // Rejected once is final.
    window.ask(Request::Decide {
        cwd: harness.cwd.clone(),
        thread,
        hunk: hunk.id,
        decision: Decision::Accept,
    });
    let (_, seen) = window.until(review_of);
    assert!(
        matches!(seen.last(), Some(Notice::Error { .. })),
        "{seen:?}"
    );
}

#[test]
fn a_verified_thread_with_nothing_to_review_archives_itself() {
    // The denied-call run changes no file; given a verified receipt, nothing is owed on it.
    let fixture = tempfile::tempdir().expect("tempdir");
    let from = fixtures_dir().join("denied-call");
    for sub in ["threads", "sessions"] {
        std::fs::create_dir_all(fixture.path().join(sub)).expect("mkdir");
        for entry in std::fs::read_dir(from.join(sub)).expect("read dir") {
            let path = entry.expect("entry").path();
            let mut text = std::fs::read_to_string(&path).expect("read");
            if sub == "sessions" {
                text = text.replace(
                    "\"subtype\":\"success\",",
                    "\"subtype\":\"success\",\"evidence\":{\"changed\":[],\"checks\":[],\"flags\":[],\"unverified\":[]},",
                );
            }
            let name = path.file_name().expect("name");
            std::fs::write(fixture.path().join(sub).join(name), text).expect("write");
        }
    }
    std::fs::copy(
        from.join("stream.jsonl"),
        fixture.path().join("stream.jsonl"),
    )
    .expect("copy");
    let harness = start(fixture.path().to_str().expect("utf-8"));
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "publish it".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(|n| {
        matches!(n, Notice::Threads { threads, .. }
            if threads.first().is_some_and(|t| t.thread.archived && !t.needs_you))
    });
}

#[test]
fn an_unverified_thread_stays() {
    // As recorded, denied-call's receipt has no evidence, so it is not verified.
    let harness = start("denied-call");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "publish it".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    // A list after the run ended, which an archive would have come before.
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let (_, seen) =
        window.until(|n| matches!(n, Notice::Threads { threads, .. } if !threads.is_empty()));
    match seen.last() {
        Some(Notice::Threads { threads, .. }) => assert!(!threads[0].thread.archived),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_thread_the_coordinator_opened_starts_in_its_own_worktree() {
    let harness = start_with("edit-and-check", "\"todo\",\"open_thread\",\"cache-ttl\"");
    git(&harness.cwd, &["init", "-q"]);
    git(
        &harness.cwd,
        &["commit", "-q", "--allow-empty", "-m", "start"],
    );
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(
        harness.threads.join("t-0000000q.jsonl"),
        "{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"Fix the login\",\"task\":\"Fix the login form\",\"by\":\"t-0000000c\"}\n",
    )
    .expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let (_, seen) =
        window.until(|n| matches!(n, Notice::Threads { threads, .. } if !threads.is_empty()));
    match seen.last() {
        Some(Notice::Threads { threads, .. }) => assert_eq!(threads[0].status, Status::Queued),
        other => panic!("{other:?}"),
    }
    // The daemon starts it once it polls the project: `cedia -p <task> --thread <id>`.
    let args_file = harness.threads.join("../args");
    for _ in 0..100 {
        if std::fs::read_to_string(&args_file).is_ok_and(|a| a.contains("--thread")) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let args = std::fs::read_to_string(&args_file).expect("args");
    let args: Vec<&str> = args.lines().collect();
    assert!(args.contains(&"--print=Fix the login form"), "{args:?}");
    assert!(
        args.windows(2).any(|w| w == ["--thread", "t-0000000q"]),
        "{args:?}"
    );
    assert!(args.windows(2).any(|w| w == ["--todo", "on"]), "{args:?}");
    // Nobody is waiting to come back to it: cedia's own cache lifetime.
    assert!(!args.contains(&"--cache-ttl"), "{args:?}");
    // Its worktree is named from the title the coordinator gave it, not the task.
    let ran_in = std::fs::read_to_string(harness.threads.join("../cwd")).expect("cwd");
    let worktree = harness
        .cwd
        .canonicalize()
        .expect("repo")
        .join(".cedian/worktrees/fix-the-login");
    assert_eq!(Path::new(ran_in.trim()), worktree);
}

#[test]
fn a_thread_opened_in_another_root_gets_its_worktree_there() {
    let harness = start_with("edit-and-check", "\"todo\",\"open_thread\",\"cache-ttl\"");
    git(&harness.cwd, &["init", "-q"]);
    git(
        &harness.cwd,
        &["commit", "-q", "--allow-empty", "-m", "start"],
    );
    let other = harness.threads.join("../lib");
    std::fs::create_dir_all(&other).expect("lib");
    git(&other, &["init", "-q"]);
    git(&other, &["commit", "-q", "--allow-empty", "-m", "start"]);
    let other = other.canonicalize().expect("lib");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(
        harness.threads.join("t-0000000r.jsonl"),
        format!(
            "{{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"Tidy the lib\",\"task\":\"Tidy the lib\",\"by\":\"t-0000000c\",\"root\":{:?}}}\n",
            other.to_str().expect("path")
        ),
    )
    .expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let ran_in = harness.threads.join("../cwd");
    for _ in 0..100 {
        if ran_in.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let ran_in = std::fs::read_to_string(ran_in).expect("cwd");
    assert_eq!(
        Path::new(ran_in.trim()),
        other.join(".cedian/worktrees/tidy-the-lib")
    );
}

#[test]
fn merging_the_thread_s_pr_from_its_block_archives_the_thread() {
    pr_archive_case(true, false, false);
}

#[test]
fn merging_a_pr_leaves_the_thread_open_by_default() {
    pr_archive_case(false, false, false);
}

#[test]
fn merging_a_pr_leaves_a_dirty_linked_worktree_open() {
    pr_archive_case(true, true, false);
}

#[test]
fn a_pr_seen_in_its_block_is_watched_and_archives_when_closed() {
    pr_archive_case(true, false, true);
}

fn pr_archive_case(opted_in: bool, dirty: bool, close_in_watch: bool) {
    let harness = start("edit-and-check");
    let mut desktop = serde_json::json!({ "prWatch": false });
    if opted_in {
        desktop["autoArchivePr"] = true.into();
    }
    std::fs::write(
        harness.home.join("settings.json"),
        serde_json::json!({ "desktop": desktop }).to_string(),
    )
    .expect("settings");
    git(&harness.cwd, &["init", "-q"]);
    git(&harness.cwd, &["checkout", "-q", "-b", "fix-login"]);
    git(
        &harness.cwd,
        &["commit", "-q", "--allow-empty", "-m", "start"],
    );
    let state = harness.threads.join("..");
    let origin = state.join("origin.git");
    git(
        &harness.cwd,
        &["init", "-q", "--bare", origin.to_str().expect("path")],
    );
    git(
        &harness.cwd,
        &["remote", "add", "origin", origin.to_str().expect("path")],
    );
    std::fs::create_dir_all(&state).expect("state");
    std::fs::write(
        state.join("pr.json"),
        r#"{"number":7,"url":"https://github.com/o/r/pull/7","state":"OPEN","headRefOid":"abc123","mergeable":"MERGEABLE","statusCheckRollup":[],"comments":[],"reviews":[]}"#,
    )
    .expect("pr");
    let mut window = Window::connect(&harness);
    let prompt = |thread| Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "fix the login".into(),
        thread,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    };
    window.ask(prompt(None));
    let (_, seen) = window.until(status_is(Status::Done));
    let thread = seen
        .iter()
        .find_map(|n| match n {
            Notice::Status { thread, .. } => Some(thread.clone()),
            _ => None,
        })
        .expect("thread");
    let file = harness.threads.join(format!("{thread}.jsonl"));
    let archived =
        || std::fs::read_to_string(&file).is_ok_and(|t| t.contains("\"kind\":\"archived\""));
    std::thread::sleep(Duration::from_millis(500));
    assert!(!archived(), "the run alone leaves it open");
    // The fixture ran in /fixture/repo: point its log here, where the branch and its PR are.
    let ran_in = if dirty {
        // Custom locations get the same protection as .cedian/worktrees.
        let tree = harness.home.join("custom-worktree");
        git(
            &harness.cwd,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "work",
                tree.to_str().expect("path"),
            ],
        );
        std::fs::write(tree.join("uncommitted.txt"), "keep this").expect("local work");
        tree
    } else {
        harness.cwd.clone()
    };
    let sessions = harness
        .home
        .join("sessions")
        .join(cedian_index::project_key(&harness.cwd));
    for entry in std::fs::read_dir(&sessions).expect("sessions") {
        let path = entry.expect("entry").path();
        let text = std::fs::read_to_string(&path).expect("log");
        let here = ran_in.display().to_string();
        std::fs::write(&path, text.replace("/fixture/repo", &here)).expect("log");
    }
    if close_in_watch {
        window.ask(Request::SetDesktop {
            key: "prWatch".into(),
            value: true.into(),
        });
        window.until(|n| matches!(n, Notice::Settings { .. }));
        window.ask(Request::Threads {
            cwd: harness.cwd.clone(),
        });
        window.ask(Request::PrView {
            cwd: harness.cwd.clone(),
            thread: thread.clone(),
        });
        window.until(|n| {
            matches!(n, Notice::PrView { view: Ok(Some(view)), .. }
            if view.state == cedian_wire::PrViewState::Open)
        });
        window.until(|n| {
            matches!(n, Notice::Threads { threads, .. }
            if threads.iter().any(|t| t.thread.id == thread
                && t.pr.as_ref().is_some_and(|pr| pr.state == cedian_wire::PrState::Open)))
        });
        let open = std::fs::read_to_string(state.join("pr.json")).expect("pr");
        std::fs::write(
            state.join("pr.json"),
            open.replace(r#""OPEN""#, r#""CLOSED""#),
        )
        .expect("close PR");
        // The end of a run asks the watcher to look again immediately.
        window.ask(prompt(Some(thread.clone())));
        window.until(status_is(Status::Done));
    } else {
        window.ask(Request::PrAct {
            cwd: harness.cwd.clone(),
            thread: thread.clone(),
            action: cedian_wire::PrAction::Merge {
                method: cedian_wire::MergeMethod::Squash,
                delete_branch: true,
            },
        });
        window.until(|n| matches!(n, Notice::PrView { acted: true, .. }));
    }
    if opted_in && !dirty {
        for _ in 0..100 {
            if archived() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    } else {
        // Give the daemon's watch loop time to attempt any scheduled archive.
        std::thread::sleep(Duration::from_millis(1_200));
    }
    assert_eq!(archived(), opted_in && !dirty);
    if dirty {
        assert_eq!(
            std::fs::read_to_string(ran_in.join("uncommitted.txt")).expect("local work"),
            "keep this"
        );
    }
    let calls = std::fs::read_to_string(state.join("gh-calls")).expect("gh calls");
    assert_eq!(
        calls.lines().any(|l| l.starts_with("pr merge 7 --squash")),
        !close_in_watch,
        "{calls}"
    );
}

#[test]
fn a_red_ci_on_the_thread_s_pr_becomes_its_next_run() {
    let harness = start("edit-and-check");
    git(&harness.cwd, &["init", "-q"]);
    git(&harness.cwd, &["checkout", "-q", "-b", "fix-login"]);
    git(
        &harness.cwd,
        &["commit", "-q", "--allow-empty", "-m", "start"],
    );
    let state = harness.threads.join("..");
    let origin = state.join("origin.git");
    git(
        &harness.cwd,
        &["init", "-q", "--bare", origin.to_str().expect("path")],
    );
    git(
        &harness.cwd,
        &["remote", "add", "origin", origin.to_str().expect("path")],
    );
    std::fs::create_dir_all(&state).expect("state");
    std::fs::write(
        state.join("pr.json"),
        r#"{"number":7,"url":"https://github.com/o/r/pull/7","state":"OPEN","headRefOid":"abc123","mergeable":"MERGEABLE","reviewDecision":"REVIEW_REQUIRED",
            "statusCheckRollup":[{"__typename":"CheckRun","name":"typescript","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://github.com/o/r/actions/runs/78/job/2"}],
            "comments":[],"reviews":[]}"#,
    )
    .expect("pr");
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "fix the login".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    // The run ended on a branch with a PR whose CI is red: the daemon's next look gives the
    // thread a run with the failing check and its log.
    let args_file = state.join("args");
    let mut args = String::new();
    for _ in 0..100 {
        args = std::fs::read_to_string(&args_file).unwrap_or_default();
        if args.contains("Your pull request #7") {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        args.contains("--print=Your pull request #7 (https://github.com/o/r/pull/7) at abc123 failed CI: typescript."),
        "{args}"
    );
    assert!(args.contains("error TS2322"), "{args}");
    assert!(args.lines().any(|l| l == "--thread"), "{args}");
    // A fix goes without the person's planner and reviewer.
    assert!(args.contains("--plan\nnone\n"), "{args}");
    assert!(args.contains("--review\nnone\n"), "{args}");
    let calls = std::fs::read_to_string(state.join("gh-calls")).expect("gh calls");
    assert!(
        calls
            .lines()
            .any(|l| l.starts_with("pr view fix-login --json")),
        "{calls}"
    );
    assert!(
        calls.lines().any(|l| l == "run view 78 --log-failed"),
        "{calls}"
    );
    // The thread's row carries the chip.
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let (_, seen) = window.until(
        |n| matches!(n, Notice::Threads { threads, .. } if threads.iter().any(|t| t.pr.is_some())),
    );
    let Some(Notice::Threads { threads, .. }) = seen.last() else {
        panic!("threads")
    };
    let chip = threads.iter().find_map(|t| t.pr.clone()).expect("chip");
    assert_eq!(chip.number, 7);
    assert_eq!(chip.ci, cedian_wire::CiState::Failing);
    assert_eq!(chip.review.as_deref(), Some("review_required"));
    // The fix run cannot reach GitHub from cedia's sandbox: when it ends, the daemon pushes
    // the branch for it, and the chip stops saying it is being fixed.
    let pushed = || {
        std::process::Command::new("git")
            .args(["rev-parse", "--verify", "-q", "refs/heads/fix-login"])
            .current_dir(&origin)
            .status()
            .is_ok_and(|s| s.success())
    };
    for _ in 0..100 {
        if pushed() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(pushed(), "the daemon pushed the fix run's branch");
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let (_, seen) = window.until(|n| {
        matches!(n, Notice::Threads { threads, .. }
            if threads.iter().any(|t| t.pr.as_ref().is_some_and(|p| !p.fixing)))
    });
    assert!(matches!(seen.last(), Some(Notice::Threads { .. })));
    let thread = threads
        .iter()
        .find(|t| t.pr.is_some())
        .expect("thread")
        .thread
        .id
        .clone();
    // หยุดเฝ้า drops the chip and is remembered; เฝ้า PR brings it back.
    window.ask(Request::PrWatch {
        cwd: harness.cwd.clone(),
        thread: thread.clone(),
        watch: false,
    });
    window.until(|n| {
        matches!(n, Notice::Threads { threads, .. }
            if threads.iter().any(|t| t.thread.id == thread && t.pr_unwatched && t.pr.is_none()))
    });
    window.ask(Request::PrWatch {
        cwd: harness.cwd.clone(),
        thread: thread.clone(),
        watch: true,
    });
    window.until(|n| {
        matches!(n, Notice::Threads { threads, .. }
            if threads.iter().any(|t| t.thread.id == thread && !t.pr_unwatched && t.pr.is_some()))
    });
}

#[test]
fn a_prompt_that_names_a_model_and_a_mode_runs_on_them() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: Some("sonnet".into()),
        permission: Some("plan".into()),
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    let args = std::fs::read_to_string(harness.threads.join("../args")).expect("args");
    let args: Vec<&str> = args.lines().collect();
    assert!(
        args.windows(2).any(|w| w == ["--model", "sonnet"]),
        "{args:?}"
    );
    assert!(
        args.windows(2).any(|w| w == ["--permission", "plan"]),
        "{args:?}"
    );
}

#[test]
fn a_prompt_with_images_shows_them_to_the_writer() {
    let harness = start_with("edit-and-check", "\"images\"");
    let mut window = Window::connect(&harness);
    let shot = harness.cwd.join("shot.png");
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "why is the button cut off".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: vec![shot.clone()],
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    let args = std::fs::read_to_string(harness.threads.join("../args")).expect("args");
    let args: Vec<&str> = args.lines().collect();
    let shot = shot.display().to_string();
    assert!(
        args.windows(2).any(|w| w == ["--image", shot.as_str()]),
        "{args:?}"
    );
}

#[test]
fn a_cedia_that_cannot_show_images_is_not_sent_one() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "why is the button cut off".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: vec![harness.cwd.join("shot.png")],
        cold_resume: None,
    });
    assert!(matches!(window.next(), Notice::Error { .. }));
    assert!(!harness.threads.join("../args").exists());
}

#[test]
fn a_person_s_prompt_keeps_its_cache_an_hour_when_cedia_can() {
    for (caps, expected) in [("\"cache-ttl\"", true), ("", false)] {
        let harness = start_with("edit-and-check", caps);
        let mut window = Window::connect(&harness);
        window.ask(Request::Prompt {
            cwd: harness.cwd.clone(),
            text: "make f.txt say good".into(),
            thread: None,
            worktree: false,
            profile: None,
            model: None,
            permission: None,
            effort: None,
            helpers: Default::default(),
            images: Vec::new(),
            cold_resume: None,
        });
        window.until(status_is(Status::Done));
        let args = std::fs::read_to_string(harness.threads.join("../args")).expect("args");
        let args: Vec<&str> = args.lines().collect();
        // An older cedia would refuse a flag it does not know.
        assert_eq!(
            args.windows(2).any(|w| w == ["--cache-ttl", "1h"]),
            expected,
            "{caps}: {args:?}"
        );
    }
}

#[test]
fn the_window_gets_the_schedules_and_a_due_one_wakes_its_thread() {
    let harness = start_with("edit-and-check", "\"schedules\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "make f.txt say good".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    let state = harness.threads.join("..");
    let schedule = r#"[{"id":"s-1","prompt":"summarise the night","thread":"t-00000001","every":1440,"enabled":true,"next":"2020-01-01T00:00:00.000Z","createdAt":"2019-12-31T00:00:00.000Z"}]"#;
    std::fs::write(state.join("schedules.json"), schedule).expect("list");
    window.ask(Request::Background {
        cwd: harness.cwd.clone(),
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::Background { .. }));
    match seen.last() {
        Some(Notice::Background { cwd, schedules, .. }) => {
            assert_eq!(cwd, &harness.cwd);
            let schedules = schedules.as_ref().expect("this cedia has schedules");
            assert_eq!(schedules.len(), 1);
            assert_eq!(schedules[0].prompt, "summarise the night");
        }
        other => panic!("{other:?}"),
    }

    // Due once: the daemon fires it and runs its prompt on its thread.
    std::fs::write(state.join("due.json"), schedule).expect("due");
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    let args_file = state.join("args");
    for _ in 0..100 {
        if std::fs::read_to_string(&args_file).is_ok_and(|a| a.contains("night")) {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let args = std::fs::read_to_string(&args_file).expect("args");
    let args: Vec<&str> = args.lines().collect();
    assert!(args.contains(&"--print=summarise the night"), "{args:?}");
    assert!(
        args.windows(2).any(|w| w == ["--thread", "t-00000001"]),
        "{args:?}"
    );
    let calls = std::fs::read_to_string(state.join("schedule-calls")).expect("calls");
    assert!(
        calls.lines().any(|c| c.starts_with("schedules fire s-1")),
        "{calls}"
    );

    window.ask(Request::Schedule {
        cwd: harness.cwd.clone(),
        id: "s-1".into(),
        enabled: false,
    });
    // The pause is answered with the list again; one may already be on its way from the fire.
    let paused = || {
        std::fs::read_to_string(state.join("schedule-calls"))
            .is_ok_and(|calls| calls.lines().any(|c| c.starts_with("schedules pause s-1")))
    };
    window.until(|n| matches!(n, Notice::Background { .. }) && paused());
    assert!(paused());
}

#[test]
fn a_cedia_without_schedules_lists_none() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Background {
        cwd: harness.cwd.clone(),
    });
    assert!(matches!(
        window.next(),
        Notice::Background {
            schedules: None,
            ..
        }
    ));
}

#[test]
fn the_daemon_holds_the_desktop_lock_while_it_serves() {
    let harness = start("edit-and-check");
    let text = std::fs::read_to_string(harness.home.join("desktop.lock")).expect("lock");
    let lock: cedian_protocol::DesktopLock = serde_json::from_str(&text).expect("cedia's shape");
    assert_eq!(lock.pid as u32, std::process::id());
}

#[test]
fn a_message_to_a_running_thread_carries_its_images() {
    let harness = start_with("edit-and-check", "\"threads.send-images\"");
    std::fs::create_dir_all(harness.threads.join("..")).expect("state");
    let mut window = Window::connect(&harness);
    window.ask(Request::Send {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        text: "look at this".into(),
        images: vec!["/tmp/shot.png".into(), "sha256:abc".into()],
    });
    let sent = harness.threads.join("../sent");
    for _ in 0..100 {
        if sent.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(
        std::fs::read_to_string(&sent).expect("sent"),
        "look at this"
    );
    let images = std::fs::read_to_string(harness.threads.join("../sent-images")).expect("images");
    assert_eq!(images, "/tmp/shot.png\nsha256:abc\n");
}

#[test]
fn a_cedia_without_send_images_refuses_an_image_message() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::Send {
        cwd: harness.cwd.clone(),
        thread: "t-00000001".into(),
        text: "look".into(),
        images: vec!["/tmp/shot.png".into()],
    });
    assert!(matches!(window.next(), Notice::Error { .. }));
}

#[test]
fn an_inline_edit_answers_with_its_patch_and_writes_nothing() {
    let harness = start_with("edit-and-check", "\"inline-edit\"");
    std::fs::create_dir_all(harness.threads.join("..")).expect("state");
    let mut window = Window::connect(&harness);
    let selection = cedian_wire::Selection {
        start: cedian_wire::Position { line: 1, column: 1 },
        end: cedian_wire::Position { line: 1, column: 4 },
    };
    window.ask(Request::InlineEdit {
        id: "e-1".into(),
        cwd: harness.cwd.clone(),
        file: "f.txt".into(),
        range: selection,
        instruction: "say good".into(),
        text: Some("bad\n".into()),
        model: Some("faux/a".into()),
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::InlineEdit { .. }));
    let Some(Notice::InlineEdit { id, edit }) = seen.last().cloned() else {
        unreachable!()
    };
    assert_eq!(id, "e-1");
    assert!(
        matches!(&edit, cedian_protocol::InlineEdit::Variant0 { replacement, patch, .. }
            if replacement == "good" && patch.contains("+good")),
        "{edit:?}"
    );
    let calls = std::fs::read_to_string(harness.threads.join("../edit-calls")).expect("calls");
    let calls: Vec<&str> = calls.lines().collect();
    assert!(calls.contains(&"--range=1:1-1:4"), "{calls:?}");
    assert!(calls.contains(&"--instruction=say good"), "{calls:?}");
    assert!(calls.contains(&"--model=faux/a"), "{calls:?}");
    assert!(calls.contains(&"--stdin"), "{calls:?}");
    assert_eq!(
        std::fs::read_to_string(harness.threads.join("../edit-stdin")).expect("stdin"),
        "bad\n"
    );

    window.ask(Request::InlineEdit {
        id: "e-2".into(),
        cwd: harness.cwd.clone(),
        file: "f.txt".into(),
        range: selection,
        instruction: "refuse".into(),
        text: None,
        model: None,
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::InlineEdit { .. }));
    let notice = seen.last().cloned().expect("an answer");
    assert!(
        matches!(&notice, Notice::InlineEdit { id, edit: cedian_protocol::InlineEdit::Variant1 { error } }
            if id == "e-2" && error.contains("empty")),
        "{notice:?}"
    );
}

#[test]
fn a_completion_answers_the_latest_ask_and_stops_the_one_before() {
    let harness = start_with("edit-and-check", "\"complete\"");
    std::fs::create_dir_all(harness.threads.join("..")).expect("state");
    let mut window = Window::connect(&harness);
    let ask = |id: &str, text: &str| Request::Complete {
        id: id.into(),
        cwd: harness.cwd.clone(),
        file: "f.txt".into(),
        at: cedian_wire::Position { line: 1, column: 4 },
        text: Some(text.into()),
        model: Some("faux/a".into()),
    };
    window.ask(ask("c-1", "slow\n"));
    // Give the slow one time to start, so the newer ask has a cedia to stop.
    std::thread::sleep(std::time::Duration::from_millis(500));
    let started = std::time::Instant::now();
    window.ask(ask("c-2", "abc\n"));
    let (_, seen) = window.until(|n| matches!(n, Notice::Completion { .. }));
    let answers: Vec<_> = seen
        .iter()
        .filter_map(|n| match n {
            Notice::Completion { id, completion } => Some((id.clone(), completion.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(answers.len(), 1, "{answers:?}");
    assert_eq!(answers[0].0, "c-2");
    assert!(
        matches!(&answers[0].1, cedian_protocol::Completion::Variant0 { text, .. } if text == "d();"),
        "{answers:?}"
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(4),
        "the newer ask waited on the older"
    );
    let calls = std::fs::read_to_string(harness.threads.join("../complete-calls")).expect("calls");
    let calls: Vec<&str> = calls.lines().collect();
    assert!(calls.contains(&"--at=1:4"), "{calls:?}");
    assert!(calls.contains(&"--model=faux/a"), "{calls:?}");
    assert!(calls.contains(&"--stdin"), "{calls:?}");
    // The stopped one never finishes, and never answers.
    std::thread::sleep(std::time::Duration::from_secs(5));
    assert!(
        !harness.threads.join("../slow-done").exists(),
        "the older ask's cedia ran on"
    );
    window.ask(ask("c-3", "abc\n"));
    let (_, seen) = window.until(|n| matches!(n, Notice::Completion { .. }));
    assert!(
        seen.iter()
            .all(|n| !matches!(n, Notice::Completion { id, .. } if id == "c-1")),
        "{seen:?}"
    );
}

#[test]
fn a_cedia_without_inline_edit_or_completion_answers_the_ask_with_why() {
    let harness = start("edit-and-check");
    let mut window = Window::connect(&harness);
    window.ask(Request::InlineEdit {
        id: "e-1".into(),
        cwd: harness.cwd.clone(),
        file: "f.txt".into(),
        range: cedian_wire::Selection {
            start: cedian_wire::Position { line: 1, column: 1 },
            end: cedian_wire::Position { line: 1, column: 1 },
        },
        instruction: "x".into(),
        text: None,
        model: None,
    });
    // The refusal is the answer to that ask, so the window stops waiting for it.
    assert!(matches!(
        window.next(),
        Notice::InlineEdit { id, edit: cedian_protocol::InlineEdit::Variant1 { .. } } if id == "e-1"
    ));
    window.ask(Request::Complete {
        id: "c-1".into(),
        cwd: harness.cwd.clone(),
        file: "f.txt".into(),
        at: cedian_wire::Position { line: 1, column: 1 },
        text: None,
        model: None,
    });
    assert!(matches!(
        window.next(),
        Notice::Completion { id, completion: cedian_protocol::Completion::Variant1 { .. } } if id == "c-1"
    ));
}

#[test]
fn a_run_drives_the_native_page_a_window_holds_through_the_bridge() {
    let harness = start_with("edit-and-check", "\"browser\",\"browser.sites\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::BrowserNative {
        cwd: harness.cwd.clone(),
        open: true,
    });
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "look at the page".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    let args = std::fs::read_to_string(harness.threads.join("../args")).expect("args");
    let url = args
        .lines()
        .skip_while(|line| *line != "--browser")
        .nth(1)
        .expect("--browser")
        .to_owned();
    assert!(url.starts_with("ws://127.0.0.1:"), "{url}");
    // cedia's side: what it sends reaches the window, and the window's answer reaches it.
    let (mut cedia, _) = tungstenite::connect(url.as_str()).expect("bridge");
    cedia
        .send(tungstenite::Message::Text(
            r#"{"id":1,"method":"Page.enable"}"#.into(),
        ))
        .expect("send");
    let (_, seen) = window.until(|n| matches!(n, Notice::BrowserCdp { .. }));
    let conn = seen
        .iter()
        .find_map(|n| match n {
            Notice::BrowserCdpOpen { conn, cwd } if *cwd == harness.cwd => Some(*conn),
            _ => None,
        })
        .expect("opened");
    assert!(seen.iter().any(|n| matches!(n,
        Notice::BrowserCdp { conn: c, data } if *c == conn && data.contains("Page.enable"))));
    window.ask(Request::BrowserCdp {
        conn,
        data: Some(r#"{"id":1,"result":{}}"#.into()),
    });
    assert_eq!(
        cedia.read().expect("answer"),
        tungstenite::Message::Text(r#"{"id":1,"result":{}}"#.into())
    );
    // The page goes: cedia's socket closes. A wrong path is refused.
    window.ask(Request::BrowserCdp { conn, data: None });
    assert!(matches!(
        cedia.read(),
        Ok(tungstenite::Message::Close(_)) | Err(_)
    ));
    let wrong = url
        .rsplit_once('/')
        .map(|(base, _)| format!("{base}/{}", "0".repeat(32)));
    assert!(tungstenite::connect(wrong.expect("base").as_str()).is_err());
}

#[test]
fn a_cedia_that_cannot_hold_the_site_list_gets_no_browser() {
    let harness = start_with("edit-and-check", "\"browser\"");
    let mut window = Window::connect(&harness);
    window.ask(Request::BrowserNative {
        cwd: harness.cwd.clone(),
        open: true,
    });
    window.ask(Request::Prompt {
        cwd: harness.cwd.clone(),
        text: "look at the page".into(),
        thread: None,
        worktree: false,
        profile: None,
        model: None,
        permission: None,
        effort: None,
        helpers: Default::default(),
        images: Vec::new(),
        cold_resume: None,
    });
    window.until(status_is(Status::Done));
    let args = std::fs::read_to_string(harness.threads.join("../args")).expect("args");
    assert!(!args.lines().any(|line| line == "--browser"), "{args}");
}

#[test]
fn creator_mode_gives_a_run_creator_on_only_when_the_owner_turned_it_on_and_cedia_can() {
    let run = |caps: &str, enabled: bool| -> Vec<String> {
        let harness = start_with("edit-and-check", caps);
        std::fs::create_dir_all(&harness.home).expect("home");
        std::fs::write(
            harness.home.join("settings.json"),
            serde_json::json!({ "desktop": { "creator": { "enabled": enabled } } }).to_string(),
        )
        .expect("settings");
        let mut window = Window::connect(&harness);
        window.ask(Request::Prompt {
            cwd: harness.cwd.clone(),
            text: "make a release skill".into(),
            thread: None,
            worktree: false,
            profile: None,
            model: None,
            permission: None,
            effort: None,
            helpers: Default::default(),
            images: Vec::new(),
            cold_resume: None,
        });
        window.until(status_is(Status::Done));
        let args = std::fs::read_to_string(harness.threads.join("../args")).expect("args");
        args.lines().map(str::to_owned).collect()
    };
    let on = |args: &[String]| args.windows(2).any(|w| w == ["--creator", "on"]);
    // Spec §3.10: desktop.creator.enabled, and a cedia that lists `creator`.
    assert!(on(&run("\"creator\"", true)));
    assert!(!on(&run("\"creator\"", false)));
    assert!(!on(&run("\"todo\"", true)));
}

#[cfg(unix)]
#[test]
fn computer_use_hands_a_run_the_driver_socket_only_when_turned_on_and_cedia_can() {
    let run = |caps: &str, enabled: bool| -> Vec<String> {
        let harness = start_with("edit-and-check", caps);
        std::fs::create_dir_all(&harness.home).expect("home");
        // The app's cua-driver, listening beside the daemon's socket.
        let driver = harness.socket.with_file_name("cua-driver.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&driver).expect("driver socket");
        std::fs::write(
            harness.home.join("settings.json"),
            serde_json::json!({ "desktop": { "computer": {
                "enabled": enabled, "apps": ["Notes"],
            } } })
            .to_string(),
        )
        .expect("settings");
        let mut window = Window::connect(&harness);
        window.ask(Request::Prompt {
            cwd: harness.cwd.clone(),
            text: "write a note".into(),
            thread: None,
            worktree: false,
            profile: None,
            model: None,
            permission: None,
            effort: None,
            helpers: Default::default(),
            images: Vec::new(),
            cold_resume: None,
        });
        window.until(status_is(Status::Done));
        let args = std::fs::read_to_string(harness.threads.join("../args")).expect("args");
        args.lines().map(str::to_owned).collect()
    };
    let socket = |args: &[String]| {
        args.windows(2)
            .find(|w| w[0] == "--computer")
            .map(|w| w[1].clone())
    };
    let on = run("\"computer\"", true);
    let path = socket(&on).expect("--computer");
    assert!(path.ends_with("cua-driver.sock"), "{path}");
    assert!(
        on.windows(2).any(|w| w == ["--allow", "computer(Notes)"]),
        "{on:?}"
    );
    // Off by default, and never for a cedia that does not list `computer`.
    assert!(socket(&run("\"computer\"", false)).is_none());
    assert!(socket(&run("\"todo\"", true)).is_none());
}

#[test]
fn a_thread_that_has_not_run_yet_has_nothing_to_review() {
    let harness = start("edit-and-check");
    std::fs::create_dir_all(&harness.threads).expect("threads");
    let open = serde_json::json!({"kind": "open", "at": "2026-12-02T00:00:00Z", "title": "Later", "task": "later"});
    std::fs::write(harness.threads.join("t-new.jsonl"), format!("{open}\n")).expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Review {
        cwd: harness.cwd.clone(),
        thread: "t-new".into(),
    });
    let (_, seen) = window.until(|n| matches!(n, Notice::Review { .. } | Notice::Error { .. }));
    let Some(Notice::Review { review, thread }) = seen.last() else {
        panic!("{seen:?}");
    };
    assert_eq!(thread, "t-new");
    assert!(review.files.is_empty(), "{review:?}");
}

#[test]
fn the_list_carries_only_the_messages_still_waiting() {
    let harness = start("edit-and-check");
    std::fs::create_dir_all(&harness.threads).expect("threads dir");
    std::fs::write(
        harness.threads.join("t-0000000d.jsonl"),
        "{\"at\":\"2026-10-22T03:00:00.000Z\",\"kind\":\"open\",\"title\":\"x\",\"task\":\"x\"}\n\
         {\"at\":\"2026-10-22T03:00:01.000Z\",\"kind\":\"message\",\"id\":\"m1\",\"from\":\"user\",\"text\":\"seen\"}\n\
         {\"at\":\"2026-10-22T03:00:02.000Z\",\"kind\":\"delivered\",\"ids\":[\"m1\"],\"sessionId\":\"s1\"}\n\
         {\"at\":\"2026-10-22T03:00:03.000Z\",\"kind\":\"message\",\"id\":\"m2\",\"from\":\"user\",\"text\":\"waiting\"}\n",
    )
    .expect("thread");
    let mut window = Window::connect(&harness);
    window.ask(Request::Threads {
        cwd: harness.cwd.clone(),
    });
    match window.next() {
        Notice::Threads { threads, .. } => {
            let thread = &threads[0].thread;
            assert_eq!(thread.pending, ["m2"]);
            let ids: Vec<_> = thread.messages.iter().map(|m| m.id.as_str()).collect();
            assert_eq!(
                ids,
                ["m2"],
                "a delivered message is in the thread's log, not the list"
            );
        }
        other => panic!("{other:?}"),
    }
}
