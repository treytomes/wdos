use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::Notify;

mod proc;
mod sql;
mod audio_sleep;
mod clipboard;
mod http_redirect;
use clipboard::{clipboard_read_text, clipboard_write_text};
use audio_sleep::{audio_sleep_ack, audio_sleep_snapshot};

/// Root directory that all `fs_*` commands are confined to.
struct FsScope {
    root: Mutex<PathBuf>,
}

impl FsScope {
    fn new() -> Self {
        let initial = std::env::var_os("WDOS_FS_ROOT")
            .map(PathBuf::from)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| PathBuf::from("."));
        let canonical = fs::canonicalize(&initial).unwrap_or(initial);
        Self {
            root: Mutex::new(canonical),
        }
    }

    fn root(&self) -> Result<PathBuf, String> {
        self.root
            .lock()
            .map(|guard| guard.clone())
            .map_err(|_| "filesystem scope lock poisoned".to_string())
    }
}

/// The folder `/home` shows, when a person has pointed the slot at one
/// (TODO-TAURI.md, section 3).
///
/// It is a second root beside `FsScope`'s, so `/mnt/host` and `/home` are two
/// disks and a path on one never reaches the other. The page never names it:
/// Rust asks the native dialog, keeps the answer, and remembers it in
/// `disks.json` in the app's config folder, so the next launch shows it again.
struct HomeDisk {
    folder: Mutex<Option<PathBuf>>,
    remembered: Option<PathBuf>,
}

/// What `disks.json` holds.
#[derive(Default, Deserialize, Serialize)]
struct Disks {
    home: Option<PathBuf>,
}

/// Display metadata only: the name and actual native path do not grant access.
#[derive(Serialize)]
struct Folder {
    name: String,
    path: String,
}

impl HomeDisk {
    /// The disk remembered in `remembered` (a `disks.json`), if that folder is
    /// still there; a file that cannot be read is a slot with no folder.
    fn load(remembered: Option<PathBuf>) -> Self {
        let folder = remembered
            .as_ref()
            .and_then(|file| fs::read(file).ok())
            .and_then(|bytes| serde_json::from_slice::<Disks>(&bytes).ok())
            .and_then(|disks| disks.home)
            .filter(|path| path.is_dir());
        Self {
            folder: Mutex::new(folder),
            remembered,
        }
    }

    fn folder(&self) -> Result<Option<PathBuf>, FsError> {
        self.folder
            .lock()
            .map(|guard| guard.clone())
            .map_err(|_| FsError::other("home disk lock poisoned".to_string()))
    }

    /// Point the slot at `folder`, or at nothing, and remember it.
    fn set(&self, folder: Option<PathBuf>) -> Result<(), FsError> {
        let mut guard = self
            .folder
            .lock()
            .map_err(|_| FsError::other("home disk lock poisoned".to_string()))?;
        *guard = folder.clone();
        if let Some(file) = &self.remembered {
            if let Some(dir) = file.parent() {
                fs::create_dir_all(dir).map_err(|e| FsError::io(&dir.display().to_string(), &e))?;
            }
            let json = serde_json::to_vec_pretty(&Disks { home: folder })
                .map_err(|e| FsError::other(e.to_string()))?;
            fs::write(file, json).map_err(|e| FsError::io(&file.display().to_string(), &e))?;
        }
        Ok(())
    }
}

/// Files a person opened with wdos, waiting for the page to take them
/// (TODO-TAURI.md, section 3): the command line's (`wdos script.lisp`), which
/// is also what Windows passes when a `.lisp` or `.wdimg` file is opened, and
/// a second launch's, which `tauri-plugin-single-instance` hands to this one.
///
/// The page never names a path. It asks for the next file with `open_next`,
/// which points `/home` at the file's folder, so a script finds the files
/// beside it, and answers only the folder's name and the file's.
struct Opened {
    queue: Mutex<VecDeque<PathBuf>>,
}

impl Opened {
    fn push(&self, paths: Vec<PathBuf>) {
        if let Ok(mut queue) = self.queue.lock() {
            queue.extend(paths);
        }
    }

    fn pop(&self) -> Result<Option<PathBuf>, FsError> {
        self.queue
            .lock()
            .map(|mut queue| queue.pop_front())
            .map_err(|_| FsError::other("opened files lock poisoned".to_string()))
    }
}

/// The files among a launch's arguments (the program's own name left out),
/// each made absolute against the folder the launch was made in. An argument
/// that starts with `-` is an option, not a file.
fn opened_paths(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .filter(|arg| !arg.is_empty() && !arg.starts_with('-'))
        .map(|arg| {
            let path = PathBuf::from(arg);
            if path.is_absolute() {
                path
            } else {
                cwd.join(path)
            }
        })
        .collect()
}

/// What an opened file is, by its extension: `source` to load, `image` to
/// restore. `.img`, the extension images had before `.wdimg`, still restores
/// from the command line, though no installer claims it: on Windows it is a
/// disk image.
fn opened_kind(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    match ext.as_str() {
        "lisp" => Some("source"),
        "wdimg" | "img" => Some("image"),
        _ => None,
    }
}

/// An opened file, as the page sees it: `/home` now shows `folder`, and the
/// file is `/home/<file>`.
#[derive(Serialize)]
struct OpenedFile {
    folder: Folder,
    file: String,
    kind: &'static str,
}

/// A folder's name, as the page shows it.
fn folder_of(path: &Path) -> Folder {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    Folder {
        name,
        path: path.to_string_lossy().into_owned(),
    }
}

/// The root a filesystem command works under: `/home`'s folder for the disk
/// named `home`, and the host root (`/mnt/host`) when no disk is named.
fn root_of(scope: &FsScope, home: &HomeDisk, disk: Option<&str>) -> Result<PathBuf, FsError> {
    match disk {
        None | Some("host") => Ok(scope.root()?),
        Some("home") => home.folder()?.ok_or_else(|| FsError {
            kind: "not-found",
            message: "home: no folder is mounted".to_string(),
        }),
        Some(other) => Err(FsError::outside(format!("no disk named {other}"))),
    }
}

#[derive(Serialize)]
struct HostInfo {
    runtime: &'static str,
    os: &'static str,
    arch: &'static str,
    version: &'static str,
}

#[derive(Serialize)]
struct FsEntry {
    name: String,
    kind: &'static str,
    size: u64,
}

#[derive(Serialize)]
struct FsStat {
    #[serde(skip_serializing_if = "Option::is_none")]
    identity: Option<String>,
    name: String,
    kind: &'static str,
    size: u64,
    readonly: bool,
    modified_ms: Option<u64>,
}

/// A request's headers: a list of pairs, which keeps their order and a name
/// given twice, as `/dev/net`'s `ctl` sends them; or a map, as a caller that
/// has one header of each name may.
#[derive(Deserialize)]
#[serde(untagged)]
enum Headers {
    List(Vec<(String, String)>),
    Map(HashMap<String, String>),
}

impl Headers {
    /// Every header, in order.
    fn pairs(&self) -> Vec<(&str, &str)> {
        match self {
            Self::List(list) => list.iter().map(|(n, v)| (n.as_str(), v.as_str())).collect(),
            Self::Map(map) => map.iter().map(|(n, v)| (n.as_str(), v.as_str())).collect(),
        }
    }
}

