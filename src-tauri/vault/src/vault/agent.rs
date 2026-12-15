// The secrets an agent may ask for (`agent/<NAME>`) open with the master password only. The rest of the vault opens with
// this PC's wrap too, which any program of the same Windows user can undo, so each of these values is sealed once more
// under a key made from the password:
//   K_a = HKDF-SHA256(the password's KEK, info "orb-agent-secrets:v1" ‖ keyId)
//   items["agent/<NAME>"] = { v: 1, tag: maestra.json's check, box: seal(K_a, value, additional data naming <NAME>),
//                            prev?: { v, tag, box } }
// `prev` is the entry under the password being replaced: the entries are written before maestra.json, so a crash in
// between leaves the old password in force. It goes once the new maestra.json is on disk (or, after such an
// interruption, at the next right password).
// K_a exists only right after a password check: bound to the one-use token made for it, spent by the one operation that
// token is for, gone when the vault locks. `tag` says which wrap of the password an entry belongs to: another one
// (a password forgotten, a maestra.json from elsewhere) makes the entry count as not saved.
// A plain string under that prefix was written by an earlier version: it is sealed at the next right password and is
// never handed out as it is.
use super::*;

pub const PREFIX: &str = "agent/";
/// The two purposes whose password token carries K_a (src/domain/security/permissions.mjs › SECRET_PURPOSES).
pub const SAVE: &str = "secretSave";
pub const USE: &str = "secretSaved";
const MAX_NAME: usize = 64;
const MAX_VALUE: usize = 32 * 1024;

/// K_a with the check of the password wrap it was made for.
#[derive(Clone)]
pub struct AgentKey {
  key: Locked,
  tag: String,
}
impl AgentKey {
  pub fn new(kek: &[u8], key_id: &str) -> Self {
    Self { key: crypto::agent_key(kek, key_id), tag: b64(&crypto::check_of(kek)) }
  }
}

