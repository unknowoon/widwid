// Prevents additional console window on Windows in release, DO NOT REMOVE!!
// Guarded with target_os = "windows" so release builds also compile on macOS/Linux,
// where `windows_subsystem` is not a valid attribute.
#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

fn main() {
    cc_usage_widget_lib::run()
}