/// A request's body: text, or bytes as a list of numbers, since a body a
/// program wrote to `/dev/net`'s `postbody` need not be UTF-8.
#[derive(Deserialize)]
#[serde(untagged)]
enum Body {
    Text(String),
    Bytes(Vec<u8>),
}

#[derive(Deserialize)]
struct HttpRequest {
    url: String,
    method: Option<String>,
    headers: Option<Headers>,
    body: Option<Body>,
    timeout_ms: Option<u64>,
    /// For `http_stream`: how long the body may go quiet between two chunks
    /// before the request is given up. Five minutes unless the page says.
    idle_ms: Option<u64>,
}

#[derive(Serialize)]
struct HttpResponse {
    status: u16,
    ok: bool,
    headers: HashMap<String, String>,
    body: String,
}

/// Why a request produced no response.
///
/// A program acts on this rather than reads it: `timed_out` is the difference
/// between `busy` — the same request may work in a moment — and a request whose
/// argument was wrong. A sentence cannot carry that without the page matching
/// words, so the failure is a shape.
#[derive(Serialize)]
struct HttpError {
    timed_out: bool,
    message: String,
}

impl HttpError {
    /// A failure that is not about waiting: a method, a header, an argument.
    fn refused(message: String) -> Self {
        Self {
            timed_out: false,
            message,
        }
    }

    /// The failure `reqwest` reported, which knows whether the wait ran out.
    fn of(error: &reqwest::Error, what: &str) -> Self {
        Self {
            timed_out: error.is_timeout(),
            message: format!("{what}: {error}"),
        }
    }
}

/// Why a filesystem command failed, as a kind the page branches on.
///
/// The words `io::Error` prints are the platform's own: "No such file or
/// directory" on Linux and macOS, "The system cannot find the file specified" on
/// Windows. A page that matched them read a missing file on Windows as an
/// invalid path, so a create under `/mnt/host` was refused. `io::ErrorKind` is
/// the same on every platform, so the kind crosses the bridge and the words
/// travel only for a person to read.
#[derive(Debug, Serialize)]
struct FsError {
    kind: &'static str,
    message: String,
}

impl FsError {
    /// An `io::Error` on `path`, by its kind.
    fn io(path: &str, error: &io::Error) -> Self {
        let kind = match error.kind() {
            io::ErrorKind::NotFound => "not-found",
            io::ErrorKind::NotADirectory => "not-a-directory",
            io::ErrorKind::IsADirectory => "is-a-directory",
            io::ErrorKind::DirectoryNotEmpty => "not-empty",
            io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => "refused",
            io::ErrorKind::AlreadyExists => "exists",
            _ => "other",
        };
        Self {
            kind,
            message: format!("{path}: {error}"),
        }
    }

    /// A path the scope will not reach: outside the root, or not a path at all.
    fn outside(message: String) -> Self {
        Self {
            kind: "outside",
            message,
        }
    }

    /// A failure of another kind, with its words.
    fn other(message: String) -> Self {
        Self {
            kind: "other",
            message,
        }
    }
}

impl From<String> for FsError {
    fn from(message: String) -> Self {
        Self::other(message)
    }
}

fn file_kind(meta: &fs::Metadata) -> &'static str {
    if meta.is_dir() {
        "dir"
    } else if meta.is_file() {
        "file"
    } else {
        "other"
    }
}

/// Resolve a user-supplied path against `root`, rejecting any `..` or symlink
/// traversal that would escape `root`.
fn resolve_scoped_path(root: &Path, rel: &str) -> Result<PathBuf, FsError> {
    let canonical_root =
        fs::canonicalize(root).map_err(|e| FsError::io(&root.display().to_string(), &e))?;

    let trimmed = rel.trim_start_matches(['/', '\\']);
    let mut joined = canonical_root.clone();

    for component in Path::new(trimmed).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) => joined.push(part),
            Component::ParentDir => {
                if joined == canonical_root {
                    return Err(FsError::outside(format!("path escapes root: {rel}")));
                }
                joined.pop();
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(FsError::outside(format!(
                    "invalid path component in: {rel}"
                )));
            }
        }
    }

    // exists() follows links and returns false for a dangling link. It must
    // not turn such a link into an apparently fresh, writable path.
    if fs::symlink_metadata(&joined).is_ok() {
        let canonical = fs::canonicalize(&joined).map_err(|e| FsError::io(rel, &e))?;
        if !canonical.starts_with(&canonical_root) {
            return Err(FsError::outside(format!(
                "path escapes root via symlink: {rel}"
            )));
        }
        return Ok(canonical);
    }

    // For paths that do not exist yet (writes / mkdir), verify the nearest
    // existing ancestor stays inside `canonical_root`.
    let mut ancestor = joined.as_path();
    while fs::symlink_metadata(ancestor).is_err() {
        ancestor = ancestor
            .parent()
            .ok_or_else(|| FsError::outside(format!("path has no existing ancestor: {rel}")))?;
    }
    let canonical_ancestor = fs::canonicalize(ancestor).map_err(|e| FsError::io(rel, &e))?;
    if !canonical_ancestor.starts_with(&canonical_root) {
        return Err(FsError::outside(format!(
            "path escapes root via symlink: {rel}"
        )));
    }

    Ok(joined)
}

#[tauri::command]
fn host_info() -> HostInfo {
    HostInfo {
        runtime: "tauri",
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
fn fs_get_root(scope: State<FsScope>) -> Result<String, FsError> {
    let root = scope.root()?;
    Ok(root.to_string_lossy().into_owned())
}

#[tauri::command]
fn fs_set_root(scope: State<FsScope>, path: String) -> Result<String, FsError> {
    let candidate = PathBuf::from(&path);
    let canonical = fs::canonicalize(&candidate).map_err(|e| FsError::io(&path, &e))?;
    if !canonical.is_dir() {
        return Err(FsError {
            kind: "not-a-directory",
            message: format!("{path}: not a directory"),
        });
    }
    let mut guard = scope
        .root
        .lock()
        .map_err(|_| FsError::other("filesystem scope lock poisoned".to_string()))?;
    *guard = canonical.clone();
    Ok(canonical.to_string_lossy().into_owned())
}

#[tauri::command]
fn fs_stat(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
    picker: Option<bool>,
) -> Result<FsStat, FsError> {
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path).map_err(|e| {
        // A failed scope check (including a dangling link) is never proof of absence.
        if picker == Some(true) && e.kind == "not-found" { FsError { kind: "unavailable", message: "picker path unavailable".into() } } else { e }
    })?;
    let meta = fs::metadata(&target).map_err(|e| FsError::io(&path, &e))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "/".to_string());

    Ok(FsStat {
        identity: picker.filter(|v| *v).map(|_| {
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                format!("{}:{}:{}:{}", meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
            }
            #[cfg(not(unix))]
            { format!("{:?}:{:?}", meta.created().ok(), meta.modified().ok()) }
        }),
        name,
        kind: file_kind(&meta),
        size: meta.len(),
        readonly: meta.permissions().readonly(),
        modified_ms,
    })
}

