// The pure parts of the bridge between the window, Rust and the engine, kept apart so `cargo test` covers them: the JSON
// lines of the engine's stdio channel (src/engine/transport/stdio.mjs), the window's method names, the app's texts, the
// interface's zoom, the WebView2 arguments and the checks of what the engine asks the app to do (src/engine/host/host.mjs ›
// checkHostRequest: the same rules).
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// One message, one line (serde_json never leaves a raw line break inside a string).
pub fn encode(message: &Value) -> Vec<u8> {
  let mut line = serde_json::to_vec(message).unwrap_or_else(|_| b"{}".to_vec());
  line.push(b'\n');
  line
}

/// A line of the engine's stdout.
#[derive(Debug, PartialEq)]
pub enum Incoming {
  /// The answer to one of the app's messages (a window call, locate, setup, texts…).
  Reply { id: u64, result: Result<Value, String> },
  /// The answer to `start`; `code`: why it did not start, when the window offers something for it (secretBusy:
  /// «Reintentar»; secretUnreadable: also «Empezar con una clave nueva»).
  Started { result: Result<Value, String>, code: Option<String> },
  /// An event for the window (and for the app: config:changed…).
  Event { event: String, payload: Value },
  /// The engine asks the app for something only the app can do (host.*).
  Host { id: Value, method: String, params: Value },
  /// A JSON object line that could not be parsed even after repairing lone surrogates; `id` is the reply it was meant to
  /// be, when that can still be read, so the pending call fails at once instead of waiting for its timeout.
  Broken { id: Option<u64>, len: usize },
  /// Not a message of the protocol: ignored.
  Unknown,
}

fn hex4(b: &[u8]) -> Option<u32> {
  if b.len() < 4 {
    return None;
  }
  u32::from_str_radix(std::str::from_utf8(&b[..4]).ok()?, 16).ok()
}

/// Replaces `\uD83C`-style escapes that have no partner (a string cut inside an emoji) with U+FFFD: serde_json refuses
/// the whole line for them. `None` when the line has none.
fn repair_surrogates(line: &str) -> Option<String> {
  let b = line.as_bytes();
  let mut out = Vec::with_capacity(b.len());
  let (mut i, mut changed) = (0, false);
  while i < b.len() {
    if b[i] != b'\\' || i + 1 >= b.len() {
      out.push(b[i]);
      i += 1;
      continue;
    }
    if b[i + 1] == b'u' {
      if let Some(c) = hex4(&b[i + 2..]) {
        let pair = b.get(i + 6) == Some(&b'\\') && b.get(i + 7) == Some(&b'u') && matches!(hex4(b.get(i + 8..).unwrap_or(&[])), Some(0xDC00..=0xDFFF));
        match c {
          0xD800..=0xDBFF if pair => {
            out.extend_from_slice(&b[i..i + 12]);
            i += 12;
            continue;
          }
          0xD800..=0xDFFF => {
            out.extend_from_slice(b"\\ufffd");
            changed = true;
            i += 6;
            continue;
          }
          _ => {}
        }
      }
    }
    // Any other escape: copy both bytes so an escaped backslash is not read as the start of the next one.
    out.extend_from_slice(&b[i..i + 2]);
    i += 2;
  }
  if changed { String::from_utf8(out).ok() } else { None }
}

