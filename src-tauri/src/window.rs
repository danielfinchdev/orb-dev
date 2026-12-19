// Orb's window: no Windows title bar (the app draws its own minimise / maximise / close and moves the window by its top
// bars: src/ui/lib/tauri-bridge.js), the size of the interface (interfaz.json), the theme's background before the page
// paints, only Orb's own pages, and the question before closing with tasks running. As Orb 3.8.0 did.
use crate::engine::{self, Engine};
use crate::protocol;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

pub struct Ui {
  zoom: Mutex<f64>,
  interface_file: PathBuf,
  hidden: bool,
  aside: bool,
  closing: AtomicBool,
  maximized: AtomicBool,
  shown: AtomicBool,
}

/// What a test or measurement build (`--features e2e`) may ask: the window's DevTools port and a window that is never
/// shown. Only with a separate data folder (ORB_USER_DATA), so it never touches a real profile. A normal build has
/// neither.
pub struct E2e {
  pub cdp_port: Option<u16>,
  pub hidden: bool,
  /// The window goes to the smallest of several screens and never takes the focus: someone is using the other one.
  pub aside: bool,
}

pub fn e2e(separate_data: bool) -> E2e {
  // Compiled only into the e2e build: the release binary does not even hold these names (checked before a release by
  // scripts/tauri-check-release.mjs).
  #[cfg(feature = "e2e")]
  if separate_data {
    return E2e {
      cdp_port: std::env::var("ORB_E2E_CDP_PORT").ok().and_then(|p| p.parse().ok()),
      hidden: std::env::var("ORB_HIDDEN_WINDOW").as_deref() == Ok("1"),
      aside: std::env::var("ORB_SECOND_SCREEN").as_deref() == Ok("1"),
    };
  }
  let _ = separate_data;
  E2e { cdp_port: None, hidden: false, aside: false }
}

/// How long the window stays hidden waiting for the page's first screen.
pub const REVEAL_LIMIT: Duration = Duration::from_millis(2500);

/// Shows the main window once (the page's `window_ready` or the time limit, whichever comes first). A test build with a
/// hidden window never shows it.
pub fn reveal(w: &WebviewWindow) {
  let ui = w.app_handle().state::<Ui>();
  if !ui.hidden && !ui.shown.swap(true, Ordering::SeqCst) {
    if ui.aside {
      // With no second screen it is not shown at all: it would land on top of what the user is doing.
      if second_screen(w) {
        crate::pip::show_inactive(w);
      }
      return;
    }
    let _ = w.show();
  }
}

/// Moves the window to the middle of the smallest screen (a laptop's own, with a bigger monitor plugged in: the one nobody
/// works on, whichever of them Windows calls the main one). → false with a single screen.
fn second_screen(w: &WebviewWindow) -> bool {
  let screens = w.available_monitors().unwrap_or_default();
  if screens.len() < 2 {
    return false;
  }
  let Some(other) = screens.iter().min_by_key(|m| u64::from(m.size().width) * u64::from(m.size().height)) else { return false };
  let (at, screen) = (*other.position(), *other.size());
  let place = |w: &WebviewWindow| {
    let size = w.outer_size().unwrap_or_default();
    let (x, y) = ((screen.width as i32 - size.width as i32).max(0) / 2, (screen.height as i32 - size.height as i32).max(0) / 2);
    let _ = w.set_position(tauri::PhysicalPosition::new(at.x + x, at.y + y));
  };
  // Twice: crossing to a screen with another scale changes the window's size.
  place(w);
  place(w);
  true
}

const DARK: (u8, u8, u8) = (0x16, 0x15, 0x1d);
const LIGHT: (u8, u8, u8) = (0xfb, 0xfb, 0xfe);

