//! Tab completion through one `cedia complete --serve` (cedia's capability `complete.serve`),
//! instead of a `cedia complete` process for every pause in typing. A process per ask paid,
//! each time, for Bun's start and cedia's load, a Keychain read and a new connection to the
//! provider; the pause to ghost text was 1.8 s (p50) on the owner's Mac.
//!
//! One JSON line goes in per ask (`{"id","file","at","text","cwd","model"}`) and one comes out
//! per answer (`{"id", ...Completion}`). cedia stops an ask when a newer one comes (a person
//! types in one editor at a time, so every window shares the process), and a stopped or
//! cancelled ask gets no answer: its waiter here is dropped, which wakes the thread that asked.
//! The process is started on the first ask, again after it ends, and stopped after
//! [`IDLE`] without an ask so it holds no memory while nobody types.

use std::{
    collections::HashMap,
    io::{BufRead as _, BufReader, Write as _},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

/// How long an ask waits for its answer before it is given up.
const ANSWER_WITHIN: Duration = Duration::from_secs(20);
/// How long the process stays up without an ask.
pub const IDLE: Duration = Duration::from_secs(10 * 60);

type Waiting = Arc<Mutex<HashMap<String, mpsc::Sender<cedian_protocol::Completion>>>>;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The running servers, by the cedia binary and the `CEDIA_ROOTS` its runs take.
type Servers = Mutex<HashMap<(std::path::PathBuf, Option<String>), Arc<CompleteServe>>>;
static SERVERS: std::sync::OnceLock<Servers> = std::sync::OnceLock::new();

/// The server for `key`, started with `command` when there is none or it ended.
pub fn server(
    key: (std::path::PathBuf, Option<String>),
    command: impl FnOnce() -> Command,
) -> Result<Arc<CompleteServe>, String> {
    let mut servers = lock(SERVERS.get_or_init(Servers::default));
    if let Some(serve) = servers.get(&key).filter(|s| s.alive()) {
        return Ok(serve.clone());
    }
    let serve = CompleteServe::spawn(command(), IDLE)?;
    servers.insert(key, serve.clone());
    Ok(serve)
}

/// One running `cedia complete --serve`.
#[derive(Debug)]
pub struct CompleteServe {
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    waiting: Waiting,
    alive: Arc<AtomicBool>,
    last: Arc<Mutex<Instant>>,
}

/// One ask, as `cedia complete --serve` reads it.
#[derive(serde::Serialize)]
pub struct Ask<'a> {
    pub id: &'a str,
    pub file: &'a Path,
    pub at: &'a cedian_wire::Position,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<&'a str>,
    pub cwd: &'a Path,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<&'a str>,
}

impl CompleteServe {
    /// Starts `command` (`cedia complete --serve ...`), its answers read on a thread of their own.
    pub fn spawn(mut command: Command, idle: Duration) -> Result<Arc<Self>, String> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("starting cedia complete --serve: {e}"))?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            return Err("cedia complete --serve has no pipes".into());
        };
        let serve = Arc::new(Self {
            stdin: Mutex::new(stdin),
            child: Mutex::new(child),
            waiting: Arc::default(),
            alive: Arc::new(AtomicBool::new(true)),
            last: Arc::new(Mutex::new(Instant::now())),
        });
        let (waiting, alive) = (serve.waiting.clone(), serve.alive.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                match answer(&line) {
                    Some((id, completion)) => {
                        if let Some(tx) = lock(&waiting).remove(&id) {
                            let _ = tx.send(completion);
                        }
                    }
                    None => log::warn!("cedia complete --serve: not an answer: {line}"),
                }
            }
            // Ended: every ask still waiting wakes with its sender gone.
            alive.store(false, Ordering::SeqCst);
            lock(&waiting).clear();
        });
        let weak = Arc::downgrade(&serve);
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(idle.min(Duration::from_secs(30)));
                let Some(serve) = weak.upgrade() else { return };
                if !serve.alive() {
                    return;
                }
                if lock(&serve.waiting).is_empty() && lock(&serve.last).elapsed() >= idle {
                    serve.stop();
                    return;
                }
            }
        });
        Ok(serve)
    }

    pub fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    /// Sends `ask` and waits for its answer. An error when the process ended, the ask was
    /// cancelled, or no answer came in time.
    pub fn ask(&self, ask: &Ask<'_>) -> Result<cedian_protocol::Completion, String> {
        *lock(&self.last) = Instant::now();
        let (tx, rx) = mpsc::channel();
        lock(&self.waiting).insert(ask.id.to_owned(), tx);
        let line = serde_json::to_string(ask).map_err(|e| e.to_string())?;
        if let Err(error) = self.write(&line) {
            lock(&self.waiting).remove(ask.id);
            self.stop();
            return Err(format!("writing to cedia complete --serve: {error}"));
        }
        match rx.recv_timeout(ANSWER_WITHIN) {
            Ok(completion) => Ok(completion),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.cancel(ask.id);
                Err(format!(
                    "no completion within {} s",
                    ANSWER_WITHIN.as_secs()
                ))
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("cedia complete --serve ended or the ask was cancelled".into())
            }
        }
    }

    /// Stops the ask `id` in cedia, and wakes its waiter with no answer.
    pub fn cancel(&self, id: &str) {
        if lock(&self.waiting).remove(id).is_some() {
            let line = serde_json::json!({ "cancel": id }).to_string();
            if let Err(error) = self.write(&line) {
                log::warn!("cancelling a completion: {error}");
            }
        }
    }

    fn write(&self, line: &str) -> std::io::Result<()> {
        let mut stdin = lock(&self.stdin);
        stdin.write_all(line.as_bytes())?;
        stdin.write_all(b"\n")?;
        stdin.flush()
    }

    fn stop(&self) {
        self.alive.store(false, Ordering::SeqCst);
        let mut child = lock(&self.child);
        let _ = child.kill();
        let _ = child.wait();
    }
}