/// The id of a reply line that does not parse: the engine writes `"type":"reply","id":N` first.
fn reply_id_of(line: &str) -> Option<u64> {
  let rest = line.strip_prefix(r#"{"type":"reply","id":"#)?;
  let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
  digits.parse().ok()
}

fn outcome(m: &Value) -> Result<Value, String> {
  if m.get("ok").and_then(Value::as_bool) == Some(true) {
    Ok(m.get("result").cloned().unwrap_or(Value::Null))
  } else {
    Err(m.get("error").and_then(Value::as_str).unwrap_or("error del motor").to_string())
  }
}

pub fn decode(line: &str) -> Incoming {
  let line = line.trim();
  let parsed = serde_json::from_str::<Value>(line).or_else(|e| match repair_surrogates(line) {
    Some(fixed) => serde_json::from_str::<Value>(&fixed),
    None => Err(e),
  });
  let m = match parsed {
    Ok(v @ Value::Object(_)) => v,
    Err(_) if line.starts_with('{') => return Incoming::Broken { id: reply_id_of(line), len: line.len() },
    _ => return Incoming::Unknown,
  };
  match m.get("type").and_then(Value::as_str) {
    Some("reply") => match m.get("id").and_then(Value::as_u64) {
      Some(id) => Incoming::Reply { id, result: outcome(&m) },
      None => Incoming::Unknown,
    },
    Some("started") => Incoming::Started {
      result: outcome(&m),
      code: m.get("code").and_then(Value::as_str).filter(|c| matches!(*c, "secretBusy" | "secretUnreadable")).map(str::to_string),
    },
    Some("event") => match m.get("event").and_then(Value::as_str) {
      Some(event) => Incoming::Event { event: event.to_string(), payload: m.get("payload").cloned().unwrap_or(Value::Null) },
      None => Incoming::Unknown,
    },
    Some("host") => match (m.get("id"), m.get("method").and_then(Value::as_str)) {
      (Some(id), Some(method)) => Incoming::Host { id: id.clone(), method: method.to_string(), params: m.get("params").cloned().unwrap_or(json!({})) },
      _ => Incoming::Unknown,
    },
    _ => Incoming::Unknown,
  }
}

/// The window's engine methods: `^[a-z][A-Za-z]*(\.[A-Za-z]+){1,3}$`. Only the shape of the name is checked here; what a
/// method may do is decided by the engine's permissions table.
pub fn valid_method(method: &str) -> bool {
  let mut parts = method.split('.');
  let first = parts.next().unwrap_or("");
  if !first.as_bytes().first().is_some_and(u8::is_ascii_lowercase) || !first.bytes().all(|b| b.is_ascii_alphabetic()) {
    return false;
  }
  let rest: Vec<&str> = parts.collect();
  (1..=3).contains(&rest.len()) && rest.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphabetic()))
}

/// A text of the app (sys.main.*, sys.dialog.*, sent by the engine in the language of the settings) with its {vars}. A
/// missing key shows as the key itself, as src/shared/i18n.mjs does.
pub fn translate(texts: &HashMap<String, String>, key: &str, vars: &[(&str, String)]) -> String {
  translate_in(texts, key, vars, system_is_spanish())
}

/// The language of Windows' interface, for the few texts needed before the engine has sent its own.
fn system_is_spanish() -> bool {
  static SPANISH: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
  *SPANISH.get_or_init(|| {
    #[cfg(windows)]
    {
      // The primary language is the low 10 bits of the LANGID (0x0A = Spanish).
      (unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() } & 0x3FF) == 0x0A
    }
    #[cfg(not(windows))]
    {
      std::env::var("LANG").map(|l| l.starts_with("es")).unwrap_or(false)
    }
  })
}

/// Errors that can happen before the engine has sent its texts (it did not start, or did not answer `locate`): the raw
/// key would reach the start screen. The engine's own texts always win over these.
fn builtin_text(key: &str, spanish: bool) -> Option<&'static str> {
  Some(match (key, spanish) {
    ("sys.main.engineStopped", true) => "{name} se ha detenido",
    ("sys.main.engineStopped", false) => "{name} has stopped",
    ("sys.main.engineStartStopped", true) => "{name} se detuvo al iniciarse",
    ("sys.main.engineStartStopped", false) => "{name} stopped while starting",
    ("sys.main.engineOff", true) => "{name} no está en ejecución",
    ("sys.main.engineOff", false) => "{name} is not running",
    ("sys.main.engineTimeout", true) => "{name} no respondió a tiempo",
    ("sys.main.engineTimeout", false) => "{name} did not respond in time",
    ("sys.main.engineBadReply", true) => "{name} envió una respuesta ilegible",
    ("sys.main.engineBadReply", false) => "{name} sent an unreadable reply",
    _ => return None,
  })
}

fn translate_in(texts: &HashMap<String, String>, key: &str, vars: &[(&str, String)], spanish: bool) -> String {
  let mut text = texts.get(key).cloned().unwrap_or_else(|| builtin_text(key, spanish).unwrap_or(key).to_string());
  for (name, value) in vars {
    text = text.replace(&format!("{{{name}}}"), value);
  }
  text
}

// Size of the interface on this PC (Ajustes → Interfaz, Ctrl + / Ctrl - / Ctrl 0, Ctrl + wheel), kept in interfaz.json.
// 1 = «Normal» = WebView2's real 100 %; the saved zoom is relative to it.
pub const ZOOM_BASE: f64 = 1.0;
const ZOOM_MIN: f64 = 0.6;
const ZOOM_MAX: f64 = 1.8;
const ZOOM_STEP: f64 = 0.1;

pub fn clamp_zoom(value: f64) -> f64 {
  let v = if value.is_finite() && value > 0.0 { value } else { 1.0 };
  (v.clamp(ZOOM_MIN, ZOOM_MAX) * 100.0).round() / 100.0
}

pub fn zoom_step(current: f64, dir: &str) -> f64 {
  match dir {
    "in" => clamp_zoom(current + ZOOM_STEP),
    "out" => clamp_zoom(current - ZOOM_STEP),
    _ => 1.0,
  }
}

