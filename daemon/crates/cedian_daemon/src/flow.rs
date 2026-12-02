//! Credit flow control for a thread's blocks (spec §3.9): a window that acks has at most
//! [`WINDOW`] blocks or text notices of a thread it has not drawn yet. Changes past that are held
//! and merged, and the next ack sends them as one notice for each view, so a slow or busy window
//! gets fewer, larger notices instead of a backlog.

use cedian_wire::Notice;

/// Notices of one thread a window may have undrawn.
pub const WINDOW: u32 = 2;

/// What is held for one view (the thread's own, or a sub-thread's) while the window is behind.
#[derive(Clone, Debug, PartialEq)]
pub enum Held {
    /// Only text added to block `index`, in order.
    Append { index: usize, text: String },
    /// The view's blocks from here on, as the fold has them when the hold ends.
    From(usize),
}

/// One window's credit for one thread.
#[derive(Debug, Default)]
pub struct Flow {
    outstanding: u32,
    /// By sub-thread (`None` for the thread's own view), the one held longest first.
    held: Vec<(Option<String>, Held)>,
}

impl Flow {
    /// Notices sent outside [`Flow::offer`] (a thread's history on open) that the window acks.
    pub fn sent(&mut self, count: u32) {
        self.outstanding += count;
    }

    /// The notice to send now, or `None` when it is held for the next ack. Notices other than
    /// blocks and text always go.
    pub fn offer(&mut self, notice: Notice) -> Option<Notice> {
        let (sub, held) = match &notice {
            Notice::Blocks { sub, from, .. } => (sub.clone(), Held::From(*from)),
            Notice::Text {
                sub, index, append, ..
            } => (
                sub.clone(),
                Held::Append {
                    index: *index,
                    text: append.clone(),
                },
            ),
            _ => return Some(notice),
        };
        if self.outstanding < WINDOW && self.held.is_empty() {
            self.outstanding += 1;
            return Some(notice);
        }
        // A view already held keeps its place in line; its change merges into what waits.
        match self.held.iter_mut().find(|(view, _)| *view == sub) {
            Some((_, before)) => *before = merge(before.clone(), held),
            None => self.held.push((sub, held)),
        }
        None
    }

    /// The window drew one notice. Returns what was held, by view, for the caller to send now:
    /// as many as the window has room for, the view held longest first (each counts against the
    /// window again). Sending every held view at once let a window with sub-threads streaming
    /// have one undrawn notice per view, past [`WINDOW`].
    pub fn ack(&mut self) -> Vec<(Option<String>, Held)> {
        self.outstanding = self.outstanding.saturating_sub(1);
        let room = WINDOW.saturating_sub(self.outstanding) as usize;
        let take = room.min(self.held.len());
        self.outstanding += take as u32;
        self.held.drain(..take).collect()
    }
}

