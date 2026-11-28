// The engine's requests to the vault, one JSON object per line on a channel only the engine holds (transport.rs), one
// answer per line: { ok: true, r, changed?, notices? } or { ok: false, code }. Synchronous on the engine's side (the
// engine keeps its own API as it was: src/domain/security/master.mjs); what takes time (scrypt) runs as a job the engine polls, so
// its event loop never waits for a password check and the quick requests are answered meanwhile.
// Every buffer that carried a password or a secret (the request line, the parsed request, the answer) is wiped after use.
use crate::approve;
use crate::code_ops;
use crate::crypto::{self, b64url, unb64};
use crate::grants::Grants;
use crate::hello::{self, Hello};
use crate::machine::{self, Sealer};
use crate::locked::{wipe_value, Locked};
use crate::vault::agent::{self, AgentKey};
use crate::vault::{self, check_password, Code, Costs, Strength, Tried, Vault, PAIR_ID};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// What every connection shares: the costs, whose clock counts, and the connectors' grants (their own pipe).
pub struct Server {
  pub costs: Costs,
  /// The tests' copy only (orb-vault --test): the engine's clock (a test moves it forward); Orb.exe uses its own.
  pub caller_clock: bool,
  pub grants: Arc<Grants>,
  /// How this PC's secret is sealed (machine.rs): DPAPI in Orb.exe, the fake in the tests' copy.
  pub sealer: Arc<dyn Sealer>,
  /// Windows Hello (hello.rs): the real one in Orb.exe (hello::Absent until the Windows side exists), the fake in the
  /// tests' copy (fake_hello.rs, only under --test --fake-hello).
  pub hello: Arc<dyn Hello>,
}

pub(crate) struct Handle {
  pub(crate) vault: Mutex<Vault>,
  /// One slow change at a time (two windows' clicks, a phone linking while the password changes).
  pub(crate) serial: Mutex<()>,
}

type Answer = Result<Value, Code>;
enum Job {
  Running,
  Done(Answer, Arc<Handle>),
}

struct Session<'a> {
  server: &'a Server,
  vaults: HashMap<u64, Arc<Handle>>,
  next: u64,
  jobs: Arc<Mutex<HashMap<u64, Job>>>,
  /// This PC's secret once opened ('machine'): this PC's wrap of the data key ('open' with machine: true). Never sent.
  machine: Option<Locked>,
}

static JOB_IDS: AtomicU64 = AtomicU64::new(0);
const MAX_LINE: usize = 1 << 20;

fn now_ms() -> u64 {
  std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Serves one engine until it closes its end. → Ok when it closed, Err on a broken channel.
pub fn serve(server: &Server, input: &mut impl BufRead, output: &mut impl Write) -> std::io::Result<()> {
  let mut session = Session { server, vaults: HashMap::new(), next: 0, jobs: Arc::new(Mutex::new(HashMap::new())), machine: None };
  // Room for the longest line at once: it never grows by reallocation (which would leave copies behind unwiped).
  let mut line = Vec::with_capacity(MAX_LINE + 2);
  loop {
    line.clear();
    let n = input.by_ref().take(MAX_LINE as u64 + 1).read_until(b'\n', &mut line)?;
    if n == 0 {
      return Ok(());
    }
    let mut out = if line.len() > MAX_LINE {
      json!({ "ok": false, "code": "big" })
    } else {
      match serde_json::from_slice::<Value>(&line) {
        Ok(mut req) => {
          let a = session.handle(&req);
          wipe_value(&mut req);
          a
        }
        Err(_) => json!({ "ok": false, "code": "json" }),
      }
    };
    zeroize::Zeroize::zeroize(&mut line);
    let mut bytes = serde_json::to_vec(&out).unwrap_or_else(|_| b"{\"ok\":false,\"code\":\"json\"}".to_vec());
    wipe_value(&mut out);
    bytes.push(b'\n');
    let sent = output.write_all(&bytes).and_then(|_| output.flush());
    zeroize::Zeroize::zeroize(&mut bytes);
    sent?;
  }
}

/// The entries the generic ops never touch: the vault's own (Hello's key, the phones' approval keys) and the secrets agents
/// ask for, which only their own ops open, with a key made from the password (vault/agent.rs).
fn own_entry(id: &str) -> bool {
  id == hello::HELLO_ID || id.starts_with(vault::APPROVE_PREFIX) || id.starts_with(agent::PREFIX)
}

pub(crate) fn s<'a>(req: &'a Value, k: &str) -> &'a str {
  req.get(k).and_then(Value::as_str).unwrap_or_default()
}

