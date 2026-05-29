// Reads the sidecar file written by the Claude Code statusLine hook
// (%LOCALAPPDATA%\ccwidget\status.json). This is the ONLY ToS-safe local source
// of server-AUTHORITATIVE rate-limit data: 5h / 7d used_percentage and the real
// reset timestamps. Everything degrades gracefully to None if the file is
// missing or a field is absent (e.g. before the first API response, or on plans
// where Claude Code does not emit rate_limits).

use chrono::Utc;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Default)]
struct Window {
    #[serde(default)]
    used_percentage: Option<f64>,
    #[serde(default)]
    resets_at: Option<i64>, // epoch SECONDS
}

#[derive(Deserialize, Default)]
struct RateLimits {
    #[serde(default)]
    five_hour: Window,
    #[serde(default)]
    seven_day: Window,
}

#[derive(Deserialize, Default)]
struct Cost {
    #[serde(default)]
    total_cost_usd: Option<f64>,
}

#[derive(Deserialize, Default)]
struct Sidecar {
    #[serde(default)]
    captured_at: Option<i64>, // epoch SECONDS
    #[serde(default)]
    rate_limits: Option<RateLimits>,
    #[serde(default)]
    cost: Option<Cost>,
}

#[derive(Serialize, Clone, Default)]
pub struct Authoritative {
    pub available: bool, // true if at least one used_percentage is present
    pub five_hour_pct: Option<f64>,
    pub five_hour_resets_at: Option<i64>, // epoch SECONDS
    pub seven_day_pct: Option<f64>,
    pub seven_day_resets_at: Option<i64>,
    pub session_cost_usd: Option<f64>,
    pub age_secs: Option<i64>, // how old the captured value is
}

pub fn read() -> Authoritative {
    let mut a = Authoritative::default();
    // Cross-platform: ~/.cc-usage-widget/status.json (matches capture.mjs on Win/Mac/Linux).
    let path = match dirs::home_dir() {
        Some(d) => d.join(".cc-usage-widget").join("status.json"),
        None => return a,
    };
    let txt = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(_) => return a,
    };
    let s: Sidecar = match serde_json::from_str(&txt) {
        Ok(s) => s,
        Err(_) => return a,
    };
    if let Some(c) = s.captured_at {
        a.age_secs = Some(Utc::now().timestamp() - c);
    }
    if let Some(rl) = s.rate_limits {
        a.five_hour_pct = rl.five_hour.used_percentage;
        a.five_hour_resets_at = rl.five_hour.resets_at;
        a.seven_day_pct = rl.seven_day.used_percentage;
        a.seven_day_resets_at = rl.seven_day.resets_at;
    }
    if let Some(c) = s.cost {
        a.session_cost_usd = c.total_cost_usd;
    }
    a.available = a.five_hour_pct.is_some() || a.seven_day_pct.is_some();
    a
}
