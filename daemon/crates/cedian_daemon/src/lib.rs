//! The daemon: owns every thread's runs and answers windows over a Unix socket. It runs one
//! cedia per prompt, streams the run's lines to the windows that have the thread open, and
//! rebuilds a thread's history from cedia's own files.

mod anchor;
mod atomic;
mod auto_archive;
mod cedia;
mod clone_ignored;
mod complete_serve;
mod composer_drafts;
mod computer;
mod daemon;
mod desktop_lock;
mod desktop_settings;
mod environment;
mod flow;
mod follow;
mod git_state;
mod graphql;
mod issues;
mod keep_awake;
pub mod launch_agent;
mod ledger;
mod native_browser;
mod notes;
mod pr_view;
mod pr_watch;
mod preview_evidence;
mod project_request;
mod push;
mod record;
mod remote;
mod review;
mod run;
mod seen;
mod server;
mod settings_health;
mod shell_env;
mod thread_store;
mod thread_watch;
mod transcript_search;
mod web_push;
mod worktree;

pub use cedia::Cedia;
pub use environment::login_environment;
pub use remote::{tailnet_host, token as remote_token};
pub use server::{Config, serve};
pub use shell_env::print_env;
