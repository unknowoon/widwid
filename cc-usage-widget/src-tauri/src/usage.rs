// Reads Claude Code usage from local JSONL transcripts and computes:
//   - the active 5-hour session block (ccusage-compatible: floor first ts to UTC hour,
//     split on >5h idle gaps; "active" = recent activity AND within block end)
//   - today's cumulative total (local day)
//   - last-60-minute per-minute token buckets (zero-filled)
//   - burn rate and the peak historical 5h block (used as an honest "vs your peak" gauge)
//
// CRITICAL: one API turn is written as multiple JSONL lines repeating the SAME usage,
// so records are de-duplicated by message.id before any aggregation.

use chrono::{DateTime, Datelike, Local, TimeZone, Timelike, Utc};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::BufRead;
use walkdir::WalkDir;

const FIVE_H_MS: i64 = 5 * 60 * 60 * 1000;

#[derive(Serialize, Clone, Default)]
pub struct TokenSet {
    pub input: u64,
    pub output: u64,
    pub cache_creation: u64,
    pub cache_read: u64,
}

impl TokenSet {
    fn add(&mut self, r: &Rec) {
        self.input += r.input;
        self.output += r.output;
        self.cache_creation += r.cc;
        self.cache_read += r.cr;
    }
    // Headline = billable "new" tokens; cheap cache_read is excluded.
    fn headline(&self) -> u64 {
        self.input + self.output + self.cache_creation
    }
}

#[derive(Serialize, Clone)]
pub struct MinuteBucket {
    pub t_ms: i64,
    pub tokens: u64,
}

#[derive(Serialize, Clone)]
pub struct UsageSnapshot {
    pub five_hour: TokenSet,
    pub today: TokenSet,
    pub seven_day: TokenSet,
    pub seven_day_opus: TokenSet,
    pub cost_5h: f64,
    pub cost_today: f64,
    pub cost_7d: f64,
    pub block_start_ms: i64,
    pub reset_at_ms: i64,
    pub now_ms: i64,
    pub burn_rate_per_min: f64,
    pub peak_block: u64,
    pub per_minute: Vec<MinuteBucket>,
    pub session_count: usize,
    pub record_count: usize,
    pub error: Option<String>,
}

struct Rec {
    ts: i64,
    input: u64,
    output: u64,
    cc: u64,
    cr: u64,
    model: String,
}

// Approximate API-equivalent USD by model family (public list prices).
// Tuple = (input, output, cache_write, cache_read) USD per 1M tokens.
fn price(model: &str) -> (f64, f64, f64, f64) {
    if model.contains("opus") {
        (15.0, 75.0, 18.75, 1.5)
    } else if model.contains("haiku") {
        (1.0, 5.0, 1.25, 0.1)
    } else {
        (3.0, 15.0, 3.75, 0.3) // sonnet / default
    }
}
fn rec_cost(r: &Rec) -> f64 {
    let (pi, po, pw, pr) = price(&r.model);
    (r.input as f64 * pi + r.output as f64 * po + r.cc as f64 * pw + r.cr as f64 * pr) / 1_000_000.0
}

fn floor_to_hour(ms: i64) -> i64 {
    let dt = Utc.timestamp_millis_opt(ms).single().unwrap_or_else(Utc::now);
    dt.with_minute(0)
        .and_then(|d| d.with_second(0))
        .and_then(|d| d.with_nanosecond(0))
        .map(|d| d.timestamp_millis())
        .unwrap_or(ms)
}

