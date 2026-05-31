// Self-installing Claude Code statusLine hook.
//
// The server-AUTHORITATIVE rate-limit data (5h / 7d `used_percentage` + real
// reset timestamps) is exposed by Claude Code ONLY on the JSON it pipes to a
// `statusLine` command on stdin — it is not in the JSONL transcripts and no
// other hook event carries it. So to surface a real 5h/7d badge the widget must
// register itself as that statusLine command and capture the JSON to a sidecar
// (`~/.cc-usage-widget/status.json`) that `statusline.rs` reads.
//
// Rather than ship a separate Node script, the widget binary IS the hook: run
// with `--statusline` it captures the sidecar and exits (see main.rs). On normal
// GUI startup it self-registers in `~/.claude/settings.json`.
//
// `statusLine` accepts only a single command (no array / chaining), so if the
// user already has one we WRAP it: our command runs the original as a subprocess,
// prints its output, then appends our `5h · 7d · $` tail — the existing status
// line is preserved. The original is remembered in `hook-state.json` so it can be
// restored (tray → "Restore original status line").

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

fn home_join(rel: &str) -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(rel))
}

fn cc_dir() -> Option<PathBuf> {
    home_join(".cc-usage-widget")
}

fn state_path() -> Option<PathBuf> {
    cc_dir().map(|d| d.join("hook-state.json"))
}

fn settings_path() -> Option<PathBuf> {
    home_join(".claude/settings.json")
}

// Remembers what we wrapped (to restore it) and which command we installed (to
// stay idempotent and recognise our own entry across launches).
#[derive(Serialize, Deserialize, Default)]
struct HookState {
    #[serde(default)]
    wrapped_command: Option<String>,
    #[serde(default)]
    our_command: Option<String>,
    #[serde(default)]
    disabled: bool, // set by restore(); stops a later launch from re-installing
}

fn load_state() -> HookState {
    state_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_state(s: &HookState) {
    if let Some(dir) = cc_dir() {
        let _ = std::fs::create_dir_all(&dir);
    }
    if let (Some(p), Ok(body)) = (state_path(), serde_json::to_string_pretty(s)) {
        let _ = std::fs::write(p, body);
    }
}

// A statusLine command is "ours" (current binary, an older build, or the legacy
// Node `capture.mjs`) and must be REPLACED rather than wrapped — otherwise we'd
// nest our own capturer.
fn is_ours(cmd: &str) -> bool {
    cmd.contains("--statusline")
        || cmd.contains("cc-usage-widget")
        || cmd.contains("cc_usage_widget")
        || cmd.contains(".cc-usage-widget")
        || cmd.contains("capture.mjs")
}

// =========================== capture runtime (`--statusline`) ================

// Invoked by Claude Code after each message (and every `refreshInterval`s). Reads
// the session JSON on stdin, writes the sidecar, and prints the status line. Must
// never panic or block the status line on an error.
pub fn capture() {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let parsed: Value = serde_json::from_str(&input).unwrap_or(Value::Null);

    write_sidecar(&parsed);

    // Delegate to any wrapped (pre-existing) status line, else lead with the model.
    let state = load_state();
    let mut line = String::new();
    match state.wrapped_command.as_deref() {
        Some(orig) if !orig.is_empty() => {
            if let Some(out) = run_wrapped(orig, &input) {
                line.push_str(out.trim_end());
            }
        }
        _ => {
            let model = parsed
                .get("model")
                .and_then(|m| m.get("display_name"))
                .and_then(|v| v.as_str())
                .unwrap_or("Claude");
            line.push_str(model);
        }
    }

    let tail = build_tail(&parsed);
    if !tail.is_empty() {
        if !line.is_empty() {
            line.push_str("  ·  ");
        }
        line.push_str(&tail);
    }

    let _ = std::io::stdout().write_all(line.as_bytes());
}

// Atomic (tmp + rename) so the widget — which polls every 3s — never reads a
// half-written file. Shape matches statusline.rs's Sidecar reader.
fn write_sidecar(parsed: &Value) {
    let dir = match cc_dir() {
        Some(d) => d,
        None => return,
    };
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let out = json!({
        "captured_at": chrono::Utc::now().timestamp(), // epoch seconds → "N분 전 값"
        "rate_limits": parsed.get("rate_limits").cloned().unwrap_or(Value::Null),
        "cost": parsed.get("cost").cloned().unwrap_or(Value::Null),
    });
    let tmp = dir.join("status.json.tmp");
    if std::fs::write(&tmp, out.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, dir.join("status.json"));
    }
}

