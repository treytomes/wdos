//! `/dev/proc`'s bridge (docs/fs.md, "The program device: `/dev/proc`";
//! TODO-TAURI.md, section 5): native programs a person has allowed, started
//! in `/home`'s folder, their standard streams read and written a request at a
//! time.
//!
//! A program is a name, never a path. The first time a name is asked for, it
//! is found on `PATH` and a person is asked, in a native dialog the page cannot
//! answer, whether wdos may run it; the answer and the path shown are kept in
//! `programs.json`, which a person may edit and the page never writes. A
//! program is started directly, with no shell, so an argument is only ever an
//! argument; on Windows a batch file, which only `cmd.exe` can run, is refused.
//!
//! Output is read when the page asks, so a program that writes more than is
//! read waits on its pipe instead of filling memory. Killing a run kills its
//! process tree, so nothing a session started outlives it.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{ChildStderr, ChildStdin, ChildStdout, Command};

/// Runs at once, as the device's limit is.
pub const RUNS: usize = 16;

/// The most bytes one read answers.
const READ_MAX: usize = 1 << 20;

/// How much error output is kept unread before the program waits on it.
const ERRORS_HELD: usize = 4 << 20;

/// What the page reads a failure by, with words for a person:
///
/// - `name`: not a name a program can have
/// - `refused`: a person did not allow it, now or before
/// - `missing`: not on `PATH`, or no longer at the path that was allowed
/// - `script`: a batch file or other script, which needs a shell to run
/// - `folder`: `/home` is not a folder on disk, so there is nowhere to start
/// - `limit`: sixteen runs are already open
/// - `gone`: the run is not open
/// - `failed`: anything else, such as the program not starting
#[derive(Debug, PartialEq, Serialize)]
pub struct ProcError {
    pub kind: &'static str,
    pub message: String,
}

impl ProcError {
    pub fn new(kind: &'static str, message: String) -> Self {
        Self { kind, message }
    }

    fn gone() -> Self {
        Self::new("gone", "the run is not open".to_string())
    }
}

/// A program's name, folded to lower case so one name is one entry on every
/// system: 1 to 64 letters, digits, `.`, `-` and `_`, and not `.` or `..`, so
/// it can never be a path.
pub fn name_of(name: &str) -> Result<String, ProcError> {
    let fits = !name.is_empty()
        && name.len() <= 64
        && name != "."
        && name != ".."
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_');
    if fits {
        Ok(name.to_ascii_lowercase())
    } else {
        Err(ProcError::new(
            "name",
            format!("{name}: a program's name is 1 to 64 letters, digits, ., - and _"),
        ))
    }
}

/// Where a name led on `PATH`.
#[derive(Debug, PartialEq)]
pub enum Found {
    /// A program that can be started directly.
    Program(PathBuf),
    /// A script, such as a `.cmd`, which only a shell can run.
    Script(PathBuf),
    /// Nothing by that name.
    Missing,
}

/// Whether `path` is a program wdos can start directly, as Windows tells one
/// by its extension.
fn is_program(path: &Path) -> bool {
    if cfg!(windows) {
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("com"))
            .unwrap_or(false)
    } else {
        executable(path)
    }
}

#[cfg(unix)]
fn executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn executable(path: &Path) -> bool {
    path.is_file()
}

/// Find `name` in the folders of `path_var`, as the system would: on Windows
/// each folder is tried with `name` as given when it has an extension, then
/// with each of `pathext`'s in turn; elsewhere a file by that name that may be
/// executed. The first file found decides.
pub fn find(name: &str, path_var: &str, pathext: &str) -> Found {
    for folder in std::env::split_paths(path_var) {
        if folder.as_os_str().is_empty() {
            continue;
        }
        let mut candidates = Vec::new();
        if cfg!(windows) {
            if Path::new(name).extension().is_some() {
                candidates.push(folder.join(name));
            }
            for ext in pathext.split(';').filter(|e| !e.is_empty()) {
                candidates.push(folder.join(format!("{name}{}", ext.to_ascii_lowercase())));
            }
        } else {
            candidates.push(folder.join(name));
        }
        for candidate in candidates {
            if !candidate.is_file() {
                continue;
            }
            if is_program(&candidate) {
                return Found::Program(candidate);
            }
            if cfg!(windows) {
                return Found::Script(candidate);
            }
        }
    }
    Found::Missing
}