/// The zoom saved in interfaz.json ({"zoom": 1.1}); 1 when there is none or it cannot be read.
pub fn read_zoom(text: &str) -> f64 {
  serde_json::from_str::<Value>(text).ok().and_then(|v| v.get("zoom").and_then(Value::as_f64)).map(clamp_zoom).unwrap_or(1.0)
}

/// WebRTC may only use a proxied UDP route. The CSP of an agent's HTML page cannot stop WebRTC, and STUN would otherwise
/// let a page with "internet" switched off reach the network over UDP (and learn the local IPs). Known limit: TURN over
/// TCP/TLS is not closed by this flag.
const WEBRTC_POLICY: &str = "--force-webrtc-ip-handling-policy=disable_non_proxied_udp";

/// Orb's own window may sound without a click first: the home greeting is read aloud as soon as Orb opens, and a webview
/// otherwise stays silent until the person has touched the page. This reaches Orb's own pages only (the main window and
/// the little browser window share these arguments); the agents' browser has its own (browser.rs).
const AUTOPLAY: &str = "--autoplay-policy=no-user-gesture-required";

/// Arguments of Orb's WebView2: Tauri's own (no Edge-only extras in the window), no direct WebRTC/STUN, and, only in a
/// build with the `e2e` feature (tests and measurements), the DevTools port and no pausing of frames when the window is
/// covered.
pub fn browser_args(cdp_port: Option<u16>) -> String {
  match cdp_port {
    Some(port) => format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion {WEBRTC_POLICY} {AUTOPLAY} --remote-debugging-port={port}"),
    None => format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection {WEBRTC_POLICY} {AUTOPLAY}"),
  }
}

/// WebView2 reads WEBVIEW2_* variables (extra arguments such as a DevTools port, another data folder, another runtime)
/// over what the app sets. Anything could have left them in the user's environment, so Orb drops them all before it
/// creates a webview or starts the engine. Returns the names removed.
pub fn webview2_vars<I: IntoIterator<Item = String>>(names: I) -> Vec<String> {
  names.into_iter().filter(|n| n.to_ascii_uppercase().starts_with("WEBVIEW2_")).collect()
}

/// Whether an engine event raises (Some(true)) or lowers (Some(false)) Orb's own lock screen: master:locked with
/// { screen: true } raises it; master:unlocked, or master:locked with { screen: false }, lowers it.
pub fn screen_lock_of(event: &str, payload: &Value) -> Option<bool> {
  match event {
    "master:locked" => payload.get("screen").and_then(Value::as_bool),
    "master:unlocked" => Some(false),
    _ => None,
  }
}

/// core itself, or its secrets or anything inside them (real paths, lower case): guarded by the master password.
/// core\datos too (orb.db, the sealed approval secret), with everything under it.
pub fn guarded_core(target: &str, core: &str, inside: &[&str]) -> bool {
  target == core || inside.iter().any(|d| target == *d || target.starts_with(&format!("{d}\\")))
}

/// The environment's variables a filter of names picks, by their real names (a name that is not valid Unicode is looked
/// at as lossy text, so it is never skipped).
pub fn env_matching(pick: fn(Vec<String>) -> Vec<String>) -> Vec<std::ffi::OsString> {
  let names: Vec<std::ffi::OsString> = std::env::vars_os().map(|(k, _)| k).collect();
  let picked = pick(names.iter().map(|k| k.to_string_lossy().into_owned()).collect());
  names.into_iter().filter(|k| picked.contains(&k.to_string_lossy().into_owned())).collect()
}

/// Node's own variables (NODE_OPTIONS, NODE_PATH, NODE_EXTRA_CA_CERTS…), dropped from the engine's environment: Node
/// would run --require / --import code from them inside the engine. And OpenSSL's (OPENSSL_CONF, OPENSSL_MODULES…): a
/// configuration file can load engines or providers, DLLs, into the engine. ORB_NODE is the app's (set for every start).
pub fn node_vars<I: IntoIterator<Item = String>>(names: I) -> Vec<String> {
  names
    .into_iter()
    .filter(|n| {
      let u = n.to_ascii_uppercase();
      u.starts_with("NODE_") || u.starts_with("OPENSSL_") || u == "SSLKEYLOGFILE"
    })
    .collect()
}