impl Drop for CompleteServe {
    fn drop(&mut self) {
        self.stop();
    }
}

/// An answer line: its id, and the completion that is the rest of it.
fn answer(line: &str) -> Option<(String, cedian_protocol::Completion)> {
    let mut value: serde_json::Value = serde_json::from_str(line).ok()?;
    let id = value.as_object_mut()?.remove("id")?.as_str()?.to_owned();
    Some((id, serde_json::from_value(value).ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in for `cedia complete --serve`: answers each ask with its file's name after
    /// the delay in seconds that its model names, and leaves an ask it was told to cancel.
    fn fake(dir: &Path) -> Command {
        let script = dir.join("serve.py");
        std::fs::write(
            &script,
            r#"
import json, sys, threading, time
cancelled = set()
lock = threading.Lock()
def answer(a):
    time.sleep(float(a.get("model") or 0))
    with lock:
        if a["id"] in cancelled: return
        sys.stdout.write(json.dumps({"id": a["id"], "file": a["file"], "at": a["at"], "text": "t:" + a["file"], "model": "fake", "costUsd": 0, "ms": 1}) + "\n")
        sys.stdout.flush()
for line in sys.stdin:
    a = json.loads(line)
    if "cancel" in a:
        with lock: cancelled.add(a["cancel"])
        continue
    if a["file"] == "die": sys.exit(0)
    threading.Thread(target=answer, args=(a,)).start()
"#,
        )
        .expect("script");
        let mut command = Command::new("python3");
        command.arg("-u").arg(script);
        command
    }

    fn ask<'a>(id: &'a str, file: &'a str, model: Option<&'a str>) -> Ask<'a> {
        static AT: cedian_wire::Position = cedian_wire::Position { line: 1, column: 1 };
        Ask {
            id,
            file: Path::new(file),
            at: &AT,
            text: None,
            cwd: Path::new("/r"),
            model,
        }
    }

    fn text(c: cedian_protocol::Completion) -> String {
        match c {
            cedian_protocol::Completion::Variant0 { text, .. } => text,
            cedian_protocol::Completion::Variant1 { error } => format!("error: {error}"),
        }
    }

    #[test]
    fn answers_each_ask_by_its_id_from_one_process() {
        let dir = tempfile::tempdir().expect("dir");
        let serve = CompleteServe::spawn(fake(dir.path()), IDLE).expect("spawn");
        assert_eq!(
            text(serve.ask(&ask("a", "x.ts", None)).expect("a")),
            "t:x.ts"
        );
        assert_eq!(
            text(serve.ask(&ask("b", "y.ts", None)).expect("b")),
            "t:y.ts"
        );
        assert!(serve.alive());
    }

    #[test]
    fn a_cancelled_ask_wakes_with_no_answer() {
        let dir = tempfile::tempdir().expect("dir");
        let serve = CompleteServe::spawn(fake(dir.path()), IDLE).expect("spawn");
        let asking = {
            let serve = serve.clone();
            std::thread::spawn(move || serve.ask(&ask("slow", "x.ts", Some("0.5"))))
        };
        std::thread::sleep(Duration::from_millis(100));
        serve.cancel("slow");
        assert!(asking.join().expect("join").is_err());
        // The process goes on answering.
        assert_eq!(
            text(serve.ask(&ask("next", "z.ts", None)).expect("next")),
            "t:z.ts"
        );
    }

    #[test]
    fn an_ended_process_says_so_and_is_not_alive() {
        let dir = tempfile::tempdir().expect("dir");
        let serve = CompleteServe::spawn(fake(dir.path()), IDLE).expect("spawn");
        assert!(serve.ask(&ask("d", "die", None)).is_err());
        let start = Instant::now();
        while serve.alive() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!serve.alive());
    }

    #[test]
    fn an_idle_process_stops() {
        let dir = tempfile::tempdir().expect("dir");
        let serve =
            CompleteServe::spawn(fake(dir.path()), Duration::from_millis(200)).expect("spawn");
        assert_eq!(
            text(serve.ask(&ask("a", "x.ts", None)).expect("a")),
            "t:x.ts"
        );
        let start = Instant::now();
        while serve.alive() && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!serve.alive());
    }

    #[test]
    fn an_answer_line_is_its_id_and_the_rest_a_completion() {
        let (id, c) = answer(r#"{"id":"a","error":"no key"}"#).expect("answer");
        assert_eq!((id.as_str(), text(c).as_str()), ("a", "error: no key"));
        assert!(answer("not json").is_none());
        assert!(answer(r#"{"error":"no id"}"#).is_none());
    }
}