pub fn collect() -> UsageSnapshot {
    let now = Utc::now().timestamp_millis();
    let mut snap = UsageSnapshot {
        five_hour: TokenSet::default(),
        today: TokenSet::default(),
        seven_day: TokenSet::default(),
        seven_day_opus: TokenSet::default(),
        cost_5h: 0.0,
        cost_today: 0.0,
        cost_7d: 0.0,
        block_start_ms: 0,
        reset_at_ms: 0,
        now_ms: now,
        burn_rate_per_min: 0.0,
        peak_block: 0,
        per_minute: Vec::new(),
        session_count: 0,
        record_count: 0,
        error: None,
    };

    let home = match dirs::home_dir() {
        Some(h) => h,
        None => {
            snap.error = Some("home directory not found".into());
            return snap;
        }
    };
    let root = home.join(".claude").join("projects");
    if !root.exists() {
        snap.error = Some(format!("not found: {}", root.display()));
        return snap;
    }

    // Dedup by message.id across ALL projects/sessions (the 5h limit is account-wide).
    let mut seen: HashMap<String, Rec> = HashMap::new();
    let mut sessions: HashSet<String> = HashSet::new();
    // Parse files touched in the last ~8 days: enough for the active 5h block,
    // today, the 7-day rolling (weekly) window, and the 60-minute series.
    let cutoff = now - 8 * 24 * 60 * 60 * 1000;

    for entry in WalkDir::new(&root).into_iter().filter_map(|e| e.ok()) {
        let p = entry.path();
        if !p.is_file() || p.extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        if let Ok(md) = entry.metadata() {
            if let Ok(modt) = md.modified() {
                if let Ok(dur) = modt.duration_since(std::time::UNIX_EPOCH) {
                    if (dur.as_millis() as i64) < cutoff {
                        continue;
                    }
                }
            }
        }
        // Rust opens files with shared read/write, so reading a file Claude Code
        // is appending to is safe.
        let file = match std::fs::File::open(p) {
            Ok(f) => f,
            Err(_) => continue,
        };
        for line in std::io::BufReader::new(file).lines() {
            let line = match line {
                Ok(l) if !l.trim().is_empty() => l,
                _ => continue,
            };
            let v: serde_json::Value = match serde_json::from_str(&line) {
                Ok(v) => v,
                Err(_) => continue, // skip partial / malformed lines
            };
            if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
                continue;
            }
            let msg = match v.get("message") {
                Some(m) => m,
                None => continue,
            };
            let usage = match msg.get("usage") {
                Some(u) => u,
                None => continue,
            };
            let id = match msg.get("id").and_then(|i| i.as_str()) {
                Some(s) => s,
                None => continue,
            };
            // Composite dedup key: message id + requestId guards against the same
            // id reappearing across a session fork/resume.
            let req = v.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            let key = format!("{}:{}", id, req);
            if seen.contains_key(&key) {
                continue;
            }
            let ts = match v.get("timestamp").and_then(|t| t.as_str()) {
                Some(s) => match DateTime::parse_from_rfc3339(s) {
                    Ok(d) => d.timestamp_millis(),
                    Err(_) => continue,
                },
                None => continue,
            };
            let g = |k: &str| usage.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
            seen.insert(
                key,
                Rec {
                    ts,
                    input: g("input_tokens"),
                    output: g("output_tokens"),
                    cc: g("cache_creation_input_tokens"),
                    cr: g("cache_read_input_tokens"),
                    model: msg
                        .get("model")
                        .and_then(|m| m.as_str())
                        .unwrap_or("")
                        .to_string(),
                },
            );
            if let Some(sid) = v.get("sessionId").and_then(|s| s.as_str()) {
                sessions.insert(sid.to_string());
            }
        }
    }

    snap.record_count = seen.len();
    snap.session_count = sessions.len();

    let mut recs: Vec<Rec> = seen.into_values().collect();
    recs.sort_by_key(|r| r.ts);

    // Build 5h blocks (ccusage rules): new block when gap-from-start > 5h OR gap-from-last > 5h.
    let mut blocks: Vec<(i64, i64, TokenSet)> = Vec::new(); // (start_floored, last_ts, tokens)
    for r in &recs {
        let new_block = match blocks.last() {
            None => true,
            Some((bs, lt, _)) => (r.ts - *bs > FIVE_H_MS) || (r.ts - *lt > FIVE_H_MS),
        };
        if new_block {
            blocks.push((floor_to_hour(r.ts), r.ts, TokenSet::default()));
        }
        let b = blocks.last_mut().unwrap();
        b.1 = r.ts;
        b.2.add(r);
    }

    snap.peak_block = blocks.iter().map(|b| b.2.headline()).max().unwrap_or(0);

    // Active block: recent activity AND we are still within its 5h end.
    if let Some((bs, lt, toks)) = blocks.last() {
        if now - *lt < FIVE_H_MS && now < *bs + FIVE_H_MS {
            snap.five_hour = toks.clone();
            snap.block_start_ms = *bs;
            snap.reset_at_ms = *bs + FIVE_H_MS;
            let elapsed_min = ((now - *bs) as f64 / 60000.0).max(1.0);
            snap.burn_rate_per_min = toks.headline() as f64 / elapsed_min;
        }
    }

    // Today (local day) + 7-day rolling (weekly limit) + Opus-only 7-day + costs.
    let ln = Local::now();
    let midnight_ms = Local
        .with_ymd_and_hms(ln.year(), ln.month(), ln.day(), 0, 0, 0)
        .single()
        .map(|m| m.timestamp_millis())
        .unwrap_or(now);
    let week_ms = now - 7 * 24 * 60 * 60 * 1000;
    for r in &recs {
        let c = rec_cost(r);
        if r.ts >= midnight_ms {
            snap.today.add(r);
            snap.cost_today += c;
        }
        if r.ts >= week_ms {
            snap.seven_day.add(r);
            snap.cost_7d += c;
            if r.model.contains("opus") {
                snap.seven_day_opus.add(r);
            }
        }
        if snap.block_start_ms > 0 && r.ts >= snap.block_start_ms && r.ts < snap.reset_at_ms {
            snap.cost_5h += c;
        }
    }

    // Last 60 minutes, one bucket per minute, zero-filled.
    let cur_min = (now / 60000) * 60000;
    let start_min = cur_min - 59 * 60000;
    let mut bmap: HashMap<i64, u64> = HashMap::new();
    for r in &recs {
        if r.ts >= start_min {
            let m = (r.ts / 60000) * 60000;
            *bmap.entry(m).or_insert(0) += r.input + r.output + r.cc;
        }
    }
    let mut per_minute = Vec::with_capacity(60);
    for i in 0..60 {
        let m = start_min + i * 60000;
        per_minute.push(MinuteBucket {
            t_ms: m,
            tokens: *bmap.get(&m).unwrap_or(&0),
        });
    }
    snap.per_minute = per_minute;

    snap
}