impl Session<'_> {
  fn now(&self, req: &Value) -> u64 {
    match req.get("now").and_then(Value::as_u64) {
      Some(t) if self.server.caller_clock => t,
      _ => now_ms(),
    }
  }

  fn handle(&mut self, req: &Value) -> Value {
    let op = s(req, "op");
    let answer: Answer = match op {
      "hello" => Ok(json!({ "grants": self.server.grants.name(), "test": self.server.costs.test })),
      "kdfOk" => Ok(json!(vault::kdf_ok(req.get("kdf").unwrap_or(&Value::Null), self.server.costs))),
      "machine" => return self.machine(req),
      "open" => {
        let given = req.get("secret").and_then(Value::as_str).and_then(unb64).map(|mut b| {
          let l = Locked::from_slice(&b);
          zeroize::Zeroize::zeroize(&mut b);
          l
        });
        let secret = if req.get("machine") == Some(&json!(true)) { self.machine.clone() } else { given };
        let dir = PathBuf::from(s(req, "dir"));
        if !dir.is_absolute() {
          Err(Code::Damaged)
        } else {
          self.next += 1;
          self.vaults.insert(self.next, Arc::new(Handle { vault: Mutex::new(Vault::new(dir, secret, self.server.costs)), serial: Mutex::new(()) }));
          Ok(json!(self.next))
        }
      }
      "job" => return self.poll(req.get("id").and_then(Value::as_u64).unwrap_or(0)),
      _ => {
        let Some(h) = req.get("h").and_then(Value::as_u64).and_then(|h| self.vaults.get(&h)).cloned() else {
          return json!({ "ok": false, "code": "handle" });
        };
        if op == "close" {
          self.vaults.remove(&req["h"].as_u64().unwrap_or(0));
          Ok(json!(true))
        } else if matches!(op, "create" | "verify" | "same" | "change" | "forgot" | "reset" | "helloEnable" | "helloUnlock" | "rebuildFinish" | "codeUnlock" | "codeSet" | "adopt" | "linkNew") {
          return self.start_job(op, req, h);
        } else {
          let now = self.now(req);
          let a = quick(op, req, &mut h.vault.lock().unwrap(), now, self.server);
          return finish(a, &h);
        }
      }
    };
    match answer {
      Ok(r) => json!({ "ok": true, "r": r }),
      Err(c) => json!({ "ok": false, "code": c.as_str() }),
    }
  }

  /// This PC's secret (machine.rs › load): kept for 'open', and only the keys made from it go back to the engine
  /// (approvals, backups). The tests' copy takes a test's sealing knobs (fake) and, asked to, says the secret (reveal).
  fn machine(&mut self, req: &Value) -> Value {
    let test = self.server.costs.test;
    if !test && (req.get("fake").is_some() || req.get("reveal").is_some()) {
      return json!({ "ok": false, "code": "damaged" });
    }
    let (dir, copy) = (PathBuf::from(s(req, "dir")), PathBuf::from(s(req, "copy")));
    if !dir.is_absolute() || !copy.is_absolute() {
      return json!({ "ok": false, "code": "damaged" });
    }
    let fake;
    let sealer: &dyn Sealer = if test && req.get("fake").is_some() {
      fake = machine::Fake::from_json(req.get("fake"));
      &fake
    } else {
      self.server.sealer.as_ref()
    };
    match machine::load(&dir, &copy, sealer, req.get("allowNew") == Some(&json!(true))) {
      Ok(o) => {
        let warns: Vec<Value> = o.warns.iter().map(|(c, d)| json!({ "code": c, "detail": d })).collect();
        let mut r = json!({ "approval": crypto::b64(crypto::approval_key(o.secret.as_slice()).as_slice()), "backup": crypto::b64(crypto::backup_key(o.secret.as_slice()).as_slice()), "warns": warns });
        if test && req.get("reveal") == Some(&json!(true)) {
          r["hex"] = json!(crypto::hex_of(o.secret.as_slice()).as_str().unwrap_or_default());
        }
        self.machine = Some(o.secret);
        json!({ "ok": true, "r": r })
      }
      Err(f) => json!({ "ok": false, "code": f.code(), "detail": f.detail() }),
    }
  }

  fn start_job(&mut self, op: &str, req: &Value, h: Arc<Handle>) -> Value {
    let id = JOB_IDS.fetch_add(1, Ordering::SeqCst) + 1;
    let now = self.now(req);
    let mut req = req.clone();
    let jobs = self.jobs.clone();
    jobs.lock().unwrap().insert(id, Job::Running);
    let caller_clock = self.server.caller_clock;
    let hello = self.server.hello.clone();
    let op = op.to_string();
    std::thread::spawn(move || {
      let clock = move || if caller_clock { now } else { now_ms() };
      let a = slow(&op, &req, &h, hello.as_ref(), clock);
      wipe_value(&mut req);
      jobs.lock().unwrap().insert(id, Job::Done(a, h));
    });
    json!({ "ok": true, "job": id })
  }
  fn poll(&mut self, id: u64) -> Value {
    let mut jobs = self.jobs.lock().unwrap();
    match jobs.get(&id) {
      None => json!({ "ok": false, "code": "job" }),
      Some(Job::Running) => json!({ "ok": true, "running": true }),
      Some(Job::Done(..)) => {
        let Some(Job::Done(a, h)) = jobs.remove(&id) else { unreachable!() };
        drop(jobs);
        finish(a, &h)
      }
    }
  }
}

