//! Codex-parity multi-query line & window search engine for project memories.

use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::fs;
use std::path::Path;

use super::path::{display_relative_path, memory_root, read_sorted_dir_entries, resolve_scoped_path};

const DEFAULT_SEARCH_MAX_RESULTS: usize = 25;
const MAX_SEARCH_RESULTS: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SearchMatchMode {
    Any,
    AllOnSameLine,
    AllWithinLines { line_count: usize },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemorySearchMatch {
    pub path: String,
    pub match_line_number: usize,
    pub content_start_line_number: usize,
    pub content: String,
    pub matched_queries: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchMemoriesResponse {
    pub queries: Vec<String>,
    pub match_mode: SearchMatchMode,
    pub path: Option<String>,
    pub matches: Vec<MemorySearchMatch>,
    pub next_cursor: Option<String>,
    pub truncated: bool,
}

#[derive(Clone, Copy)]
struct SearchComparison {
    case_sensitive: bool,
    normalized: bool,
}

impl SearchComparison {
    fn prepare<'a>(self, value: &'a str) -> Cow<'a, str> {
        if self.case_sensitive && !self.normalized {
            return Cow::Borrowed(value);
        }
        let lowered = if self.case_sensitive {
            Cow::Borrowed(value)
        } else {
            Cow::Owned(value.to_lowercase())
        };
        if !self.normalized {
            return lowered;
        }
        Cow::Owned(
            lowered
                .chars()
                .filter(|ch| ch.is_alphanumeric())
                .collect::<String>(),
        )
    }
}

struct SearchMatcher {
    queries: Vec<String>,
    prepared: Vec<String>,
    cmp: SearchComparison,
    mode: SearchMatchMode,
}

impl SearchMatcher {
    fn new(
        queries: Vec<String>,
        mode: SearchMatchMode,
        case_sensitive: bool,
        normalized: bool,
    ) -> Result<Self, String> {
        if queries.is_empty() {
            return Err("queries must not be empty".to_string());
        }
        if let SearchMatchMode::AllWithinLines { line_count } = mode {
            if line_count == 0 {
                return Err("all_within_lines.line_count must be >= 1".to_string());
            }
        }
        let cmp = SearchComparison {
            case_sensitive,
            normalized,
        };
        let prepared: Vec<String> = queries
            .iter()
            .map(|q| cmp.prepare(q).into_owned())
            .collect();
        if prepared.iter().any(|q| q.is_empty()) {
            return Err("queries must not contain empty strings".to_string());
        }
        Ok(Self {
            queries,
            prepared,
            cmp,
            mode,
        })
    }

    fn line_flags(&self, line: &str) -> Vec<bool> {
        let prepared_line = self.cmp.prepare(line);
        self.prepared
            .iter()
            .map(|q| prepared_line.contains(q.as_str()))
            .collect()
    }

    fn matched_queries(&self, flags: &[bool]) -> Vec<String> {
        self.queries
            .iter()
            .zip(flags)
            .filter_map(|(q, m)| m.then(|| q.clone()))
            .collect()
    }
}

fn build_match(
    root: &Path,
    path: &Path,
    lines: &[&str],
    match_start: usize,
    match_end: usize,
    context_lines: usize,
    matched_queries: Vec<String>,
) -> MemorySearchMatch {
    let content_start = match_start.saturating_sub(context_lines);
    let content_end = match_end
        .saturating_add(context_lines)
        .saturating_add(1)
        .min(lines.len());
    MemorySearchMatch {
        path: display_relative_path(root, path),
        match_line_number: match_start + 1,
        content_start_line_number: content_start + 1,
        content: lines[content_start..content_end].join("\n"),
        matched_queries,
    }
}