// First collect only names. Never stat or open a child before the count gate.
fn picker_entries(names: impl Iterator<Item = io::Result<std::ffi::OsString>>) -> Result<Vec<FsEntry>, FsError> {
    let mut items = Vec::new();
    for name in names {
        if items.len() == 256 { return Err(FsError::other("picker directory too large".into())); }
        let name = name.map_err(|e| FsError::io("picker", &e))?.into_string()
            .map_err(|_| FsError::other("invalid picker filename".into()))?;
        if name.is_empty() || name.len() > 255 || name.chars().any(|ch| ch.is_ascii_control() || ch == '/' || ch == '\\') {
            return Err(FsError::other("invalid picker filename".into()));
        }
        items.push(FsEntry { name, kind: "other", size: 0 });
    }
    Ok(items)
}

fn picker_directory(root: &Path, path: &str, entries: fs::ReadDir) -> Result<Vec<FsEntry>, FsError> {
    let mut items = picker_entries(entries.map(|item| item.map(|entry| entry.file_name())))?;
    for item in &mut items {
        let rel = format!("{}/{}", path.trim_end_matches('/'), item.name);
        match resolve_scoped_path(root, &rel) {
            Ok(child) => item.kind = file_kind(&fs::metadata(child).map_err(|e| FsError::io(&rel, &e))?),
            Err(e) if e.kind == "outside" || e.kind == "not-found" => (),
            Err(e) => return Err(e),
        }
    }
    Ok(items)
}

// Private ls snapshots contain names and kinds, never handles to file payloads.
fn ls_invalid() -> FsError { FsError::other("listing unavailable".into()) }

// Anchor Unix names with ./ before the shared resolver strips leading
// separators. A leading backslash is a literal filename byte on Unix.
fn ls_resolve(root: &Path, path: &str) -> Result<PathBuf, FsError> {
    #[cfg(unix)]
    return resolve_scoped_path(root, &format!("./{}", path.trim_start_matches('/')));
    #[cfg(not(unix))]
    resolve_scoped_path(root, path)
}

fn ls_rows(root: &Path, path: &str) -> Result<Vec<String>, FsError> {
    let target = ls_resolve(root, path)?;
    let mut rows = Vec::new();
    for entry in fs::read_dir(&target).map_err(|e| FsError::io("ls", &e))? {
        let entry = entry.map_err(|_| ls_invalid())?;
        let name = entry.file_name().into_string().map_err(|_| ls_invalid())?;
        if name.len() > 255 || name.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')) {
            return Err(ls_invalid());
        }
        let kind = match entry.file_type() {
            Ok(t) if t.is_dir() => 'd',
            Ok(t) if t.is_file() => 'f',
            Ok(t) if t.is_symlink() => {
                let relative = format!("{}/{}", path.trim_end_matches('/'), name);
                match ls_resolve(root, &relative).ok().and_then(|p| fs::metadata(p).ok()) {
                    Some(m) if m.is_dir() => 'd',
                    Some(m) if m.is_file() => 'f',
                    _ => 'x',
                }
            }
            _ => 'x',
        };
        rows.try_reserve(1).map_err(|_| ls_invalid())?;
        rows.push(format!("{kind}{name}"));
    }
    rows.sort_unstable_by(|a,b| a[1..].cmp(&b[1..]));
    Ok(rows)
}

// A final empty page terminates the ordered stream even for an empty folder.
fn ls_send(rows: &[String], mut send: impl FnMut(String) -> bool) -> Result<(), FsError> {
    let mut start = 0usize;
    let mut seq = 0usize;
    loop {
        let mut end = rows.len().min(start.saturating_add(128usize));
        loop {
            let json = serde_json::to_string(&(seq, &rows[start..end])).map_err(|_| ls_invalid())?;
            if json.len() <= 65536 {
                if !send(json) { return Err(ls_invalid()); }
                break;
            }
            if end <= start + 1 { return Err(ls_invalid()); }
            end -= 1;
        }
        if end == start { return Ok(()); }
        start = end;
        seq += 1;
    }
}

#[tauri::command]
fn fs_list(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
    webview: tauri::Webview,
    ls: Option<tauri::ipc::JavaScriptChannelId>,
    picker: Option<bool>,
) -> Result<Vec<FsEntry>, FsError> {
    if let Some(id) = ls {
        let channel: Channel<InvokeResponseBody> = id.channel_on(webview);
        if picker == Some(true) { return Err(ls_invalid()); }
        let result = (|| {
            let root = root_of(&scope, &home, disk.as_deref())?;
            let rows = ls_rows(&root, &path)?;
            ls_send(&rows, |json| {
                root_of(&scope, &home, disk.as_deref()).ok().as_ref() == Some(&root)
                    && channel.send(InvokeResponseBody::Json(json)).is_ok()
            })
        })();
        result.map_err(|e| FsError { kind: e.kind, message: "listing unavailable".into() })?;
        return Ok(Vec::new());
    }
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path)?;
    let entries = fs::read_dir(&target).map_err(|e| FsError::io(&path, &e))?;
    if picker == Some(true) {
        return picker_directory(&root, &path, entries);
    }
    let mut items = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| FsError::io(&path, &e))?;
        let meta = entry.metadata().map_err(|e| FsError::io(&path, &e))?;
        items.push(FsEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            kind: file_kind(&meta),
            size: meta.len(),
        });
    }
    items.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(items)
}