/// The answer with what the engine must do after it: copy the folder outside core (changed), tell the owner (notices).
fn finish(a: Answer, h: &Handle) -> Value {
  let mut v = h.vault.lock().unwrap();
  let mut out = match a {
    Ok(r) => json!({ "ok": true, "r": r }),
    Err(c) => json!({ "ok": false, "code": c.as_str() }),
  };
  if std::mem::take(&mut v.changed) {
    out["changed"] = json!(true);
  }
  let stale = std::mem::take(&mut v.stale);
  if !stale.is_empty() {
    out["stale"] = json!(stale);
  }
  let notices = std::mem::take(&mut v.notices);
  if !notices.is_empty() {
    out["notices"] = json!(notices);
  }
  out
}

fn quick(op: &str, req: &Value, v: &mut Vault, now: u64, server: &Server) -> Answer {
  match op {
    "has" => Ok(json!(v.has_password())),
    "unlocked" => Ok(json!(v.unlocked())),
    "keyId" => Ok(json!(v.key_id())),
    "had" => Ok(json!(v.had_password())),
    "state" => Ok(v.state()),
    "openMachine" => Ok(json!(v.open_with_machine()?)),
    "sealMachine" => Ok(json!(v.seal_for_machine())),
    // The engine can neither read nor write these through the generic ops.
    "get" | "set" if own_entry(s(req, "id")) => Err(Code::Damaged),
    "get" => v.get(s(req, "id")),
    "set" => v.set(s(req, "id"), req.get("value").cloned().unwrap_or(Value::Null)).map(|_| json!(true)),
    "ids" => Ok(json!(v.ids(s(req, "prefix"))?.into_iter().filter(|i| !own_entry(i)).collect::<Vec<_>>())),
    "agentHas" => Ok(json!(v.agent_has(s(req, "name"))?)),
    "agentSet" => v.agent_set(s(req, "token"), s(req, "name"), s(req, "value"), now).map(|_| json!(true)),
    "agentGet" => Ok(v.agent_get(s(req, "token"), s(req, "name"), now)?.and_then(|p| p.as_str().map(|t| json!(t))).unwrap_or(Value::Null)),
    "wait" => Ok(json!(v.wait_of(s(req, "channel"), now))),
    "tryBegin" => Ok(v.begin_try(s(req, "channel"), now).map(|t| t.to_json()).unwrap_or(Value::Null)),
    "tryEnd" => Ok(v.end_try(s(req, "channel"), req.get("ok") == Some(&json!(true)), now).to_json()),
    "helloState" => hello::state(v, server.hello.as_ref(), now),
    "helloDisable" => {
      // The token is the proof (any strength): Hello can switch itself off, as the table of actions says.
      if !v.check_token(s(req, "token"), None, false, now) {
        return Err(Code::Locked);
      }
      hello::disable(v, server.hello.as_ref())
    }
    "approveList" => Ok(json!(approve::list(v)?)),
    "approveBegin" => {
      // Registering a phone takes the password (or the code) typed now: the one-use token of that strength made for it.
      if !v.check_strength(s(req, "token"), Some(approve::REGISTER), Some(Strength::Password), true, now) {
        return Err(Code::Locked);
      }
      approve::begin_enroll(v, s(req, "orbId"), s(req, "deviceId"), s(req, "name"), now)
    }
    "approveEnroll" => approve::enroll(v, s(req, "deviceId"), s(req, "nonce"), s(req, "pub"), s(req, "sig"), now),
    "approveAsk" => approve::ask(v, s(req, "orbId"), s(req, "deviceId"), s(req, "action"), s(req, "summary"), now),
    "approveSign" => approve::sign(v, s(req, "deviceId"), s(req, "nonce"), s(req, "sig"), now),
    "approveForget" => approve::forget(v, s(req, "deviceId")),
    "approveForgetAll" => approve::forget_all(v),
    // «Lo he olvidado todo», step 2: only Hello's rebuild token starts it, and only for a phone that was registered.
    "rebuildBegin" => {
      let token = s(req, "token");
      if v.strength_of(token, now) != Some(Strength::Hello) || !v.check_strength(token, Some(hello::REBUILD), Some(Strength::Hello), false, now) {
        return Err(Code::Locked);
      }
      let out = approve::ask_rebuild(v, s(req, "orbId"), s(req, "deviceId"), now)?;
      if out.get("ok") == Some(&json!(true)) {
        v.check_strength(token, Some(hello::REBUILD), Some(Strength::Hello), true, now);
      }
      Ok(out)
    }
    "tokenStrength" => Ok(json!(v.strength_of(s(req, "token"), now).map(Strength::as_str))),
    "issue" => v.issue(req.get("purpose").and_then(Value::as_str).map(String::from), now),
    "check" => {
      // A Hello token is taken only when the caller says so (need: "hello"); by default only a password's counts.
      let need = match req.get("need").and_then(Value::as_str) {
        Some("hello") => Strength::Hello,
        Some("mobile") => Strength::Mobile,
        _ => Strength::Password,
      };
      let need = Some(need);
      Ok(json!(v.check_strength(s(req, "token"), req.get("purpose").and_then(Value::as_str), need, req.get("consume") == Some(&json!(true)), now)))
    }
    "lock" => {
      v.lock();
      Ok(json!(true))
    }
    "pairInfo" => {
      let ver = v.get(PAIR_ID).unwrap_or(Value::Null);
      let ok = ver.get("pub").and_then(Value::as_str).and_then(unb64).is_some_and(|p| p.len() == 32) && vault::pair_kdf_ok(ver.get("kdf").unwrap_or(&Value::Null), server.costs);
      Ok(if ok { ver["kdf"].clone() } else { Value::Null })
    }
    "pairFinish" => pair_finish(req, v, now),
    // Linking with a one-use code, no password (link.rs): the code never leaves this process but in the answer that makes it.
    "linkInfo" => Ok(crate::link::info(v, now)),
    "linkProbe" => crate::link::probe(v, s(req, "via"), &unb64(s(req, "devPub")).unwrap_or_default(), now),
    "linkFail" => Ok(crate::link::fail(v, now)),
    "linkFinish" => crate::link::finish(v, req, now),
    "linkConfirm" => Ok(crate::link::confirm(v, s(req, "id"), &unb64(s(req, "devPub")).unwrap_or_default(), req.get("accept") == Some(&json!(true)), now)),
    "linkCancel" => {
      crate::link::cancel(v);
      Ok(json!(true))
    }
    "grant" => grant(req, v, now, server),
    _ => Err(Code::Damaged),
  }
}

