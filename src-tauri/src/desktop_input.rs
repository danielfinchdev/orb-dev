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
  use std::sync::Mutex;
  use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
  use windows::Win32::System::Threading::GetCurrentProcessId;
  use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetAncestor, GetForegroundWindow, GetWindowDisplayAffinity, GetWindowThreadProcessId, IsWindowVisible, SetWindowDisplayAffinity,
    WindowFromPoint, GA_ROOT, WINDOW_DISPLAY_AFFINITY,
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

  fn pid_of(w: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(w, Some(&mut pid)) };
    pid
  }

  /// True when the top-level window holding `w` (WebView2 draws in child windows of Orb's own) belongs to this process.
  fn refuse_window(w: HWND) -> Result<(), String> {
    if w.is_invalid() {
      return Ok(());
    }
    let own = unsafe { GetCurrentProcessId() };
    let root = unsafe { GetAncestor(w, GA_ROOT) };
    own_window_refusal(pid_of(w), own)?;
    if !root.is_invalid() {
      own_window_refusal(pid_of(root), own)?;
    }
    Ok(())
  }

  /// Pointer input goes to the window under the target point: never Orb's.
  fn refuse_own_under(px: i32, py: i32) -> Result<(), String> {
    refuse_window(unsafe { WindowFromPoint(POINT { x: px, y: py }) })
  }

  /// Keys go to the focused window: never Orb's.
  fn refuse_own_focus() -> Result<(), String> {
    refuse_window(unsafe { GetForegroundWindow() })
  }

  /// Orb's visible top-level windows are left out of a capture while it lasts, and their affinity is put back after.
  struct Hidden(Vec<(HWND, WINDOW_DISPLAY_AFFINITY)>);
  impl Hidden {
    fn own_windows() -> Hidden {
      unsafe extern "system" fn each(w: HWND, data: LPARAM) -> windows::core::BOOL {
        let list = &mut *(data.0 as *mut Vec<(HWND, WINDOW_DISPLAY_AFFINITY)>);
        if IsWindowVisible(w).as_bool() && pid_of(w) == GetCurrentProcessId() {
          let mut old = 0u32;
          let _ = GetWindowDisplayAffinity(w, &mut old);
          if SetWindowDisplayAffinity(w, WINDOW_DISPLAY_AFFINITY(0x11)).is_ok() {
            list.push((w, WINDOW_DISPLAY_AFFINITY(old)));
          }
        }
        true.into()
      }
      let mut list: Vec<(HWND, WINDOW_DISPLAY_AFFINITY)> = vec![];
      unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut list as *mut _ as isize));
      }
      Hidden(list)
    }
  }
  impl Drop for Hidden {
    fn drop(&mut self) {
      for (w, old) in &self.0 {
        unsafe {
          let _ = SetWindowDisplayAffinity(*w, *old);
        }
      }
    }
  }

  pub fn run_blocking(call: DesktopCall) -> Result<Value, String> {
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
        let one = [mouse_flags(down, 0), mouse_flags(up, 0)];
        send(&one)?;
        if double {
          std::thread::sleep(std::time::Duration::from_millis(60));
          send(&one)?;
        }
        Ok(json!({ "ok": true }))
      }
      DesktopRequest::Type(text) => {
        refuse_own_focus()?;
        let mut events = vec![];
        for c in text.chars() {
          match c {
            '\r' => {}
            '\n' => events.extend(key_pair(super::VK_RETURN)),
            '\t' => events.extend(key_pair(super::VK_TAB)),
            c => {
              let mut buf = [0u16; 2];
              for unit in c.encode_utf16(&mut buf) {
                events.push(unicode_unit(*unit, false));
                events.push(unicode_unit(*unit, true));
              }
            }
          }
        }
        // Chunks, so a long text does not flood the target's input queue in one call.
        for chunk in events.chunks(200) {
          send(chunk)?;
          std::thread::sleep(std::time::Duration::from_millis(10));
        }
        Ok(json!({ "ok": true, "chars": text.chars().count() }))
      }
      DesktopRequest::Key(keys) => {
        refuse_own_focus()?;
        let mut events: Vec<INPUT> = keys.iter().map(|k| key_event(*k, false)).collect();
        events.extend(keys.iter().rev().map(|k| key_event(*k, true)));
        send(&events)?;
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

  fn key_event(vk: u16, up: bool) -> INPUT {
    let mut flags = if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) };
    if is_extended(vk) {
      flags |= KEYEVENTF_EXTENDEDKEY;
    }
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
  }
  fn key_pair(vk: u16) -> [INPUT; 2] {
    [key_event(vk, false), key_event(vk, true)]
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