#[tauri::command]
fn fs_read_text(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
) -> Result<String, FsError> {
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::read_to_string(&target).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_write_text(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
    contents: String,
) -> Result<(), FsError> {
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::write(&target, contents).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_read_bytes(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
) -> Result<Vec<u8>, FsError> {
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::read(&target).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_write_bytes(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
    contents: Vec<u8>,
) -> Result<(), FsError> {
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::write(&target, contents).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_mkdir(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
) -> Result<(), FsError> {
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::create_dir_all(&target).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_remove(
    scope: State<FsScope>,
    home: State<HomeDisk>,
    disk: Option<String>,
    path: String,
) -> Result<(), FsError> {
    let root = root_of(&scope, &home, disk.as_deref())?;
    let target = resolve_scoped_path(&root, &path)?;
    if target == root {
        return Err(FsError::outside(
            "cannot remove filesystem root".to_string(),
        ));
    }
    let meta = fs::metadata(&target).map_err(|e| FsError::io(&path, &e))?;
    if meta.is_dir() {
        fs::remove_dir(&target).map_err(|e| FsError::io(&path, &e))
    } else {
        fs::remove_file(&target).map_err(|e| FsError::io(&path, &e))
    }
}

/// Ask for a folder for `/home` with the native dialog, and mount and remember
/// it; `None` when the dialog was closed.
///
/// The dialog blocks, so it waits here, on an async command's thread, never on
/// the main thread that draws the window. A debug build reads the folder from
/// `WDOS_HOME_PICK` when that is set, so `tools/tauri-check.mjs` can choose one
/// without a person; a release build always asks.
#[tauri::command]
async fn home_choose(
    window: tauri::Window,
    home: State<'_, HomeDisk>,
) -> Result<Option<Folder>, FsError> {
    let preset = if cfg!(debug_assertions) {
        std::env::var_os("WDOS_HOME_PICK").map(PathBuf::from)
    } else {
        None
    };
    let picked = match preset {
        Some(path) => Some(path),
        None => window
            .dialog()
            .file()
            .set_title("Choose a folder for /home")
            .set_parent(&window)
            .blocking_pick_folder()
            .map(|chosen| chosen.into_path())
            .transpose()
            .map_err(|e| FsError::other(e.to_string()))?,
    };
    let Some(path) = picked else {
        return Ok(None);
    };
    let canonical =
        fs::canonicalize(&path).map_err(|e| FsError::io(&path.display().to_string(), &e))?;
    if !canonical.is_dir() {
        return Err(FsError {
            kind: "not-a-directory",
            message: format!("{}: not a directory", path.display()),
        });
    }
    home.set(Some(canonical.clone()))?;
    Ok(Some(folder_of(&canonical)))
}

/// The folder `/home` shows, if one is mounted.
#[tauri::command]
fn home_current(home: State<HomeDisk>) -> Result<Option<Folder>, FsError> {
    Ok(home.folder()?.as_deref().map(folder_of))
}

/// Show the app's store at `/home` again: forget the folder.
#[tauri::command]
fn home_release(home: State<HomeDisk>) -> Result<(), FsError> {
    home.set(None)
}

/// Whether `url` is the console page: the app's root, which every manual page
/// links as **wdos** in its own navigation bar.
fn is_console_url(url: &tauri::Url) -> bool {
    matches!(url.path(), "/" | "/index.html")
}

/// Bring the console's window forward, the way a person expects the manual's
/// **wdos** link to work in a shell with one window and no address bar.
fn show_console(app: &tauri::AppHandle) {
    for (label, window) in app.webview_windows() {
        if label == "manual" {
            continue;
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Show the user manual in a window of its own.
///
/// The app has one window and no tabs, so the page's `target="_blank"` link to
/// the manual opens nothing there. The manual ships in the frontend (`dist/`)
/// beside the console, so a second window loads the same pages offline. One
/// already open is brought to the front instead of a second one.
///
/// The manual's own **wdos** link would load the console page into this window:
/// a second console, in a window that is meant for the manual. Navigation to
/// the console is refused there, and the console's window comes forward instead.
#[tauri::command]
async fn open_manual(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("manual") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let console = app.clone();
    tauri::WebviewWindowBuilder::new(
        &app,
        "manual",
        tauri::WebviewUrl::App("docs/manual/index.html".into()),
    )
    .title("wdos — user manual")
    .inner_size(820.0, 700.0)
    .on_navigation(move |url| {
        if is_console_url(url) {
            show_console(&console);
            return false;
        }
        true
    })
    .build()
    .map_err(|error| error.to_string())?;
    Ok(())
}

/// The next file a person opened, with `/home` pointed at its folder; `None`
/// when none waits. A file wdos does not open, or one that is not there, is
/// an error and leaves `/home` as it was; the next call takes the next file.
#[tauri::command]
fn open_next(opened: State<Opened>, home: State<HomeDisk>) -> Result<Option<OpenedFile>, FsError> {
    let Some(path) = opened.pop()? else {
        return Ok(None);
    };
    let shown = path.display().to_string();
    let kind = opened_kind(&path).ok_or_else(|| FsError {
        kind: "unsupported",
        message: format!("{shown}: wdos opens .lisp and .wdimg files"),
    })?;
    let canonical = fs::canonicalize(&path).map_err(|e| FsError::io(&shown, &e))?;
    if !canonical.is_file() {
        return Err(FsError {
            kind: "is-a-directory",
            message: format!("{shown}: not a file"),
        });
    }
    let (Some(folder), Some(file)) = (canonical.parent(), canonical.file_name()) else {
        return Err(FsError::outside(format!("{shown}: no folder holds it")));
    };
    home.set(Some(folder.to_path_buf()))?;
    Ok(Some(OpenedFile {
        folder: folder_of(folder),
        file: file.to_string_lossy().into_owned(),
        kind,
    }))
}

/// The URL a request may reach: any host, over `http` or `https` and nothing
/// else (TODO-TAURI.md, section 2, settled 2026-12-12). The page's content
/// security policy does not cover a request Rust makes, so the scheme is
/// checked here, before `reqwest` sees the URL.
fn web_url(url: &str) -> Result<reqwest::Url, HttpError> {
    let parsed = reqwest::Url::parse(url)
        .map_err(|e| HttpError::refused(format!("invalid URL {url}: {e}")))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        other => Err(HttpError::refused(format!(
            "{url}: only http and https are allowed, not {other}"
        ))),
    }
}

/// A request as `reqwest` builds it: the method, the URL (`web_url`'s
/// schemes only), the headers and the body. No timeout: each command sets
/// its own.
fn request_of(
    client: &reqwest::Client,
    request: &HttpRequest,
) -> Result<reqwest::RequestBuilder, HttpError> {
    let method_str = request.method.as_deref().unwrap_or("GET");
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|e| HttpError::refused(format!("invalid HTTP method {method_str}: {e}")))?;

    let url = web_url(&request.url)?;
    let mut builder = client.request(method, url);
    // `header` appends, so a name given twice is sent twice.
    for (name, value) in request.headers.iter().flat_map(Headers::pairs) {
        builder = builder.header(name, value);
    }
    match &request.body {
        Some(Body::Text(text)) => builder = builder.body(text.clone()),
        Some(Body::Bytes(bytes)) => builder = builder.body(bytes.clone()),
        None => {}
    }
    Ok(builder)
}

/// A response's headers in the order they came, names in lower case, a
/// header that came twice there twice: `/dev/net`'s `headers` file. A value
/// that is not UTF-8 is read as far as it is.
fn header_list(headers: &reqwest::header::HeaderMap) -> Vec<(String, String)> {
    headers
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_lowercase(),
                String::from_utf8_lossy(value.as_bytes()).into_owned(),
            )
        })
        .collect()
}

/// A response's headers, by lowercase name.
fn headers_of(response: &reqwest::Response) -> HashMap<String, String> {
    let mut headers = HashMap::new();
    for (name, value) in response.headers() {
        if let Ok(text) = value.to_str() {
            headers.insert(name.as_str().to_lowercase(), text.to_string());
        }
    }
    headers
}

#[tauri::command]
async fn http_request(
    client: State<'_, reqwest::Client>,
    request: HttpRequest,
) -> Result<HttpResponse, HttpError> {
    http_request_with(&client, request, false).await
}

#[tauri::command]
async fn http_request_no_redirect(
    client: State<'_, http_redirect::NoRedirectClient>,
    request: HttpRequest,
) -> Result<HttpResponse, HttpError> {
    http_request_with(&client.0, request, true).await
}

async fn http_request_with(
    client: &reqwest::Client,
    request: HttpRequest,
    reject_redirects: bool,
) -> Result<HttpResponse, HttpError> {
    let builder = request_of(client, &request)?
        .timeout(Duration::from_millis(request.timeout_ms.unwrap_or(30_000)));

    let response = builder
        .send()
        .await
        .map_err(|e| HttpError::of(&e, &format!("request to {} failed", request.url)))?;

    let status = response.status();
    http_redirect::check_status(status, reject_redirects)?;
    let response_headers = headers_of(&response);
    let body = response
        .text()
        .await
        .map_err(|e| HttpError::of(&e, &format!("reading {} failed", request.url)))?;

    Ok(HttpResponse {
        status: status.as_u16(),
        ok: status.is_success(),
        headers: response_headers,
        body,
    })
}

/// The requests `http_stream` is reading, by the page's id for each, so
/// `http_cancel` can stop one whose file a program closed early.
#[derive(Default)]
struct Streams {
    cancels: Mutex<HashMap<String, Arc<Notify>>>,
}

/// What a stream says on its channel besides the body's bytes, which go as
/// raw bytes, each chunk as `reqwest` hands it over.
#[derive(Serialize)]
#[serde(tag = "event", rename_all = "kebab-case")]
enum StreamEvent {
    /// The response's head: the body follows. The headers are a list of
    /// pairs, so one that came twice survives.
    Start {
        status: u16,
        ok: bool,
        headers: Vec<(String, String)>,
    },
    /// The body is all there.
    End,
    /// No more will come: `timed_out` and `message`, as `http_request` rejects.
    Failed {
        #[serde(flatten)]
        error: HttpError,
    },
}

fn say(channel: &Channel<InvokeResponseBody>, event: &StreamEvent) -> bool {
    serde_json::to_string(event)
        .ok()
        .is_some_and(|json| channel.send(InvokeResponseBody::Json(json)).is_ok())
}

/// Make the request and send its head and then its body down `channel` as
/// the body arrives. `Ok` when the body ended, or the page cancelled, or the
/// page stopped listening.
async fn stream_body(
    client: &reqwest::Client,
    request: &HttpRequest,
    channel: &Channel<InvokeResponseBody>,
    cancel: &Notify,
    reject_redirects: bool,
) -> Result<(), HttpError> {
    let builder = request_of(client, request)?;
    let head = Duration::from_millis(request.timeout_ms.unwrap_or(30_000));
    let idle = Duration::from_millis(request.idle_ms.unwrap_or(300_000));
    let waited = |what: &str| HttpError {
        timed_out: true,
        message: format!("{what} {}: no answer in time", request.url),
    };

    let mut response = tokio::select! {
        sent = tokio::time::timeout(head, builder.send()) => match sent {
            Ok(Ok(response)) => response,
            Ok(Err(e)) => return Err(HttpError::of(&e, &format!("request to {} failed", request.url))),
            Err(_) => return Err(waited("request to")),
        },
        _ = cancel.notified() => return Ok(()),
    };

    let status = response.status();
    http_redirect::check_status(status, reject_redirects)?;
    let start = StreamEvent::Start {
        status: status.as_u16(),
        ok: status.is_success(),
        headers: header_list(response.headers()),
    };
    if !say(channel, &start) {
        return Ok(());
    }

    loop {
        tokio::select! {
            chunk = tokio::time::timeout(idle, response.chunk()) => match chunk {
                Ok(Ok(Some(bytes))) => {
                    if channel.send(InvokeResponseBody::Raw(bytes.to_vec())).is_err() {
                        return Ok(());
                    }
                }
                Ok(Ok(None)) => return Ok(()),
                Ok(Err(e)) => return Err(HttpError::of(&e, &format!("reading {} failed", request.url))),
                Err(_) => return Err(waited("reading")),
            },
            _ = cancel.notified() => return Ok(()),
        }
    }
}

/// `http_request`, but the body goes down `channel` as it arrives, so a
/// program reads a local model's tokens as they come rather than once the
/// response has ended (TODO-TAURI.md, section 4). The channel carries a
/// `start` event with the head, then the body's bytes, then `end` or
/// `failed`, always in that order, so the page reads the channel alone. The
/// command itself answers once the body is over.
///
/// The head must come within `timeout_ms`, as `http_request`'s whole response
/// must; after that the body may take as long as it likes, so long as it
/// never goes quiet for `idle_ms`. `http_cancel` with the same `id` stops it.
#[tauri::command]
async fn http_stream(
    client: State<'_, reqwest::Client>,
    streams: State<'_, Streams>,
    id: String,
    request: HttpRequest,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), HttpError> {
    http_stream_with(&client, &streams, id, request, channel, false).await
}

#[tauri::command]
async fn http_stream_no_redirect(
    client: State<'_, http_redirect::NoRedirectClient>,
    streams: State<'_, Streams>,
    id: String,
    request: HttpRequest,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), HttpError> {
    http_stream_with(&client.0, &streams, id, request, channel, true).await
}

async fn http_stream_with(
    client: &reqwest::Client,
    streams: &Streams,
    id: String,
    request: HttpRequest,
    channel: Channel<InvokeResponseBody>,
    reject_redirects: bool,
) -> Result<(), HttpError> {
    let cancel = Arc::new(Notify::new());
    if let Ok(mut cancels) = streams.cancels.lock() {
        cancels.insert(id.clone(), cancel.clone());
    }
    let outcome = stream_body(client, &request, &channel, &cancel, reject_redirects).await;
    if let Ok(mut cancels) = streams.cancels.lock() {
        cancels.remove(&id);
    }
    match outcome {
        Ok(()) => say(&channel, &StreamEvent::End),
        Err(error) => say(&channel, &StreamEvent::Failed { error }),
    };
    Ok(())
}

/// Stop the stream `http_stream` is reading for `id`, if it still is.
#[tauri::command]
fn http_cancel(streams: State<Streams>, id: String) {
    if let Ok(cancels) = streams.cancels.lock() {
        if let Some(cancel) = cancels.get(&id) {
            cancel.notify_one();
        }
    }
}

/// Run `work`, which may wait on SQLite for as long as a query takes, off the
/// window's thread.
async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, sql::SqlError> + Send + 'static,
) -> Result<T, sql::SqlError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| sql::SqlError {
            kind: "failed",
            message: e.to_string(),
        })?
}

