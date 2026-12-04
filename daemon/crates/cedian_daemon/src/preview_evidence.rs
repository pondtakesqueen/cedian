use cedian_wire::PreviewEvidence;

/// A single viewport capture stays small enough to replay when its thread opens.
pub fn valid(preview: &PreviewEvidence) -> bool {
    local_url(&preview.url)
        && preview.worktree.is_absolute()
        && preview.worktree.as_os_str().len() <= 4096
        && (1..=16384).contains(&preview.width)
        && (1..=16384).contains(&preview.height)
        && preview.screenshot.len() <= 1024 * 1024
        && preview.screenshot.starts_with("/9j/")
        && preview.screenshot.len().is_multiple_of(4)
        && preview
            .screenshot
            .trim_end_matches('=')
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

fn local_url(url: &str) -> bool {
    if url.len() > 2048 || url.contains(['?', '#', '\\']) || url.chars().any(char::is_control) {
        return false;
    }
    let Some(rest) = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
    else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or_default();
    ["localhost", "127.0.0.1", "[::1]"].iter().any(|host| {
        authority == *host
            || authority
                .strip_prefix(host)
                .and_then(|port| port.strip_prefix(':'))
                .is_some_and(|port| {
                    port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok()
                })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_links_stay_local_and_exclude_tokens() {
        assert!(local_url("http://localhost:3000/settings"));
        assert!(local_url("http://[::1]:3000/"));
        for url in [
            "https://localhost.example.com/",
            "http://localhost:3000@outside.test/",
            "http://localhost:3000/?token=secret",
            "http://localhost\\outside",
            "javascript:alert(1)",
        ] {
            assert!(!local_url(url), "{url}");
        }
    }

    #[test]
    fn preview_survives_a_restart_and_can_be_removed() -> anyhow::Result<()> {
        use crate::thread_store::ThreadStore;
        let dir = tempfile::tempdir()?;
        let evidence = PreviewEvidence {
            url: "http://127.0.0.1:4173/settings".into(),
            worktree: "/project/worktree".into(),
            width: 390,
            height: 844,
            console_errors: 1,
            screenshot: "/9j/2Q==".into(),
        };
        assert!(valid(&evidence));
        let store = || ThreadStore::<Option<PreviewEvidence>>::new(dir.path(), "preview-evidence");
        store().save("t-1", &Some(evidence.clone()))?;
        assert_eq!(store().load("t-1"), Some(evidence));
        assert_eq!(store().load("t-2"), None);
        store().save("t-1", &None)?;
        assert_eq!(store().load("t-1"), None);
        Ok(())
    }
}
