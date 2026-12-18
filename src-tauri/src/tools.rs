// The programs the engine may ask for by kind (host.openTerminal, host.openEditor, host.runAction): the app picks them
// itself, from the places they install to on this PC, always as absolute paths (a bare name would also be looked for in
// the folder it starts in, where a project could plant one). The same choices as src/engine/host/terminal.mjs and
// editors.mjs (Ctrl+J, God mode's editors, a project's actions); Ajustes → Interfaz can force a terminal.
use std::path::{Path, PathBuf};

/// Where a program would be: one of its usual places, or a folder of the PATH (absolute folders only).
pub struct Finder<'a> {
  pub env: &'a dyn Fn(&str) -> Option<String>,
  pub exists: &'a dyn Fn(&Path) -> bool,
}

impl Finder<'_> {
  fn var(&self, k: &str) -> Option<PathBuf> {
    (self.env)(k).filter(|v| !v.is_empty()).map(PathBuf::from)
  }
  fn first(&self, candidates: Vec<Option<PathBuf>>) -> Option<PathBuf> {
    candidates.into_iter().flatten().find(|p| p.is_absolute() && (self.exists)(p))
  }
  fn in_path(&self, file: &str) -> Option<PathBuf> {
    let path = (self.env)("PATH").unwrap_or_default();
    path.split(';').map(PathBuf::from).filter(|d| d.is_absolute()).map(|d| d.join(file)).find(|p| (self.exists)(p))
  }
  fn system32(&self) -> PathBuf {
    self.var("SystemRoot").or_else(|| self.var("windir")).filter(|p| p.is_absolute()).unwrap_or_else(|| PathBuf::from("C:\\Windows")).join("System32")
  }
}

#[derive(Debug, PartialEq, Default)]
pub struct Terminals {
  pub warp: Option<PathBuf>,
  pub wt: Option<PathBuf>,
  pub powershell: PathBuf,
  pub cmd: PathBuf,
}

pub fn find_terminals(f: &Finder) -> Terminals {
  let local = f.var("LOCALAPPDATA");
  let programs = f.var("ProgramFiles").unwrap_or_else(|| PathBuf::from("C:\\Program Files"));
  let system = f.system32();
  Terminals {
    warp: f
      .first(vec![local.as_ref().map(|l| l.join("Programs").join("Warp").join("warp.exe")), Some(programs.join("Warp").join("warp.exe"))])
      .or_else(|| f.in_path("warp.exe")),
    wt: f.first(vec![local.as_ref().map(|l| l.join("Microsoft").join("WindowsApps").join("wt.exe"))]).or_else(|| f.in_path("wt.exe")),
    // Windows' own, from System32 first: a folder of the user's PATH (WindowsApps, npm…) is writable by any program, and
    // ComSpec is the user's to change. The PATH only when Windows' PowerShell is not there (removed by an admin).
    powershell: f
      .first(vec![Some(system.join("WindowsPowerShell").join("v1.0").join("powershell.exe"))])
      .or_else(|| f.in_path("powershell.exe"))
      .unwrap_or_else(|| system.join("WindowsPowerShell").join("v1.0").join("powershell.exe")),
    cmd: system.join("cmd.exe"),
  }
}

pub fn find_editor(f: &Finder, which: &str) -> Option<PathBuf> {
  let local = f.var("LOCALAPPDATA");
  let programs = f.var("ProgramFiles").unwrap_or_else(|| PathBuf::from("C:\\Program Files"));
  let programs86 = f.var("ProgramFiles(x86)").unwrap_or_else(|| PathBuf::from("C:\\Program Files (x86)"));
  match which {
    "cursor" => f.first(vec![local.clone().map(|l| l.join("Programs").join("cursor").join("Cursor.exe")), Some(programs.join("Cursor").join("Cursor.exe"))]),
    "vscode" => f.first(vec![
      local.clone().map(|l| l.join("Programs").join("Microsoft VS Code").join("Code.exe")),
      Some(programs.join("Microsoft VS Code").join("Code.exe")),
      Some(programs86.join("Microsoft VS Code").join("Code.exe")),
    ]),
    "windsurf" => f.first(vec![local.clone().map(|l| l.join("Programs").join("Windsurf").join("Windsurf.exe")), Some(programs.join("Windsurf").join("Windsurf.exe"))]),
    "zed" => f.first(vec![
      local.clone().map(|l| l.join("Programs").join("Zed").join("Zed.exe")),
      local.clone().map(|l| l.join("Zed").join("Zed.exe")),
      Some(programs.join("Zed").join("Zed.exe")),
    ]),
    "jetbrains" => jetbrains(&programs, local.as_ref()),
    _ => None,
  }
}