pub fn create_main(app: &AppHandle, user_data: &std::path::Path, webview_data: PathBuf, e2e: E2e) -> tauri::Result<()> {
  let interface_file = user_data.join("interfaz.json");
  let zoom = protocol::read_zoom(&std::fs::read_to_string(&interface_file).unwrap_or_default());
  app.manage(Ui { zoom: Mutex::new(zoom), interface_file, hidden: e2e.hidden, aside: e2e.aside, closing: AtomicBool::new(false), maximized: AtomicBool::new(false), shown: AtomicBool::new(false) });
  let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
    .title("Orb")
    .inner_size(1360.0, 880.0)
    // On a small or scaled screen the 1360x880 window would start under the taskbar and off the right edge, where its own
    // buttons are: clamp it to the work area of the monitor it opens on and centre it there.
    .prevent_overflow()
    .center()
    .min_inner_size(400.0, 560.0)
    .decorations(false)
    .shadow(true)
    .visible(false)
    // Only a test window on the other screen is refused the focus (both are on by default).
    .focusable(!e2e.aside)
    .focused(!e2e.aside)
    .data_directory(webview_data)
    .additional_browser_args(&protocol::browser_args(e2e.cdp_port))
    .zoom_hotkeys_enabled(false)
    // The page's own drag and drop (the sidebar, the Pizarra) keeps working, and so do files dropped from Explorer (the
    // page reads them as in a browser).
    .disable_drag_drop_handler()
    // Only Orb's pages in this window; a link that opens a new window goes to the browser if it is https.
    // Exactly http://tauri.localhost/ (its default port): another port of *.localhost is loopback, where an agent's dev
    // server may listen.
    .on_navigation(own_page)
    .on_new_window(|url, _features| {
      if url.scheme() == "https" {
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
      }
      tauri::webview::NewWindowResponse::Deny
    })
    // The window is not shown here: the page's HTML is loaded long before its scripts have drawn anything, and showing
    // it now is what made a black empty window sit there. The page asks for it with `window_ready` (reveal) once it has
    // a first screen; the timer below is the way out if it never does.
    .on_page_load(move |w, payload| {
      if payload.event() == PageLoadEvent::Finished {
        apply_zoom(w.app_handle());
      }
    })
    .build()?;
  // WebView2's own settings (permissions denied, no autofill, files' paths) and Windows' lock / sleep → master.lock.
  crate::webview::setup(&window);
  crate::power::watch(&window);
  normal_shadow(&window);
  let (r, g, b) = if window.theme().ok() == Some(Theme::Dark) { DARK } else { LIGHT };
  let _ = window.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
  // Shown anyway if the page never says it is ready (a broken page must not leave Orb invisible).
  if !e2e.hidden {
    let w = window.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(REVEAL_LIMIT).await;
      reveal(&w);
    });
  }
  let w = window.clone();
  window.on_window_event(move |event| match event {
    WindowEvent::Resized(_) => send_state(&w),
    WindowEvent::CloseRequested { api, .. } => {
      if close_now(&w) {
        // The agents' little window is only ever hidden: left alone it would keep the process alive, invisible and
        // impossible to reopen (the single-instance handler finds no main window).
        if let Some(pip) = w.app_handle().get_webview_window("pip") {
          let _ = pip.destroy();
        }
        return;
      }
      api.prevent_close();
      ask_before_closing(w.clone());
    }
    _ => {}
  });
  Ok(())
}

// The thin frame of a window under Windows' dark theme (COLORREF, 0x00BBGGRR) and Windows' own choice otherwise.
#[cfg(windows)]
const DARK_BORDER: u32 = 0x003a_3a3a;
#[cfg(windows)]
const DEFAULT_BORDER: u32 = 0xffff_ffff; // DWMWA_COLOR_DEFAULT

/// Windows 11 draws a much heavier shadow around a window marked as dark, and tao marks it whenever Windows' theme is
/// dark. The mark only styles a title bar and a frame, and these windows have no title bar: it is cleared, and the frame
/// gets its dark colour back. tao sets the mark again on WM_SETTINGCHANGE, so a subclass clears it after tao has run.
pub fn normal_shadow(w: &WebviewWindow) {
  #[cfg(windows)]
  if let Ok(hwnd) = w.hwnd() {
    let hwnd = windows::Win32::Foundation::HWND(hwnd.0);
    let dark = w.theme().ok() == Some(Theme::Dark);
    // SAFETY: the window is alive; Windows removes the subclass when it is destroyed.
    unsafe {
      let _ = windows::Win32::UI::Shell::SetWindowSubclass(hwnd, Some(shadow_subclass), 0x4f52_4232, 0);
      clear_dark_mark(hwnd, dark);
    }
  }
  #[cfg(not(windows))]
  let _ = w;
}

/// Windows 10 rejects the frame colour and that call is ignored.
#[cfg(windows)]
unsafe fn clear_dark_mark(hwnd: windows::Win32::Foundation::HWND, dark: bool) {
  use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE};
  let mark = 0i32; // a Win32 BOOL: false
  let border = if dark { DARK_BORDER } else { DEFAULT_BORDER };
  let _ = DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &mark as *const _ as *const core::ffi::c_void, 4);
  let _ = DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, &border as *const _ as *const core::ffi::c_void, 4);
}

/// Whether tao has marked the window as dark, read from Windows (it remembers what was last set).
#[cfg(windows)]
unsafe fn is_marked_dark(hwnd: windows::Win32::Foundation::HWND) -> bool {
  use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
  let mut mark = 0i32;
  DwmGetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &mut mark as *mut _ as *mut core::ffi::c_void, 4).is_ok() && mark != 0
}

#[cfg(windows)]
unsafe extern "system" fn shadow_subclass(
  hwnd: windows::Win32::Foundation::HWND,
  msg: u32,
  wparam: windows::Win32::Foundation::WPARAM,
  lparam: windows::Win32::Foundation::LPARAM,
  _id: usize,
  _data: usize,
) -> windows::Win32::Foundation::LRESULT {
  const WM_SETTINGCHANGE: u32 = 0x001A;
  // SAFETY: the next procedure in the chain, as Windows expects; tao's runs inside it.
  let out = unsafe { windows::Win32::UI::Shell::DefSubclassProc(hwnd, msg, wparam, lparam) };
  if msg == WM_SETTINGCHANGE {
    // SAFETY: the window receiving the message is alive. The mark tao has just set says whether the theme is dark.
    unsafe {
      let dark = is_marked_dark(hwnd);
      clear_dark_mark(hwnd, dark);
    }
  }
  out
}