/// Memory only.
#[derive(Default)]
pub struct State {
  /// Made by a password check that asked for it, waiting for the token that check allows.
  pub(crate) next: Option<AgentKey>,
  /// By token: until when, the token's purpose and the key. Taken out by its one use.
  tokens: HashMap<String, (u64, &'static str, AgentKey)>,
}

fn aad(name: &str) -> String {
  format!("orb-agent-secret:v1|{name}")
}
fn seal(key: &AgentKey, name: &str, value: &str) -> Value {
  json!({ "v": 1, "tag": key.tag, "box": crypto::seal(key.key.as_slice(), value.as_bytes(), &aad(name)) })
}
/// The entry itself or the one it keeps from before, whichever belongs to that wrap of the password.
fn of_tag<'a>(entry: &'a Value, tag: &str) -> Option<&'a Value> {
  [Some(entry), entry.get("prev")].into_iter().flatten().find(|e| str_of(e, "tag") == Some(tag))
}
fn open(key: &AgentKey, name: &str, entry: &Value) -> Option<Locked> {
  let entry = of_tag(entry, &key.tag)?;
  crypto::unseal(key.key.as_slice(), str_of(entry, "box")?, &aad(name))
}
fn name_ok(name: &str) -> bool {
  !name.is_empty() && name.len() <= MAX_NAME && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

impl Vault {
  /// The check of the password wrap now on disk.
  fn master_tag(&self) -> Option<String> {
    let m = read_json(&self.file(MASTER));
    wrapped(&m)?;
    str_of(m.as_ref()?, "check").map(String::from)
  }
  /// A password token for `purpose` was just made: the key of that same check goes with it.
  pub(super) fn bind_agent_key(&mut self, key: Option<AgentKey>, token: &str, purpose: Option<&str>, now: u64) {
    self.agent.tokens.retain(|_, t| t.0 > now);
    let purpose = match purpose {
      Some(SAVE) => SAVE,
      Some(USE) => USE,
      _ => return,
    };
    if let Some(key) = key {
      self.agent.tokens.insert(token.to_string(), (now + FRESH_MS, purpose, key));
    }
  }
  /// The key of a token, spent here: only for its own purpose, in time and while the password is the same.
  fn take_agent_key(&mut self, token: &str, purpose: &str, now: u64) -> Result<AgentKey, Code> {
    let (until, have, key) = self.agent.tokens.remove(token).ok_or(Code::Locked)?;
    if until <= now || have != purpose || self.master_tag().as_deref() != Some(key.tag.as_str()) {
      return Err(Code::Locked);
    }
    Ok(key)
  }
  /// Whether a saved secret can be used with the password now in force.
  pub fn agent_has(&mut self, name: &str) -> Result<bool, Code> {
    let Some(tag) = self.master_tag() else { return Ok(false) };
    let items = self.items()?;
    Ok(match items.0.get(&format!("{PREFIX}{name}")) {
      Some(Value::String(s)) => !s.is_empty(),
      Some(entry) => of_tag(entry, &tag).is_some(),
      None => false,
    })
  }
  pub fn agent_set(&mut self, token: &str, name: &str, value: &str, now: u64) -> Result<(), Code> {
    let key = self.take_agent_key(token, SAVE, now)?;
    if !name_ok(name) || value.is_empty() || value.len() > MAX_VALUE {
      return Err(Code::Damaged);
    }
    self.set(&format!("{PREFIX}{name}"), seal(&key, name, value))
  }
  /// The value, or None when nothing usable is saved under that name.
  pub fn agent_get(&mut self, token: &str, name: &str, now: u64) -> Result<Option<Locked>, Code> {
    let key = self.take_agent_key(token, USE, now)?;
    let items = self.items()?;
    Ok(items.0.get(&format!("{PREFIX}{name}")).and_then(|entry| open(&key, name, entry)))
  }
  /// The names saved under the prefix, usable or not.
  pub fn agent_names(&mut self) -> Result<Vec<String>, Code> {
    Ok(self.items()?.0.keys().filter_map(|id| id.strip_prefix(PREFIX).map(String::from)).collect())
  }
  /// A right password: what an earlier version left readable with the data key alone is sealed now, and an entry kept
  /// from a password change settles on the side of the wrap on disk.
  pub(crate) fn settle_agents(&mut self, key: &AgentKey) -> Result<(), Code> {
    if self.master_tag().as_deref() != Some(key.tag.as_str()) {
      return Ok(());
    }
    let mut items = self.items()?;
    let mut changed = false;
    for (id, entry) in items.0.iter_mut() {
      let Some(name) = id.strip_prefix(PREFIX) else { continue };
      let next = match &*entry {
        Value::String(value) => seal(key, name, value),
        other => match of_tag(other, &key.tag) {
          Some(current) if other.get("prev").is_some() => {
            let mut current = current.clone();
            if let Some(map) = current.as_object_mut() {
              map.remove("prev");
            }
            current
          }
          _ => continue,
        },
      };
      wipe_value(entry);
      *entry = next;
      changed = true;
    }
    if changed {
      self.write_items(&items.0)?;
    }
    Ok(())
  }
  /// Before a new password wrap is written: every entry the old key opens is sealed under the new one, the old box kept
  /// beside it. The rest stay as they are until the wrap is on disk (`drop_unfollowed`).
  pub(super) fn reseal_agents(items: &mut Map<String, Value>, old: Option<&AgentKey>, new: &AgentKey) {
    let Some(old) = old else { return };
    for (id, entry) in items.iter_mut() {
      let Some(name) = id.strip_prefix(PREFIX) else { continue };
      let Some(plain) = open(old, name, entry) else { continue };
      let (Some(value), Some(before)) = (plain.as_str(), of_tag(entry, &old.tag)) else { continue };
      let mut before = before.clone();
      if let Some(map) = before.as_object_mut() {
        map.remove("prev");
      }
      let mut next = seal(new, name, value);
      next["prev"] = before;
      wipe_value(entry);
      *entry = next;
    }
  }
  /// The new wrap is on disk: plain entries are sealed under it, the boxes of the replaced password go (it must open
  /// nothing from now on) and so do the entries that could not follow. → their names.
  pub(super) fn drop_unfollowed(items: &mut Map<String, Value>, new: &AgentKey) -> Vec<String> {
    let ids: Vec<String> = items.keys().filter(|id| id.starts_with(PREFIX)).cloned().collect();
    let mut lost = Vec::new();
    for id in ids {
      let name = &id[PREFIX.len()..];
      let Some(mut entry) = items.remove(&id) else { continue };
      match &entry {
        Value::String(value) => {
          let sealed = seal(new, name, value);
          wipe_value(&mut entry);
          items.insert(id, sealed);
        }
        other if str_of(other, "tag") == Some(new.tag.as_str()) => {
          if let Some(mut before) = entry.as_object_mut().and_then(|map| map.remove("prev")) {
            wipe_value(&mut before);
          }
          items.insert(id, entry);
        }
        _ => {
          lost.push(name.to_string());
          wipe_value(&mut entry);
        }
      }
    }
    lost
  }
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod tests;
