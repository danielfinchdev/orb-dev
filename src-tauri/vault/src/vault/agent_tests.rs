use super::*;
use crate::crypto::b64url;
use crate::fake_hello::{Fake, Mode};
use crate::server::{slow, tests_quick, tests_server, Handle, Server};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const NOW: u64 = 1_800_000_000_000;
const PASSWORD: &str = "una contraseña larga";
const NEXT: &str = "otra contraseña larga";
const CODE_A: &str = "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789";
const VALUE: &str = "ghp_SecretoDePrueba123";

struct Pc {
  h: Handle,
  dir: PathBuf,
  srv: Server,
}
impl Drop for Pc {
  fn drop(&mut self) {
    let _ = std::fs::remove_dir_all(&self.dir);
  }
}
fn handle(dir: &std::path::Path) -> Handle {
  Handle { vault: Mutex::new(Vault::new(dir.to_path_buf(), Some(Locked::from_slice(&[3; 32])), Costs { test: true })), serial: Mutex::new(()) }
}
impl Pc {
  fn new() -> Self {
    let dir = std::env::temp_dir().join(format!("orb-vault-agent-{}-{}", std::process::id(), b64url(crypto::random(6).as_slice())));
    let pc = Pc { h: handle(&dir), dir, srv: tests_server(Arc::new(Fake::new(Mode::Ok))) };
    assert_eq!(pc.h.vault.lock().unwrap().open_with_machine(), Ok(true));
    pc
  }
  fn with_password() -> Self {
    let pc = Pc::new();
    pc.job("create", json!({ "password": PASSWORD }));
    pc
  }
  fn job(&self, op: &str, req: Value) -> Value {
    slow(op, &req, &self.h, self.srv.hello.as_ref(), || NOW).unwrap()
  }
  fn ask(&self, op: &str, req: Value) -> Result<Value, Code> {
    tests_quick(op, req, &mut self.h.vault.lock().unwrap(), &self.srv)
  }
  /// The password typed for one secret action: its one-use token, with the key.
  fn token(&self, password: &str, purpose: &str) -> String {
    assert_eq!(self.job("verify", json!({ "password": password, "agent": true }))["ok"], json!(true));
    self.ask("issue", json!({ "purpose": purpose })).unwrap()["unlock"].as_str().unwrap().to_string()
  }
  fn save(&self, password: &str, name: &str, value: &str) {
    let token = self.token(password, SAVE);
    self.ask("agentSet", json!({ "token": token, "name": name, "value": value })).unwrap();
  }
  fn use_saved(&self, password: &str, name: &str) -> Value {
    let token = self.token(password, USE);
    self.ask("agentGet", json!({ "token": token, "name": name })).unwrap()
  }
  fn has(&self, name: &str) -> bool {
    self.ask("agentHas", json!({ "name": name })).unwrap() == json!(true)
  }
  /// Everything the data key alone shows.
  fn raw(&self) -> String {
    let items = self.h.vault.lock().unwrap().items().unwrap();
    serde_json::to_string(&items.0).unwrap()
  }
  /// What an earlier version wrote.
  fn legacy(&self, name: &str, value: &str) {
    self.h.vault.lock().unwrap().set(&format!("{PREFIX}{name}"), json!(value)).unwrap();
  }
}

#[test]
fn this_pc_s_key_alone_does_not_open_an_agent_secret() {
  let pc = Pc::with_password();
  pc.save(PASSWORD, "TOKEN", VALUE);
  assert!(!pc.raw().contains(VALUE), "the data key shows only the sealed value");
  // another process of this Windows user: the same folder opened with this PC's wrap, no password
  let thief = Pc { h: handle(&pc.dir), dir: pc.dir.join("nada"), srv: tests_server(Arc::new(Fake::new(Mode::Ok))) };
  assert_eq!(thief.h.vault.lock().unwrap().open_with_machine(), Ok(true));
  assert!(!thief.raw().contains(VALUE));
  assert_eq!(thief.ask("get", json!({ "id": "agent/TOKEN" })).err(), Some(Code::Damaged), "the generic read refuses");
  assert_eq!(thief.ask("set", json!({ "id": "agent/TOKEN", "value": "x" })).err(), Some(Code::Damaged), "and so does the write");
  assert_eq!(thief.ask("ids", json!({ "prefix": "" })).unwrap().as_array().unwrap().iter().filter(|i| i.as_str().unwrap().starts_with(PREFIX)).count(), 0);
  assert_eq!(thief.ask("agentGet", json!({ "token": "nada", "name": "TOKEN" })).err(), Some(Code::Locked));
  assert_eq!(thief.ask("issue", json!({ "purpose": USE })).err(), Some(Code::Locked), "no password, no token");
  assert_eq!(pc.use_saved(PASSWORD, "TOKEN"), json!(VALUE));
}