/// One of Orb's own pages: exactly http://tauri.localhost/ (its default port; another port of *.localhost is loopback,
/// where an agent's dev server may listen), or Tauri's own scheme.
pub fn own_page(url: &tauri::Url) -> bool {
  (url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none()) || url.scheme() == "tauri"
}

/// A test build whose window is never shown (nobody at the PC): its notices go to a file instead of the screen.
pub fn hidden(app: &AppHandle) -> bool {
  app.try_state::<Ui>().map(|ui| ui.hidden).unwrap_or(false)
}

pub fn set_title(app: &AppHandle, name: Option<&str>) {
  if let Some(w) = app.get_webview_window("main") {
    let _ = w.set_title(name.filter(|n| !n.trim().is_empty()).unwrap_or("Orb"));
  }
}

/// The page hears when the window is maximised or restored (its own buttons change).
fn send_state(w: &WebviewWindow) {
  let maximized = w.is_maximized().unwrap_or(false);
  let ui = w.app_handle().state::<Ui>();
  if ui.maximized.swap(maximized, Ordering::SeqCst) != maximized {
    let _ = w.emit_to("main", "app:window-state", json!({ "maximized": maximized }));
  }
}

pub fn act(w: &WebviewWindow, action: &str) -> Result<Value, String> {
  match action {
    "minimize" => w.minimize().map_err(|e| e.to_string())?,
    "maximize" => {
      if w.is_maximized().unwrap_or(false) {
        w.unmaximize().map_err(|e| e.to_string())?
      } else {
        w.maximize().map_err(|e| e.to_string())?
      }
    }
    // The first-run welcome opens maximised (never a test window that nobody sees: maximising would show it).
    "maximize-on" => {
      if !w.app_handle().state::<Ui>().hidden && !w.is_maximized().unwrap_or(false) {
        w.maximize().map_err(|e| e.to_string())?
      }
    }
    "close" => w.close().map_err(|e| e.to_string())?,
    "fullscreen" => w.set_fullscreen(!w.is_fullscreen().unwrap_or(false)).map_err(|e| e.to_string())?,
    "state" => {}
    _ => return Err("acción de ventana desconocida".into()),
  }
  Ok(json!({ "maximized": w.is_maximized().unwrap_or(false) }))
}

pub fn zoom(app: &AppHandle) -> f64 {
  *app.state::<Ui>().zoom.lock().unwrap()
}

fn apply_zoom(app: &AppHandle) {
  if let Some(w) = app.get_webview_window("main") {
    let _ = w.set_zoom(zoom(app) * protocol::ZOOM_BASE);
  }
}

pub fn set_zoom(app: &AppHandle, value: f64) -> f64 {
  let ui = app.state::<Ui>();
  let z = protocol::clamp_zoom(value);
  *ui.zoom.lock().unwrap() = z;
  apply_zoom(app);
  let _ = app.emit_to("main", "engine:event", json!({ "event": "ui:zoom", "payload": { "zoom": z } }));
  if let Some(dir) = ui.interface_file.parent() {
    let _ = std::fs::create_dir_all(dir);
  }
  let _ = std::fs::write(&ui.interface_file, json!({ "zoom": z }).to_string());
  z
}

/// Closing goes ahead without asking: Orb is already quitting, or there is no engine to ask, or it has not started (no
/// task can be running yet; asking would wait for a start that may never end).
fn close_now(w: &WebviewWindow) -> bool {
  let engine = engine::get(w.app_handle());
  engine.quitting() || !engine.is_running() || !matches!(engine.status(), engine::Status::Ready(_))
}

/// With tasks running, Windows' question first (a second click on the X while it is open does not ask twice).
fn ask_before_closing(w: WebviewWindow) {
  let app = w.app_handle().clone();
  if app.state::<Ui>().closing.swap(true, Ordering::SeqCst) {
    return;
  }
  let engine: Arc<Engine> = engine::get(&app);
  tauri::async_runtime::spawn(async move {
    let running = engine.call("app.state", json!({}), Duration::from_secs(5)).await.ok().and_then(|v| v.pointer("/counts/running").and_then(Value::as_u64)).unwrap_or(0);
    if running > 0 {
      let message = engine.t(if running == 1 { "sys.dialog.closeOne" } else { "sys.dialog.closeMany" }, &[("n", running.to_string())]);
      let (tx, rx) = tokio::sync::oneshot::channel();
      app
        .dialog()
        .message(message)
        .title(engine.t("sys.dialog.runningTitle", &[]))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(engine.t("sys.dialog.closeAnyway", &[]), engine.t("sys.dialog.cancel", &[])))
        .parent(&w)
        .show(move |ok| {
          let _ = tx.send(ok);
        });
      let ok = rx.await.unwrap_or(false);
      app.state::<Ui>().closing.store(false, Ordering::SeqCst);
      if !ok {
        return;
      }
    }
    engine.begin_quit();
    app.exit(0);
  });
}