/// One name in `programs.json`: the path a person was shown, and their answer.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Entry {
    pub path: PathBuf,
    pub allowed: bool,
}

/// What `programs.json` holds.
#[derive(Default, Deserialize, Serialize)]
struct ProgramsFile {
    #[serde(default)]
    programs: BTreeMap<String, Entry>,
}

/// The programs a person has allowed or refused, kept in `programs.json`.
pub struct Programs {
    file: PathBuf,
    lock: Mutex<()>,
}

impl Programs {
    pub fn new(file: PathBuf) -> Self {
        Self {
            file,
            lock: Mutex::new(()),
        }
    }

    /// The file as it is now. Read again for each run, so an edit by hand
    /// holds from the next run on; one that cannot be read refuses everything
    /// rather than asking again over what a person wrote.
    fn read(&self) -> Result<ProgramsFile, ProcError> {
        match fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
                ProcError::new(
                    "refused",
                    format!("{} cannot be read: {e}", self.file.display()),
                )
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(ProgramsFile::default()),
            Err(e) => Err(ProcError::new(
                "refused",
                format!("{} cannot be read: {e}", self.file.display()),
            )),
        }
    }

    fn write(&self, file: &ProgramsFile) -> Result<(), ProcError> {
        let failed = |e: String| ProcError::new("failed", e);
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir).map_err(|e| failed(e.to_string()))?;
        }
        let json = serde_json::to_vec_pretty(file).map_err(|e| failed(e.to_string()))?;
        fs::write(&self.file, json).map_err(|e| failed(e.to_string()))
    }

    /// The path to start for `name`, asking `ask` the first time a name is
    /// asked for and keeping the answer, or why it may not run. `path_var` and
    /// `pathext` are the environment's, passed in so a test can give its own.
    pub fn decide(
        &self,
        name: &str,
        path_var: &str,
        pathext: &str,
        ask: impl FnOnce(&str, &Path) -> bool,
    ) -> Result<PathBuf, ProcError> {
        let name = name_of(name)?;
        let _held = self
            .lock
            .lock()
            .map_err(|_| ProcError::new("failed", "programs lock poisoned".to_string()))?;
        let mut file = self.read()?;
        let entry = match file.programs.get(&name) {
            Some(entry) => entry.clone(),
            None => {
                let path = match find(&name, path_var, pathext) {
                    Found::Program(path) => path,
                    Found::Script(path) => {
                        return Err(ProcError::new(
                            "script",
                            format!(
                                "{name} is {}, a script only a shell can run; wdos starts programs directly",
                                path.display()
                            ),
                        ))
                    }
                    Found::Missing => {
                        return Err(ProcError::new(
                            "missing",
                            format!("{name}: no such program on PATH"),
                        ))
                    }
                };
                let entry = Entry {
                    allowed: ask(&name, &path),
                    path,
                };
                file.programs.insert(name.clone(), entry.clone());
                self.write(&file)?;
                entry
            }
        };
        if !entry.allowed {
            return Err(ProcError::new(
                "refused",
                format!("{name} is not allowed to run (see {})", self.file.display()),
            ));
        }
        if !entry.path.is_file() {
            return Err(ProcError::new(
                "missing",
                format!("{name}: {} is not there any more", entry.path.display()),
            ));
        }
        if !is_program(&entry.path) {
            return Err(ProcError::new(
                "script",
                format!(
                    "{name} is {}, which wdos cannot start directly",
                    entry.path.display()
                ),
            ));
        }
        Ok(entry.path)
    }
}

/// How a run stands.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Status {
    Running,
    Exit { code: i32 },
    Killed,
}

/// A program's error output, drained as it comes into memory, up to
/// [`ERRORS_HELD`]. Output is read when asked for, so a program waits for its
/// reader; error output is not, since a reader that reads output to its end
/// first, as `run-program` does, would otherwise leave a program waiting on a
/// full error pipe forever, its output never ending.
#[derive(Default)]
struct Errors {
    held: Mutex<std::collections::VecDeque<u8>>,
    ended: AtomicBool,
    /// Told when bytes or the end arrive.
    arrived: tokio::sync::Notify,
    /// Told when bytes are taken, so a full buffer drains again.
    taken: tokio::sync::Notify,
}