/// A phone's key confirmation (src/engine/transport/remote.mjs › finishPair): K from the code, ECDH(phone, PC) and ECDH(verifier,
/// PC), with the waits of the 'pair' channel. The verifier and K never leave the vault. → the attempt's answer, with the
/// PC's own MAC when right.
fn pair_finish(req: &Value, v: &mut Vault, now: u64) -> Answer {
  let ver = v.get(PAIR_ID)?;
  let verifier = ver.get("pub").and_then(Value::as_str).and_then(unb64).filter(|p| p.len() == 32);
  let pc = v.pc_private();
  let (Some(verifier), Some(pc)) = (verifier, pc) else { return Ok(json!({ "ok": false, "reason": "noVerifier" })) };
  let kdf = req.get("kdf").cloned().unwrap_or(Value::Null);
  let (dev, pc_pub, mac) = (unb64(s(req, "devPub")), unb64(s(req, "pcPub")), unb64(s(req, "mac")));
  let (Some(dev), Some(pc_pub)) = (dev, pc_pub) else { return Ok(json!({ "ok": false, "reason": "bad" })) };
  let x = crypto::Pake {
    via: s(req, "via"),
    dev_pub: &dev,
    pc_pub: &pc_pub,
    sid: s(req, "sid"),
    n: kdf.get("N").and_then(Value::as_u64).unwrap_or(0),
    r: kdf.get("r").and_then(Value::as_u64).unwrap_or(0),
    p: kdf.get("p").and_then(Value::as_u64).unwrap_or(0),
    salt: kdf.get("salt").and_then(Value::as_str).unwrap_or_default(),
    secret: s(req, "secret"),
  };
  let Some(k) = crypto::pake_key(&x, pc.as_slice(), Some(&verifier)) else { return Ok(json!({ "ok": false, "reason": "bad" })) };
  if let Some(refusal) = v.begin_try("pair", now) {
    return Ok(refusal.to_json());
  }
  let ok = mac.is_some_and(|m| crypto::same(&m, &crypto::pake_mac(k.as_slice(), "orb-pake:movil")));
  let tried = v.end_try("pair", ok, now);
  let mut out = tried.to_json();
  if tried == Tried::Ok {
    out["pcMac"] = json!(b64url(&crypto::pake_mac(k.as_slice(), &format!("orb-pake:pc:{}", s(req, "id")))));
  }
  Ok(out)
}

