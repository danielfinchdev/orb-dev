// The user's desktop as an agent's hands under «Acceso total»: a picture of the screen and mouse/keyboard input through
// SendInput, with no helper program and no script (antivirus engines block those). The engine asks through the host
// request `host.desktop` (src/engine/host/desktop.mjs); every request is parsed and bounded again here.
// Coordinates the agent sends are pixels of the LAST picture THAT CHAT was given (the shell remembers each chat's
// geometry apart), so the picture can be shrunk freely and a click still lands on the physical pixel the agent saw.
// Orb's own windows are off limits: input is refused when it would reach them and they are left out of the pictures.
use serde_json::{json, Value};

/// A rectangle of the virtual desktop, in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
  pub x: i32,
  pub y: i32,
  pub w: i32,
  pub h: i32,
}

/// Longest side of the picture handed to the agent: bigger ones cost more to send and are downscaled by the model anyway.
pub const MAX_EDGE: i32 = 1568;
const MAX_TEXT: usize = 2000;
const MAX_SCROLL: i64 = 50;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Button {
  Left,
  Right,
  Middle,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Dir {
  Up,
  Down,
  Left,
  Right,
}

#[derive(Debug, PartialEq)]
pub enum DesktopRequest {
  /// `monitor` is 1-based; None is the whole virtual desktop.
  Screenshot { monitor: Option<u32> },
  Move { x: i64, y: i64 },
  Click { x: i64, y: i64, button: Button, double: bool },
  Type(String),
  /// Virtual-key codes in press order: the modifiers first, the key last.
  Key(Vec<u16>),
  Scroll { x: i64, y: i64, dir: Dir, amount: i64 },
}

/// One request with the chat it comes from: the geometry of a picture belongs to the chat that took it.
#[derive(Debug, PartialEq)]
pub struct DesktopCall {
  pub chat: String,
  pub req: DesktopRequest,
}

/// A window of the same process as the shell is Orb's own (its settings, the approval of another chat's action).
/// An agent never drives it: that would let a chat approve its own pending actions or change the guard.
pub fn own_window_refusal(target_pid: u32, own_pid: u32) -> Result<(), String> {
  if target_pid != 0 && target_pid == own_pid {
    return Err("Orb no deja que un agente toque sus propias ventanas".into());
  }
  Ok(())
}

/// A process as the Toolhelp snapshot lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct ProcInfo {
  pub parent: u32,
  pub exe: String,
}

fn is_webview_host(info: &ProcInfo) -> bool {
  info.exe.eq_ignore_ascii_case("msedgewebview2.exe")
}

/// True when `pid` is Orb's process or one of its WebView2 host processes. WebView2 draws context menus and native
/// `<select>` popups in a window of its browser process, a child of Orb whose own renderers sit one level below it, so
/// the process id of the window alone does not say whose it is. Only WebView2 hosts count as Orb's: a program an agent
/// started through Orb is the user's PC like any other.
pub fn belongs_to_orb(pid: u32, own: u32, lookup: &dyn Fn(u32) -> Option<ProcInfo>) -> bool {
  if pid == 0 || own == 0 {
    return false;
  }
  if pid == own {
    return true;
  }
  let mut cur = pid;
  for _ in 0..2 {
    let Some(info) = lookup(cur) else { return false };
    if !is_webview_host(&info) {
      return false;
    }
    if info.parent == own {
      return true;
    }
    cur = info.parent;
  }
  false
}

/// The owner process ids of one window (itself, its root and its root owner): none may be Orb's.
pub fn refuse_pids(pids: &[u32], own: u32, lookup: &dyn Fn(u32) -> Option<ProcInfo>) -> Result<(), String> {
  for pid in pids {
    if belongs_to_orb(*pid, own, lookup) {
      return own_window_refusal(own, own);
    }
  }
  Ok(())
}

/// Keys and text go to whatever has the focus: with no window focused there is nothing safe to type into.
pub fn require_focus(has_focus: bool) -> Result<(), String> {
  if has_focus {
    Ok(())
  } else {
    Err("no hay ninguna ventana con el foco: Orb no escribe sin saber a quién".into())
  }
}

/// The pause after every keystroke of `type`. A Unicode keystroke (VK_PACKET) carries its character apart from the key
/// message, in a single slot of the receiving thread: an application that has not translated one yet when the next
/// arrives (the Notepad of Windows 11 does this) gives it the character of a later one, so «hola desde Orb» came out as
/// «hola bbb». No fixed pause is safe against a slow application, so `type` also (1) presses the real key whenever the
/// keyboard layout has one for the character, whose message carries its own key, and (2) after every key event waits
/// until the application has gone round its message loop (see `settle`). The pauses are still needed: that Notepad
/// defers its input for a moment when its spelling checker marks a word, without stopping its message loop. Measured
/// on it: a real key was never lost from 25 ms up; a Unicode keystroke was lost or swapped in half the runs at 12 ms, in
/// one of sixteen at 30 ms and in none of forty-eight at 80 ms.
pub const TYPE_KEY_PAUSE_MS: u64 = 30;
/// The pause after a Unicode keystroke (see TYPE_KEY_PAUSE_MS).
pub const TYPE_PACKET_PAUSE_MS: u64 = 80;
/// Between the press and the release of one keystroke.
pub const TYPE_KEY_HOLD_MS: u64 = 3;
/// How long a busy application is waited for after one key event before `type` gives up.
pub const SETTLE_LIMIT_MS: u64 = 5000;
/// The pause after each key event when the application cannot be asked whether it has handled it (see `settle`).
pub const TYPE_UNSYNCED_PAUSE_MS: u64 = 15;
/// Between the steps of a key combination: every modifier is down before the key, and the key is held, as a person's
/// hand does. A burst (all the presses and releases at once) is missed by applications that read the modifiers' state
/// when they handle the key: ctrl+n did nothing in the Notepad of Windows 11.
pub const COMBO_STEP_MS: u64 = 15;
pub const COMBO_HOLD_MS: u64 = 40;



/// What the last picture showed: the region of the desktop it covers and its size once shrunk.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Geometry {
  pub src: Rect,
  pub out_w: i32,
  pub out_h: i32,
}