/// What the engine may ask the app to do, once checked. The app picks the program of a terminal, an editor or an action
/// itself (tools.rs): the engine only names the kind.
#[derive(Debug, PartialEq)]
pub enum HostRequest {
  OpenUrl(String),
  OpenPath(PathBuf),
  Screenshot(PathBuf),
  /// The user's desktop under «Acceso total»: a picture, the pointer or the keyboard (desktop_input.rs).
  Desktop(crate::desktop_input::DesktopCall),
  OpenTerminal { dir: PathBuf, choice: String },
  OpenEditor { which: String, dir: PathBuf, file: Option<PathBuf>, line: Option<u32> },
  RunAction { command: String, dir: PathBuf, choice: String },
  /// «Desinstalar» / «Restablecer»: a project folder Orb made, to the Recycle Bin (uninstall.rs checks it again).
  TrashFolder { path: PathBuf, token: String, forever: bool },
  /// Whether the program's own uninstaller is beside Orb.exe.
  UninstallCheck,
}

const LOOPBACK: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];
pub const TERMINAL_CHOICES: [&str; 5] = ["auto", "warp", "wt", "powershell", "cmd"];

/// A folder of this PC: absolute with a drive letter, never a network or device path (\\server\share, \\?\…, \\.\…):
/// only looking at one of those already sends this user's Windows credentials to that server.
pub fn local_path(p: &str) -> bool {
  let b = p.as_bytes();
  !p.is_empty()
    && p.len() < 2000
    && !p.contains('\0')
    && b.len() >= 3
    && b[0].is_ascii_alphabetic()
    && b[1] == b':'
    && (b[2] == b'\\' || b[2] == b'/')
}

fn choice(params: &Value) -> String {
  let c = params.get("choice").and_then(Value::as_str).unwrap_or("auto");
  if TERMINAL_CHOICES.contains(&c) { c } else { "auto" }.to_string()
}

/// Where a screenshot may be written: `<ms>-<8 hex>.jpg` directly inside an existing `capturas-movil` folder, with no
/// `..` or other special component. Nothing else, so the engine (or whatever sits behind it) cannot make the app write
/// elsewhere. Whether the file already exists is checked by the writer itself (create_new).
fn screenshot_path(p: &str, is_dir: &impl Fn(&Path) -> bool) -> Result<PathBuf, String> {
  let err = || "ruta de captura no válida".to_string();
  if !local_path(p) {
    return Err(err());
  }
  let path = PathBuf::from(p);
  let name = path.file_name().and_then(|n| n.to_str()).ok_or_else(err)?;
  let (ms, hex) = name.strip_suffix(".jpg").and_then(|n| n.split_once('-')).ok_or_else(err)?;
  let good = (1..=16).contains(&ms.len())
    && ms.bytes().all(|b| b.is_ascii_digit())
    && hex.len() == 8
    && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
  let dir = path.parent().ok_or_else(err)?;
  let plain = path.components().all(|c| matches!(c, std::path::Component::Prefix(_) | std::path::Component::RootDir | std::path::Component::Normal(_)));
  if !good || !plain || p.contains("..") || dir.file_name().and_then(|n| n.to_str()) != Some("capturas-movil") || !is_dir(dir) {
    return Err(err());
  }
  Ok(path)
}

/// A file inside `dir`, given relative to it: plain components only, no drive, stream, root, `.`/`..`, or a name Windows
/// would trim (trailing space or dot). Joined component by component, so `/` and `\` both separate.
fn relative_file(dir: &Path, s: &str) -> Option<PathBuf> {
  if s.is_empty() || s.chars().count() > 1024 || s.chars().any(|c| c.is_control() || c == ':') || s.starts_with(['/', '\\']) {
    return None;
  }
  let mut out = dir.to_path_buf();
  for part in s.split(['/', '\\']) {
    if part.is_empty() || part == "." || part == ".." || part.ends_with([' ', '.']) {
      return None;
    }
    // Orb's and git's own folders are never opened from a task's view (second barrier after the engine's check).
    if [".git", ".orb", ".orb-adjuntos"].iter().any(|r| part.eq_ignore_ascii_case(r)) {
      return None;
    }
    out.push(part);
  }
  Some(out)
}