impl Errors {
    fn len(&self) -> usize {
        self.held.lock().map(|held| held.len()).unwrap_or(0)
    }

    /// Read `pipe` into the buffer until it ends.
    async fn drain(self: Arc<Self>, mut pipe: ChildStderr) {
        let mut chunk = vec![0u8; 8192];
        loop {
            while self.len() >= ERRORS_HELD {
                let room = self.taken.notified();
                if self.len() < ERRORS_HELD {
                    break;
                }
                room.await;
            }
            match pipe.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    if let Ok(mut held) = self.held.lock() {
                        held.extend(&chunk[..count]);
                    }
                    self.arrived.notify_waiters();
                }
            }
        }
        self.ended.store(true, Ordering::SeqCst);
        self.arrived.notify_waiters();
    }

    /// Up to `max` bytes, waiting until there are some; none at the end.
    async fn read(&self, max: usize) -> Vec<u8> {
        loop {
            let arrived = self.arrived.notified();
            let taken: Vec<u8> = match self.held.lock() {
                Ok(mut held) => {
                    let count = held.len().min(max);
                    held.drain(..count).collect()
                }
                Err(_) => return Vec::new(),
            };
            if !taken.is_empty() {
                self.taken.notify_waiters();
                return taken;
            }
            if self.ended.load(Ordering::SeqCst) && self.len() == 0 {
                return Vec::new();
            }
            arrived.await;
        }
    }
}

/// One program started.
struct Run {
    pid: Option<u32>,
    stdin: Arc<tokio::sync::Mutex<Option<ChildStdin>>>,
    stdout: tokio::sync::Mutex<Option<ChildStdout>>,
    stderr: Arc<Errors>,
    status: Mutex<Status>,
    killed: AtomicBool,
    /// Told when the program has ended, for `wait`.
    ended: tokio::sync::Notify,
}

impl Run {
    fn status(&self) -> Status {
        self.status
            .lock()
            .map(|s| s.clone())
            .unwrap_or(Status::Killed)
    }

    /// Stop the program and everything it started, if it still runs.
    fn kill(&self) {
        if self.status() != Status::Running {
            return;
        }
        self.killed.store(true, Ordering::SeqCst);
        if let Some(pid) = self.pid {
            kill_tree(pid);
        }
    }
}

/// Kill process `pid` and its descendants: on Windows `taskkill /T` walks the
/// tree; elsewhere the run is the leader of a process group of its own, which
/// is killed whole.
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// Which output a read is of.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stream {
    Stdout,
    Stderr,
}

/// The runs `/dev/proc` holds open, by number.
#[derive(Default)]
pub struct Runs {
    open: Mutex<HashMap<u64, Arc<Run>>>,
    next: Mutex<u64>,
}

impl Runs {
    fn get(&self, id: u64) -> Result<Arc<Run>, ProcError> {
        self.open
            .lock()
            .map_err(|_| ProcError::gone())?
            .get(&id)
            .cloned()
            .ok_or_else(ProcError::gone)
    }

