//! Searches saved conversation blocks without doing disk reads on the daemon's request path.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::Sender,
    },
    time::{Duration, Instant},
};

use cedian_agent::{Block, Transcript};
use cedian_index::{list_threads, project_key, session_lines, session_path, threads_dir};
use cedian_protocol::Line;
use cedian_wire::{Notice, TranscriptHit};

use crate::desktop_settings::{read_desktop, settings_path};

const MAX_MATCHES: usize = 40;
const MAX_THREADS: usize = 750;
const MAX_SESSION_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SCAN_BYTES: u64 = 96 * 1024 * 1024;
const MAX_SCAN_TIME: Duration = Duration::from_secs(5);

pub(crate) struct SearchJob {
    pub id: String,
    pub query: String,
    pub cwd: Option<PathBuf>,
    pub home: PathBuf,
    pub reply: Sender<Notice>,
}

#[derive(Default)]
struct Queue {
    active: Option<(String, Arc<AtomicBool>)>,
    pending: Option<SearchJob>,
}

#[derive(Default)]
pub(crate) struct SearchQueue(Arc<Mutex<Queue>>);

fn queue(state: &Mutex<Queue>) -> std::sync::MutexGuard<'_, Queue> {
    state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl SearchQueue {
    pub fn submit(&self, job: SearchJob) {
        let mut state = queue(&self.0);
        if let Some((_, stop)) = &state.active {
            stop.store(true, Ordering::Relaxed);
            state.pending = Some(job);
            return;
        }
        let stop = Arc::new(AtomicBool::new(false));
        state.active = Some((job.id.clone(), stop.clone()));
        let worker = self.0.clone();
        std::thread::spawn(move || run_queue(worker, job, stop));
    }

    pub fn cancel(&self, id: &str) {
        let mut state = queue(&self.0);
        if state.pending.as_ref().is_some_and(|job| job.id == id) {
            state.pending = None;
        }
        if let Some((active, stop)) = &state.active
            && active == id
        {
            stop.store(true, Ordering::Relaxed);
        }
    }
}

impl Drop for SearchQueue {
    fn drop(&mut self) {
        let mut state = queue(&self.0);
        state.pending = None;
        if let Some((_, stop)) = &state.active {
            stop.store(true, Ordering::Relaxed);
        }
    }
}

fn run_queue(worker: Arc<Mutex<Queue>>, mut job: SearchJob, mut stop: Arc<AtomicBool>) {
    loop {
        let (hits, partial, error) = match search(&job.home, job.cwd.as_deref(), &job.query, &stop)
        {
            Ok((hits, partial)) => (hits, partial, None),
            Err(error) => {
                log::warn!("transcript search failed: {error:#}");
                (
                    Vec::new(),
                    false,
                    Some("Could not read the saved project history".into()),
                )
            }
        };
        let mut state = queue(&worker);
        if !stop.load(Ordering::Relaxed) {
            let _ = job.reply.send(Notice::TranscriptSearch {
                id: job.id,
                hits,
                partial,
                error,
            });
        }
        let Some(next) = state.pending.take() else {
            state.active = None;
            return;
        };
        stop = Arc::new(AtomicBool::new(false));
        state.active = Some((next.id.clone(), stop.clone()));
        job = next;
    }
}

