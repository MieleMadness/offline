//! Gallery-local scratch space. No path fragments survive the scan or query.
use super::{photo_folder_matches, safe_zip_member};

// Look for a repeated run of complete folders after the top-level folder.
// The root itself may differ on every row. Only exact byte matches qualify.
#[derive(Default)]
pub(super) struct Folders {
    sample: Option<String>,
    shared: Option<String>,
}

fn split_root(path: &str) -> Option<(&str, &str)> {
    Some(path.split_at(path.find('/')? + 1))
}

impl Folders {
    fn observe(&mut self, path: &str) -> Option<&str> {
        if self.shared.is_some() {
            return None;
        }
        let (_, rest) = split_root(path)?;
        if rest.len() < 96 {
            return None;
        }
        let Some(first) = self.sample.take() else {
            self.sample = Some(rest.to_owned());
            return None;
        };
        let end = first
            .bytes()
            .zip(rest.bytes())
            .take_while(|(a, b)| a == b)
            .enumerate()
            .filter_map(|(i, (byte, _))| (byte == b'/').then_some(i + 1))
            .last()
            .unwrap_or(0);
        self.shared = Some(if end >= 96 {
            first[..end].to_owned()
        } else {
            String::new()
        });
        self.shared.as_deref().filter(|s| !s.is_empty())
    }

    fn split<'a>(&self, path: &'a str) -> Option<(&'a str, &'a str)> {
        let common = self.shared.as_deref().filter(|s| !s.is_empty())?;
        let (root, rest) = split_root(path)?;
        Some((root, rest.strip_prefix(common)?))
    }

    pub(super) fn validate(&mut self, path: &str) -> bool {
        if let Some((root, tail)) = self.split(path) {
            // The middle came from two validated members. Check the total
            // length and both remaining components independently.
            path.len() <= 4096 && safe_zip_member(&root[..root.len() - 1]) && safe_zip_member(tail)
        } else if safe_zip_member(path) {
            self.observe(path);
            true
        } else {
            false
        }
    }
}

#[derive(Default)]
pub(super) struct Search {
    folders: Folders,
    common_hit: bool,
    edges: String,
    scratch: String,
}

fn append_lower(out: &mut String, text: &str) {
    if text.is_ascii() {
        let start = out.len();
        out.push_str(text);
        out[start..].make_ascii_lowercase();
    } else {
        out.push_str(&text.to_lowercase());
    }
}