/// Open the database `name` names, in the app's data folder, as a new
/// connection for `/dev/sql` (docs/fs.md); its number.
#[tauri::command]
async fn sql_open(
    databases: State<'_, Arc<sql::Databases>>,
    name: String,
) -> Result<u64, sql::SqlError> {
    let databases = databases.inner().clone();
    off_thread(move || databases.open(&name)).await
}

/// Run one statement on connection `id` with its parameters, waiting up to
/// `busy_ms` for another connection's lock, and answer its first `rows` rows.
#[tauri::command]
async fn sql_run(
    databases: State<'_, Arc<sql::Databases>>,
    id: u64,
    sql: String,
    params: Vec<sql::Value>,
    busy_ms: u64,
    rows: usize,
) -> Result<sql::Batch, sql::SqlError> {
    let databases = databases.inner().clone();
    off_thread(move || databases.run(id, sql, params, busy_ms, rows)).await
}

/// The running statement's next `rows` rows.
#[tauri::command]
async fn sql_next(
    databases: State<'_, Arc<sql::Databases>>,
    id: u64,
    rows: usize,
) -> Result<sql::Batch, sql::SqlError> {
    let databases = databases.inner().clone();
    off_thread(move || databases.next(id, rows)).await
}

/// End the running statement, its rows unread.
#[tauri::command]
async fn sql_end(databases: State<'_, Arc<sql::Databases>>, id: u64) -> Result<(), sql::SqlError> {
    let databases = databases.inner().clone();
    off_thread(move || databases.end(id)).await
}