// `model · 5h NN% · 7d NN% · $X.XX`, omitting any field that is absent. The 5h/7d
// values only appear for Pro/Max after the first API response in a session.
fn build_tail(parsed: &Value) -> String {
    let rl = parsed.get("rate_limits");
    let pct = |window: &str| -> Option<i64> {
        rl.and_then(|r| r.get(window))
            .and_then(|w| w.get("used_percentage"))
            .and_then(|v| v.as_f64())
            .map(|p| p.round() as i64)
    };
    let mut parts: Vec<String> = Vec::new();
    if let Some(p) = pct("five_hour") {
        parts.push(format!("5h {p}%"));
    }
    if let Some(p) = pct("seven_day") {
        parts.push(format!("7d {p}%"));
    }
    if let Some(usd) = parsed
        .get("cost")
        .and_then(|c| c.get("total_cost_usd"))
        .and_then(|v| v.as_f64())
    {
        parts.push(format!("${usd:.2}"));
    }
    parts.join("  ·  ")
}

// Run the wrapped original status line exactly as Claude Code would (through a
// shell), feeding it the same stdin, and return its stdout. stdin is written from
// a thread so a chatty child can't deadlock the pipe.
fn run_wrapped(orig: &str, input: &str) -> Option<String> {
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.arg("/C").arg(orig);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new("sh");
        c.arg("-c").arg(orig);
        c
    };
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    if let Some(mut sin) = child.stdin.take() {
        let buf = input.to_owned();
        std::thread::spawn(move || {
            let _ = sin.write_all(buf.as_bytes());
        });
    }
    let out = child.wait_with_output().ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

// =========================== install / restore ==============================

// Called on GUI startup. Registers the widget as the statusLine command,
// wrapping any pre-existing (foreign) one. Idempotent; best-effort.
pub fn ensure_installed() {
    if let Err(e) = try_install() {
        eprintln!("cc-usage-widget: statusLine hook not installed: {e}");
    }
}

fn read_settings(path: &PathBuf) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(t) if !t.trim().is_empty() => {
            serde_json::from_str(&t).map_err(|e| format!("settings.json parse error: {e}"))
        }
        _ => Ok(json!({})),
    }
}