fn search(
    home: &Path,
    current: Option<&Path>,
    query: &str,
    stop: &AtomicBool,
) -> anyhow::Result<(Vec<TranscriptHit>, bool)> {
    let query = normalize(query).to_lowercase();
    if !(2..=160).contains(&query.chars().count()) {
        return Ok((Vec::new(), false));
    }
    let desktop = read_desktop(&settings_path(home))?;
    let start = Instant::now();
    let stale = || stop.load(Ordering::Relaxed) || start.elapsed() >= MAX_SCAN_TIME;
    let paths = current.map(|cwd| cwd.to_owned()).into_iter().chain(
        desktop
            .get("projects")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|project| project.as_str())
            .map(PathBuf::from),
    );
    let mut slugs = HashSet::new();
    let mut threads = Vec::new();
    let mut partial = false;
    for cwd in paths {
        if stale() {
            return Ok((Vec::new(), true));
        }
        if !cwd.is_absolute() || !cwd.is_dir() {
            continue;
        }
        let slug = project_key(&cwd);
        if !slugs.insert(slug.clone()) {
            continue;
        }
        match list_threads(&threads_dir(home, &slug)) {
            Ok(project) => threads.extend(
                project
                    .into_iter()
                    .filter(|thread| !thread.side && thread.parent.is_none())
                    .map(|thread| (cwd.clone(), slug.clone(), thread)),
            ),
            Err(_) => partial = true,
        }
    }
    threads.sort_by(|a, b| {
        b.2.updated_at
            .cmp(&a.2.updated_at)
            .then_with(|| a.0.cmp(&b.0))
            .then_with(|| a.2.id.cmp(&b.2.id))
    });
    partial |= threads.len() > MAX_THREADS;
    let mut hits = Vec::new();
    let mut bytes = 0;
    'history: for (cwd, slug, thread) in threads.into_iter().take(MAX_THREADS) {
        if stale() {
            partial = true;
            break;
        }
        let mut transcript = Transcript::default();
        for session in &thread.sessions {
            let path = session_path(home, &slug, &session.session_id, session.path.as_deref());
            let Ok(metadata) = path.metadata() else {
                partial = true;
                continue 'history;
            };
            if !metadata.is_file() || metadata.len() > MAX_SESSION_BYTES {
                partial = true;
                continue 'history;
            }
            bytes += metadata.len();
            if bytes > MAX_SCAN_BYTES {
                partial = true;
                break 'history;
            }
            let Ok(lines) = session_lines(&path) else {
                partial = true;
                continue 'history;
            };
            for line in &lines {
                if stale() {
                    partial = true;
                    break 'history;
                }
                if let Ok(line) = Line::parse(line) {
                    transcript.apply(&line);
                }
            }
        }
        for (block, text) in conversation(transcript.blocks()).rev() {
            let visible;
            let text = if matches!(transcript.blocks()[block], Block::User { .. }) {
                visible = user_text(text);
                visible.as_ref()
            } else {
                text
            };
            if let Some(snippet) = snippet(text, &query) {
                if hits.len() == MAX_MATCHES {
                    partial = true;
                    break 'history;
                }
                hits.push(TranscriptHit {
                    cwd: cwd.clone(),
                    thread: thread.id.clone(),
                    title: thread.title.clone(),
                    snippet,
                    block,
                });
            }
        }
    }
    Ok((hits, partial))
}

/// Keeps the same raw positions as replay. The pane omits the routing prompt and its answer.
fn conversation(blocks: &[Block]) -> impl DoubleEndedIterator<Item = (usize, &str)> {
    let mut triage = false;
    let mut answered = false;
    blocks
        .iter()
        .enumerate()
        .filter_map(move |(index, block)| {
            if let Block::Session { role, .. } = block {
                triage = role == "triage";
                answered = false;
            } else if triage && answered && !matches!(block, Block::Text { .. }) {
                triage = false;
            }
            if triage && matches!(block, Block::Text { .. }) {
                answered = true;
            }
            if triage {
                return None;
            }
            match block {
                Block::User { text, .. }
                | Block::Text {
                    text,
                    streaming: false,
                } => Some((index, text.as_str())),
                _ => None,
            }
        })
        .collect::<Vec<_>>()
        .into_iter()
}

/// cedia attaches a planning note to some user blocks. Like the pane, leave that note out.
fn user_text(text: &str) -> std::borrow::Cow<'_, str> {
    let Some(_) = text.find("<plan-pending") else {
        return text.into();
    };
    let mut remaining = text;
    let mut visible = String::new();
    while let Some(start) = remaining.find("<plan-pending") {
        let suffix = &remaining[start + "<plan-pending".len()..];
        if !suffix.starts_with(|c: char| c.is_whitespace() || c == '>') {
            let through = start + "<plan-pending".len();
            visible.push_str(&remaining[..through]);
            remaining = &remaining[through..];
            continue;
        }
        let Some(end) = suffix.find("</plan-pending>") else {
            break;
        };
        if !suffix[..end].contains('>') {
            break;
        }
        visible.push_str(&remaining[..start]);
        visible.push(' ');
        remaining = &suffix[end + "</plan-pending>".len()..];
    }
    visible.push_str(remaining);
    visible.into()
}

