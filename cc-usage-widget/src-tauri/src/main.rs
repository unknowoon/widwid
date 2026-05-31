// Prevents additional console window on Windows in release, DO NOT REMOVE!!
// Guarded with target_os = "windows" so release builds also compile on macOS/Linux,
// where `windows_subsystem` is not a valid attribute.
#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

fn main() {
    // When Claude Code invokes us as its statusLine command (`--statusline`), run
    // headless: capture the rate-limit sidecar (and delegate to any wrapped status
    // line), then exit BEFORE any Tauri/window init so no widget window appears.
    if std::env::args().any(|a| a == "--statusline") {
        cc_usage_widget_lib::statusline_capture();
        return;
    }
    cc_usage_widget_lib::run()
}