/// Close connection `id`, interrupting a statement still running.
#[tauri::command]
fn sql_close(databases: State<'_, Arc<sql::Databases>>, id: u64) {
    databases.close(id);
}

/// Start the program a person has allowed as `program`, with `args`, in the
/// folder `/home` is pointed at, for `/dev/proc` (docs/fs.md); its number.
///
/// The first time a name is asked for, a native dialog asks the person, and
/// `programs.json` keeps the answer. `input` is given to the program first,
/// and its standard input is closed after it when `close_input`. A debug build
/// answers the dialog from `WDOS_PROC_ASK` (`allow` or `deny`) when that is
/// set, so `tools/tauri-check.mjs` needs no person; a release build always
/// asks.
#[tauri::command]
async fn proc_start(
    window: tauri::Window,
    programs: State<'_, Arc<proc::Programs>>,
    runs: State<'_, Arc<proc::Runs>>,
    home: State<'_, HomeDisk>,
    program: String,
    args: Vec<String>,
    input: Vec<u8>,
    close_input: bool,
) -> Result<u64, proc::ProcError> {
    let folder = home
        .folder()
        .map_err(|e| proc::ProcError::new("failed", e.message))?
        .ok_or_else(|| {
            proc::ProcError::new(
                "folder",
                "/home is the app's own store, not a folder on disk; point it at one (host+O) to run programs there"
                    .to_string(),
            )
        })?;
    let preset = if cfg!(debug_assertions) {
        std::env::var("WDOS_PROC_ASK").ok()
    } else {
        None
    };
    let programs = programs.inner().clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        let path_var = std::env::var("PATH").unwrap_or_default();
        let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        programs.decide(&program, &path_var, &pathext, |name, path| match preset.as_deref() {
            Some(answer) => answer == "allow",
            None => window
                .dialog()
                .message(format!(
                    "A program in wdos asks to run {name}:\n\n{}\n\nIt would run with your own rights, starting in the folder /home shows. wdos asks once for each program, and keeps your answer in programs.json.",
                    path.display()
                ))
                .title(format!("Allow wdos to run {name}?"))
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Allow".to_string(),
                    "Don't allow".to_string(),
                ))
                .parent(&window)
                .blocking_show(),
        })
    })
    .await
    .map_err(|e| proc::ProcError::new("failed", e.to_string()))??;
    runs.start(&path, &args, &folder, input, close_input)
}

/// Write `bytes` to run `id`'s standard input, waiting while it does not read.
#[tauri::command]
async fn proc_write(
    runs: State<'_, Arc<proc::Runs>>,
    id: u64,
    bytes: Vec<u8>,
) -> Result<(), proc::ProcError> {
    runs.write(id, &bytes).await
}

/// Close run `id`'s standard input, so the program reads end of file.
#[tauri::command]
async fn proc_close_input(runs: State<'_, Arc<proc::Runs>>, id: u64) -> Result<(), proc::ProcError> {
    runs.close_input(id).await
}

/// Up to `max` bytes of run `id`'s `stream`, as raw bytes, once there are any;
/// none at its end.
#[tauri::command]
async fn proc_read(
    runs: State<'_, Arc<proc::Runs>>,
    id: u64,
    stream: proc::Stream,
    max: usize,
) -> Result<tauri::ipc::Response, proc::ProcError> {
    Ok(tauri::ipc::Response::new(runs.read(id, stream, max).await?))
}

/// How run `id` stands: running, exited with a code, or killed.
#[tauri::command]
fn proc_status(runs: State<'_, Arc<proc::Runs>>, id: u64) -> Result<proc::Status, proc::ProcError> {
    runs.status(id)
}

/// How run `id` stands once its program has ended, waiting until it has.
#[tauri::command]
async fn proc_wait(runs: State<'_, Arc<proc::Runs>>, id: u64) -> Result<proc::Status, proc::ProcError> {
    runs.wait(id).await
}

/// Kill run `id`'s program and what it started, keeping the run to read.
#[tauri::command]
fn proc_kill(runs: State<'_, Arc<proc::Runs>>, id: u64) -> Result<(), proc::ProcError> {
    runs.kill(id)
}