/// Size of a w×h picture shrunk so that its longest side is at most `max_edge` (never enlarged, never zero).
pub fn fit(w: i32, h: i32, max_edge: i32) -> (i32, i32) {
  let long = w.max(h);
  if long <= max_edge || long <= 0 {
    return (w, h);
  }
  let s = |v: i32| ((v as i64 * max_edge as i64 + long as i64 / 2) / long as i64).max(1) as i32;
  (s(w), s(h))
}

/// A point of the picture to the physical pixel it shows (the centre of the block of source pixels it stands for).
pub fn map_point(g: &Geometry, x: i64, y: i64) -> Result<(i32, i32), String> {
  if g.out_w <= 0 || g.out_h <= 0 || x < 0 || y < 0 || x >= g.out_w as i64 || y >= g.out_h as i64 {
    return Err(format!("coordenadas fuera de la captura ({}x{} px)", g.out_w, g.out_h));
  }
  let px = (2 * x + 1) * g.src.w as i64 / (2 * g.out_w as i64);
  let py = (2 * y + 1) * g.src.h as i64 / (2 * g.out_h as i64);
  Ok((g.src.x + px as i32, g.src.y + py as i32))
}

/// A physical pixel to SendInput's absolute space: 0..65535 across the whole virtual desktop.
pub fn to_absolute(v: &Rect, px: i32, py: i32) -> Result<(i32, i32), String> {
  if v.w <= 0 || v.h <= 0 || px < v.x || py < v.y || px >= v.x + v.w || py >= v.y + v.h {
    return Err("el punto queda fuera de la pantalla: haz otra captura".into());
  }
  let n = |p: i32, o: i32, len: i32| ((p - o) as i64 * 65535 / (len as i64 - 1).max(1)) as i32;
  Ok((n(px, v.x, v.w), n(py, v.y, v.h)))
}

/// Shrinks 24-bit BGR rows (padded to 4 bytes) by averaging the block of source pixels each output pixel covers.
pub fn downscale_bgr(src: &[u8], w: usize, h: usize, ow: usize, oh: usize) -> Vec<u8> {
  let sstride = (w * 3 + 3) & !3;
  let dstride = (ow * 3 + 3) & !3;
  let mut out = vec![0u8; dstride * oh];
  for oy in 0..oh {
    let y0 = oy * h / oh;
    let y1 = ((oy + 1) * h / oh).max(y0 + 1).min(h);
    for ox in 0..ow {
      let x0 = ox * w / ow;
      let x1 = ((ox + 1) * w / ow).max(x0 + 1).min(w);
      let mut acc = [0u32; 3];
      for y in y0..y1 {
        let row = &src[y * sstride..];
        for x in x0..x1 {
          for c in 0..3 {
            acc[c] += row[x * 3 + c] as u32;
          }
        }
      }
      let n = ((y1 - y0) * (x1 - x0)) as u32;
      for c in 0..3 {
        out[oy * dstride + ox * 3 + c] = ((acc[c] + n / 2) / n) as u8;
      }
    }
  }
  out
}

const VK_SHIFT: u16 = 0x10;
const VK_CONTROL: u16 = 0x11;
const VK_MENU: u16 = 0x12;
const VK_LWIN: u16 = 0x5B;
const VK_RETURN: u16 = 0x0D;
const VK_TAB: u16 = 0x09;

fn modifier(name: &str) -> Option<u16> {
  Some(match name {
    "ctrl" | "control" => VK_CONTROL,
    "alt" => VK_MENU,
    "shift" => VK_SHIFT,
    "win" | "windows" | "meta" | "super" | "cmd" => VK_LWIN,
    _ => return None,
  })
}

fn named_key(name: &str) -> Option<u16> {
  Some(match name {
    "enter" | "return" => VK_RETURN,
    "tab" => VK_TAB,
    "esc" | "escape" => 0x1B,
    "space" => 0x20,
    "backspace" => 0x08,
    "delete" | "del" => 0x2E,
    "insert" | "ins" => 0x2D,
    "home" => 0x24,
    "end" => 0x23,
    "pageup" | "pgup" => 0x21,
    "pagedown" | "pgdn" => 0x22,
    "left" => 0x25,
    "up" => 0x26,
    "right" => 0x27,
    "down" => 0x28,
    "capslock" => 0x14,
    "printscreen" | "prtsc" => 0x2C,
    // US-layout OEM keys: the ones a shortcut needs.
    "minus" => 0xBD,
    "equals" | "plus" => 0xBB,
    "comma" => 0xBC,
    "period" => 0xBE,
    "slash" => 0xBF,
    _ => return None,
  })
}

/// "ctrl+s", "alt+tab", "enter", "win+r", "ctrl+shift+esc", "f5": modifiers and then one key, any case. A lone modifier
/// ("win") is a key press of its own.
pub fn parse_combo(s: &str) -> Result<Vec<u16>, String> {
  let bad = || format!("tecla no válida: «{}»", s.chars().take(40).collect::<String>());
  let lower = s.trim().to_lowercase();
  if lower.is_empty() || lower.len() > 60 {
    return Err(bad());
  }
  let parts: Vec<&str> = lower.split('+').map(str::trim).collect();
  let mut keys: Vec<u16> = vec![];
  for (i, part) in parts.iter().enumerate() {
    let last = i == parts.len() - 1;
    let vk = if let Some(m) = modifier(part) {
      m
    } else if !last {
      return Err(bad());
    } else if let Some(k) = named_key(part) {
      k
    } else if part.len() == 1 && part.as_bytes()[0].is_ascii_alphanumeric() {
      part.as_bytes()[0].to_ascii_uppercase() as u16 // VK codes of 0-9 and A-Z are their ASCII codes
    } else if let Some(n) = part.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=24).contains(n)) {
      0x6F + n
    } else {
      return Err(bad());
    };
    if keys.contains(&vk) {
      return Err(bad());
    }
    keys.push(vk);
  }
  Ok(keys)
}

