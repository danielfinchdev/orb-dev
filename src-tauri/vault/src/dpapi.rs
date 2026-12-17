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
  use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
  use std::path::{Path, PathBuf};
  use zeroize::Zeroizing;

  /// <app data>/claves/maquina.key: the app's data folder is ORB_USER_DATA (tests, measurements) or Orb.dev under the
  /// user's data folder, the same one src-tauri/src/lib.rs picks (a relative XDG_DATA_HOME is ignored, as the dirs crate does).
  fn key_file() -> Result<PathBuf, String> {
    let base = match std::env::var_os("ORB_USER_DATA").filter(|v| !v.is_empty()) {
      Some(p) => PathBuf::from(p),
      None => {
        let home = std::env::var_os("HOME").filter(|v| !v.is_empty()).map(PathBuf::from).ok_or("sin carpeta personal")?;
        let data = if cfg!(target_os = "macos") {
          home.join("Library").join("Application Support")
        } else {
          std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".local").join("share"))
        };
        data.join("Orb.dev")
      }
    };
    Ok(base.join("claves").join("maquina.key"))
  }

  enum Read {
    /// Not there yet.
    Missing,
    /// Could not be read now (an I/O error, a lock): try again.
    Io,
    /// There, but not a key of this user (empty or cut, wrong size, another owner).
    Bad,
  }

  /// The key; a file that others could read is closed to them first, one of another user is refused.
  fn read_key(file: &Path) -> Result<Locked, Read> {
    let meta = match std::fs::metadata(file) {
      Ok(m) => m,
      Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Read::Missing),
      Err(_) => return Err(Read::Io),
    };
    // SAFETY: geteuid has no arguments and cannot fail.
    if meta.uid() != unsafe { libc::geteuid() } {
      return Err(Read::Bad);
    }
    if meta.mode() & 0o077 != 0 {
      let _ = std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600));
    }
    let text = Zeroizing::new(std::fs::read_to_string(file).map_err(|_| Read::Io)?);
    let raw = Zeroizing::new(crate::crypto::unb64(text.trim()).ok_or(Read::Bad)?);
    if raw.len() == 32 {
      Ok(Locked::from_slice(&raw))
    } else {
      Err(Read::Bad)
    }
  }

  /// Written whole to a file of its own, flushed, then published with a hard link (it fails when the key is already
  /// there, never replaces it): the key's name only ever shows a complete key, also after a crash or a power cut, and two
  /// starts never write over each other. The folder is flushed too, so the entry survives a power cut.
  fn make(file: &Path) -> Result<Locked, String> {
    let dir = file.parent().ok_or("ruta sin carpeta")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    let fresh = crate::crypto::random(32);
    let tmp = dir.join(format!("maquina.key.{}-{}.tmp", std::process::id(), crate::crypto::b64url(crate::crypto::random(6).as_slice())));
    let text = Zeroizing::new(crate::crypto::b64(fresh.as_slice()));
    let written = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp).and_then(|mut f| f.write_all(text.as_bytes()).and_then(|_| f.sync_all()));
    let linked = written.and_then(|_| std::fs::hard_link(&tmp, file));
    let _ = std::fs::remove_file(&tmp);
    match linked {
      Ok(()) => {
        std::fs::File::open(dir).and_then(|d| d.sync_all()).map_err(|e| format!("no se pudo guardar la clave de este equipo: {e}"))?;
        Ok(fresh)
      }
      // Another start made it first: its key is the one.
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => read_key(file).map_err(|_| "clave de este equipo ilegible".to_string()),
      Err(e) => Err(e.to_string()),
    }
  }

  pub fn protect(data: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    let file = key_file()?;
    let k = match read_key(&file) {
      Ok(k) => k,
      Err(Read::Missing) => make(&file)?,
      Err(Read::Io) => return Err("no se pudo leer la clave de este equipo".into()),
      Err(Read::Bad) => return Err("clave de este equipo ilegible".into()),
    };
    Ok(crate::crypto::seal(k.as_slice(), data, &String::from_utf8_lossy(entropy)).into_bytes())
  }
  /// Err: "io" is for now (the key file could not be read), "dpapi" is how the key or the blob is (see machine.rs › Sealer).
  pub fn unprotect(blob: &[u8], entropy: &[u8]) -> Result<Locked, &'static str> {
    let k = match read_key(&key_file().map_err(|_| "dpapi")?) {
      Ok(k) => k,
      Err(Read::Io) => return Err("io"),
      Err(_) => return Err("dpapi"),
    };
    crate::crypto::unseal(k.as_slice(), std::str::from_utf8(blob).map_err(|_| "dpapi")?, &String::from_utf8_lossy(entropy)).ok_or("dpapi")
  }
}

/// This PC's secret, opened: Err "io" is for now (try again); anything else is how the key or the blob is.
pub fn unprotect_code(blob: &[u8], entropy: &[u8]) -> Result<Locked, &'static str> {
  #[cfg(windows)]
  return imp::unprotect(blob, entropy).map_err(|_| "dpapi");
  #[cfg(not(windows))]
  imp::unprotect(blob, entropy)
}

pub use imp::{protect, unprotect};