impl Search {
    // One instance per normalized needle. Slash boundaries separate Unicode
    // case contexts, including the context-sensitive Greek final sigma.
    pub(super) fn matches(&mut self, path: &str, folder: Option<&str>, needle: &str) -> bool {
        if !photo_folder_matches(path, folder) {
            return false;
        }
        if needle.is_empty() {
            return true;
        }
        self.scratch.clear();
        if let Some((root, tail)) = self.folders.split(path) {
            if self.common_hit {
                return true;
            }
            append_lower(&mut self.scratch, root);
            self.scratch.push_str(&self.edges);
            append_lower(&mut self.scratch, tail);
        } else {
            if let Some(shared) = self.folders.observe(path) {
                let lower = shared.to_lowercase();
                self.common_hit = lower.contains(needle);
                // Keep enough bytes for hits straddling either boundary.
                // A NUL cannot occur in a validated query, so no match
                // can bridge the omitted portion of a long path.
                let edge = (needle.len() - 1).min(lower.len());
                self.edges
                    .push_str(&lower[..lower.ceil_char_boundary(edge)]);
                self.edges.push('\0');
                self.edges
                    .push_str(&lower[lower.floor_char_boundary(lower.len() - edge)..]);
                if lower.len() < needle.len() {
                    self.edges = lower;
                }
            }
            append_lower(&mut self.scratch, path);
        }
        self.scratch.contains(needle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Explicitly opt in. This compares just the filters, without the ZIP,
    // WebView2 or disk, and never makes a timing assertion on shared CI.
    #[test]
    #[ignore = "local release-mode timing comparison"]
    fn compare_fresh_search_filters() {
        use std::{hint::black_box, time::Instant};
        for (label, count, levels, legacy) in [
            ("shared", 200_000, 12, false),
            ("legacy", 100_000, 16, true),
            ("deep", 100_000, 42, false),
        ] {
            let repeated = "Family reunion 2025/Camera originals/".repeat(levels);
            let paths: Vec<_> = (0..count)
                .map(|i| {
                    let root = if label == "shared" {
                        String::new()
                    } else {
                        format!("Root-{i}/")
                    };
                    let accent = if legacy { "Café/" } else { "" };
                    let album = if i % 2 == 0 { "Lake" } else { "Lakes" };
                    format!("{root}{accent}photos/{repeated}{album}/Folder-{i}/shot-{i}.jpg")
                })
                .collect();
            let mut samples = [Vec::new(), Vec::new()];
            for round in 0..4 {
                for term in [
                    format!("originals/lakes/folder-{}/shot-", count - 1),
                    "nonexistent-files/".into(),
                    "lake/folder-0/".into(),
                    "lakes/folder-1/shot-1.jpg".into(),
                    format!("shot-{}.jpg", count - 2),
                ] {
                    let mut hits = [Vec::new(), Vec::new()];
                    for step in 0..2 {
                        let mode = (step + round) % 2;
                        let mut search = Search::default();
                        let started = Instant::now();
                        for (i, path) in black_box(&paths).iter().enumerate() {
                            let matched = if mode == 0 {
                                path.to_lowercase().contains(&term)
                            } else {
                                search.matches(path, None, &term)
                            };
                            if matched {
                                hits[mode].push(i);
                            }
                        }
                        samples[mode].push(started.elapsed().as_micros());
                    }
                    assert_eq!(hits[0], hits[1]);
                }
            }
            for (mode, times) in samples.iter_mut().enumerate() {
                times.sort_unstable();
                eprintln!(
                    "{label} mode={mode} median_us={} range={}..{}",
                    (times[9] + times[10]) / 2,
                    times[0],
                    times[19]
                );
            }
        }
    }

    #[test]
    fn repeated_ancestors_never_skip_invalid_path_checks() {
        let middle = "ab/é/".repeat(32);
        let mut folders = Folders::default();
        for path in [
            format!("one/{middle}a.jpg"),
            format!("two/{middle}b.jpg"),
            format!("three/{middle}child/c.jpg"),
            format!("other/{middle}../x.png"),
            format!("C:/{middle}a.jpg"),
            format!("/{middle}a.jpg"),
            format!("a/{middle}/f.jpg"),
            format!("a/{middle}"),
            format!("a/{middle}x\u{85}z.png"),
            format!("a/{middle}{}.png", "x".repeat(4000)),
            "top.jpg".to_owned(),
        ] {
            assert_eq!(folders.validate(&path), safe_zip_member(&path), "{path}");
        }
    }

    #[test]
    fn optimized_search_agrees_with_whole_path_unicode_lowercase() {
        let shared = format!("Été/{}/ΚΟΣ/", "Pictures".repeat(16));
        let path = format!("Root/{shared}İstanbul/Σ.JPG");
        let lower = path.to_lowercase();
        let mut terms = vec![
            "img/".to_owned(),
            "root/İstanbul".to_lowercase(),
            lower.clone(),
            "p".repeat(210),
        ];
        for (i, _) in lower.char_indices() {
            for len in [1, 2, 5, 10, 24, 100] {
                if let Some(term) = lower.get(i..i + len) {
                    terms.push(term.to_owned());
                }
            }
        }
        for term in terms {
            let mut search = Search::default();
            for candidate in [
                format!("a/{shared}1.jpg"),
                format!("b/{shared}2.jpg"),
                path.clone(),
                format!("c/{shared}z.jpg"),
                "elsewhere/x.jpg".to_owned(),
            ] {
                assert_eq!(
                    search.matches(&candidate, None, &term),
                    candidate.to_lowercase().contains(&term),
                    "{candidate} {term}"
                );
            }
        }
    }
}
