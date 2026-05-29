const { invoke } = window.__TAURI__.core;
const { event } = window.__TAURI__;

// Local mirror of the widget's prefs (the widget is the source of truth).
// localStorage is shared across same-origin windows, so we read it directly
// for the correct initial state; the event roundtrip is a live-sync backup.
const prefs = { size: "normal", theme: "dark", corner: "br" };
let autostartOn = false;

function loadFromStorage() {
  try {
    Object.assign(prefs, JSON.parse(localStorage.getItem("ccw") || "{}"));
  } catch {}
}
function saveToStorage() {
  localStorage.setItem(
    "ccw",
    JSON.stringify({ size: prefs.size, theme: prefs.theme, corner: prefs.corner })
  );
}

function markPrefs() {
  document.querySelectorAll(".seg").forEach((seg) => {
    const group = seg.dataset.group;
    if (group === "autostart") return;
    seg.querySelectorAll("button").forEach((b) => {
      b.classList.toggle("active", b.dataset.val === prefs[group]);
    });
  });
}
function markAutostart() {
  document.querySelectorAll('.seg[data-group="autostart"] button').forEach((b) => {
    b.classList.toggle("active", (b.dataset.val === "on") === autostartOn);
  });
}

// Receive current prefs from the widget, then highlight the active choices.
event.listen("ccw://prefs", (e) => {
  Object.assign(prefs, e.payload || {});
  markPrefs();
});

document.querySelectorAll(".seg button").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const group = btn.parentElement.dataset.group;
    const val = btn.dataset.val;
    if (group === "autostart") {
      try {
        autostartOn = await invoke("set_autostart", { enable: val === "on" });
      } catch (_) {}
      markAutostart();
      return;
    }
    prefs[group] = val;
    saveToStorage();
    markPrefs();
    event.emit("ccw://set-pref", { group, val }); // widget applies live
  });
});

window.addEventListener("DOMContentLoaded", async () => {
  loadFromStorage(); // shared localStorage = correct initial state
  markPrefs();
  event.emit("ccw://get-prefs"); // backup live-sync request
  try {
    autostartOn = await invoke("get_autostart");
  } catch (_) {
    autostartOn = false;
  }
  markAutostart();
});