/// Let run `id` go, killing its program if it still runs.
#[tauri::command]
fn proc_close(runs: State<'_, Arc<proc::Runs>>, id: u64) {
    runs.close(id);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http_client = reqwest::Client::builder()
        .build()
        .expect("failed to build HTTP client");
    let no_redirect_client = http_redirect::NoRedirectClient::new()
        .expect("failed to build no-redirect HTTP client");

    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let launched = opened_paths(std::env::args().skip(1), &cwd);

    tauri::Builder::default()
        // First, so a second launch hands its files over before anything else
        // of it starts, and exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = opened_paths(argv.into_iter().skip(1), Path::new(&cwd));
            if !paths.is_empty() {
                if let Some(opened) = app.try_state::<Opened>() {
                    opened.push(paths);
                }
                let _ = app.emit("wdos://opened", ());
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(Opened {
            queue: Mutex::new(launched.into()),
        })
        .manage(FsScope::new())
        .manage(http_client)
        .manage(no_redirect_client)
        .manage(Streams::default())
        .manage(Arc::new(clipboard::Bridge::default()))
        .manage(audio_sleep::Bridge::new())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Arc<audio_sleep::Bridge>>().close();
                // Nothing a session started outlives its window.
                if let Some(runs) = window.try_state::<Arc<proc::Runs>>() {
                    runs.close_all();
                }
            }
        })
        .setup(|app| {
            audio_sleep::start(app.handle().clone(), app.state::<Arc<audio_sleep::Bridge>>().inner().clone());
            let remembered = app
                .path()
                .app_config_dir()
                .ok()
                .map(|dir| dir.join("disks.json"));
            app.manage(HomeDisk::load(remembered));
            // `/dev/sql`'s databases are in the app's data folder. A debug
            // build takes the folder from `WDOS_SQL_DIR` when that is set, so
            // `tools/tauri-check.mjs` leaves nothing in a person's own; a
            // release build always uses the app's.
            let preset = if cfg!(debug_assertions) {
                std::env::var_os("WDOS_SQL_DIR").map(PathBuf::from)
            } else {
                None
            };
            let databases = match preset {
                Some(folder) => folder,
                None => app.path().app_data_dir()?.join("sql"),
            };
            app.manage(Arc::new(sql::Databases::new(databases)));
            // `/dev/proc`'s allowed programs are in `programs.json` beside
            // `disks.json`. A debug build takes its folder from
            // `WDOS_PROC_DIR` when that is set, as it does `WDOS_SQL_DIR`.
            let preset = if cfg!(debug_assertions) {
                std::env::var_os("WDOS_PROC_DIR").map(PathBuf::from)
            } else {
                None
            };
            let config = match preset {
                Some(folder) => folder,
                None => app.path().app_config_dir()?,
            };
            app.manage(Arc::new(proc::Programs::new(config.join("programs.json"))));
            app.manage(Arc::new(proc::Runs::default()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            host_info,
            clipboard_read_text,
            clipboard_write_text,
            audio_sleep_snapshot,
            audio_sleep_ack,
            fs_get_root,
            fs_set_root,
            fs_stat,
            fs_list,
            fs_read_text,
            fs_write_text,
            fs_read_bytes,
            fs_write_bytes,
            fs_mkdir,
            fs_remove,
            home_choose,
            home_current,
            home_release,
            open_manual,
            open_next,
            http_request,
            http_request_no_redirect,
            http_stream,
            http_stream_no_redirect,
            http_cancel,
            sql_open,
            sql_run,
            sql_next,
            sql_end,
            sql_close,
            proc_start,
            proc_write,
            proc_close_input,
            proc_read,
            proc_status,
            proc_wait,
            proc_kill,
            proc_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{
        folder_of, header_list, is_console_url, opened_kind, opened_paths, picker_directory, picker_entries, request_of,
        resolve_scoped_path, root_of, web_url, FsError, FsScope, HomeDisk, HttpRequest,
    };
    use std::fs;
    use std::io;
    use std::path::Path;
    use std::path::PathBuf;

    #[test]
    fn home_metadata_preserves_native_path_and_compatible_name() {
        let path = std::env::temp_dir().join("wdos-東京");
        let folder = serde_json::to_value(folder_of(&path)).unwrap();
        assert_eq!(folder["name"], "wdos-東京");
        assert_eq!(folder["path"], path.to_string_lossy().as_ref());
    }

    /// What `request_of` builds from a request as the page sends it.
    fn built(json: &str) -> reqwest::Request {
        let request: HttpRequest = serde_json::from_str(json).unwrap();
        request_of(&reqwest::Client::new(), &request)
            .ok()
            .unwrap()
            .build()
            .unwrap()
    }

    /// `/dev/net`'s `ctl` sends headers as a list, which keeps their order
    /// and a name given twice, and `postbody` sends bytes; a map and text,
    /// as before, still work.
    #[test]
    fn a_request_carries_its_method_headers_and_body() {
        let listed = built(
            r#"{"url":"http://localhost:11434/api/generate","method":"PATCH",
                "headers":[["content-type","application/json"],["x-trace","a"],["x-trace","b"]],
                "body":[123,34,255,125]}"#,
        );
        assert_eq!(listed.method().as_str(), "PATCH");
        let traces: Vec<_> = listed
            .headers()
            .get_all("x-trace")
            .iter()
            .map(|v| v.to_str().unwrap())
            .collect();
        assert_eq!(traces, ["a", "b"]);
        assert_eq!(listed.headers()["content-type"], "application/json");
        assert_eq!(
            listed.body().and_then(reqwest::Body::as_bytes),
            Some(&[123u8, 34, 255, 125][..])
        );

        let mapped = built(
            r#"{"url":"https://example.com/","headers":{"accept":"text/plain"},"body":"hi"}"#,
        );
        assert_eq!(mapped.method().as_str(), "GET");
        assert_eq!(mapped.headers()["accept"], "text/plain");
        assert_eq!(
            mapped.body().and_then(reqwest::Body::as_bytes),
            Some(&b"hi"[..])
        );
    }

    /// The headers a stream's start event answers: in order, names in lower
    /// case, one that came twice there twice.
    #[test]
    fn response_headers_are_a_list() {
        use reqwest::header::{HeaderMap, HeaderValue};
        let mut headers = HeaderMap::new();
        headers.append("Content-Type", HeaderValue::from_static("application/json"));
        headers.append("Set-Cookie", HeaderValue::from_static("a=1"));
        headers.append("Set-Cookie", HeaderValue::from_static("b=2"));
        let list = header_list(&headers);
        assert_eq!(
            list,
            [
                ("content-type".to_string(), "application/json".to_string()),
                ("set-cookie".to_string(), "a=1".to_string()),
                ("set-cookie".to_string(), "b=2".to_string()),
            ]
        );
    }

    fn make_temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wdos-fs-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub/hello.txt"), "hi").unwrap();
        fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn ls_pages_are_sorted_and_bounded_on_the_wire() {
        let root = make_temp_root("ls-pages");
        for i in 0..1024 { fs::write(root.join(format!("entry-{i:04}")), b"").unwrap(); }
        let rows = super::ls_rows(&root, "").unwrap();
        assert_eq!(rows.len(), 1025);
        assert_eq!(rows.last().unwrap(), "dsub");
        assert!(super::ls_rows(&root, "sub/hello.txt").is_err());
        for names in [rows, (0..257).map(|i| {
            let mut row = String::from("f");
            for bit in 0..255 { row.push(if bit < 9 && (i & (1 << bit)) != 0 { '"' } else { '\\' }); }
            row
        }).collect()] {
            let mut all = Vec::<String>::new();
            let mut index = 0;
            super::ls_send(&names, |json| {
                assert!(json.len() <= 65536);
                let (seq, page): (usize, Vec<String>) = serde_json::from_str(&json).unwrap();
                assert_eq!(seq, index);
                if names.len() == 257 && seq == 0 { assert!(page.len() < 128); }
                assert!(page.len() <= 128);
                index += 1;
                all.extend(page);
                true
            }).unwrap();
            assert_eq!(all, names);
            assert!(super::ls_send(&names, |_| false).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn ls_scoped_names_and_links() {
        use std::os::unix::{ffi::OsStringExt, fs::symlink};
        let root = make_temp_root("ls-links");
        symlink(root.join("sub"), root.join("inside")).unwrap();
        symlink(root.parent().unwrap(), root.join("outside")).unwrap();
        symlink(root.join("absent"), root.join("broken")).unwrap();
        assert_eq!(super::ls_rows(&root, "").unwrap(), vec!["xbroken", "dinside", "xoutside", "dsub"]);
        assert!(super::ls_rows(&root, "outside").is_err());
        fs::create_dir(root.join(r"\sub")).unwrap();
        assert!(super::ls_rows(&root, r"\sub").unwrap().is_empty());
        symlink(root.join("sub"), root.join(r"\alias")).unwrap();
        assert!(super::ls_rows(&root, "").unwrap().contains(&String::from(r"d\alias")));
        for name in [std::ffi::OsString::from_vec(vec![0xff]), std::ffi::OsString::from("a\nb")] {
            let file = root.join(name);
            fs::write(&file, b"").unwrap();
            assert!(super::ls_rows(&root, "").is_err());
            fs::remove_file(file).unwrap();
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn picker_stops_at_257_without_touching_more_entries() {
        let mut seen = 0;
        let names = (0..300).map(|n| { seen += 1; Ok(std::ffi::OsString::from(n.to_string())) });
        assert!(picker_entries(names).is_err());
        assert_eq!(seen, 257);
        let root = make_temp_root("picker");
        for i in 0..255 { fs::write(root.join(i.to_string()), b"").unwrap(); }
        let list = || fs::read_dir(&root).unwrap().map(|r| r.map(|e| e.file_name()));
        assert_eq!(picker_entries(list()).unwrap().len(), 256);
        fs::write(root.join("extra"), b"").unwrap();
        assert!(picker_entries(list()).is_err());
        assert_eq!(list().count(), 257);
        assert!(picker_entries(std::iter::once(Err(io::ErrorKind::PermissionDenied.into()))).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            assert!(picker_entries(std::iter::once(Ok(std::ffi::OsString::from_vec(vec![255])))).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn resolves_relative_and_leading_slash_paths() {
        let root = make_temp_root("relative");
        assert_eq!(resolve_scoped_path(&root, "").unwrap(), root);
        assert_eq!(resolve_scoped_path(&root, "/").unwrap(), root);
        assert_eq!(
            resolve_scoped_path(&root, "/sub/hello.txt").unwrap(),
            root.join("sub/hello.txt")
        );
        assert_eq!(
            resolve_scoped_path(&root, "sub/../sub/hello.txt").unwrap(),
            root.join("sub/hello.txt")
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_parent_escape() {
        let root = make_temp_root("escape");
        assert!(resolve_scoped_path(&root, "..").is_err());
        assert!(resolve_scoped_path(&root, "sub/../../outside").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn allows_new_file_inside_root() {
        let root = make_temp_root("newfile");
        let resolved = resolve_scoped_path(&root, "sub/new.txt").unwrap();
        assert_eq!(resolved, root.join("sub/new.txt"));
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn scoped_paths_reject_existing_and_dangling_outside_symlinks() {
        use std::os::unix::fs::symlink;
        let root = make_temp_root("symlink-root");
        let outside = make_temp_root("symlink-outside");
        symlink(outside.join("sub/hello.txt"), root.join("existing")).unwrap();
        symlink(outside.join("new.txt"), root.join("dangling")).unwrap();
        symlink(outside.join("missing-dir"), root.join("dangling-dir")).unwrap();
        assert!(resolve_scoped_path(&root, "existing").is_err());
        assert!(resolve_scoped_path(&root, "dangling").is_err());
        assert!(resolve_scoped_path(&root, "dangling-dir/new.txt").is_err());
        assert!(!outside.join("new.txt").exists());
        symlink(root.join("sub"), root.join("inside")).unwrap();
        let entries = picker_directory(&root, "", fs::read_dir(&root).unwrap()).unwrap();
        for name in ["existing", "dangling", "dangling-dir"] {
            assert_eq!(entries.iter().find(|e| e.name == name).unwrap().kind, "other");
        }
        assert_eq!(entries.iter().find(|e| e.name == "inside").unwrap().kind, "dir");
        assert_eq!(
            resolve_scoped_path(&root, "inside/hello.txt").unwrap(),
            root.join("sub/hello.txt")
        );
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    /// `/home` is its own disk: no folder is `not-found`, a chosen folder is
    /// remembered across a launch, a folder that went away is forgotten, and
    /// the host root is untouched throughout.
    #[test]
    fn home_is_a_second_remembered_root() {
        let root = make_temp_root("home");
        let remembered = root.join("config/disks.json");
        let scope = FsScope {
            root: std::sync::Mutex::new(root.join("sub")),
        };

        let home = HomeDisk::load(Some(remembered.clone()));
        assert_eq!(
            root_of(&scope, &home, Some("home")).unwrap_err().kind,
            "not-found"
        );
        assert_eq!(
            root_of(&scope, &home, Some("floppy")).unwrap_err().kind,
            "outside"
        );

        home.set(Some(root.clone())).unwrap();
        assert_eq!(root_of(&scope, &home, Some("home")).unwrap(), root);
        assert_eq!(root_of(&scope, &home, None).unwrap(), root.join("sub"));

        let again = HomeDisk::load(Some(remembered.clone()));
        assert_eq!(again.folder().unwrap(), Some(root.clone()));

        again.set(None).unwrap();
        assert_eq!(
            HomeDisk::load(Some(remembered.clone())).folder().unwrap(),
            None
        );

        let gone = root.join("gone");
        fs::create_dir(&gone).unwrap();
        again.set(Some(gone.clone())).unwrap();
        fs::remove_dir(&gone).unwrap();
        assert_eq!(HomeDisk::load(Some(remembered)).folder().unwrap(), None);

        assert_eq!(HomeDisk::load(None).folder().unwrap(), None);
        let _ = fs::remove_dir_all(&root);
    }

    /// A launch's files are its arguments, options left out, made absolute
    /// against the folder it was made in; each is a source or an image by its
    /// extension, in any case.
    #[test]
    fn a_launch_opens_its_files() {
        let cwd = std::env::temp_dir();
        let absolute = cwd.join("elsewhere").join("game.lisp");
        let paths = opened_paths(
            [
                "script.lisp".to_string(),
                "--flag".to_string(),
                String::new(),
                absolute.display().to_string(),
            ],
            &cwd,
        );
        assert_eq!(paths, vec![cwd.join("script.lisp"), absolute]);
        assert_eq!(opened_kind(Path::new("a/b.lisp")), Some("source"));
        assert_eq!(opened_kind(Path::new("SESSION.WDIMG")), Some("image"));
        assert_eq!(opened_kind(Path::new("old.img")), Some("image"));
        assert_eq!(opened_kind(Path::new("notes.txt")), None);
        assert_eq!(opened_kind(Path::new("README")), None);
    }

    /// Any host over http or https, and no other scheme.
    #[test]
    fn requests_reach_only_http_and_https() {
        assert!(web_url("https://example.com/").is_ok());
        assert!(web_url("http://127.0.0.1:11434/api/tags").is_ok());
        for refused in [
            "file:///C:/Windows/win.ini",
            "ftp://example.com/",
            "data:text/plain,hi",
            "example.com",
        ] {
            let error = web_url(refused).unwrap_err();
            assert!(!error.timed_out, "{refused}");
        }
    }

    /// The manual's **wdos** link points at the console, and only that link:
    /// the manual's own pages are left to the manual window.
    #[test]
    fn the_manual_s_wdos_link_is_the_console() {
        for console in [
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "http://127.0.0.1:1430/",
            "http://127.0.0.1:1430/index.html",
        ] {
            assert!(is_console_url(&tauri::Url::parse(console).unwrap()), "{console}");
        }
        for manual in [
            "tauri://localhost/docs/manual/index.html",
            "tauri://localhost/docs/manual/02-the-prompt.html",
            "http://127.0.0.1:1430/docs/manual/index.html",
        ] {
            assert!(!is_console_url(&tauri::Url::parse(manual).unwrap()), "{manual}");
        }
    }

    /// The page reads a failure's kind, never its words, which differ on
    /// Windows: a missing file must be `not-found` wherever this runs.
    #[test]
    fn reports_failures_by_kind() {
        let root = make_temp_root("kinds");
        fs::write(root.join("file.txt"), "x").unwrap();
        let kind =
            |path: &str, result: io::Result<()>| FsError::io(path, &result.unwrap_err()).kind;
        assert_eq!(
            kind("nope.txt", fs::metadata(root.join("nope.txt")).map(|_| ())),
            "not-found"
        );
        assert_eq!(
            kind("nope/", fs::read_dir(root.join("nope")).map(|_| ())),
            "not-found"
        );
        assert_eq!(
            kind("file.txt/", fs::read_dir(root.join("file.txt")).map(|_| ())),
            "not-a-directory"
        );
        assert_eq!(kind("sub", fs::create_dir(root.join("sub"))), "exists");
        assert_eq!(
            resolve_scoped_path(&root, "..").unwrap_err().kind,
            "outside"
        );
        let _ = fs::remove_dir_all(&root);
    }
}