/// Keys whose scan code needs the extended prefix (navigation block, arrows, the Windows key).
pub fn is_extended(vk: u16) -> bool {
  matches!(vk, 0x21..=0x28 | 0x2C | 0x2D | 0x2E | 0x5B | 0x5C)
}

fn int(params: &Value, k: &str) -> Result<i64, String> {
  let v = params.get(k).and_then(Value::as_i64).ok_or_else(|| format!("falta {k} (entero)"))?;
  if !(-100_000..=100_000).contains(&v) {
    return Err(format!("{k} fuera de rango"));
  }
  Ok(v)
}

/// The params of `host.desktop` with the chat that sends them (an id the engine made: short, printable).
pub fn parse_call(params: &Value) -> Result<DesktopCall, String> {
  let chat = params.get("chat").and_then(Value::as_str).ok_or("falta chat")?;
  if chat.is_empty() || chat.chars().count() > 100 || chat.chars().any(|c| c.is_control()) {
    return Err("chat no válido".into());
  }
  Ok(DesktopCall { chat: chat.to_string(), req: parse_request(params)? })
}

/// The params of `host.desktop`, bounded: `action` and what it needs, nothing else is read.
pub fn parse_request(params: &Value) -> Result<DesktopRequest, String> {
  let action = params.get("action").and_then(Value::as_str).unwrap_or("");
  Ok(match action {
    "screenshot" => {
      let monitor = match params.get("monitor") {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_u64().filter(|n| (1..=16).contains(n)).ok_or("monitor no válido")? as u32),
      };
      DesktopRequest::Screenshot { monitor }
    }
    "move" => DesktopRequest::Move { x: int(params, "x")?, y: int(params, "y")? },
    "click" => {
      let button = match params.get("button").and_then(Value::as_str).unwrap_or("left") {
        "left" => Button::Left,
        "right" => Button::Right,
        "middle" => Button::Middle,
        _ => return Err("botón no válido".into()),
      };
      let double = match params.get("double") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        _ => return Err("double debe ser verdadero o falso".into()),
      };
      DesktopRequest::Click { x: int(params, "x")?, y: int(params, "y")?, button, double }
    }
    "type" => {
      let text = params.get("text").and_then(Value::as_str).ok_or("falta text")?;
      if text.is_empty() || text.chars().count() > MAX_TEXT || text.chars().any(|c| c == '\0' || (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))) {
        return Err("texto no válido (1 a 2000 caracteres)".into());
      }
      DesktopRequest::Type(text.to_string())
    }
    "key" => DesktopRequest::Key(parse_combo(params.get("key").and_then(Value::as_str).ok_or("falta key")?)?),
    "scroll" => {
      let dir = match params.get("direction").and_then(Value::as_str).unwrap_or("") {
        "up" => Dir::Up,
        "down" => Dir::Down,
        "left" => Dir::Left,
        "right" => Dir::Right,
        _ => return Err("dirección no válida".into()),
      };
      let amount = match params.get("amount") {
        None | Some(Value::Null) => 3,
        Some(v) => v.as_i64().filter(|n| (1..=MAX_SCROLL).contains(n)).ok_or("amount debe ser de 1 a 50")?,
      };
      DesktopRequest::Scroll { x: int(params, "x")?, y: int(params, "y")?, dir, amount }
    }
    _ => return Err("acción de escritorio no válida".into()),
  })
}

#[cfg(not(windows))]
pub async fn run(_call: DesktopCall) -> Result<Value, String> {
  Err("el escritorio solo se puede usar en Windows".into())
}

#[cfg(windows)]
pub async fn run(call: DesktopCall) -> Result<Value, String> {
  tauri::async_runtime::spawn_blocking(move || win::run_blocking(call)).await.map_err(|e| e.to_string())?
}