/// A later change on top of an earlier one held for the same view: appends to one block join,
/// and anything else resends the view from the first block either one touched.
fn merge(before: Held, after: Held) -> Held {
    match (before, after) {
        (
            Held::Append { index, mut text },
            Held::Append {
                index: at,
                text: more,
            },
        ) if at == index => {
            text.push_str(&more);
            Held::Append { index, text }
        }
        (
            Held::Append { index: a, .. } | Held::From(a),
            Held::Append { index: b, .. } | Held::From(b),
        ) => Held::From(a.min(b)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(sub: Option<&str>, index: usize, append: &str) -> Notice {
        Notice::Text {
            thread: "t-1".into(),
            sub: sub.map(str::to_owned),
            index,
            append: append.into(),
        }
    }

    fn blocks(from: usize) -> Notice {
        Notice::Blocks {
            thread: "t-1".into(),
            sub: None,
            from,
            blocks: Vec::new(),
            context: None,
            run_cost: 0.,
        }
    }

    #[test]
    fn two_go_then_changes_wait_and_merge_until_an_ack() {
        let mut flow = Flow::default();
        assert!(flow.offer(text(None, 3, "a")).is_some());
        assert!(flow.offer(text(None, 3, "b")).is_some());
        assert!(flow.offer(text(None, 3, "c")).is_none());
        assert!(flow.offer(text(None, 3, "d")).is_none());
        assert!(flow.offer(text(Some("t-2"), 0, "x")).is_none());
        // Other notices are not paced.
        assert!(
            flow.offer(Notice::Caught {
                thread: "t-1".into()
            })
            .is_some()
        );
        // One ack makes room for one: the view held longest goes, the other waits its turn.
        assert_eq!(
            flow.ack(),
            vec![(
                None,
                Held::Append {
                    index: 3,
                    text: "cd".into()
                }
            )]
        );
        assert!(flow.offer(text(None, 3, "e")).is_none());
        assert_eq!(
            flow.ack(),
            vec![(
                Some("t-2".into()),
                Held::Append {
                    index: 0,
                    text: "x".into()
                }
            )]
        );
        assert_eq!(
            flow.ack(),
            vec![(
                None,
                Held::Append {
                    index: 3,
                    text: "e".into()
                }
            )]
        );
    }

    #[test]
    fn a_new_block_while_held_resends_from_the_first_block_touched() {
        let mut flow = Flow::default();
        flow.sent(2);
        assert!(flow.offer(text(None, 3, "a")).is_none());
        assert!(flow.offer(blocks(4)).is_none());
        assert!(flow.offer(text(None, 4, "b")).is_none());
        assert_eq!(flow.ack(), vec![(None, Held::From(3))]);
        let mut flow = Flow::default();
        flow.sent(2);
        assert!(flow.offer(blocks(5)).is_none());
        assert!(flow.offer(text(None, 2, "x")).is_none());
        assert_eq!(flow.ack(), vec![(None, Held::From(2))]);
    }

    #[test]
    fn an_ack_that_leaves_the_window_full_holds_on() {
        let mut flow = Flow::default();
        flow.sent(3);
        assert!(flow.offer(text(None, 0, "a")).is_none());
        assert_eq!(flow.ack(), Vec::new());
        assert_eq!(flow.ack().len(), 1);
        // An ack with nothing held, or more acks than notices, sends nothing.
        assert_eq!(flow.ack(), Vec::new());
        assert_eq!(flow.ack(), Vec::new());
        assert_eq!(flow.ack(), Vec::new());
        assert!(flow.offer(text(None, 0, "b")).is_some());
    }

    /// Every sequence of up to [`DEPTH`] steps over two views (the thread's own and one
    /// sub-thread): text appended, blocks replaced from a place, and the window drawing a notice.
    /// After each, the window holds at most [`WINDOW`] undrawn notices; once it draws all, what it
    /// shows is what the fold holds (nothing a merge dropped or doubled).
    #[test]
    fn every_short_history_keeps_the_window_and_ends_where_the_fold_is() {
        const DEPTH: usize = 7;
        #[derive(Clone, Copy, Debug)]
        enum Step {
            Text(bool, usize),
            Blocks(bool, usize),
            Draw,
        }
        let steps = [
            Step::Text(false, 0),
            Step::Text(false, 1),
            Step::Text(true, 0),
            Step::Blocks(false, 0),
            Step::Blocks(false, 1),
            Step::Blocks(true, 0),
            Step::Draw,
        ];
        type Views = [Vec<String>; 2];
        let view = |sub: &Option<String>| usize::from(sub.is_some());
        let sub_of = |s: bool| s.then(|| "s".to_owned());
        let notice_of = |truth: &Views, sub: Option<String>, held: Held| match held {
            Held::Append { index, text } => (sub, index, Some(text)),
            Held::From(from) => {
                let _ = truth;
                (sub, from, None)
            }
        };
        // A sent notice, as the window will apply it: text to add, or the fold's blocks from a place.
        type Sent = (Option<String>, usize, Option<String>, Vec<String>);
        let mut worst = 0;
        let mut checked = 0u64;
        let mut path = vec![0usize; DEPTH];
        loop {
            let mut truth: Views = [vec!["a".into()], vec!["a".into()]];
            let mut shown: Views = truth.clone();
            let mut flow = Flow::default();
            let mut queue: std::collections::VecDeque<Sent> = Default::default();
            let mut n = 0;
            let send = |queue: &mut std::collections::VecDeque<Sent>,
                        truth: &Views,
                        sub: Option<String>,
                        held: Held| {
                let (sub, at, text) = notice_of(truth, sub, held);
                let blocks = if text.is_none() {
                    truth[view(&sub)][at.min(truth[view(&sub)].len())..].to_vec()
                } else {
                    Vec::new()
                };
                queue.push_back((sub, at, text, blocks));
            };
            let draw = |queue: &mut std::collections::VecDeque<Sent>,
                        shown: &mut Views,
                        flow: &mut Flow,
                        truth: &Views|
             -> bool {
                let Some((sub, at, text, blocks)) = queue.pop_front() else {
                    return false;
                };
                let v = &mut shown[view(&sub)];
                match text {
                    Some(text) => v[at].push_str(&text),
                    None => {
                        v.truncate(at);
                        v.extend(blocks);
                    }
                }
                let held = flow.ack();
                for (sub, held) in held {
                    send(queue, truth, sub, held);
                }
                true
            };
            for &i in &path {
                match steps[i] {
                    Step::Text(s, index) => {
                        let sub = sub_of(s);
                        if index >= truth[view(&sub)].len() {
                            continue;
                        }
                        truth[view(&sub)][index].push('x');
                        if let Some(Notice::Text {
                            sub, index, append, ..
                        }) = flow.offer(text(sub.as_deref(), index, "x"))
                        {
                            queue.push_back((sub, index, Some(append), Vec::new()));
                        }
                    }
                    Step::Blocks(s, from) => {
                        let sub = sub_of(s);
                        let v = &mut truth[view(&sub)];
                        if from > v.len() {
                            continue;
                        }
                        n += 1;
                        v.truncate(from);
                        v.push(format!("b{n}"));
                        let offered = Notice::Blocks {
                            thread: "t-1".into(),
                            sub: sub.clone(),
                            from,
                            blocks: Vec::new(),
                            context: None,
                            run_cost: 0.,
                        };
                        if flow.offer(offered).is_some() {
                            send(&mut queue, &truth, sub, Held::From(from));
                        }
                    }
                    Step::Draw => {
                        draw(&mut queue, &mut shown, &mut flow, &truth);
                    }
                }
                worst = worst.max(queue.len());
            }
            while draw(&mut queue, &mut shown, &mut flow, &truth) {
                worst = worst.max(queue.len());
            }
            assert_eq!(
                shown,
                truth,
                "after {:?}",
                path.iter().map(|&i| steps[i]).collect::<Vec<_>>()
            );
            checked += 1;
            // The next sequence, as an odometer over the steps.
            let mut d = 0;
            while d < DEPTH && path[d] == steps.len() - 1 {
                path[d] = 0;
                d += 1;
            }
            if d == DEPTH {
                break;
            }
            path[d] += 1;
        }
        assert_eq!(checked, (steps.len() as u64).pow(DEPTH as u32));
        assert!(
            worst <= WINDOW as usize,
            "the window had {worst} notices undrawn"
        );
    }
}