#[test]
fn the_key_goes_only_to_the_token_of_the_check_that_asked_for_it_and_works_once() {
  let pc = Pc::with_password();
  pc.save(PASSWORD, "TOKEN", VALUE);
  let get = |token: &str| pc.ask("agentGet", json!({ "token": token, "name": "TOKEN" }));
  let token = pc.token(PASSWORD, USE);
  assert_eq!(get(&token).unwrap(), json!(VALUE));
  assert_eq!(get(&token).err(), Some(Code::Locked), "one use");
  let saving = pc.token(PASSWORD, SAVE);
  assert_eq!(get(&saving).err(), Some(Code::Locked), "the token for saving does not read");
  let reading = pc.token(PASSWORD, USE);
  assert_eq!(pc.ask("agentSet", json!({ "token": reading, "name": "TOKEN", "value": "x" })).err(), Some(Code::Locked));
  // a check that did not ask for the key
  pc.job("verify", json!({ "password": PASSWORD }));
  let plain = pc.ask("issue", json!({ "purpose": USE })).unwrap()["unlock"].as_str().unwrap().to_string();
  assert_eq!(get(&plain).err(), Some(Code::Locked));
  // one that asked, followed by another job before its token
  pc.job("verify", json!({ "password": PASSWORD, "agent": true }));
  pc.job("verify", json!({ "password": PASSWORD }));
  let late = pc.ask("issue", json!({ "purpose": USE })).unwrap()["unlock"].as_str().unwrap().to_string();
  assert_eq!(get(&late).err(), Some(Code::Locked));
  // the lock wipes it, and it runs out
  let locked = pc.token(PASSWORD, USE);
  pc.ask("lock", json!({})).unwrap();
  assert_eq!(get(&locked).err(), Some(Code::Locked));
  let old = pc.token(PASSWORD, USE);
  assert_eq!(pc.h.vault.lock().unwrap().agent_get(&old, "TOKEN", NOW + FRESH_MS + 1).err(), Some(Code::Locked));
}

#[test]
fn a_new_password_and_a_new_data_key_with_the_password_keep_them() {
  let pc = Pc::with_password();
  pc.save(PASSWORD, "TOKEN", VALUE);
  let r = pc.job("change", json!({ "current": PASSWORD, "next": NEXT }));
  assert_eq!(r, json!({ "ok": true }), "nothing lost");
  assert!(pc.has("TOKEN"));
  assert_eq!(pc.use_saved(NEXT, "TOKEN"), json!(VALUE));
  let before = pc.h.vault.lock().unwrap().key_id().unwrap().to_string();
  pc.job("codeSet", json!({ "code": CODE_A, "password": NEXT }));
  let rekey = pc.job("codeSet", json!({ "code": "BCDE-FGHJ-KLMN-PQRS-TUVW-XYZ2-3456-789A", "password": NEXT, "rekey": true }));
  assert!(rekey.get("lost").is_none());
  assert_ne!(pc.h.vault.lock().unwrap().key_id().unwrap(), before);
  assert_eq!(pc.use_saved(NEXT, "TOKEN"), json!(VALUE));
}

#[test]
fn without_the_old_password_they_are_dropped_and_named() {
  let pc = Pc::with_password();
  pc.job("codeSet", json!({ "code": CODE_A, "password": PASSWORD }));
  pc.save(PASSWORD, "TOKEN", VALUE);
  let r = pc.job("forgot", json!({ "code": CODE_A, "next": NEXT }));
  assert_eq!(r["lost"], json!(["TOKEN"]));
  assert!(!pc.has("TOKEN"));
  assert!(!pc.raw().contains("agent/TOKEN"));
  pc.save(NEXT, "OTRA", VALUE);
  let reset = pc.job("reset", json!({ "next": PASSWORD }));
  assert_eq!(reset["lost"], json!(["OTRA"]));
  assert!(!pc.has("OTRA"));
}

#[test]
fn a_plain_entry_of_an_earlier_version_is_sealed_before_anyone_gets_it() {
  let pc = Pc::new();
  pc.legacy("TOKEN", VALUE);
  assert!(!pc.has("TOKEN"), "no password: not offered");
  assert_eq!(pc.ask("get", json!({ "id": "agent/TOKEN" })).err(), Some(Code::Damaged));
  pc.job("create", json!({ "password": PASSWORD }));
  assert!(!pc.raw().contains(VALUE), "the first password seals it");
  assert_eq!(pc.use_saved(PASSWORD, "TOKEN"), json!(VALUE));
  pc.legacy("OTRA", VALUE);
  assert!(pc.has("OTRA"));
  assert_eq!(pc.job("verify", json!({ "password": "no es esta contraseña" }))["ok"], json!(false));
  assert!(pc.raw().contains(VALUE), "a wrong password changes nothing");
  pc.job("verify", json!({ "password": PASSWORD }));
  assert!(!pc.raw().contains(VALUE), "any right password seals it");
  assert_eq!(pc.use_saved(PASSWORD, "OTRA"), json!(VALUE));
}

