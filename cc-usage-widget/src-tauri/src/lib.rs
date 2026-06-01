mod hook;
mod statusline;
mod usage;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{LogicalSize, Manager, PhysicalPosition, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

// Combines the JSONL-derived snapshot with the authoritative statusLine sidecar.
#[derive(serde::Serialize)]
struct FullSnapshot {
    #[serde(flatten)]
    usage: usage::UsageSnapshot,
    authoritative: statusline::Authoritative,
}

#[tauri::command]
fn get_usage() -> FullSnapshot {
    FullSnapshot {
        usage: usage::collect(),
        authoritative: statusline::read(),
    }
}

// Whether "start on login" is currently registered for this executable.
#[tauri::command]
fn get_autostart(app: tauri::AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

// User-controlled toggle for "start on login". Returns the resulting state.
#[tauri::command]
fn set_autostart(app: tauri::AppHandle, enable: bool) -> bool {
    let mgr = app.autolaunch();
    let _ = if enable { mgr.enable() } else { mgr.disable() };
    mgr.is_enabled().unwrap_or(false)
}

// Windows: the window itself is a square, borderless, transparent rectangle and
// the rounded look comes only from the CSS card — so the desktop shows through the
// four transparent corner triangles. Clip the native window to a rounded-rect region
// (matching the card's 14px radius) so the window outline is genuinely rounded, the
// macOS counterpart of the contentView layer-clip in `setup`. Uses physical pixels
// because the region is in device coordinates; must be re-applied after every resize.
#[cfg(target_os = "windows")]
fn round_window(window: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};
    let (Ok(hwnd), Ok(size), Ok(scale)) =
        (window.hwnd(), window.outer_size(), window.scale_factor())
    else {
        return;
    };
    // 14 CSS px to match `.card { border-radius: 14px }`; *2 because the GDI radius
    // args are the full ellipse diameter. +1 on width/height since the region's right
    // and bottom edges are exclusive.
    let diameter = (14.0 * scale).round() as i32 * 2;
    unsafe {
        let rgn = CreateRoundRectRgn(
            0,
            0,
            size.width as i32 + 1,
            size.height as i32 + 1,
            diameter,
            diameter,
        );
        // SetWindowRgn takes ownership of the region; no DeleteObject needed.
        let _ = SetWindowRgn(hwnd, Some(rgn), true);
    }
}

// Window-control commands always target the MAIN widget window, so they work
// whether invoked from the widget itself or from the settings popup.
#[tauri::command]
fn set_window_size(app: tauri::AppHandle, width: f64, height: f64) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_size(LogicalSize::new(width, height));
        // Re-clip after the size change (e.g. expanding the chart) so the rounded
        // region tracks the new bounds instead of clipping the old, smaller rect.
        #[cfg(target_os = "windows")]
        round_window(&w);
    }
}

// Snap the main widget to a screen corner: "tl" | "tr" | "bl" | "br".
#[tauri::command]
fn snap_corner(app: tauri::AppHandle, corner: String) {
    let w = match app.get_webview_window("main") {
        Some(w) => w,
        None => return,
    };
    if let (Ok(Some(monitor)), Ok(outer)) = (w.primary_monitor(), w.outer_size()) {
        let mon = monitor.size();
        let scale = monitor.scale_factor();
        let margin = (20.0 * scale) as i32;
        let taskbar = (16.0 * scale) as i32; // keep clear of the taskbar at the bottom
        let pad = 0_i32; // transparent margin baked into the window (CSS body padding)
        let left = margin - pad;
        let top = (44.0 * scale) as i32 - pad;
        let right = mon.width as i32 - outer.width as i32 - margin + pad;
        let bottom = mon.height as i32 - outer.height as i32 - margin - taskbar + pad;
        let (x, y) = match corner.as_str() {
            "tl" => (left, top),
            "tr" => (right, top),
            "bl" => (left, bottom),
            _ => (right, bottom), // "br" default
        };
        let _ = w.set_position(PhysicalPosition::new(x.max(0), y.max(0)));
    }
}