fn write_settings_atomic(path: &PathBuf, root: &Value) -> Result<(), String> {
    let body = serde_json::to_string_pretty(root).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.cc-usage-widget-tmp");
    std::fs::write(&tmp, body).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

// Build the statusLine object, preserving the user's padding/refreshInterval and
// defaulting them when absent (refreshInterval keeps the badge fresh on a timer).
fn status_line_obj(command: &str, prev: Option<&Value>) -> Value {
    let padding = prev
        .and_then(|s| s.get("padding"))
        .cloned()
        .unwrap_or(json!(2));
    let refresh = prev
        .and_then(|s| s.get("refreshInterval"))
        .cloned()
        .unwrap_or(json!(5));
    json!({
        "type": "command",
        "command": command,
        "padding": padding,
        "refreshInterval": refresh,
    })
}

fn try_install() -> Result<(), String> {
    let mut state = load_state();
    if state.disabled {
        return Ok(()); // user restored their own status line; don't fight them
    }

    let exe = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .into_owned();
    let our_command = format!("\"{exe}\" --statusline");

    let settings = settings_path().ok_or("no home directory")?;
    let claude_dir = settings.parent().ok_or("bad settings path")?.to_path_buf();
    std::fs::create_dir_all(&claude_dir).map_err(|e| e.to_string())?;

    let mut root = read_settings(&settings)?;
    if !root.is_object() {
        return Err("settings.json is not a JSON object".into());
    }

    let existing = root
        .get("statusLine")
        .and_then(|s| s.get("command"))
        .and_then(|c| c.as_str())
        .map(str::to_owned);

    // Decide what (if anything) to wrap.
    let wrapped = match existing.as_deref() {
        None => state.wrapped_command.clone(),
        Some(c) if is_ours(c) => state.wrapped_command.clone(),
        Some(c) => Some(c.to_owned()),
    };

    // Nothing to change?
    let up_to_date = existing.as_deref() == Some(our_command.as_str())
        && state.our_command.as_deref() == Some(our_command.as_str())
        && state.wrapped_command == wrapped;
    if up_to_date {
        return Ok(());
    }

    // One-time pristine backup before our first modification.
    let backup = settings.with_extension("json.cc-usage-widget-backup");
    if !backup.exists() {
        if let Ok(orig) = std::fs::read(&settings) {
            let _ = std::fs::write(&backup, orig);
        }
    }

    let prev = root.get("statusLine").cloned();
    root["statusLine"] = status_line_obj(&our_command, prev.as_ref());
    write_settings_atomic(&settings, &root)?;

    state.wrapped_command = wrapped;
    state.our_command = Some(our_command);
    save_state(&state);
    Ok(())
}

// Tray action: put the user's original status line back (or remove ours if there
// was none) and stop re-installing on future launches.
pub fn restore() {
    if let Err(e) = try_restore() {
        eprintln!("cc-usage-widget: could not restore status line: {e}");
    }
}

fn try_restore() -> Result<(), String> {
    let state = load_state();
    let settings = settings_path().ok_or("no home directory")?;
    let mut root = read_settings(&settings)?;
    if !root.is_object() {
        return Err("settings.json is not a JSON object".into());
    }

    match state.wrapped_command.as_deref() {
        Some(orig) if !orig.is_empty() => {
            let prev = root.get("statusLine").cloned();
            root["statusLine"] = status_line_obj(orig, prev.as_ref());
        }
        _ => {
            // We added the statusLine ourselves → remove it entirely.
            if let Some(obj) = root.as_object_mut() {
                obj.remove("statusLine");
            }
        }
    }
    write_settings_atomic(&settings, &root)?;

    save_state(&HookState {
        wrapped_command: None,
        our_command: None,
        disabled: true,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Each scenario runs under a throwaway $HOME so install/restore touch a fake
    // settings.json, never the real one. dirs::home_dir() honours $HOME on Unix.
    fn fresh_home(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ccwidget-test-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".claude")).unwrap();
        std::env::set_var("HOME", &dir);
        dir
    }

    fn read_json(p: &PathBuf) -> Value {
        serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
    }

    #[test]
    fn install_wraps_restores_and_is_idempotent() {
        // --- existing FOREIGN status line must be wrapped, not clobbered ---
        let home = fresh_home("wrap");
        let settings = home.join(".claude/settings.json");
        std::fs::write(
            &settings,
            r#"{"theme":"dark","statusLine":{"type":"command","command":"my-original-bar","padding":1,"refreshInterval":3}}"#,
        )
        .unwrap();

        ensure_installed();
        let root = read_json(&settings);
        assert!(
            root["statusLine"]["command"].as_str().unwrap().contains("--statusline"),
            "our command should be installed"
        );
        assert_eq!(root["theme"], json!("dark"), "unrelated keys preserved");
        assert_eq!(root["statusLine"]["padding"], json!(1), "padding preserved");
        assert_eq!(root["statusLine"]["refreshInterval"], json!(3), "refreshInterval preserved");
        assert!(
            home.join(".claude/settings.json.cc-usage-widget-backup").exists(),
            "pristine backup written"
        );
        assert_eq!(
            load_state().wrapped_command.as_deref(),
            Some("my-original-bar"),
            "original command remembered for restore"
        );

        // Running again is a no-op (no churn on every launch).
        let before = std::fs::read_to_string(&settings).unwrap();
        ensure_installed();
        assert_eq!(before, std::fs::read_to_string(&settings).unwrap(), "second install is a no-op");
        assert_eq!(load_state().wrapped_command.as_deref(), Some("my-original-bar"));

        // Restore puts the original back and stops re-installing.
        restore();
        assert_eq!(
            read_json(&settings)["statusLine"]["command"],
            json!("my-original-bar"),
            "original restored"
        );
        assert!(load_state().disabled, "disabled after restore");
        ensure_installed();
        assert_eq!(
            read_json(&settings)["statusLine"]["command"],
            json!("my-original-bar"),
            "stays restored while disabled"
        );
        let _ = std::fs::remove_dir_all(&home);

        // --- NO existing status line: add ours, restore removes it cleanly ---
        let home = fresh_home("fresh");
        let settings = home.join(".claude/settings.json");
        std::fs::write(&settings, r#"{"theme":"light"}"#).unwrap();
        ensure_installed();
        assert!(read_json(&settings)["statusLine"]["command"]
            .as_str()
            .unwrap()
            .contains("--statusline"));
        assert_eq!(load_state().wrapped_command, None, "nothing was wrapped");
        restore();
        let root = read_json(&settings);
        assert!(root.get("statusLine").is_none(), "our added statusLine removed on restore");
        assert_eq!(root["theme"], json!("light"), "unrelated keys preserved through restore");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn legacy_capture_mjs_is_replaced_not_wrapped() {
        let home = fresh_home("legacy");
        let settings = home.join(".claude/settings.json");
        std::fs::write(
            &settings,
            r#"{"statusLine":{"type":"command","command":"/usr/local/bin/node /Users/x/.cc-usage-widget/capture.mjs"}}"#,
        )
        .unwrap();
        ensure_installed();
        assert!(read_json(&settings)["statusLine"]["command"]
            .as_str()
            .unwrap()
            .contains("--statusline"));
        assert_eq!(
            load_state().wrapped_command, None,
            "our own legacy capturer is replaced, never wrapped"
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn tail_formats_present_fields_only() {
        let full = json!({
            "rate_limits": {"five_hour": {"used_percentage": 23.5}, "seven_day": {"used_percentage": 41.2}},
            "cost": {"total_cost_usd": 0.014}
        });
        assert_eq!(build_tail(&full), "5h 24%  ·  7d 41%  ·  $0.01");
        assert_eq!(build_tail(&json!({})), "", "absent fields produce empty tail");
        assert_eq!(
            build_tail(&json!({"rate_limits": {"five_hour": {"used_percentage": 10.0}}})),
            "5h 10%",
            "only present windows are shown"
        );
    }
}