#[test]
fn an_entry_of_another_password_wrap_counts_as_not_saved() {
  let pc = Pc::with_password();
  pc.save(PASSWORD, "TOKEN", VALUE);
  {
    let mut v = pc.h.vault.lock().unwrap();
    let mut entry = v.get("agent/TOKEN").unwrap();
    entry["tag"] = json!("de-otra-envoltura");
    v.set("agent/TOKEN", entry).unwrap();
  }
  assert!(!pc.has("TOKEN"));
  assert_eq!(pc.use_saved(PASSWORD, "TOKEN"), Value::Null);
  // a value moved under another name does not open there
  pc.save(PASSWORD, "UNA", VALUE);
  {
    let mut v = pc.h.vault.lock().unwrap();
    let entry = v.get("agent/UNA").unwrap();
    v.set("agent/DOS", entry).unwrap();
  }
  assert_eq!(pc.use_saved(PASSWORD, "DOS"), Value::Null);
}

#[test]
fn a_crash_before_the_new_password_is_written_loses_nothing() {
  let pc = Pc::with_password();
  pc.save(PASSWORD, "TOKEN", VALUE);
  // what a crash leaves: the entries already sealed again, maestra.json still the old one
  let token = pc.token(PASSWORD, USE);
  {
    let mut v = pc.h.vault.lock().unwrap();
    let old = v.take_agent_key(&token, USE, NOW).unwrap();
    let new = AgentKey::new(&[9; 32], v.key_id().unwrap());
    let mut items = v.items().unwrap();
    Vault::reseal_agents(&mut items.0, Some(&old), &new);
    v.write_items(&items.0).unwrap();
  }
  assert!(pc.raw().contains("prev"));
  assert!(pc.has("TOKEN"));
  assert_eq!(pc.use_saved(PASSWORD, "TOKEN"), json!(VALUE));
  assert!(!pc.raw().contains("prev"), "the right password settles the entry");
  // and it follows the next change from there
  let r = pc.job("change", json!({ "current": PASSWORD, "next": NEXT }));
  assert_eq!(r, json!({ "ok": true }));
  assert_eq!(pc.use_saved(NEXT, "TOKEN"), json!(VALUE));
}

#[test]
fn after_a_change_the_old_password_opens_nothing() {
  let pc = Pc::with_password();
  pc.save(PASSWORD, "TOKEN", VALUE);
  let master = pc.dir.join(MASTER);
  let kept = std::fs::read(&master).unwrap();
  assert_eq!(pc.job("change", json!({ "current": PASSWORD, "next": NEXT })), json!({ "ok": true }));
  assert!(!pc.raw().contains("prev"), "no box under the old password is kept");
  assert_eq!(pc.use_saved(NEXT, "TOKEN"), json!(VALUE));
  // even with the old maestra.json put back
  std::fs::write(&master, kept).unwrap();
  assert!(!pc.has("TOKEN"));
  assert_eq!(pc.use_saved(PASSWORD, "TOKEN"), Value::Null);
}

#[test]
fn a_password_that_cannot_be_written_leaves_them_as_they_were() {
  let pc = Pc::with_password();
  pc.save(PASSWORD, "TOKEN", VALUE);
  let before = pc.raw();
  let master = pc.dir.join(MASTER);
  let kept = std::fs::read(&master).unwrap();
  std::fs::remove_file(&master).unwrap();
  std::fs::create_dir(&master).unwrap(); // nothing can be renamed over a folder
  {
    let mut v = pc.h.vault.lock().unwrap();
    let kdf = v.new_kdf();
    assert_eq!(v.wrap_with(&Locked::from_slice(&[9; 32]), kdf, json!({}), None, None, NOW).err(), Some(Code::Damaged));
  }
  std::fs::remove_dir(&master).unwrap();
  std::fs::write(&master, kept).unwrap();
  let agent = |text: &str| serde_json::from_str::<Value>(text).unwrap()["agent/TOKEN"].clone();
  assert_eq!(agent(&pc.raw()), agent(&before));
  assert_eq!(pc.use_saved(PASSWORD, "TOKEN"), json!(VALUE));
}