/// JetBrains has one program per IDE (`<root>\<IDE version>\bin\<ide>64.exe`): the first of the usual ones, in the
/// newest folder of each root. The roots are `Program Files\JetBrains` and `%LOCALAPPDATA%\Programs` (where Toolbox
/// installs), the same as the engine's editors.mjs. `subdirs` and `is_file` look at the disk, so a test can fake them.
fn jetbrains_in(roots: &[PathBuf], subdirs: &dyn Fn(&Path) -> Vec<PathBuf>, is_file: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
  for root in roots {
    let mut dirs = subdirs(root);
    dirs.sort();
    dirs.reverse();
    for dir in dirs {
      for name in ["idea", "webstorm", "pycharm", "phpstorm", "goland", "rustrover", "clion", "rider", "rubymine", "datagrip"] {
        let exe = dir.join("bin").join(format!("{name}64.exe"));
        if is_file(&exe) {
          return Some(exe);
        }
      }
    }
  }
  None
}

fn jetbrains(programs: &Path, local: Option<&PathBuf>) -> Option<PathBuf> {
  let mut roots = vec![programs.join("JetBrains")];
  if let Some(l) = local {
    roots.push(l.join("Programs"));
  }
  let list = |root: &Path| -> Vec<PathBuf> {
    std::fs::read_dir(root).map(|r| r.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default()
  };
  jetbrains_in(&roots, &list, &|p: &Path| p.is_file())
}

/// A program and its arguments as a list (never a shell line), started in `cwd`.
#[derive(Debug, PartialEq)]
pub struct Program {
  pub cmd: PathBuf,
  pub args: Vec<String>,
  pub cwd: PathBuf,
}

#[derive(Debug, PartialEq)]
pub enum Plan {
  /// Warp's own link to open a tab in the folder; if it cannot be opened, Warp itself in the folder.
  Url { url: String, fallback: Option<Program> },
  Run(Program),
}

/// The terminal's name (as the engine's terminal.mjs says it) and how to open it. Err: the name of the terminal chosen
/// that this PC does not have.
pub fn terminal_plan(choice: &str, dir: &Path, found: &Terminals) -> Result<(&'static str, Plan), &'static str> {
  let d = dir.to_string_lossy().to_string();
  let pick = match choice {
    "auto" | "" => {
      if found.warp.is_some() {
        "warp"
      } else if found.wt.is_some() {
        "wt"
      } else {
        "powershell"
      }
    }
    c => c,
  };
  let run = |cmd: &Path, args: Vec<String>| Plan::Run(Program { cmd: cmd.to_path_buf(), args, cwd: dir.to_path_buf() });
  Ok(match pick {
    "warp" => {
      let warp = found.warp.as_ref().ok_or("Warp")?;
      ("Warp", Plan::Url { url: format!("warp://action/new_tab?path={}", encode_component(&d)), fallback: Some(Program { cmd: warp.clone(), args: vec![], cwd: dir.to_path_buf() }) })
    }
    // wt reads «;» as a separator between its own commands: escaped, a folder such as «a;b» still works.
    "wt" => ("Windows Terminal", run(found.wt.as_ref().ok_or("Windows Terminal")?, vec!["-d".into(), d.replace(';', "\\;")])),
    "cmd" => ("CMD", run(&found.cmd, vec![])),
    _ => ("PowerShell", run(&found.powershell, vec!["-NoExit".into(), "-NoLogo".into()])),
  })
}

/// A project's action in a terminal window that stays open with its output: Windows Terminal (its «;» escaped) or
/// PowerShell; CMD when chosen in Ajustes.
pub fn action_plan(command: &str, dir: &Path, found: &Terminals, choice: &str) -> Program {
  let d = dir.to_string_lossy().to_string();
  let (cmd, args) = if choice == "cmd" {
    (found.cmd.clone(), vec!["/k".to_string(), command.to_string()])
  } else if let (Some(wt), false) = (&found.wt, choice == "powershell") {
    let ps = found.powershell.to_string_lossy().to_string();
    (wt.clone(), vec!["-d".into(), d.replace(';', "\\;"), ps, "-NoExit".into(), "-NoLogo".into(), "-Command".into(), command.replace(';', "\\;")])
  } else {
    (found.powershell.clone(), vec!["-NoExit".into(), "-NoLogo".into(), "-Command".into(), command.to_string()])
  };
  Program { cmd, args, cwd: dir.to_path_buf() }
}

/// The shells Orb opens in their own console window (they need the console's handles, see host.rs › spawn_detached).
pub fn is_console_program(cmd: &Path) -> bool {
  let name = cmd.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
  matches!(name.as_str(), "cmd.exe" | "powershell.exe" | "pwsh.exe")
}

/// encodeURIComponent.
fn encode_component(s: &str) -> String {
  let mut out = String::new();
  for b in s.bytes() {
    if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
      out.push(b as char);
    } else {
      out.push_str(&format!("%{b:02X}"));
    }
  }
  out
}

/// Arguments of an editor: the folder, and when a file is given, that file at its line. Always separate list items, never a
/// command line. `file` is absolute, so it can never pass for an option.
pub fn editor_args(which: &str, dir: &Path, file: Option<&Path>, line: Option<u32>) -> Vec<String> {
  let dir_text = dir.to_string_lossy().to_string();
  let Some(file) = file else { return vec![dir_text] };
  let abs = file.to_string_lossy().to_string();
  match which {
    "jetbrains" => match line {
      Some(n) => vec![dir_text, "--line".into(), n.to_string(), abs],
      None => vec![dir_text, abs],
    },
    "zed" => vec![dir_text, line.map_or(abs.clone(), |n| format!("{abs}:{n}"))],
    _ => vec![dir_text, "--goto".into(), line.map_or(abs.clone(), |n| format!("{abs}:{n}"))],
  }
}

/// The path as the editors want it: Windows' canonical form carries a long-path prefix (`\\?\C:\x`, `\\?\UNC\srv\share\x`)
/// that not every editor understands. A path without it is returned as it is.
pub fn plain_path(p: &Path) -> PathBuf {
  let text = p.to_string_lossy();
  if let Some(rest) = text.strip_prefix("\\\\?\\UNC\\") {
    return PathBuf::from(format!("\\\\{rest}"));
  }
  match text.strip_prefix("\\\\?\\") {
    Some(rest) => PathBuf::from(rest),
    None => p.to_path_buf(),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::collections::{HashMap, HashSet};

  #[test]
  fn only_the_shells_count_as_console_programs() {
    for yes in ["C:\\Windows\\System32\\cmd.exe", "C:\\x\\PowerShell.EXE", "C:\\x\\pwsh.exe"] {
      assert!(is_console_program(Path::new(yes)), "{yes}");
    }
    for no in ["C:\\x\\wt.exe", "C:\\x\\Warp.exe", "C:\\x\\Code.exe", "C:\\x\\cmd.exe.bak"] {
      assert!(!is_console_program(Path::new(no)), "{no}");
    }
  }

  #[test]
  fn plain_path_drops_the_long_path_prefix() {
    assert_eq!(plain_path(Path::new("\\\\?\\C:\\x\\a.rs")), PathBuf::from("C:\\x\\a.rs"));
    assert_eq!(plain_path(Path::new("\\\\?\\UNC\\srv\\share\\x")), PathBuf::from("\\\\srv\\share\\x"));
    assert_eq!(plain_path(Path::new("C:\\x")), PathBuf::from("C:\\x"));
    assert_eq!(plain_path(Path::new("\\\\srv\\share")), PathBuf::from("\\\\srv\\share"));
  }

  #[test]
  fn editor_args_by_editor() {
    let dir = Path::new("C:\\p");
    let f = Path::new("C:\\p\\src\\a b\\c.rs");
    assert_eq!(editor_args("vscode", dir, None, Some(3)), vec!["C:\\p"]);
    for w in ["cursor", "vscode", "windsurf"] {
      assert_eq!(editor_args(w, dir, Some(f), Some(12)), vec!["C:\\p", "--goto", "C:\\p\\src\\a b\\c.rs:12"]);
      assert_eq!(editor_args(w, dir, Some(f), None), vec!["C:\\p", "--goto", "C:\\p\\src\\a b\\c.rs"]);
    }
    assert_eq!(editor_args("zed", dir, Some(f), Some(12)), vec!["C:\\p", "C:\\p\\src\\a b\\c.rs:12"]);
    assert_eq!(editor_args("zed", dir, Some(f), None), vec!["C:\\p", "C:\\p\\src\\a b\\c.rs"]);
    assert_eq!(editor_args("jetbrains", dir, Some(f), Some(12)), vec!["C:\\p", "--line", "12", "C:\\p\\src\\a b\\c.rs"]);
    assert_eq!(editor_args("jetbrains", dir, Some(f), None), vec!["C:\\p", "C:\\p\\src\\a b\\c.rs"]);
  }

  fn finder<'a>(env: &'a HashMap<&str, &str>, files: &'a HashSet<PathBuf>) -> (impl Fn(&str) -> Option<String> + 'a, impl Fn(&Path) -> bool + 'a) {
    (move |k: &str| env.get(k).map(|v| v.to_string()), move |p: &Path| files.contains(p))
  }

  #[test]
  fn terminals_and_editors_are_absolute_and_never_from_a_relative_path() {
    let env = HashMap::from([
      ("LOCALAPPDATA", "C:\\Users\\a\\AppData\\Local"),
      ("SystemRoot", "C:\\Windows"),
      ("PATH", ".;;relativa;C:\\herramientas"),
      ("ComSpec", "C:\\Users\\a\\cmd.exe"),
    ]);
    // A powershell.exe and a wt.exe in «.» or a relative folder of the PATH are never picked.
    let files: HashSet<PathBuf> = ["powershell.exe", ".\\powershell.exe", "relativa\\wt.exe", "C:\\herramientas\\warp.exe", "C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"]
      .iter()
      .map(PathBuf::from)
      .collect();
    let (e, x) = finder(&env, &files);
    let f = Finder { env: &e, exists: &x };
    let t = find_terminals(&f);
    assert_eq!(t.warp, Some(PathBuf::from("C:\\herramientas\\warp.exe")));
    assert_eq!(t.wt, None);
    assert_eq!(t.powershell, PathBuf::from("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
    assert_eq!(t.cmd, PathBuf::from("C:\\Windows\\System32\\cmd.exe"), "ComSpec is ignored");
    // Windows' PowerShell wins over one in a folder of the PATH.
    let both: HashSet<PathBuf> = ["C:\\herramientas\\powershell.exe", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"].iter().map(PathBuf::from).collect();
    let (e2, x2) = finder(&env, &both);
    assert_eq!(find_terminals(&Finder { env: &e2, exists: &x2 }).powershell, PathBuf::from("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
    // Only when it is not there, the PATH's (absolute folders only).
    let only_path: HashSet<PathBuf> = ["C:\\herramientas\\powershell.exe"].iter().map(PathBuf::from).collect();
    let (e3, x3) = finder(&env, &only_path);
    assert_eq!(find_terminals(&Finder { env: &e3, exists: &x3 }).powershell, PathBuf::from("C:\\herramientas\\powershell.exe"));
    assert_eq!(find_editor(&f, "vscode"), Some(PathBuf::from("C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe")));
    assert_eq!(find_editor(&f, "cursor"), None);
    assert_eq!(find_editor(&f, "notepad"), None);
    assert_eq!(find_editor(&f, "zed"), None);
  }

  #[test]
  fn jetbrains_is_found_under_program_files_and_under_local_programs() {
    let pf = PathBuf::from(r"C:\Program Files\JetBrains");
    let lp = PathBuf::from(r"C:\Users\a\AppData\Local\Programs");
    let toolbox = lp.join("Rider 2024.1");
    let exe = toolbox.join("bin").join("rider64.exe");
    let (pf2, lp2, tb) = (pf.clone(), lp.clone(), toolbox.clone());
    let subdirs = move |r: &Path| if r == lp2 { vec![tb.clone()] } else if r == pf2 { vec![] } else { vec![] };
    let files: std::collections::HashSet<PathBuf> = [exe.clone()].into_iter().collect();
    let is_file = |p: &Path| files.contains(p);
    assert_eq!(jetbrains_in(&[pf.clone(), lp.clone()], &subdirs, &is_file), Some(exe));
    assert_eq!(jetbrains_in(&[pf], &subdirs, &is_file), None, "without the local root it is not found");
  }

  #[test]
  fn plans_match_the_engine() {
    let dir = Path::new("C:\\p\\a;b");
    let all = Terminals { warp: Some("C:\\W\\warp.exe".into()), wt: Some("C:\\A\\wt.exe".into()), powershell: "C:\\PS\\powershell.exe".into(), cmd: "C:\\S\\cmd.exe".into() };
    let none = Terminals { powershell: "C:\\PS\\powershell.exe".into(), cmd: "C:\\S\\cmd.exe".into(), ..Default::default() };
    let (name, plan) = terminal_plan("auto", dir, &all).unwrap();
    assert_eq!(name, "Warp");
    assert_eq!(plan, Plan::Url { url: "warp://action/new_tab?path=C%3A%5Cp%5Ca%3Bb".into(), fallback: Some(Program { cmd: "C:\\W\\warp.exe".into(), args: vec![], cwd: dir.into() }) });
    assert_eq!(terminal_plan("wt", dir, &all).unwrap(), ("Windows Terminal", Plan::Run(Program { cmd: "C:\\A\\wt.exe".into(), args: vec!["-d".into(), "C:\\p\\a\\;b".into()], cwd: dir.into() })));
    assert_eq!(terminal_plan("cmd", dir, &all).unwrap().0, "CMD");
    assert_eq!(terminal_plan("auto", dir, &none).unwrap(), ("PowerShell", Plan::Run(Program { cmd: "C:\\PS\\powershell.exe".into(), args: vec!["-NoExit".into(), "-NoLogo".into()], cwd: dir.into() })));
    assert_eq!(terminal_plan("warp", dir, &none).unwrap_err(), "Warp");
    assert_eq!(terminal_plan("wt", dir, &none).unwrap_err(), "Windows Terminal");
    assert_eq!(action_plan("npm run dev", dir, &all, "cmd"), Program { cmd: "C:\\S\\cmd.exe".into(), args: vec!["/k".into(), "npm run dev".into()], cwd: dir.into() });
    assert_eq!(
      action_plan("a; b", dir, &all, "auto").args,
      vec!["-d", "C:\\p\\a\\;b", "C:\\PS\\powershell.exe", "-NoExit", "-NoLogo", "-Command", "a\\; b"].iter().map(|s| s.to_string()).collect::<Vec<_>>()
    );
    assert_eq!(action_plan("x", dir, &all, "powershell").cmd, PathBuf::from("C:\\PS\\powershell.exe"));
    assert_eq!(action_plan("x", dir, &none, "auto").args, vec!["-NoExit", "-NoLogo", "-Command", "x"]);
  }
}