/// A connector's keys for its launcher only (src/mcp/launch.mjs): a one-time grant on the grants' pipe. Only while they
/// are still tied to the program the connector starts (its binding, src/domain/security/connector-secrets.mjs).
fn grant(req: &Value, v: &mut Vault, now: u64, server: &Server) -> Answer {
  let bind = s(req, "bind");
  let vars = req.get("vars").and_then(Value::as_object);
  if !bind.starts_with("mcpbind/") || vars.is_none_or(|m| m.values().any(|id| !id.as_str().is_some_and(|i| i.starts_with("mcp/")))) {
    return Err(Code::Damaged);
  }
  let mut items = v.items()?;
  if items.0.get(bind).and_then(Value::as_str) != Some(s(req, "binding")) || s(req, "binding").is_empty() {
    return Ok(Value::Null);
  }
  let mut env = serde_json::Map::new();
  for (name, id) in vars.unwrap() {
    if let Some(Value::String(val)) = items.0.remove(id.as_str().unwrap_or_default()) {
      env.insert(name.clone(), Value::String(val));
    }
  }
  drop(items);
  if env.is_empty() {
    return Ok(Value::Null);
  }
  let mut env = Value::Object(env);
  let token = server.grants.add(&env, now_ms().max(now));
  wipe_value(&mut env);
  Ok(json!({ "grant": token, "pipe": server.grants.name() }))
}

pub(crate) fn password(req: &Value, k: &str) -> Locked {
  Locked::from_slice(s(req, k).as_bytes())
}

/// What may be checked as a password at all (src/domain/security/master.mjs › keyFor).
fn plausible(p: &Locked) -> bool {
  !p.is_empty() && p.as_str().is_some_and(|t| t.chars().count() <= vault::MAX_LENGTH * 4)
}

fn kek_for(m: &Option<Value>, p: &Locked, costs: Costs) -> Option<Locked> {
  let m = m.as_ref()?;
  m.get("wrapped")?.as_str()?;
  m.get("keyId")?.as_str()?;
  let kdf = m.get("kdf")?;
  if !vault::kdf_ok(kdf, costs) || !plausible(p) {
    return None;
  }
  let salt = unb64(kdf["salt"].as_str()?)?;
  crypto::scrypt(p.as_slice(), &salt, kdf["N"].as_u64()?, 8, 1)
}

fn verifier_of(p: &Locked, kdf: Value) -> Option<Value> {
  let salt = unb64(kdf["salt"].as_str()?)?;
  let seed = crypto::scrypt(p.as_slice(), &salt, kdf["N"].as_u64()?, kdf["r"].as_u64()? as u32, kdf["p"].as_u64()? as u32)?;
  Some(json!({ "kdf": kdf, "pub": b64url(&crypto::verifier_pub(seed.as_slice())) }))
}