fn search_single_file(
    root: &Path,
    path: &Path,
    matcher: &SearchMatcher,
    context_lines: usize,
    matches: &mut Vec<MemorySearchMatch>,
) -> Result<(), String> {
    let content = match fs::read_to_string(path) {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return Ok(()),
        Err(e) => return Err(format!("Failed to read '{}': {}", path.display(), e)),
    };
    let lines: Vec<&str> = content.lines().collect();
    let flags: Vec<Vec<bool>> = lines.iter().map(|l| matcher.line_flags(l)).collect();

    match &matcher.mode {
        SearchMatchMode::Any => {
            for (idx, f) in flags.iter().enumerate() {
                if f.iter().any(|&m| m) {
                    matches.push(build_match(
                        root, path, &lines, idx, idx, context_lines, matcher.matched_queries(f),
                    ));
                }
            }
        }
        SearchMatchMode::AllOnSameLine => {
            for (idx, f) in flags.iter().enumerate() {
                if f.iter().all(|&m| m) {
                    matches.push(build_match(
                        root, path, &lines, idx, idx, context_lines, matcher.matched_queries(f),
                    ));
                }
            }
        }
        SearchMatchMode::AllWithinLines { line_count } => {
            let mut windows: Vec<(usize, usize, Vec<bool>)> = Vec::new();
            for start in 0..lines.len() {
                if !flags[start].iter().any(|&m| m) {
                    continue;
                }
                let last_allowed = start
                    .saturating_add(line_count.saturating_sub(1))
                    .min(lines.len().saturating_sub(1));
                let mut agg = vec![false; matcher.queries.len()];
                for (end, lf) in flags.iter().enumerate().take(last_allowed + 1).skip(start) {
                    for (i, &m) in lf.iter().enumerate() {
                        agg[i] |= m;
                    }
                    if agg.iter().all(|&m| m) {
                        windows.push((start, end, agg));
                        break;
                    }
                }
            }
            for (idx, (s, e, mf)) in windows.iter().enumerate() {
                let contains_inner = windows.iter().enumerate().any(|(oi, (os, oe, _))| {
                    idx != oi && s <= os && e >= oe && (s != os || e != oe)
                });
                if !contains_inner {
                    matches.push(build_match(
                        root, path, &lines, *s, *e, context_lines, matcher.matched_queries(mf),
                    ));
                }
            }
        }
    }
    Ok(())
}

pub fn execute_search(
    project_root: &str,
    queries: Vec<String>,
    match_mode: Option<SearchMatchMode>,
    path: Option<String>,
    cursor: Option<String>,
    context_lines: Option<usize>,
    case_sensitive: Option<bool>,
    normalized: Option<bool>,
    max_results: Option<usize>,
) -> Result<SearchMemoriesResponse, String> {
    let mode = match_mode.unwrap_or(SearchMatchMode::Any);
    let matcher = SearchMatcher::new(
        queries.clone(),
        mode.clone(),
        case_sensitive.unwrap_or(false),
        normalized.unwrap_or(false),
    )?;
    let root = memory_root(project_root, false)?;
    if !root.exists() {
        return Ok(SearchMemoriesResponse {
            queries, match_mode: mode, path, matches: Vec::new(), next_cursor: None, truncated: false,
        });
    }

    let limit = max_results.unwrap_or(DEFAULT_SEARCH_MAX_RESULTS).clamp(1, MAX_SEARCH_RESULTS);
    let ctx_lines = context_lines.unwrap_or(2).min(10);
    let start_index = match cursor.as_deref() {
        Some(c) if !c.trim().is_empty() => c.trim().parse::<usize>().map_err(|_| format!("Invalid cursor '{}'", c))?,
        _ => 0,
    };

    let target = resolve_scoped_path(&root, path.as_deref())?;
    let Ok(meta) = fs::symlink_metadata(&target) else {
        return Ok(SearchMemoriesResponse {
            queries, match_mode: mode, path, matches: Vec::new(), next_cursor: None, truncated: false,
        });
    };
    if meta.file_type().is_symlink() {
        return Err("Symlink access is not permitted".to_string());
    }

    let mut all_matches = Vec::new();
    if meta.is_file() {
        search_single_file(&root, &target, &matcher, ctx_lines, &mut all_matches)?;
    } else if meta.is_dir() {
        let mut stack = vec![target];
        while let Some(dir) = stack.pop() {
            let entries = read_sorted_dir_entries(&dir)?;
            let mut subdirs = Vec::new();
            for (p, m) in entries {
                if m.is_dir() {
                    subdirs.push(p);
                } else if m.is_file() {
                    let rel = display_relative_path(&root, &p);
                    if rel == "state.json" && path.is_none() {
                        continue;
                    }
                    search_single_file(&root, &p, &matcher, ctx_lines, &mut all_matches)?;
                }
            }
            for sd in subdirs.into_iter().rev() {
                stack.push(sd);
            }
        }
    }

    if start_index > all_matches.len() {
        return Ok(SearchMemoriesResponse {
            queries, match_mode: mode, path, matches: Vec::new(), next_cursor: None, truncated: false,
        });
    }

    let end_index = start_index.saturating_add(limit).min(all_matches.len());
    let next_cursor = (end_index < all_matches.len()).then(|| end_index.to_string());
    let truncated = next_cursor.is_some();

    Ok(SearchMemoriesResponse {
        queries,
        match_mode: mode,
        path,
        matches: all_matches.drain(start_index..end_index).collect(),
        next_cursor,
        truncated,
    })
}
