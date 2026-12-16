// Windows' DPAPI for this Windows user, never with a prompt: what seals this PC's secret on disk (machine.rs › Dpapi).
// Moved here from Orb.exe (3.8.1, decision 20 d): the engine can no longer ask anyone to open it.
use crate::locked::Locked;

#[cfg(windows)]
mod imp {
  use super::Locked;
  use windows::Win32::Foundation::{LocalFree, HLOCAL};
  use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

  fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
  }

  /// DPAPI's LocalAlloc'ed answer, copied into locked memory, wiped and freed.
  fn take(out: CRYPT_INTEGER_BLOB) -> Locked {
    // SAFETY: DPAPI filled `out` with a LocalAlloc'ed buffer of cbData bytes, wiped and freed here once copied.
    unsafe {
      let raw = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
      let v = Locked::from_slice(raw);
      zeroize::Zeroize::zeroize(raw);
      let _ = LocalFree(Some(HLOCAL(out.pbData as _)));
      v
    }
  }

  pub fn protect(data: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    let (input, extra) = (blob(data), blob(entropy));
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: the input blobs point at live slices for the length of the call.
    unsafe {
      CryptProtectData(&input, windows::core::w!("orb"), Some(&extra as *const _), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out).map_err(|e| format!("DPAPI: {e}"))?;
    }
    Ok(take(out).as_slice().to_vec())
  }

  pub fn unprotect(data: &[u8], entropy: &[u8]) -> Result<Locked, ()> {
    let (input, extra) = (blob(data), blob(entropy));
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: as in protect.
    unsafe {
      CryptUnprotectData(&input, None, Some(&extra as *const _), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out).map_err(|_| ())?;
    }
    Ok(take(out))
  }
}

// Linux and macOS: there is no DPAPI, and no keyring a headless session can count on. The seal is a random 32-byte key kept
// in a file of its own (mode 0600) in the app's data folder, outside the workspace, so a copy of the workspace alone
// does not open the secret. It protects against that and against other users of the PC, not against a process running as
// this same user (the same limit DPAPI has without extra entropy). A system keychain is planned.
#[cfg(not(windows))]
mod imp {
  use super::Locked;
  use std::io::Write;
  use std::path::PathBuf;

  /// <app data>/claves/maquina.key: the app's data folder is ORB_USER_DATA (tests, measurements) or Orb.dev under the
  /// user's data folder, the same one src-tauri/src/lib.rs picks.
  fn key_file() -> Result<PathBuf, String> {
    let base = match std::env::var_os("ORB_USER_DATA").filter(|v| !v.is_empty()) {
      Some(p) => PathBuf::from(p),
      None => {
        let home = std::env::var_os("HOME").filter(|v| !v.is_empty()).map(PathBuf::from).ok_or("sin carpeta personal")?;
        let data = if cfg!(target_os = "macos") {
          home.join("Library").join("Application Support")
        } else {
          std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".local").join("share"))
        };
        data.join("Orb.dev")
      }
    };
    Ok(base.join("claves").join("maquina.key"))
  }

  fn read_key(file: &PathBuf) -> Option<Locked> {
    let text = std::fs::read_to_string(file).ok()?;
    let raw = crate::crypto::unb64(text.trim())?;
    (raw.len() == 32).then(|| Locked::from_slice(&raw))
  }

  /// The key of this PC and user; made once (created with create_new, so two starts never write over each other).
  fn key(create: bool) -> Result<Locked, String> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let file = key_file()?;
    if let Some(k) = read_key(&file) {
      return Ok(k);
    }
    if !create {
      return Err("sin clave de este equipo".into());
    }
    let dir = file.parent().ok_or("ruta sin carpeta")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    let fresh = crate::crypto::random(32);
    match std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file) {
      Ok(mut f) => {
        f.write_all(crate::crypto::b64(fresh.as_slice()).as_bytes()).and_then(|_| f.sync_all()).map_err(|e| e.to_string())?;
        Ok(fresh)
      }
      // Another start made it first.
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => read_key(&file).ok_or_else(|| "clave de este equipo ilegible".to_string()),
      Err(e) => Err(e.to_string()),
    }
  }

  pub fn protect(data: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    let k = key(true)?;
    Ok(crate::crypto::seal(k.as_slice(), data, &String::from_utf8_lossy(entropy)).into_bytes())
  }
  pub fn unprotect(blob: &[u8], entropy: &[u8]) -> Result<Locked, ()> {
    let k = key(false).map_err(drop)?;
    crate::crypto::unseal(k.as_slice(), std::str::from_utf8(blob).map_err(drop)?, &String::from_utf8_lossy(entropy)).ok_or(())
  }
}

pub use imp::{protect, unprotect};