// Show the settings popup (created hidden at startup), centered and focused.
#[tauri::command]
fn open_settings(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.center();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// Headless entry point used when launched as Claude Code's `--statusline` command.
pub fn statusline_capture() {
    hook::capture();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            get_usage,
            set_window_size,
            snap_corner,
            open_settings,
            get_autostart,
            set_autostart
        ])
        .on_window_event(|window, event| {
            // Keep the settings popup alive: closing it just hides it.
            if window.label() == "settings" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            // Windows: keep the rounded region in sync with the window size. The
            // widget resizes when the chart expands/collapses, and the region is in
            // physical pixels, so re-clip on every Resized to avoid a stale rect.
            #[cfg(target_os = "windows")]
            if window.label() == "main" {
                if let WindowEvent::Resized(_) = event {
                    if let Some(w) = window.app_handle().get_webview_window("main") {
                        round_window(&w);
                    }
                }
            }
        })
        .setup(|app| {
            // Register the widget as Claude Code's statusLine command so it can
            // capture the server-authoritative 5h/7d rate-limit data. Wraps any
            // existing status line (see hook.rs); best-effort, never fatal.
            hook::ensure_installed();

            // Tray icon — the only way to quit/show a frameless, taskbar-hidden window.
            let toggle = MenuItem::with_id(app, "toggle", "Show / Hide", true, None::<&str>)?;
            let restore = MenuItem::with_id(
                app,
                "restore_statusline",
                "Restore original status line",
                true,
                None::<&str>,
            )?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle, &restore, &quit])?;
            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("Claude Code Usage")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "quit" => app.exit(0),
                    "restore_statusline" => hook::restore(),
                    "toggle" => {
                        if let Some(w) = app.get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    }
                    _ => {}
                })
                .build(app)?;

            // Default to the bottom-right corner of the primary monitor.
            if let Some(w) = app.get_webview_window("main") {
                // macOS: enabling transparency (macOSPrivateApi) makes the window `titled`,
                // leaving an opaque title-bar strip ("wall") above the card. Extend the webview
                // under the title bar (full-size content view), make the title bar transparent,
                // hide the title, and mark the window non-opaque so the whole window is just the
                // transparent card.
                #[cfg(target_os = "macos")]
                unsafe {
                    use objc2::{msg_send, runtime::AnyObject};
                    use objc2_app_kit::{NSColor, NSWindow, NSWindowStyleMask, NSWindowTitleVisibility};
                    if let Ok(ptr) = w.ns_window() {
                        let ns: &NSWindow = &*(ptr as *const NSWindow);
                        // Force a genuinely transparent window backing: the card margin
                        // must show the desktop, not opaque black.
                        ns.setOpaque(false);
                        ns.setBackgroundColor(Some(&NSColor::clearColor()));
                        // Neutralise any title bar the private-api path may have left behind.
                        ns.setStyleMask(ns.styleMask() | NSWindowStyleMask::FullSizeContentView);
                        ns.setTitlebarAppearsTransparent(true);
                        ns.setTitleVisibility(NSWindowTitleVisibility::Hidden);
                        // The window itself is a rectangle; clip its content layer to the same
                        // 14pt radius as the CSS card so the square window corners don't poke out
                        // past the rounded card.
                        let content: *mut AnyObject = msg_send![ns, contentView];
                        if !content.is_null() {
                            let _: () = msg_send![content, setWantsLayer: true];
                            let layer: *mut AnyObject = msg_send![content, layer];
                            if !layer.is_null() {
                                let _: () = msg_send![layer, setCornerRadius: 14.0f64];
                                let _: () = msg_send![layer, setMasksToBounds: true];
                            }
                        }
                    }
                }
                if let (Ok(Some(monitor)), Ok(outer)) = (w.primary_monitor(), w.outer_size()) {
                    let mon = monitor.size();
                    let scale = monitor.scale_factor();
                    let margin = (20.0 * scale) as i32;
                    let taskbar = (16.0 * scale) as i32;
                    let pad = 0_i32; // transparent margin baked into the window
                    let x = mon.width as i32 - outer.width as i32 - margin + pad;
                    let y = mon.height as i32 - outer.height as i32 - margin - taskbar + pad;
                    let _ = w.set_position(PhysicalPosition::new(x.max(0), y.max(0)));
                }
                // Windows: round the actual window so the desktop doesn't show through
                // the transparent corners outside the CSS card (mirrors the macOS clip).
                #[cfg(target_os = "windows")]
                round_window(&w);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