    /// Start `program` with `args` in `folder`, give it `input` first, and
    /// close its standard input after that when `close_input`; its number.
    pub fn start(
        &self,
        program: &Path,
        args: &[String],
        folder: &Path,
        input: Vec<u8>,
        close_input: bool,
    ) -> Result<u64, ProcError> {
        let mut open = self
            .open
            .lock()
            .map_err(|_| ProcError::new("failed", "runs lock poisoned".to_string()))?;
        if open.len() >= RUNS {
            return Err(ProcError::new(
                "limit",
                format!("{RUNS} runs are open already"),
            ));
        }
        let mut command = Command::new(program);
        command
            .args(args)
            .current_dir(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(|e| {
            ProcError::new(
                "failed",
                format!("{} did not start: {e}", program.display()),
            )
        })?;
        let errors = child.stderr.take();
        let run = Arc::new(Run {
            pid: child.id(),
            stdin: Arc::new(tokio::sync::Mutex::new(child.stdin.take())),
            stdout: tokio::sync::Mutex::new(child.stdout.take()),
            stderr: Arc::new(Errors::default()),
            status: Mutex::new(Status::Running),
            killed: AtomicBool::new(false),
            ended: tokio::sync::Notify::new(),
        });
        match errors {
            Some(pipe) => {
                tauri::async_runtime::spawn(run.stderr.clone().drain(pipe));
            }
            None => run.stderr.ended.store(true, Ordering::SeqCst),
        }
        // What was written before the start goes first, from a task of its
        // own, since a program that does not read yet would make the write
        // wait. The task holds the pipe from here, before any later write can
        // take it, so a later write waits its turn behind this one.
        if !input.is_empty() || close_input {
            let held = run.stdin.clone().try_lock_owned();
            if let Ok(mut pipe) = held {
                tauri::async_runtime::spawn(async move {
                    if let Some(stdin) = pipe.as_mut() {
                        if !input.is_empty() {
                            let _ = stdin.write_all(&input).await;
                        }
                    }
                    if close_input {
                        pipe.take();
                    }
                });
            }
        }
        {
            let run = run.clone();
            tauri::async_runtime::spawn(async move {
                let ended = child.wait().await;
                let status = match ended {
                    Ok(exit) if !run.killed.load(Ordering::SeqCst) => match exit.code() {
                        Some(code) => Status::Exit { code },
                        None => Status::Killed,
                    },
                    _ => Status::Killed,
                };
                if let Ok(mut held) = run.status.lock() {
                    *held = status;
                }
                run.ended.notify_waiters();
            });
        }
        let mut next = self
            .next
            .lock()
            .map_err(|_| ProcError::new("failed", "runs lock poisoned".to_string()))?;
        *next += 1;
        open.insert(*next, run);
        Ok(*next)
    }

    /// Write `bytes` to run `id`'s standard input, waiting while the program
    /// does not read.
    pub async fn write(&self, id: u64, bytes: &[u8]) -> Result<(), ProcError> {
        let run = self.get(id)?;
        let mut stdin = run.stdin.lock().await;
        let pipe = stdin.as_mut().ok_or_else(|| {
            ProcError::new("failed", "standard input is closed".to_string())
        })?;
        match pipe.write_all(bytes).await {
            Ok(()) => Ok(()),
            // A program that stopped reading, or ended, takes no more input.
            Err(e) => Err(ProcError::new("failed", format!("standard input: {e}"))),
        }
    }

    /// Close run `id`'s standard input, so the program reads end of file.
    pub async fn close_input(&self, id: u64) -> Result<(), ProcError> {
        let run = self.get(id)?;
        run.stdin.lock().await.take();
        Ok(())
    }

    /// Up to `max` bytes of run `id`'s output or error output, waiting until
    /// there are some; none at the end.
    pub async fn read(&self, id: u64, stream: Stream, max: usize) -> Result<Vec<u8>, ProcError> {
        let run = self.get(id)?;
        let mut buffer = vec![0u8; max.clamp(1, READ_MAX)];
        let count = match stream {
            Stream::Stdout => match run.stdout.lock().await.as_mut() {
                Some(pipe) => pipe.read(&mut buffer).await,
                None => Ok(0),
            },
            Stream::Stderr => {
                let bytes = run.stderr.read(buffer.len()).await;
                let count = bytes.len();
                buffer[..count].copy_from_slice(&bytes);
                Ok(count)
            }
        }
        .map_err(|e| ProcError::new("failed", e.to_string()))?;
        buffer.truncate(count);
        Ok(buffer)
    }

    /// How run `id` stands.
    pub fn status(&self, id: u64) -> Result<Status, ProcError> {
        Ok(self.get(id)?.status())
    }

    /// How run `id` stands once its program has ended, waiting until it has.
    /// A program can close its output and run on, so the end of its output is
    /// not its end; this is.
    pub async fn wait(&self, id: u64) -> Result<Status, ProcError> {
        let run = self.get(id)?;
        loop {
            // Made before the status is looked at, so an end between the two
            // still wakes it.
            let ended = run.ended.notified();
            let status = run.status();
            if status != Status::Running {
                return Ok(status);
            }
            ended.await;
        }
    }

    /// Stop run `id`'s program and what it started; the run stays open, to
    /// read what it wrote and its status.
    pub fn kill(&self, id: u64) -> Result<(), ProcError> {
        self.get(id)?.kill();
        Ok(())
    }

    /// Let run `id` go, killing its program if it still runs.
    pub fn close(&self, id: u64) {
        let run = self.open.lock().ok().and_then(|mut open| open.remove(&id));
        if let Some(run) = run {
            run.kill();
        }
    }

    /// Let every run go, as the window closes.
    pub fn close_all(&self) {
        let runs: Vec<Arc<Run>> = match self.open.lock() {
            Ok(mut open) => open.drain().map(|(_, run)| run).collect(),
            Err(_) => return,
        };
        for run in runs {
            run.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{find, name_of, Found, Programs, Runs, Status, Stream, RUNS};
    use std::cell::Cell;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    /// A fresh, empty folder for one test.
    fn scratch(label: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("wdos-proc-{label}-{}-{stamp}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A file that `find` takes for a program here: `name.exe` on Windows, an
    /// executable `name` elsewhere.
    fn program(dir: &Path, name: &str) -> PathBuf {
        let path = if cfg!(windows) { dir.join(format!("{name}.exe")) } else { dir.join(name) };
        fs::write(&path, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    const PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";

    #[test]
    fn a_name_is_a_name_and_never_a_path() {
        assert_eq!(name_of("Git").unwrap(), "git");
        assert_eq!(name_of("python3.12").unwrap(), "python3.12");
        assert_eq!(name_of("cargo-fmt").unwrap(), "cargo-fmt");
        for bad in ["", ".", "..", "a/b", "a\\b", "..\\x", "c:x", "a b", &"x".repeat(65)] {
            assert_eq!(name_of(bad).unwrap_err().kind, "name", "{bad:?}");
        }
    }

    #[test]
    fn find_takes_the_first_folder_that_has_the_name() {
        let first = scratch("find-a");
        let second = scratch("find-b");
        let found = program(&second, "tool");
        let path_var = std::env::join_paths([&first, &second]).unwrap();
        let path_var = path_var.to_str().unwrap();
        assert_eq!(find("tool", path_var, PATHEXT), Found::Program(found.clone()));
        assert_eq!(find("nothing", path_var, PATHEXT), Found::Missing);
        let earlier = program(&first, "tool");
        assert_eq!(find("tool", path_var, PATHEXT), Found::Program(earlier));
        if cfg!(windows) {
            fs::write(first.join("npm.cmd"), b"@echo off").unwrap();
            assert_eq!(find("npm", path_var, PATHEXT), Found::Script(first.join("npm.cmd")));
            assert_eq!(find("tool.exe", path_var, PATHEXT), Found::Program(first.join("tool.exe")));
        }
    }

    #[test]
    fn a_person_is_asked_once_and_the_answer_is_kept() {
        let bin = scratch("ask-bin");
        let config = scratch("ask-config");
        let tool = program(&bin, "tool");
        let other = program(&bin, "other");
        let path_var = bin.to_str().unwrap();
        let programs = Programs::new(config.join("programs.json"));
        let asked = Cell::new(0);
        let yes = |name: &str, path: &Path| {
            asked.set(asked.get() + 1);
            assert_eq!(name, "tool");
            assert_eq!(path, tool.as_path());
            true
        };
        assert_eq!(programs.decide("Tool", path_var, PATHEXT, yes).unwrap(), tool);
        let again = programs.decide("tool", path_var, PATHEXT, |_, _| panic!("asked twice"));
        assert_eq!(again.unwrap(), tool);
        assert_eq!(asked.get(), 1);

        let no = programs.decide("other", path_var, PATHEXT, |_, _| false).unwrap_err();
        assert_eq!(no.kind, "refused");
        let still = programs.decide("other", path_var, PATHEXT, |_, _| panic!("asked twice"));
        assert_eq!(still.unwrap_err().kind, "refused");

        let kept = fs::read_to_string(config.join("programs.json")).unwrap();
        let json: serde_json::Value = serde_json::from_str(&kept).unwrap();
        assert_eq!(json["programs"]["tool"]["allowed"], true);
        assert_eq!(json["programs"]["other"]["allowed"], false);
        assert_eq!(json["programs"]["other"]["path"], other.to_str().unwrap());
    }

    #[test]
    fn missing_scripts_and_hand_edits_are_never_asked() {
        let bin = scratch("edit-bin");
        let config = scratch("edit-config");
        let path_var = bin.to_str().unwrap();
        let file = config.join("programs.json");
        let programs = Programs::new(file.clone());
        let never = |_: &str, _: &Path| -> bool { panic!("asked") };
        assert_eq!(programs.decide("ghost", path_var, PATHEXT, never).unwrap_err().kind, "missing");
        if cfg!(windows) {
            fs::write(bin.join("npm.cmd"), b"@echo off").unwrap();
            assert_eq!(programs.decide("npm", path_var, PATHEXT, never).unwrap_err().kind, "script");
        }
        assert!(!file.exists(), "nothing was kept for a name nobody was asked about");

        // A person allowed a program by hand, then it went away.
        let gone = bin.join(if cfg!(windows) { "gone.exe" } else { "gone" });
        let json = serde_json::json!({ "programs": { "gone": { "path": gone, "allowed": true } } });
        fs::write(&file, serde_json::to_vec(&json).unwrap()).unwrap();
        assert_eq!(programs.decide("gone", path_var, PATHEXT, never).unwrap_err().kind, "missing");

        // A file that does not parse refuses, rather than asking over it.
        fs::write(&file, b"{ not json").unwrap();
        program(&bin, "tool");
        assert_eq!(programs.decide("tool", path_var, PATHEXT, never).unwrap_err().kind, "refused");
    }

    /// The system's `sort`, which reads its input to the end and writes it
    /// sorted: a program that needs standard input closed.
    fn sort() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()))
                .join("System32")
                .join("sort.exe")
        } else {
            PathBuf::from("/usr/bin/sort")
        }
    }

    /// A program that runs for half a minute unless it is stopped.
    fn slow() -> (PathBuf, Vec<String>) {
        if cfg!(windows) {
            let ping = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()))
                .join("System32")
                .join("PING.EXE");
            (ping, vec!["-n".into(), "30".into(), "127.0.0.1".into()])
        } else {
            (PathBuf::from("/bin/sleep"), vec!["30".into()])
        }
    }

    async fn read_all(runs: &Runs, id: u64, stream: Stream) -> String {
        let mut out = Vec::new();
        loop {
            let bytes = runs.read(id, stream, 7).await.unwrap();
            if bytes.is_empty() {
                return String::from_utf8_lossy(&out).replace("\r\n", "\n");
            }
            out.extend(bytes);
        }
    }

    async fn ended(runs: &Runs, id: u64) -> Status {
        for _ in 0..200 {
            let status = runs.status(id).unwrap();
            if status != Status::Running {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Status::Running
    }

    #[tokio::test]
    async fn input_before_and_after_the_start_reaches_the_program_in_order() {
        let runs = Runs::default();
        let folder = scratch("run");
        let id = runs.start(&sort(), &[], &folder, b"pear\n".to_vec(), false).unwrap();
        runs.write(id, b"apple\nfig\n").await.unwrap();
        runs.close_input(id).await.unwrap();
        assert_eq!(read_all(&runs, id, Stream::Stdout).await, "apple\nfig\npear\n");
        assert_eq!(read_all(&runs, id, Stream::Stderr).await, "");
        assert_eq!(runs.wait(id).await.unwrap(), Status::Exit { code: 0 });
        assert!(runs.write(id, b"late").await.is_err(), "standard input is closed");
        runs.close(id);
        assert_eq!(runs.status(id).unwrap_err().kind, "gone");
    }

    #[tokio::test]
    async fn closed_at_the_start_the_program_reads_end_of_file_at_once() {
        let runs = Runs::default();
        // Words, not letters: Windows' sort takes four bytes such as "b\na\n"
        // for UTF-16 text.
        let id = runs.start(&sort(), &[], &scratch("eof"), b"banana\napple\n".to_vec(), true).unwrap();
        assert_eq!(read_all(&runs, id, Stream::Stdout).await, "apple\nbanana\n");
        assert_eq!(ended(&runs, id).await, Status::Exit { code: 0 });
        runs.close(id);
    }

    #[tokio::test]
    async fn a_failing_program_says_so_in_its_code_and_its_error_output() {
        let runs = Runs::default();
        let args = vec!["/definitely-not-an-option".to_string(), "--definitely-not-an-option".to_string()];
        let id = runs.start(&sort(), &args, &scratch("fail"), Vec::new(), true).unwrap();
        let _ = read_all(&runs, id, Stream::Stdout).await;
        let errors = read_all(&runs, id, Stream::Stderr).await;
        assert!(!errors.is_empty(), "sort said why");
        match ended(&runs, id).await {
            Status::Exit { code } => assert_ne!(code, 0),
            other => panic!("{other:?}"),
        }
        runs.close(id);
    }

    #[tokio::test]
    async fn kill_stops_a_running_program_and_closing_kills_it() {
        let runs = Runs::default();
        let (program, args) = slow();
        let id = runs.start(&program, &args, &scratch("kill"), Vec::new(), true).unwrap();
        assert_eq!(runs.status(id).unwrap(), Status::Running);
        let waiting = runs.wait(id);
        runs.kill(id).unwrap();
        assert_eq!(waiting.await.unwrap(), Status::Killed, "wait wakes when the program is killed");
        assert_eq!(ended(&runs, id).await, Status::Killed);
        let _ = read_all(&runs, id, Stream::Stdout).await;
        runs.close(id);

        let second = runs.start(&program, &args, &scratch("close"), Vec::new(), true).unwrap();
        let pid = runs.get(second).unwrap().pid.unwrap();
        let run = runs.get(second).unwrap();
        runs.close(second);
        for _ in 0..200 {
            if run.status() != Status::Running {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(run.status(), Status::Killed, "pid {pid} was killed as its run was let go");
    }

    /// A program that writes `lines` lines of error output, then one line of
    /// output.
    fn noisy(lines: u32) -> (PathBuf, Vec<String>) {
        if cfg!(windows) {
            // findstr names every file it cannot open, on its error output.
            let findstr = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()))
                .join("System32")
                .join("findstr.exe");
            let mut args: Vec<String> = vec!["x".into()];
            args.extend((0..lines).map(|i| format!("n{i:05}")));
            (findstr, args)
        } else {
            let script = format!("i=0; while [ $i -lt {lines} ]; do echo error-line-$i 1>&2; i=$((i+1)); done; echo out");
            (PathBuf::from("/bin/sh"), vec!["-c".into(), script])
        }
    }

    #[tokio::test]
    async fn error_output_read_last_does_not_leave_the_program_waiting() {
        let runs = Runs::default();
        // Keep findstr below the Windows argument limit; Unix emits shorter lines.
        let (program, args) = noisy(if cfg!(windows) { 3000 } else { 5000 });
        let id = runs.start(&program, &args, &scratch("noisy"), Vec::new(), true).unwrap();
        let reading = async {
            let _ = read_all(&runs, id, Stream::Stdout).await;
            read_all(&runs, id, Stream::Stderr).await
        };
        let errors = tokio::time::timeout(Duration::from_secs(20), reading)
            .await
            .expect("output ended, though its error output was not read until after");
        assert!(errors.len() > 64 * 1024, "more than a pipe holds arrived: {} bytes", errors.len());
        assert_ne!(runs.wait(id).await.unwrap(), Status::Running);
        runs.close(id);
    }

    #[tokio::test]
    async fn sixteen_runs_at_once() {
        let runs = Runs::default();
        let (program, args) = slow();
        let folder = scratch("limit");
        let ids: Vec<u64> = (0..RUNS)
            .map(|_| runs.start(&program, &args, &folder, Vec::new(), true).unwrap())
            .collect();
        assert_eq!(runs.start(&program, &args, &folder, Vec::new(), true).unwrap_err().kind, "limit");
        runs.close_all();
        assert!(runs.start(&program, &args, &folder, Vec::new(), true).map(|id| runs.close(id)).is_ok());
        assert_eq!(ids.len(), RUNS);
    }
}