/// The password's wrap and the phones' verifier from a new password (two scrypts, the vault not held meanwhile).
/// old: the agents' secrets key of the password being replaced. → the agents' secrets lost without it.
pub(crate) fn wrap(h: &Handle, p: &Locked, created: Option<String>, old: Option<&AgentKey>, now: u64) -> Result<Vec<String>, Code> {
  let (kdf, pair) = {
    let v = h.vault.lock().unwrap();
    (v.new_kdf(), v.new_pair_kdf())
  };
  let salt = unb64(kdf["salt"].as_str().unwrap_or_default()).unwrap_or_default();
  let kek = crypto::scrypt(p.as_slice(), &salt, kdf["N"].as_u64().unwrap_or(0), 8, 1).ok_or(Code::Damaged)?;
  let verifier = verifier_of(p, pair).ok_or(Code::Damaged)?;
  h.vault.lock().unwrap().wrap_with(&kek, kdf, verifier, created, old, now)
}

/// A password change's answer: `lost` names the agents' secrets that could not follow it (only when there are any).
pub(crate) fn done(mut answer: Value, lost: Vec<String>) -> Value {
  if !lost.is_empty() {
    answer["lost"] = json!(lost);
  }
  answer
}

/// One check of a password on a channel, with its waits (src/domain/security/master.mjs › verify) and, when it was right,
/// the key of the agents' secrets under that password.
pub(crate) fn verify_keyed(h: &Handle, p: &Locked, channel: &str, now: u64) -> Result<(Value, Option<AgentKey>), Code> {
  let (m, costs) = {
    let v = h.vault.lock().unwrap();
    if !v.has_password() {
      return Ok((Tried::None.to_json(), None));
    }
    if let Some(refusal) = v.begin_try(channel, now) {
      return Ok((refusal.to_json(), None));
    }
    (v.master_file(), v.costs())
  };
  let kek = kek_for(&m, p, costs);
  let mut v = h.vault.lock().unwrap();
  let key = match (&m, &kek) {
    (Some(m), Some(kek)) => v.key_for_kek(m, kek.as_slice()),
    _ => None,
  };
  let ok = key.is_some();
  let tried = v.end_try(channel, ok, now);
  if tried != Tried::Ok {
    return Ok((tried.to_json(), None));
  }
  let pair = v.new_pair_kdf();
  v.after_verify(key, || verifier_of(p, pair));
  let agent = match (m.as_ref().and_then(|m| m.get("keyId")).and_then(Value::as_str), &kek) {
    (Some(key_id), Some(kek)) => Some(AgentKey::new(kek.as_slice(), key_id)),
    _ => None,
  };
  // A vault whose secrets cannot be read stays as it is: the password was still right.
  if let Some(a) = &agent {
    let _ = v.seal_agent_legacy(a);
  }
  v.may_issue = true;
  Ok((tried.to_json(), agent))
}

/// Whether a value is the master password, with no try counted and nothing changed (src/domain/security/master.mjs › isPassword).
/// Only while the data key is open: it is no way round the waits of a locked vault.
fn same(h: &Handle, p: &Locked) -> Answer {
  let (m, costs) = {
    let v = h.vault.lock().unwrap();
    if !v.has_password() || !v.unlocked() {
      return Ok(json!(false));
    }
    (v.master_file(), v.costs())
  };
  let Some(kek) = kek_for(&m, p, costs) else {
    return Ok(json!(false));
  };
  let Some(m) = m else {
    return Ok(json!(false));
  };
  Ok(json!(h.vault.lock().unwrap().key_for_kek(&m, kek.as_slice()).is_some()))
}

pub(crate) fn checked(p: &Locked) -> Result<(), Code> {
  check_password(p.as_str().ok_or(Code::Short)?)
}

/// Enabling Hello and an unlock wait for the person at the OS prompt, so they never hold the serial lock (a password
/// check or change must not wait behind a prompt) nor the vault (only the steps before and after it do).
fn hello_job(op: &str, req: &Value, h: &Handle, hello: &dyn Hello, now: &impl Fn() -> u64) -> Answer {
  if op == "helloEnable" {
    // Turning Hello on takes the password: a one-use token of that strength made for this, not the window's.
    if !h.vault.lock().unwrap().check_strength(s(req, "token"), Some(hello::ENABLE), Some(Strength::Password), true, now()) {
      return Err(Code::Locked);
    }
    return hello::enable(&h.vault, hello, s(req, "account"), now);
  }
  let purpose = req.get("purpose").and_then(Value::as_str);
  if purpose.is_some_and(|p| hello::NO_HELLO_PURPOSES.contains(&p)) {
    return Ok(json!({ "ok": false, "reason": "purpose" }));
  }
  let begun = match hello::begin(&mut h.vault.lock().unwrap(), s(req, "orbId"), purpose, now())? {
    Ok(b) => b,
    Err(refusal) => return Ok(refusal),
  };
  let signed = hello.sign(&begun.account, &begun.message);
  // The clock after the prompt: a nonce that waited more than its two minutes is dead.
  hello::finish(&mut h.vault.lock().unwrap(), &begun.message, signed, now())
}