#[cfg(windows)]
mod win {
  use super::*;
  use crate::screenshot::{capture_jpeg, virtual_rect, Com, Dpi};
  use base64::Engine;
  use std::collections::HashMap;
  use std::sync::Mutex;
  use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_TIMEOUT, HWND, LPARAM, POINT, RECT, WPARAM};
  use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
  use windows::Win32::System::Threading::GetCurrentProcessId;
  use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetAncestor, GetForegroundWindow, GetGUIThreadInfo, GetWindowDisplayAffinity, GetWindowThreadProcessId, IsWindowVisible,
    SendMessageTimeoutW, SetWindowDisplayAffinity, WindowFromPoint, GA_ROOT, GA_ROOTOWNER, GUITHREADINFO, SMTO_NORMAL, WDA_EXCLUDEFROMCAPTURE,
    WDA_NONE, WM_NULL,
  };
  use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
  use windows::Win32::UI::Input::KeyboardAndMouse::*;

  // The picture each chat's coordinates refer to: a chat's click never maps through another chat's picture. A chat's newer
  // picture replaces its older one; the oldest chats drop out past the cap.
  static LAST: Mutex<Vec<(String, Geometry)>> = Mutex::new(Vec::new());
  const MAX_CHATS: usize = 64;

  fn remember(chat: &str, g: Geometry) -> Result<(), String> {
    let mut all = LAST.lock().map_err(|_| "estado de captura no disponible".to_string())?;
    all.retain(|(c, _)| c != chat);
    if all.len() >= MAX_CHATS {
      all.remove(0);
    }
    all.push((chat.to_string(), g));
    Ok(())
  }

  // Every desktop action and capture runs one at a time: a capture hides Orb's windows for a moment and an action checks
  // what is under the pointer, and two chats interleaving would make either read the other's half-done state.
  static BUSY: Mutex<()> = Mutex::new(());

  /// The program of the window that has the focus (for the manual typing test, which only types into the one it names).
  #[cfg(test)]
  pub fn foreground_exe() -> String {
    let pid = pid_of(unsafe { GetForegroundWindow() });
    processes().get(&pid).map(|p| p.exe.to_lowercase()).unwrap_or_default()
  }

  fn pid_of(w: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(w, Some(&mut pid)) };
    pid
  }

  fn processes() -> HashMap<u32, ProcInfo> {
    let mut map = HashMap::new();
    unsafe {
      let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return map };
      let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
      if Process32FirstW(snap, &mut e).is_ok() {
        loop {
          let len = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
          map.insert(e.th32ProcessID, ProcInfo { parent: e.th32ParentProcessID, exe: String::from_utf16_lossy(&e.szExeFile[..len]) });
          if Process32NextW(snap, &mut e).is_err() {
            break;
          }
        }
      }
      let _ = CloseHandle(snap);
    }
    map
  }

  /// Refuse a window that is Orb's: its own process, or a WebView2 host under it, as the window, its root or its root owner.
  fn refuse_window(w: HWND) -> Result<(), String> {
    if w.is_invalid() {
      return Ok(());
    }
    let own = unsafe { GetCurrentProcessId() };
    let mut pids = vec![pid_of(w)];
    for kind in [GA_ROOT, GA_ROOTOWNER] {
      let r = unsafe { GetAncestor(w, kind) };
      if !r.is_invalid() {
        pids.push(pid_of(r));
      }
    }
    let table = processes();
    refuse_pids(&pids, own, &|p| table.get(&p).cloned())
  }

  /// Pointer input goes to the window under the target point: never Orb's.
  fn refuse_own_under(px: i32, py: i32) -> Result<(), String> {
    refuse_window(unsafe { WindowFromPoint(POINT { x: px, y: py }) })
  }

  /// Keys go to the focused window: never Orb's, and there must be one. Returns the window it cleared.
  fn refuse_own_focus() -> Result<HWND, String> {
    let w = unsafe { GetForegroundWindow() };
    require_focus(!w.is_invalid())?;
    refuse_window(w)?;
    Ok(w)
  }

  /// Orb's visible top-level windows are left out of a capture while it lasts. Only windows this capture changed are
  /// touched again afterwards, and they always go back to "no protection": reading the old value could capture a state
  /// another capture had left, and Orb never sets an affinity of its own.
  struct Hidden(Vec<HWND>);
  impl Hidden {
    fn own_windows() -> Hidden {
      struct Ctx {
        own: u32,
        table: HashMap<u32, ProcInfo>,
        hidden: Vec<HWND>,
      }
      unsafe extern "system" fn each(w: HWND, data: LPARAM) -> windows::core::BOOL {
        let ctx = &mut *(data.0 as *mut Ctx);
        if IsWindowVisible(w).as_bool() {
          let pid = pid_of(w);
          let table = &ctx.table;
          if belongs_to_orb(pid, ctx.own, &|p| table.get(&p).cloned()) {
            let mut old = 0u32;
            let _ = GetWindowDisplayAffinity(w, &mut old);
            if old != WDA_EXCLUDEFROMCAPTURE.0 && SetWindowDisplayAffinity(w, WDA_EXCLUDEFROMCAPTURE).is_ok() {
              ctx.hidden.push(w);
            }
          }
        }
        true.into()
      }
      let mut ctx = Ctx { own: unsafe { GetCurrentProcessId() }, table: processes(), hidden: vec![] };
      unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut ctx as *mut _ as isize));
      }
      Hidden(ctx.hidden)
    }
  }
  impl Drop for Hidden {
    fn drop(&mut self) {
      for w in &self.0 {
        unsafe {
          let _ = SetWindowDisplayAffinity(*w, WDA_NONE);
        }
      }
    }
  }

  pub fn run_blocking(call: DesktopCall) -> Result<Value, String> {
    // A poisoned lock only means an earlier call panicked; the guarded state is the desktop itself.
    let _turn = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    run_one(call)
  }

  fn run_one(call: DesktopCall) -> Result<Value, String> {
    let _com = Com::init();
    let _dpi = Dpi::per_monitor();
    let chat = call.chat;
    match call.req {
      DesktopRequest::Screenshot { monitor } => screenshot(&chat, monitor),
      DesktopRequest::Move { x, y } => {
        let (p, phys) = point(&chat, x, y)?;
        refuse_own_under(phys.0, phys.1)?;
        send(&[mouse_abs(p)])?;
        Ok(json!({ "ok": true }))
      }
      DesktopRequest::Click { x, y, button, double } => {
        let (p, phys) = point(&chat, x, y)?;
        refuse_own_under(phys.0, phys.1)?;
        send(&[mouse_abs(p)])?;
        // The pointer must arrive before the press, or the window under the old position gets it.
        std::thread::sleep(std::time::Duration::from_millis(40));
        let (down, up) = match button {
          Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
          Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
          Button::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        };
        press(phys, down, up)?;
        if double {
          std::thread::sleep(std::time::Duration::from_millis(60));
          press(phys, down, up)?;
        }
        Ok(json!({ "ok": true }))
      }
      DesktopRequest::Type(text) => {
        let mut cleared = refuse_own_focus()?;
        let layout = layout_of(cleared);
        let caps = unsafe { GetKeyState(VK_CAPITAL.0 as i32) } & 1 != 0;
        // One keystroke: what goes down, what comes up, and the pause after it.
        let mut strokes: Vec<(Vec<INPUT>, Vec<INPUT>, u64)> = vec![];
        let plain = |vk: u16| (vec![key_event(vk, false)], vec![key_event(vk, true)], TYPE_KEY_PAUSE_MS);
        for c in text.chars() {
          match c {
            '\r' => {}
            '\n' => strokes.push(plain(super::VK_RETURN)),
            '\t' => strokes.push(plain(super::VK_TAB)),
            c => {
              let mut buf = [0u16; 2];
              let units = c.encode_utf16(&mut buf);
              match (units.len() == 1 && !caps).then(|| real_key(units[0], layout)).flatten() {
                Some(vk) => strokes.push(plain(vk)),
                None => strokes.extend(units.iter().map(|u| (vec![unicode_unit(*u, false)], vec![unicode_unit(*u, true)], TYPE_PACKET_PAUSE_MS))),
              }
            }
          }
        }
        // Every event of every keystroke is sent on its own and the application is waited for before the next (see
        // TYPE_KEY_PAUSE_MS and `settle`), so a Unicode character is read before the next one arrives. The focus is looked at before EVERY keystroke: a window of Orb's (or a popup of
        // it) can take it while a long text is still being typed, and not one character (an Enter least of all) may land
        // there. Reading the foreground window is cheap; whose it is (a process snapshot) is only worked out again when it
        // is not the window already cleared.
        let target = pid_of(cleared);
        let mut synced = true;
        let mut wait = || -> Result<(), String> {
          if synced {
            synced = settle()?;
          }
          if !synced {
            std::thread::sleep(std::time::Duration::from_millis(TYPE_UNSYNCED_PAUSE_MS));
          }
          Ok(())
        };
        for (down, up, pause) in &strokes {
          if unsafe { GetForegroundWindow() } != cleared {
            cleared = refuse_own_focus()?;
            // Another program took the focus (a notification, the user): the rest of the text, an Enter included, must not
            // be typed into it. A dialog of the same program opening or closing is still the place the text was meant for.
            if pid_of(cleared) != target {
              return Err("otra ventana ha cogido el foco mientras Orb escribía: se ha dejado el texto a medias; haz una captura para ver hasta dónde llegó".into());
            }
          }
          let mut result = Ok(());
          let mut sent = 0;
          for event in down {
            result = send(std::slice::from_ref(event));
            if result.is_err() {
              break;
            }
            sent += 1;
            result = wait();
            if result.is_err() {
              break;
            }
          }
          std::thread::sleep(std::time::Duration::from_millis(TYPE_KEY_HOLD_MS));
          // whatever went down comes up, even if the focus moved meanwhile: a key left down would repeat
          for event in up.iter().skip(down.len() - sent) {
            let released = send(std::slice::from_ref(event));
            if result.is_ok() {
              result = released;
            }
            if result.is_ok() {
              result = wait();
            }
          }
          result?;
          std::thread::sleep(std::time::Duration::from_millis(*pause));
        }
        Ok(json!({ "ok": true, "chars": text.chars().count() }))
      }
      DesktopRequest::Key(keys) => {
        refuse_own_focus()?;
        let step = std::time::Duration::from_millis(COMBO_STEP_MS);
        let mut pressed = vec![];
        let mut result = Ok(());
        for k in &keys {
          result = send(&[key_event(*k, false)]);
          if result.is_err() {
            break;
          }
          pressed.push(*k);
          std::thread::sleep(step);
        }
        if result.is_ok() {
          std::thread::sleep(std::time::Duration::from_millis(COMBO_HOLD_MS));
        }
        // every key that went down comes up, whatever happened in between
        for k in pressed.iter().rev() {
          let up = send(&[key_event(*k, true)]);
          if result.is_ok() {
            result = up;
          }
          std::thread::sleep(step);
        }
        result?;
        Ok(json!({ "ok": true }))
      }
      DesktopRequest::Scroll { x, y, dir, amount } => {
        let (p, phys) = point(&chat, x, y)?;
        refuse_own_under(phys.0, phys.1)?;
        send(&[mouse_abs(p)])?;
        std::thread::sleep(std::time::Duration::from_millis(40));
        let notch = 120 * amount as i32;
        let (flag, delta) = match dir {
          Dir::Up => (MOUSEEVENTF_WHEEL, notch),
          Dir::Down => (MOUSEEVENTF_WHEEL, -notch),
          Dir::Right => (MOUSEEVENTF_HWHEEL, notch),
          Dir::Left => (MOUSEEVENTF_HWHEEL, -notch),
        };
        send(&[mouse_flags(flag, delta as u32)])?;
        Ok(json!({ "ok": true }))
      }
    }
  }

  /// One press and release at `phys`. The window under the point is checked again right before each half, because a popup
  /// of Orb's can open under the pointer between the move and the press; a press that was sent is always released.
  fn press(phys: (i32, i32), down: MOUSE_EVENT_FLAGS, up: MOUSE_EVENT_FLAGS) -> Result<(), String> {
    refuse_own_under(phys.0, phys.1)?;
    send(&[mouse_flags(down, 0)])?;
    let again = refuse_own_under(phys.0, phys.1);
    send(&[mouse_flags(up, 0)])?;
    again
  }

  /// The chat's picture point as an absolute SendInput position and as the physical pixel, checked against the desktop as it is now.
  fn point(chat: &str, x: i64, y: i64) -> Result<((i32, i32), (i32, i32)), String> {
    let g = LAST
      .lock()
      .map_err(|_| "estado de captura no disponible".to_string())?
      .iter()
      .find(|(c, _)| c == chat)
      .map(|(_, g)| *g)
      .ok_or("haz primero una captura con orb_desktop_screenshot")?;
    let (px, py) = map_point(&g, x, y)?;
    let v = virtual_rect()?;
    // The desktop changed (a monitor went or the resolution did) since the picture: its coordinates mean nothing now.
    let inside = g.src.x >= v.x && g.src.y >= v.y && g.src.x + g.src.w <= v.x + v.w && g.src.y + g.src.h <= v.y + v.h;
    if !inside {
      return Err("la pantalla ha cambiado desde la última captura: haz otra".into());
    }
    Ok((to_absolute(&v, px, py)?, (px, py)))
  }

  fn monitors() -> Vec<(Rect, bool)> {
    unsafe extern "system" fn each(m: HMONITOR, _dc: HDC, _r: *mut RECT, data: LPARAM) -> windows::core::BOOL {
      let list = &mut *(data.0 as *mut Vec<(Rect, bool)>);
      let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
      if GetMonitorInfoW(m, &mut info).as_bool() {
        let r = info.rcMonitor;
        list.push((Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }, info.dwFlags & 1 != 0));
      }
      true.into()
    }
    let mut list: Vec<(Rect, bool)> = vec![];
    unsafe {
      let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut list as *mut _ as isize));
    }
    list
  }

  fn screenshot(chat: &str, monitor: Option<u32>) -> Result<Value, String> {
    let list = monitors();
    let region = match monitor {
      None => virtual_rect()?,
      Some(n) => list.get(n as usize - 1).map(|m| m.0).ok_or_else(|| format!("no hay monitor {n} (hay {})", list.len()))?,
    };
    let (jpeg, ow, oh) = {
      let _hidden = Hidden::own_windows();
      // Let the compositor drop the windows from the frame before it is grabbed.
      std::thread::sleep(std::time::Duration::from_millis(60));
      capture_jpeg(region, MAX_EDGE)?
    };
    remember(chat, Geometry { src: region, out_w: ow, out_h: oh })?;
    let monitors: Vec<Value> = list
      .iter()
      .enumerate()
      .map(|(i, (r, primary))| json!({ "index": i + 1, "primary": primary, "x": r.x, "y": r.y, "width": r.w, "height": r.h }))
      .collect();
    Ok(json!({
      "image": base64::engine::general_purpose::STANDARD.encode(&jpeg),
      "mime": "image/jpeg",
      "width": ow,
      "height": oh,
      "sourceWidth": region.w,
      "sourceHeight": region.h,
      "scale": ow as f64 / region.w as f64,
      "monitors": monitors,
    }))
  }

  fn send(events: &[INPUT]) -> Result<(), String> {
    let sent = unsafe { SendInput(events, std::mem::size_of::<INPUT>() as i32) };
    // Fewer than asked: Windows refused them (a window of a higher integrity level has the focus, or the desktop is locked).
    if sent as usize != events.len() {
      return Err("Windows no aceptó la entrada (¿una ventana de administrador o la pantalla bloqueada?)".into());
    }
    Ok(())
  }

  fn mouse(dx: i32, dy: i32, data: u32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
  }
  fn mouse_abs((nx, ny): (i32, i32)) -> INPUT {
    mouse(nx, ny, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)
  }
  fn mouse_flags(flags: MOUSE_EVENT_FLAGS, data: u32) -> INPUT {
    mouse(0, 0, data, flags)
  }

  /// A real key, with its scan code as a keyboard sends it (some applications read only that).
  fn key_event(vk: u16, up: bool) -> INPUT {
    let mut flags = if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) };
    if is_extended(vk) {
      flags |= KEYEVENTF_EXTENDEDKEY;
    }
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
  }

  /// The keyboard layout of the window that has the focus (this thread's when it has none, as a console does).
  fn layout_of(w: HWND) -> HKL {
    let layout = unsafe { GetKeyboardLayout(GetWindowThreadProcessId(w, None)) };
    if layout.0.is_null() {
      unsafe { GetKeyboardLayout(0) }
    } else {
      layout
    }
  }

  /// The key of `layout` that types `unit` by itself, with no modifier. None when the character needs Shift, AltGr, a
  /// dead key or is not on the keyboard: those go as Unicode keystrokes (a modifier is read by some applications when
  /// they handle the key, not when it was pressed, and «¿» came out as «¡» however long Shift was held). The answer is
  /// checked by asking Windows what that key would type (without touching the keyboard's state), so a dead key is never
  /// pressed.
  fn real_key(unit: u16, layout: HKL) -> Option<u16> {
    let found = unsafe { VkKeyScanExW(unit, layout) };
    if found == -1 {
      return None;
    }
    let (vk, mods) = ((found as u16) & 0xFF, ((found as u16) >> 8) & 0xFF);
    if mods != 0 {
      return None;
    }
    let state = [0u8; 256];
    let scan = unsafe { MapVirtualKeyExW(vk as u32, MAPVK_VK_TO_VSC, Some(layout)) };
    let mut out = [0u16; 8];
    // flag 4: do not change the keyboard state kept by Windows (a dead key would otherwise stay pending)
    let n = unsafe { ToUnicodeEx(vk as u32, scan, &state, &mut out, 4, Some(layout)) };
    (n == 1 && out[0] == unit).then_some(vk)
  }

  /// Waits until the application with the focus has gone round its message loop three times: a sent message is answered
  /// when the thread asks for its next message, and a key takes up to three of them (the key, its character, its
  /// release), so after the third answer a Unicode keystroke's character is fixed. A busy application is waited for
  /// (the Notepad of Windows 11 stops for a moment to check the spelling of a word): going on without it is what
  /// garbles the text. Ok(false) when it cannot be asked at all (a window of a higher integrity level), and an error
  /// when it stays busy for SETTLE_LIMIT_MS.
  fn settle() -> Result<bool, String> {
    let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    let target = unsafe {
      if GetGUIThreadInfo(0, &mut info).is_ok() && !info.hwndFocus.0.is_null() {
        info.hwndFocus
      } else {
        GetForegroundWindow()
      }
    };
    std::thread::sleep(std::time::Duration::from_millis(2));
    let started = std::time::Instant::now();
    let mut rounds = 0;
    while rounds < 3 {
      let answered = unsafe { SendMessageTimeoutW(target, WM_NULL, WPARAM(0), LPARAM(0), SMTO_NORMAL, 250, None) };
      if answered.0 != 0 {
        rounds += 1;
      } else if unsafe { GetLastError() } != ERROR_TIMEOUT {
        return Ok(false);
      } else if started.elapsed().as_millis() as u64 > SETTLE_LIMIT_MS {
        return Err("la aplicación no responde: Orb ha dejado de escribir para no mezclar el texto".into());
      }
    }
    Ok(true)
  }
  fn unicode_unit(unit: u16, up: bool) -> INPUT {
    let flags = if up { KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } else { KEYEVENTF_UNICODE };
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: unit, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn geo(src: Rect, out_w: i32, out_h: i32) -> Geometry {
    Geometry { src, out_w, out_h }
  }

  #[test]
  fn fit_shrinks_the_long_side_only() {
    assert_eq!(fit(1920, 1080, 1568), (1568, 882));
    assert_eq!(fit(5120, 1440, 1568), (1568, 441));
    assert_eq!(fit(800, 600, 1568), (800, 600));
    assert_eq!(fit(1568, 10, 1568), (1568, 10));
  }

  #[test]
  fn points_map_back_to_physical_pixels() {
    // 1:1: the same pixel, with the desktop's own origin (a monitor to the left has a negative x).
    let one = geo(Rect { x: -1920, y: 0, w: 4480, h: 1440 }, 4480, 1440);
    assert_eq!(map_point(&one, 0, 0), Ok((-1920, 0)));
    assert_eq!(map_point(&one, 1920, 10), Ok((0, 10)));
    // Shrunk to a third: the middle of the block of source pixels.
    let third = geo(Rect { x: 0, y: 0, w: 3000, h: 1500 }, 1000, 500);
    assert_eq!(map_point(&third, 0, 0), Ok((1, 1)));
    assert_eq!(map_point(&third, 999, 499), Ok((2998, 1498)));
    assert_eq!(map_point(&third, 500, 250), Ok((1501, 751)));
    // Never outside the picture, so never outside the region it shows.
    for (x, y) in [(-1, 0), (0, -1), (1000, 0), (0, 500), (5000, 5000)] {
      assert!(map_point(&third, x, y).is_err(), "{x},{y}");
    }
    // Every picture pixel lands inside the region.
    let odd = geo(Rect { x: 10, y: 20, w: 1921, h: 1081 }, 1568, 882);
    for x in 0..1568 {
      let (px, _) = map_point(&odd, x, 0).unwrap();
      assert!((10..10 + 1921).contains(&px));
    }
  }

  #[test]
  fn absolute_coordinates_span_the_virtual_desktop() {
    let v = Rect { x: -1920, y: 0, w: 4480, h: 1440 };
    assert_eq!(to_absolute(&v, -1920, 0), Ok((0, 0)));
    assert_eq!(to_absolute(&v, 2559, 1439), Ok((65535, 65535)));
    assert!(to_absolute(&v, 2560, 0).is_err());
    assert!(to_absolute(&v, -1921, 0).is_err());
    assert!(to_absolute(&Rect { x: 0, y: 0, w: 0, h: 0 }, 0, 0).is_err());
  }

  #[test]
  fn downscale_averages_blocks() {
    // 4x2 -> 2x1: two blocks of 2x2 with known means. Rows are padded to 4 bytes (12 -> 12, 6 -> 8).
    let mut src = vec![0u8; 12 * 2];
    for y in 0..2 {
      for x in 0..4 {
        let v = if x < 2 { [10u8, 20, 30] } else { [100u8, 110, 120] };
        src[y * 12 + x * 3..][..3].copy_from_slice(&v);
      }
    }
    let out = downscale_bgr(&src, 4, 2, 2, 1);
    assert_eq!(out.len(), 8);
    assert_eq!(&out[0..3], &[10, 20, 30]);
    assert_eq!(&out[3..6], &[100, 110, 120]);
  }

  #[test]
  fn key_combos_parse() {
    assert_eq!(parse_combo("ctrl+s"), Ok(vec![0x11, b'S' as u16]));
    assert_eq!(parse_combo("Alt+Tab"), Ok(vec![0x12, 0x09]));
    assert_eq!(parse_combo("win+r"), Ok(vec![0x5B, b'R' as u16]));
    assert_eq!(parse_combo("ctrl + shift + esc"), Ok(vec![0x11, 0x10, 0x1B]));
    assert_eq!(parse_combo("enter"), Ok(vec![0x0D]));
    assert_eq!(parse_combo("F5"), Ok(vec![0x74]));
    assert_eq!(parse_combo("f24"), Ok(vec![0x87]));
    assert_eq!(parse_combo("win"), Ok(vec![0x5B]));
    assert_eq!(parse_combo("5"), Ok(vec![b'5' as u16]));
    for bad in ["", "   ", "ctrl+", "+", "s+ctrl", "f25", "f0", "ctrl+ctrl", "enter+s", "ñ", "ctrl+shift+alt+win+x+y", "a".repeat(70).as_str(), "foo"] {
      assert!(parse_combo(bad).is_err(), "{bad:?}");
    }
    assert!(is_extended(0x25) && is_extended(0x5B) && !is_extended(0x0D) && !is_extended(0x41));
  }

  #[test]
  fn own_windows_are_refused() {
    assert!(own_window_refusal(4242, 4242).is_err());
    assert!(own_window_refusal(4242, 4242).unwrap_err().contains("Orb no deja"));
    assert!(own_window_refusal(100, 4242).is_ok());
    // No owner known (a window that vanished): nothing of Orb's to protect.
    assert!(own_window_refusal(0, 4242).is_ok());
  }

  fn table(rows: &[(u32, u32, &str)]) -> impl Fn(u32) -> Option<ProcInfo> {
    let rows: Vec<(u32, ProcInfo)> = rows.iter().map(|(p, par, exe)| (*p, ProcInfo { parent: *par, exe: exe.to_string() })).collect();
    move |p| rows.iter().find(|(q, _)| *q == p).map(|(_, i)| i.clone())
  }

  #[test]
  fn webview_hosts_under_orb_are_orbs() {
    // Orb 10 -> browser process 20 -> renderer 30; Notepad 50 started by an agent under a child 40.
    let t = table(&[(10, 1, "Orb.exe"), (20, 10, "msedgewebview2.exe"), (30, 20, "MSEDGEWEBVIEW2.EXE"), (40, 10, "claude.exe"), (50, 40, "notepad.exe"), (60, 1, "msedgewebview2.exe")]);
    assert!(belongs_to_orb(10, 10, &t));
    assert!(belongs_to_orb(20, 10, &t));
    assert!(belongs_to_orb(30, 10, &t));
    assert!(!belongs_to_orb(40, 10, &t), "an agent's own process is the user's PC");
    assert!(!belongs_to_orb(50, 10, &t));
    assert!(!belongs_to_orb(60, 10, &t), "another app's WebView2");
    assert!(!belongs_to_orb(0, 10, &t));
    assert!(!belongs_to_orb(99, 10, &t));
    // Three levels down is beyond what WebView2 does.
    let deep = table(&[(20, 10, "msedgewebview2.exe"), (30, 20, "msedgewebview2.exe"), (31, 30, "msedgewebview2.exe")]);
    assert!(!belongs_to_orb(31, 10, &deep));
  }

  #[test]
  fn a_window_is_refused_when_any_owner_is_orbs() {
    let t = table(&[(10, 1, "Orb.exe"), (20, 10, "msedgewebview2.exe"), (50, 1, "notepad.exe")]);
    assert!(refuse_pids(&[50, 50, 50], 10, &t).is_ok());
    assert!(refuse_pids(&[50, 20], 10, &t).is_err(), "a popup owned by Orb's WebView2");
    assert!(refuse_pids(&[50, 50, 10], 10, &t).is_err(), "root owner is Orb");
    assert!(refuse_pids(&[0], 10, &t).is_ok());
  }

  /// Manual: four seconds after it starts, presses ORB_LIVE_KEY (a combination) if set and types ORB_LIVE_TYPE into the
  /// window that has the focus, only if it is ORB_LIVE_APP's (notepad.exe by default). `cargo test live_typing -- --ignored --nocapture`
  #[test]
  #[ignore]
  #[cfg(windows)]
  fn live_typing() {
    std::thread::sleep(std::time::Duration::from_secs(4));
    let app = std::env::var("ORB_LIVE_APP").unwrap_or_else(|_| "notepad.exe".into());
    assert_eq!(win::foreground_exe(), app, "the focus is not on the expected program: nothing typed");
    if let Ok(keys) = std::env::var("ORB_LIVE_KEY") {
      let r = win::run_blocking(DesktopCall { chat: "live".into(), req: DesktopRequest::Key(parse_combo(&keys).unwrap()) });
      println!("key: {r:?}");
    }
    let text = std::env::var("ORB_LIVE_TYPE").unwrap_or_else(|_| "Hola desde Orb: áéíóú ñ ¿Qué tal? 1234567890 @€ #".into());
    let started = std::time::Instant::now();
    let r = win::run_blocking(DesktopCall { chat: "live".into(), req: DesktopRequest::Type(text.clone()) });
    println!("type: {r:?} in {} ms for {} chars", started.elapsed().as_millis(), text.chars().count());
    assert!(r.is_ok());
  }

  #[test]
  fn typing_needs_a_focused_window() {
    assert!(require_focus(true).is_ok());
    assert!(require_focus(false).is_err());
    // the longest text must be typed well inside the engine's wait (src/engine/host/desktop.mjs)
    assert!(TYPE_KEY_PAUSE_MS >= 25);
    assert!(TYPE_PACKET_PAUSE_MS >= 80);
    // about 20 ms of waiting for the application on top of the fixed pauses; the engine allows 20 s + 120 ms a character
    assert!(MAX_TEXT as u64 * (TYPE_PACKET_PAUSE_MS + TYPE_KEY_HOLD_MS + 20) <= 20_000 + MAX_TEXT as u64 * 120);
  }

  #[test]
  fn a_call_carries_a_valid_chat_id() {
    let call = parse_call(&json!({"action": "key", "key": "enter", "chat": "c_1"})).unwrap();
    assert_eq!(call, DesktopCall { chat: "c_1".into(), req: DesktopRequest::Key(vec![0x0D]) });
    for bad in [json!({"action": "key", "key": "enter"}), json!({"action": "key", "key": "enter", "chat": ""}), json!({"action": "key", "key": "enter", "chat": "a\nb"}), json!({"action": "key", "key": "enter", "chat": "x".repeat(101)}), json!({"action": "key", "key": "enter", "chat": 7})] {
      assert!(parse_call(&bad).is_err(), "{bad}");
    }
  }

  #[test]
  fn requests_are_validated() {
    assert_eq!(parse_request(&json!({"action": "screenshot"})), Ok(DesktopRequest::Screenshot { monitor: None }));
    assert_eq!(parse_request(&json!({"action": "screenshot", "monitor": 2})), Ok(DesktopRequest::Screenshot { monitor: Some(2) }));
    assert!(parse_request(&json!({"action": "screenshot", "monitor": 0})).is_err());
    assert!(parse_request(&json!({"action": "screenshot", "monitor": "1"})).is_err());
    assert_eq!(
      parse_request(&json!({"action": "click", "x": 10, "y": 20})),
      Ok(DesktopRequest::Click { x: 10, y: 20, button: Button::Left, double: false })
    );
    assert_eq!(
      parse_request(&json!({"action": "click", "x": 1, "y": 2, "button": "right", "double": true})),
      Ok(DesktopRequest::Click { x: 1, y: 2, button: Button::Right, double: true })
    );
    for bad in [
      json!({"action": "click", "x": 1}),
      json!({"action": "click", "x": 1.5, "y": 2}),
      json!({"action": "click", "x": "1", "y": 2}),
      json!({"action": "click", "x": 1, "y": 2, "button": "back"}),
      json!({"action": "click", "x": 1, "y": 2, "double": "yes"}),
      json!({"action": "click", "x": 1000000, "y": 2}),
      json!({"action": "type", "text": ""}),
      json!({"action": "type", "text": "a\u{0}b"}),
      json!({"action": "type", "text": "a\u{1b}b"}),
      json!({"action": "type", "text": "a".repeat(2001)}),
      json!({"action": "type"}),
      json!({"action": "key", "key": "nope"}),
      json!({"action": "scroll", "x": 1, "y": 1, "direction": "diagonal"}),
      json!({"action": "scroll", "x": 1, "y": 1, "direction": "up", "amount": 0}),
      json!({"action": "scroll", "x": 1, "y": 1, "direction": "up", "amount": 51}),
      json!({"action": "format"}),
      json!({}),
    ] {
      assert!(parse_request(&bad).is_err(), "{bad}");
    }
    assert_eq!(parse_request(&json!({"action": "type", "text": "hola\n¿qué tal? 😀\t"})), Ok(DesktopRequest::Type("hola\n¿qué tal? 😀\t".into())));
    assert_eq!(
      parse_request(&json!({"action": "scroll", "x": 5, "y": 6, "direction": "left"})),
      Ok(DesktopRequest::Scroll { x: 5, y: 6, dir: Dir::Left, amount: 3 })
    );
    assert_eq!(parse_request(&json!({"action": "key", "key": "ctrl+s"})), Ok(DesktopRequest::Key(vec![0x11, 0x53])));
    assert_eq!(parse_request(&json!({"action": "move", "x": 0, "y": 0})), Ok(DesktopRequest::Move { x: 0, y: 0 }));
  }
}
