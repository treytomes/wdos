use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};
use tauri::State;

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
    name: String,
    kind: &'static str,
    size: u64,
    readonly: bool,
    modified_ms: Option<u64>,
}

#[derive(Deserialize)]
struct HttpRequest {
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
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

    if joined.exists() {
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
    while !ancestor.exists() {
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
fn fs_stat(scope: State<FsScope>, path: String) -> Result<FsStat, FsError> {
    let root = scope.root()?;
    let target = resolve_scoped_path(&root, &path)?;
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
        name,
        kind: file_kind(&meta),
        size: meta.len(),
        readonly: meta.permissions().readonly(),
        modified_ms,
    })
}

#[tauri::command]
fn fs_list(scope: State<FsScope>, path: String) -> Result<Vec<FsEntry>, FsError> {
    let root = scope.root()?;
    let target = resolve_scoped_path(&root, &path)?;
    let entries = fs::read_dir(&target).map_err(|e| FsError::io(&path, &e))?;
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
fn fs_read_text(scope: State<FsScope>, path: String) -> Result<String, FsError> {
    let root = scope.root()?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::read_to_string(&target).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_write_text(scope: State<FsScope>, path: String, contents: String) -> Result<(), FsError> {
    let root = scope.root()?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::write(&target, contents).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_read_bytes(scope: State<FsScope>, path: String) -> Result<Vec<u8>, FsError> {
    let root = scope.root()?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::read(&target).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_write_bytes(scope: State<FsScope>, path: String, contents: Vec<u8>) -> Result<(), FsError> {
    let root = scope.root()?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::write(&target, contents).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_mkdir(scope: State<FsScope>, path: String) -> Result<(), FsError> {
    let root = scope.root()?;
    let target = resolve_scoped_path(&root, &path)?;
    fs::create_dir_all(&target).map_err(|e| FsError::io(&path, &e))
}

#[tauri::command]
fn fs_remove(scope: State<FsScope>, path: String) -> Result<(), FsError> {
    let root = scope.root()?;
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

#[tauri::command]
async fn http_request(
    client: State<'_, reqwest::Client>,
    request: HttpRequest,
) -> Result<HttpResponse, HttpError> {
    let method_str = request.method.as_deref().unwrap_or("GET");
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|e| HttpError::refused(format!("invalid HTTP method {method_str}: {e}")))?;

    let url = web_url(&request.url)?;
    let mut builder = client
        .request(method, url)
        .timeout(Duration::from_millis(request.timeout_ms.unwrap_or(30_000)));

    if let Some(headers) = request.headers {
        for (name, value) in headers {
            builder = builder.header(&name, &value);
        }
    }

    if let Some(body) = request.body {
        builder = builder.body(body);
    }

    let response = builder
        .send()
        .await
        .map_err(|e| HttpError::of(&e, &format!("request to {} failed", request.url)))?;

    let status = response.status();
    let mut response_headers = HashMap::new();
    for (name, value) in response.headers() {
        if let Ok(text) = value.to_str() {
            response_headers.insert(name.as_str().to_lowercase(), text.to_string());
        }
    }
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http_client = reqwest::Client::builder()
        .build()
        .expect("failed to build HTTP client");

    tauri::Builder::default()
        .manage(FsScope::new())
        .manage(http_client)
        .invoke_handler(tauri::generate_handler![
            host_info,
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
            http_request,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{resolve_scoped_path, web_url, FsError};
    use std::fs;
    use std::io;
    use std::path::PathBuf;

    fn make_temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wdos-fs-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub/hello.txt"), "hi").unwrap();
        fs::canonicalize(dir).unwrap()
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