pub(crate) fn slow(op: &str, req: &Value, h: &Handle, hello: &dyn Hello, now: impl Fn() -> u64) -> Answer {
  if matches!(op, "helloEnable" | "helloUnlock") {
    return hello_job(op, req, h, hello, &now);
  }
  if op == "rebuildFinish" {
    let _one = h.serial.lock().unwrap();
    return approve::rebuild(req, h, now());
  }
  let _one = h.serial.lock().unwrap();
  // Only the check that asked for it may hand a key to the next token.
  h.vault.lock().unwrap().agent.next = None;
  match op {
    "codeUnlock" => code_ops::unlock(req, h, now()),
    "codeSet" => code_ops::set(req, h, hello, now()),
    "adopt" => code_ops::adopt(req, h, now()),
    "linkNew" => crate::link::make_job(h, req, now()),
    "forgot" => code_ops::forgot(req, h, hello, now()),
    "create" => {
      let p = password(req, "password");
      checked(&p)?;
      h.vault.lock().unwrap().may_create()?;
      wrap(h, &p, None, None, now())?;
      h.vault.lock().unwrap().may_issue = true;
      Ok(json!(true))
    }
    "verify" => {
      let channel = match s(req, "channel") {
        c @ ("pc" | "pair" | "recovery") => c,
        _ => "pc",
      };
      let (answer, key) = verify_keyed(h, &password(req, "password"), channel, now())?;
      if channel == "pc" && req.get("agent") == Some(&json!(true)) {
        h.vault.lock().unwrap().agent.next = key;
      }
      Ok(answer)
    }
    "same" => same(h, &password(req, "password")),
    "change" => {
      let next = password(req, "next");
      checked(&next)?;
      let (r, old) = verify_keyed(h, &password(req, "current"), "pc", now())?;
      if r.get("ok") != Some(&json!(true)) {
        return Ok(r);
      }
      let created = h.vault.lock().unwrap().master_file().and_then(|m| m.get("created").and_then(Value::as_str).map(String::from));
      let lost = wrap(h, &next, created, old.as_ref(), now())?;
      let mut v = h.vault.lock().unwrap();
      v.lock();
      v.may_issue = true;
      Ok(done(json!({ "ok": true }), lost))
    }
    "reset" => {
      let next = password(req, "next");
      checked(&next)?;
      let old_hello;
      let lost;
      {
        let mut v = h.vault.lock().unwrap();
        old_hello = hello::account(&mut v);
        lost = v.agent_names().unwrap_or_default();
        v.wipe_all()?;
      }
      // The new data key left no Hello entry behind; the OS key of the old one goes too.
      if let Some(a) = old_hello {
        hello.delete(&a);
      }
      wrap(h, &next, None, None, now())?;
      let mut v = h.vault.lock().unwrap();
      v.clear_tries();
      v.lock();
      v.may_issue = true;
      Ok(done(json!({ "ok": true }), lost))
    }
    _ => Err(Code::Damaged),
  }
}