fn normalize(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn snippet(text: &str, lower_query: &str) -> Option<String> {
    let text = normalize(text);
    let lower = text.to_lowercase();
    let offset = lower.find(lower_query)?;
    let mut lower_bytes = 0;
    let middle = text
        .chars()
        .take_while(|c| {
            if lower_bytes >= offset {
                return false;
            }
            lower_bytes += c.to_lowercase().map(char::len_utf8).sum::<usize>();
            true
        })
        .count();
    let start = middle.saturating_sub(40);
    let limit = lower_query.chars().count().clamp(20, 160) + 110;
    let chars: Vec<_> = text.chars().skip(start).take(limit + 1).collect();
    let mut result = String::new();
    if start > 0 {
        result.push('…');
    }
    result.extend(chars.iter().take(limit));
    if chars.len() > limit {
        result.push('…');
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippets_keep_original_text_and_find_unicode_after_collapsing_whitespace() {
        let match_text = snippet("Before\n\n CAFÉ   ยืนยัน after", "café ยืนยัน");
        assert_eq!(match_text.as_deref(), Some("Before CAFÉ ยืนยัน after"));
        assert!(snippet("unrelated", "café").is_none());
    }

    #[test]
    fn snippets_are_bounded_and_keep_the_match() {
        let text = format!("{} Needle {}", "ก".repeat(500), "z".repeat(500));
        let found = snippet(&text, "needle").expect("match");
        assert!(found.starts_with('…') && found.ends_with('…') && found.contains("Needle"));
        assert!(found.chars().count() <= 172);
    }

    #[test]
    fn finds_a_saved_answer_in_each_registered_project_at_its_replay_position() {
        let scratch = tempfile::tempdir().expect("fixture home");
        let home = scratch.path();
        let first = home.join("first");
        let second = home.join("second");
        let unregistered = home.join("unregistered");
        let fixture = cedian_protocol::fixtures_dir().join("edit-and-check");
        let session = "ae4d7d9a-df1e-4411-a0f7-21958ecb0392.jsonl";
        for root in [&first, &second, &unregistered] {
            std::fs::create_dir(root).expect("project");
            let slug = project_key(root);
            let threads = threads_dir(home, &slug);
            let sessions = home.join("sessions").join(slug);
            std::fs::create_dir_all(&threads).expect("threads");
            std::fs::create_dir_all(&sessions).expect("sessions");
            std::fs::copy(
                fixture.join("threads/t-00000001.jsonl"),
                threads.join("t-00000001.jsonl"),
            )
            .expect("thread");
            std::fs::copy(
                fixture.join("sessions").join(session),
                sessions.join(session),
            )
            .expect("session");
        }
        std::fs::write(
            settings_path(home),
            serde_json::json!({"desktop":{"projects":[first,second]}}).to_string(),
        )
        .expect("saved projects");

        let (hits, partial) = search(
            home,
            Some(&first),
            "GREP -Q GOOD F.TXT PASSES",
            &AtomicBool::new(false),
        )
        .expect("search");
        assert!(!partial);
        assert_eq!(
            hits.iter().map(|hit| &hit.cwd).collect::<Vec<_>>(),
            vec![&first, &second]
        );
        let mut replay = Transcript::default();
        for line in session_lines(&fixture.join("sessions").join(session)).expect("fixture log") {
            replay.apply(&Line::parse(&line).expect("event"));
        }
        for hit in hits {
            assert!(
                matches!(&replay.blocks()[hit.block], Block::Text { text, .. } if text.contains("grep -q good f.txt passes"))
            );
        }
        assert_eq!(
            user_text("words <plan-pending>internal only</plan-pending> kept"),
            "words   kept"
        );
    }
}