/// A web page over https, a page of this PC (a project's preview) or Warp's link to open a tab in a folder; existing
/// folders of this PC only, never a file to run; a terminal, an editor or an action by kind; the secret (64 hex characters
/// to seal, a base64 blob of at most 16 KB to open). The same rules as src/engine/host/host.mjs › checkHostRequest.
pub fn check_host(method: &str, params: &Value, is_dir: impl Fn(&Path) -> bool) -> Result<HostRequest, String> {
  let text = |k: &str| params.get(k).and_then(Value::as_str).unwrap_or("").to_string();
  let folder = |k: &str, error: &str| {
    let d = text(k);
    if !local_path(&d) || !is_dir(Path::new(&d)) {
      return Err(error.to_string());
    }
    Ok(PathBuf::from(d))
  };
  match method {
    "host.openUrl" => {
      let u = tauri::Url::parse(&text("url")).map_err(|_| "enlace no válido".to_string())?;
      let host = u.host_str().unwrap_or("");
      let local = matches!(u.scheme(), "http" | "https") && LOOPBACK.contains(&host);
      let warp = u.scheme() == "warp" && host == "action" && u.path() == "/new_tab";
      if u.scheme() != "https" && !local && !warp {
        return Err("solo enlaces https".into());
      }
      Ok(HostRequest::OpenUrl(u.to_string()))
    }
    "host.openPath" => Ok(HostRequest::OpenPath(folder("path", "solo carpetas")?)),
    "host.trashFolder" => {
      let token = text("token");
      if !crate::uninstall::valid_code(&token) {
        return Err("marca no válida".into());
      }
      let forever = params.get("forever").and_then(Value::as_bool) == Some(true);
      Ok(HostRequest::TrashFolder { path: folder("path", "solo carpetas")?, token, forever })
    }
    "host.uninstallCheck" => Ok(HostRequest::UninstallCheck),
    "host.desktop" => Ok(HostRequest::Desktop(crate::desktop_input::parse_call(params)?)),
    "host.screenshot" => Ok(HostRequest::Screenshot(screenshot_path(&text("path"), &is_dir)?)),
    "host.openTerminal" => Ok(HostRequest::OpenTerminal { dir: folder("dir", "carpeta no válida")?, choice: choice(params) }),
    "host.openEditor" => {
      let which = text("which");
      if !matches!(which.as_str(), "cursor" | "vscode" | "windsurf" | "zed" | "jetbrains") {
        return Err("editor no válido".into());
      }
      let dir = folder("dir", "carpeta no válida")?;
      let file = match params.get("file") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::String(s)) => Some(relative_file(&dir, s).ok_or("archivo no válido")?),
        Some(_) => return Err("archivo no válido".into()),
      };
      let line = match params.get("line") {
        Some(v) if file.is_some() && !v.is_null() => match v.as_u64() {
          Some(n) if (1..=10_000_000).contains(&n) => Some(n as u32),
          _ => return Err("línea no válida".into()),
        },
        _ => None,
      };
      Ok(HostRequest::OpenEditor { which, dir, file, line })
    }
    "host.runAction" => {
      let command = text("command");
      if command.trim().is_empty() || command.len() > 2000 || command.contains('\0') {
        return Err("acción no válida".into());
      }
      Ok(HostRequest::RunAction { command, dir: folder("dir", "carpeta no válida")?, choice: choice(params) })
    }
    _ => Err(format!("host: {method} desconocido")),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn orb_lock_screen_from_events() {
    assert_eq!(screen_lock_of("master:locked", &json!({ "screen": true })), Some(true));
    assert_eq!(screen_lock_of("master:locked", &json!({})), None, "tokens dropped, the screen as it was");
    assert_eq!(screen_lock_of("master:unlocked", &json!({})), Some(false));
    assert_eq!(screen_lock_of("chat:new", &json!({ "screen": true })), None);
  }

  #[test]
  fn lines_encode_and_decode() {
    assert_eq!(encode(&json!({"a": "uno\ndos"})), b"{\"a\":\"uno\\ndos\"}\n".to_vec());
    assert_eq!(decode(r#"{"type":"reply","id":3,"ok":true,"result":{"x":1}}"#), Incoming::Reply { id: 3, result: Ok(json!({"x": 1})) });
    assert_eq!(decode(r#"{"type":"reply","id":4,"ok":false,"error":"no"}"#), Incoming::Reply { id: 4, result: Err("no".into()) });
    assert_eq!(decode(r#"{"type":"started","ok":true,"result":{"name":"Orb"}}"#), Incoming::Started { result: Ok(json!({"name": "Orb"})), code: None });
    assert_eq!(
      decode(r#"{"type":"started","ok":false,"error":"x","code":"secretUnreadable"}"#),
      Incoming::Started { result: Err("x".into()), code: Some("secretUnreadable".into()) }
    );
    assert_eq!(decode(r#"{"type":"started","ok":false,"error":"x","code":"otro"}"#), Incoming::Started { result: Err("x".into()), code: None });
    assert_eq!(decode(r#"{"type":"event","event":"chat:new","payload":{"body":"hola"}}"#), Incoming::Event { event: "chat:new".into(), payload: json!({"body": "hola"}) });
    assert_eq!(
      decode(r#"{"type":"host","id":7,"method":"host.openUrl","params":{"url":"https://x.y"}}"#),
      Incoming::Host { id: json!(7), method: "host.openUrl".into(), params: json!({"url": "https://x.y"}) }
    );
    for line in ["", "hola", "[1,2]", "null", r#"{"type":"reply"}"#, r#"{"type":"event"}"#, r#"{"type":"otro"}"#] {
      assert_eq!(decode(line), Incoming::Unknown, "{line}");
    }
  }

  #[test]
  fn a_lone_surrogate_is_repaired_instead_of_dropping_the_line() {
    let lone = r#"{"type":"reply","id":5,"ok":true,"result":{"t":"x\ud83c"}}"#;
    assert_eq!(decode(lone), Incoming::Reply { id: 5, result: Ok(json!({"t": "x\u{fffd}"})) });
    let pair = r#"{"type":"event","event":"e","payload":{"t":"\ud83c\udf89 \\ud83c"}}"#;
    assert_eq!(decode(pair), Incoming::Event { event: "e".into(), payload: json!({"t": "\u{1f389} \\ud83c"}) });
    let low = r#"{"type":"reply","id":6,"ok":true,"result":"\udf89"}"#;
    assert_eq!(decode(low), Incoming::Reply { id: 6, result: Ok(json!("\u{fffd}")) });
  }

  #[test]
  fn an_unparsable_reply_keeps_its_id_so_the_call_can_fail() {
    assert_eq!(decode(r#"{"type":"reply","id":12,"ok":tru"#), Incoming::Broken { id: Some(12), len: 32 });
    assert_eq!(decode("{roto"), Incoming::Broken { id: None, len: 5 });
  }

  #[test]
  fn window_methods() {
    for ok in ["app.state", "projects.list", "chat.send", "a.b.c.d", "master.check", "agentKeys.save", "mcpExt.createToken", "prConfirm.answer", "copyAsk.answer", "ciWatch.set", "htmlPages.get"] {
      assert!(valid_method(ok), "{ok}");
    }
    for bad in ["app", "App.state", "app.", ".state", "app.st4te", "a.b.c.d.e", "app.state;x", "", "app..state", "host.openUrl x", "AgentKeys.save", "agent_keys.save", "agent-keys.save", "agentKeys", "agent2Keys.save", "agentKeys.sa ve", "ágent.save", "1app.state"] {
      assert!(!valid_method(bad), "{bad}");
    }
  }

  #[test]
  fn texts_with_vars_and_missing_keys() {
    let texts = HashMap::from([("sys.dialog.closeMany".to_string(), "Hay {n} tareas en curso".to_string())]);
    assert_eq!(translate(&texts, "sys.dialog.closeMany", &[("n", "3".into())]), "Hay 3 tareas en curso");
    assert_eq!(translate(&texts, "sys.main.noSuchKey", &[]), "sys.main.noSuchKey");
    let name = [("name", "Orb".to_string())];
    assert_eq!(translate_in(&texts, "sys.main.engineOff", &name, true), "Orb no está en ejecución");
    assert_eq!(translate_in(&texts, "sys.main.engineOff", &name, false), "Orb is not running");
    let own = HashMap::from([("sys.main.engineOff".to_string(), "propio".to_string())]);
    assert_eq!(translate_in(&own, "sys.main.engineOff", &name, true), "propio");
  }

  #[test]
  fn zoom_limits_and_steps() {
    assert_eq!(clamp_zoom(5.0), 1.8);
    assert_eq!(clamp_zoom(0.1), 0.6);
    assert_eq!(clamp_zoom(f64::NAN), 1.0);
    assert_eq!(zoom_step(1.0, "in"), 1.1);
    assert_eq!(zoom_step(1.1, "out"), 1.0);
    assert_eq!(zoom_step(1.7, "in"), 1.8);
    assert_eq!(zoom_step(1.8, "in"), 1.8);
    assert_eq!(zoom_step(1.4, "reset"), 1.0);
    assert_eq!(read_zoom(r#"{"zoom":1.3}"#), 1.3);
    assert_eq!(read_zoom("roto"), 1.0);
    assert_eq!(read_zoom(r#"{"zoom":"x"}"#), 1.0);
  }

  #[test]
  fn devtools_port_only_when_asked_and_webview2_vars_dropped() {
    assert!(!browser_args(None).contains("remote-debugging"));
    for a in [browser_args(None), browser_args(Some(9400))] {
      assert!(a.contains("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
      assert!(a.contains("--autoplay-policy=no-user-gesture-required"));
    }
    assert!(browser_args(Some(9400)).ends_with("--remote-debugging-port=9400"));
    assert!(!browser_args(Some(9400)).contains("allow-origins"));
    let names = ["PATH", "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "webview2_user_data_folder", "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", "ORB_USER_DATA"];
    assert_eq!(
      webview2_vars(names.iter().map(|s| s.to_string())),
      vec!["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "webview2_user_data_folder", "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"]
    );
  }

  #[test]
  fn node_variables_never_reach_the_engine() {
    let names = ["PATH", "NODE_OPTIONS", "node_path", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "ORB_NODE", "NODEJS_X", "OPENSSL_CONF", "openssl_modules", "SSLKEYLOGFILE", "OPENSSLX"];
    assert_eq!(
      node_vars(names.iter().map(|s| s.to_string())),
      vec!["NODE_OPTIONS", "node_path", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "OPENSSL_CONF", "openssl_modules", "SSLKEYLOGFILE"]
    );
  }

  #[test]
  fn host_requests_are_checked() {
    let dir = PathBuf::from("C:\\carpeta");
    let is_dir = |p: &Path| p == Path::new("C:\\carpeta");
    let ok = |m: &str, p: Value| check_host(m, &p, is_dir);
    assert_eq!(ok("host.openUrl", json!({"url": "https://github.com/x"})), Ok(HostRequest::OpenUrl("https://github.com/x".into())));
    assert!(ok("host.openUrl", json!({"url": "http://localhost:5173/"})).is_ok());
    assert!(ok("host.openUrl", json!({"url": "http://127.0.0.1:3000/app"})).is_ok());
    assert!(ok("host.openUrl", json!({"url": "warp://action/new_tab?path=C%3A%5Cx"})).is_ok());
    for url in ["http://ejemplo.com", "file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "warp://otra/cosa", "ms-settings:", "no es un enlace"] {
      assert!(ok("host.openUrl", json!({ "url": url })).is_err(), "{url}");
    }
    assert_eq!(ok("host.openPath", json!({"path": dir})), Ok(HostRequest::OpenPath(dir.clone())));
    assert!(ok("host.openPath", json!({"path": "relativa"})).is_err());
    // the Recycle Bin for a created folder: an existing local folder and a token of 32 hex characters
    let token = "0123456789abcdef0123456789abcdef";
    assert_eq!(ok("host.trashFolder", json!({"path": dir, "token": token})), Ok(HostRequest::TrashFolder { path: dir.clone(), token: token.into(), forever: false }));
    assert!(ok("host.trashFolder", json!({"path": dir})).is_err(), "no token");
    assert!(ok("host.trashFolder", json!({"path": dir, "token": "../.."})).is_err());
    assert!(ok("host.trashFolder", json!({"path": "C:\\otra", "token": token})).is_err(), "not an existing folder");
    assert_eq!(ok("host.trashFolder", json!({"path": dir, "token": token, "forever": true})), Ok(HostRequest::TrashFolder { path: dir.clone(), token: token.into(), forever: true }));
    assert_eq!(ok("host.uninstallCheck", json!({})), Ok(HostRequest::UninstallCheck));
    assert!(ok("host.openPath", json!({"path": "C:\\otra\\archivo.exe"})).is_err());
    // Network and device paths are refused before anything looks at them.
    let anything = |_: &Path| true;
    for p in ["\\\\servidor\\recurso", "\\\\?\\C:\\carpeta", "\\\\.\\C:", "//servidor/x", "\\carpeta", "C:carpeta"] {
      assert!(check_host("host.openPath", &json!({ "path": p }), anything).is_err(), "{p}");
      assert!(check_host("host.openTerminal", &json!({ "dir": p }), anything).is_err(), "{p}");
    }
    // By kind: the engine never names a program (an extra field is ignored).
    assert_eq!(
      ok("host.openTerminal", json!({"dir": dir, "choice": "cmd", "cmd": "C:\\malo.exe"})),
      Ok(HostRequest::OpenTerminal { dir: dir.clone(), choice: "cmd".into() })
    );
    assert_eq!(ok("host.openTerminal", json!({"dir": dir, "choice": "otra"})), Ok(HostRequest::OpenTerminal { dir: dir.clone(), choice: "auto".into() }));
    assert_eq!(ok("host.openEditor", json!({"which": "vscode", "dir": dir})), Ok(HostRequest::OpenEditor { which: "vscode".into(), dir: dir.clone(), file: None, line: None }));
    // A file inside the folder, at a line; anything that could leave it or be reread by Windows is an error.
    assert_eq!(
      ok("host.openEditor", json!({"which": "vscode", "dir": dir, "file": "src/a b/c.rs", "line": 12})),
      Ok(HostRequest::OpenEditor { which: "vscode".into(), dir: dir.clone(), file: Some(dir.join("src").join("a b").join("c.rs")), line: Some(12) })
    );
    assert_eq!(ok("host.openEditor", json!({"which": "vscode", "dir": dir, "line": 5})), Ok(HostRequest::OpenEditor { which: "vscode".into(), dir: dir.clone(), file: None, line: None }));
    let long = "a".repeat(2000);
    for f in [json!("../x"), json!("a/../../x"), json!("C:\\x"), json!("/x"), json!("\\\\srv\\x"), json!("a.txt:stream"), json!("a\u{0}b"), json!("con. "), json!(long), json!(7), json!("a//b"), json!("./a"), json!(".git/config"), json!("src/.GIT/config"), json!(".orb/x"), json!("a\\.Orb\\x"), json!(".orb-adjuntos/a.png"), json!(".ORB-ADJUNTOS")] {
      assert!(ok("host.openEditor", json!({"which": "vscode", "dir": dir, "file": f.clone()})).is_err(), "{f}");
    }
    for l in [json!(0), json!(-1), json!("3"), json!(1e9), json!(10_000_001), json!(1.5)] {
      assert!(ok("host.openEditor", json!({"which": "vscode", "dir": dir, "file": "a.rs", "line": l.clone()})).is_err(), "{l}");
    }
    assert!(ok("host.openEditor", json!({"which": "notepad", "dir": dir})).is_err());
    assert_eq!(
      ok("host.runAction", json!({"command": "npm run dev", "dir": dir, "choice": "wt"})),
      Ok(HostRequest::RunAction { command: "npm run dev".into(), dir: dir.clone(), choice: "wt".into() })
    );
    assert!(ok("host.runAction", json!({"command": "  ", "dir": dir})).is_err());
    // The desktop: parsed and bounded by desktop_input.rs; an unknown action or a missing coordinate never gets through.
    assert_eq!(
      ok("host.desktop", json!({"action": "key", "key": "ctrl+s", "chat": "c1"})),
      Ok(HostRequest::Desktop(crate::desktop_input::DesktopCall { chat: "c1".into(), req: crate::desktop_input::DesktopRequest::Key(vec![0x11, 0x53]) }))
    );
    assert!(ok("host.desktop", json!({"action": "key", "key": "ctrl+s"})).is_err(), "a request without its chat");
    assert!(ok("host.desktop", json!({"action": "click", "x": 1, "chat": "c1"})).is_err());
    assert!(ok("host.desktop", json!({"action": "exec", "command": "calc", "chat": "c1"})).is_err());
    // Screenshots: only <ms>-<8 hex>.jpg inside an existing capturas-movil folder.
    let shots = PathBuf::from("C:\\datos\\capturas-movil");
    let shot_dir = |p: &Path| p == Path::new("C:\\datos\\capturas-movil");
    let shot = |p: &str| check_host("host.screenshot", &json!({ "path": p }), shot_dir);
    assert_eq!(shot("C:\\datos\\capturas-movil\\1731000000000-0123abcd.jpg"), Ok(HostRequest::Screenshot(shots.join("1731000000000-0123abcd.jpg"))));
    for p in [
      "C:\\datos\\capturas-movil\\x.jpg",
      "C:\\datos\\capturas-movil\\1-0123ABCD.jpg",
      "C:\\datos\\capturas-movil\\1-0123abc.jpg",
      "C:\\datos\\capturas-movil\\1-0123abcd.png",
      "C:\\datos\\capturas-movil\\12345678901234567-0123abcd.jpg",
      "C:\\datos\\capturas-movil\\..\\1-0123abcd.jpg",
      "C:\\datos\\capturas-movil\\sub\\1-0123abcd.jpg",
      "C:\\datos\\otra\\1-0123abcd.jpg",
      "C:\\1-0123abcd.jpg",
      "\\\\servidor\\capturas-movil\\1-0123abcd.jpg",
      "capturas-movil\\1-0123abcd.jpg",
      "",
    ] {
      assert!(shot(p).is_err(), "{p}");
    }
    assert!(check_host("host.screenshot", &json!({}), shot_dir).is_err());
    assert!(check_host("host.screenshot", &json!({ "path": "C:\\datos\\capturas-movil\\1-0123abcd.jpg" }), |_: &Path| false).is_err());
    assert!(ok("host.runAction", json!({"command": "x", "dir": "C:\\no-existe"})).is_err());
    assert!(ok("host.spawnDetached", json!({"cmd": "cmd.exe", "args": [], "cwd": dir})).is_err());
    // This PC's secret is the vault's (orb-vault › machine.rs): the engine cannot ask to seal or open it.
    assert!(ok("host.seal", json!({ "text": "ab".repeat(32) })).is_err());
    assert!(ok("host.unseal", json!({ "data": "T1JCMnh5eg==" })).is_err());
    assert!(ok("host.borrarTodo", json!({})).is_err());
  }
}