/// For the other modules' tests: the same server a test of this file builds, and one quick request at the tests' fixed clock.
#[cfg(test)]
pub(crate) fn tests_server(fake: Arc<crate::fake_hello::Fake>) -> Server {
  Server { costs: Costs { test: true }, caller_clock: true, grants: Arc::new(Grants::new("x".into())), sealer: Arc::new(machine::Fake::default()), hello: fake }
}
#[cfg(test)]
pub(crate) fn tests_quick(op: &str, req: Value, v: &mut Vault, server: &Server) -> Answer {
  quick(op, &req, v, 1_800_000_000_000, server)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::fake_hello::{Fake, Mode};

  const NOW: u64 = 1_800_000_000_000;

  fn server(fake: Arc<Fake>) -> Server {
    Server { costs: Costs { test: true }, caller_clock: true, grants: Arc::new(Grants::new("x".into())), sealer: Arc::new(machine::Fake::default()), hello: fake }
  }

  #[test]
  fn hello_through_the_engine_s_ops() {
    let dir = std::env::temp_dir().join(format!("orb-vault-server-hello-{}-{}", std::process::id(), b64url(crypto::random(4).as_slice())));
    let fake = Arc::new(Fake::new(Mode::Ok));
    let srv = server(fake.clone());
    let h = Handle { vault: Mutex::new(Vault::new(dir.clone(), None, Costs { test: true })), serial: Mutex::new(()) };
    let clock = || NOW;
    assert_eq!(h.vault.lock().unwrap().open_with_machine(), Ok(true));
    let ask = |op: &str, req: Value| quick(op, &req, &mut h.vault.lock().unwrap(), NOW, &srv);
    // a password makes the token Hello is turned on with
    slow("create", &json!({ "password": "una contraseña larga" }), &h, srv.hello.as_ref(), clock).unwrap();
    let pw = ask("issue", json!({})).unwrap();
    assert_eq!(pw["strength"], json!("password"));
    let token = pw["unlock"].as_str().unwrap().to_string();
    h.vault.lock().unwrap().may_issue = true;
    let enable_token = ask("issue", json!({ "purpose": hello::ENABLE })).unwrap()["unlock"].as_str().unwrap().to_string();
    assert_eq!(ask("tokenStrength", json!({ "token": token })).unwrap(), json!("password"));
    assert_eq!(ask("helloState", json!({})).unwrap()["enabled"], json!(false));

    let no_token = slow("helloEnable", &json!({ "account": "orb-x", "token": "nope" }), &h, srv.hello.as_ref(), clock);
    assert_eq!(no_token.err(), Some(Code::Locked), "no password token, no Hello");
    let on = slow("helloEnable", &json!({ "account": "orb-x", "token": enable_token }), &h, srv.hello.as_ref(), clock).unwrap();
    assert_eq!(on["ok"], json!(true));
    assert_eq!(ask("helloState", json!({})).unwrap()["enabled"], json!(true));
    assert_eq!(ask("get", json!({ "id": hello::HELLO_ID })).err(), Some(Code::Damaged), "the generic ops do not touch Hello's entry");
    assert_eq!(ask("set", json!({ "id": hello::HELLO_ID, "value": 1 })).err(), Some(Code::Damaged));
    let again = slow("helloEnable", &json!({ "account": "orb-x", "token": enable_token }), &h, srv.hello.as_ref(), clock);
    assert_eq!(again.err(), Some(Code::Locked), "the enabling token is used up");
    let window = slow("helloEnable", &json!({ "account": "orb-x", "token": token }), &h, srv.hello.as_ref(), clock);
    assert_eq!(window.err(), Some(Code::Locked), "the window's token does not turn Hello on");
    let secret = slow("helloUnlock", &json!({ "orbId": "orb-1", "purpose": "secretSave" }), &h, srv.hello.as_ref(), clock).unwrap();
    assert_eq!(secret["reason"], json!("purpose"));

    let unlock = slow("helloUnlock", &json!({ "orbId": "orb-1" }), &h, srv.hello.as_ref(), clock).unwrap();
    assert_eq!(unlock["strength"], json!("hello"));
    let ht = unlock["unlock"].as_str().unwrap().to_string();
    assert_eq!(ask("check", json!({ "token": ht })).unwrap(), json!(false), "by default only a password's token counts");
    assert_eq!(ask("check", json!({ "token": ht, "need": "hello" })).unwrap(), json!(true), "Hello's is taken when asked for");
    assert_eq!(ask("check", json!({ "token": token })).unwrap(), json!(true));

    fake.set_mode(Mode::Cancel);
    let cancelled = slow("helloUnlock", &json!({ "orbId": "orb-1", "purpose": "project.delete" }), &h, srv.hello.as_ref(), clock).unwrap();
    assert_eq!(cancelled["reason"], json!("cancelled"));
    assert!(cancelled.get("unlock").is_none());
    fake.set_mode(Mode::Ok);

    // switching off needs a token; forgetting the password takes the key with it
    assert_eq!(ask("helloDisable", json!({ "token": "nope" })).err(), Some(Code::Locked));
    assert_eq!(fake.accounts.lock().unwrap().len(), 1);
    slow("reset", &json!({ "next": "otra contraseña larga" }), &h, srv.hello.as_ref(), clock).unwrap();
    assert!(fake.accounts.lock().unwrap().is_empty(), "a new data key deletes the OS key too");
    assert_eq!(ask("helloState", json!({})).unwrap()["enabled"], json!(false));
    let _ = std::fs::remove_dir_all(dir);
  }
}
