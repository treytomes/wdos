//! `/dev/sql`'s bridge (docs/fs.md, "The database device: `/dev/sql`";
//! TODO-TAURI.md, section 4): SQLite, through `rusqlite` with its own SQLite
//! built in, for the page's device.
//!
//! A database is a name, never a path: `notes` is `notes.db` in the folder
//! `Databases` was made with, the app's data folder, so nothing else on the
//! computer is reachable through it. Each connection lives on a thread of its
//! own, because a statement whose rows are read a batch at a time holds its
//! connection borrowed between batches, and the commands reach it over a
//! channel. Dropping a connection's sender ends its thread, which closes the
//! connection, and SQLite rolls back a transaction left open.
//!
//! Values cross the JSON bridge tagged with their type, an integer and a real
//! as their digits, so a 64-bit integer arrives exact where a JavaScript
//! number would round it. The device writes and reads the Lisp notation; this
//! side knows nothing of Lisp.

use rusqlite::types::{Value as Sqlite, ValueRef};
use rusqlite::{Connection, ErrorCode, InterruptHandle, Rows};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

/// One value of a row or a parameter, tagged with its type. In JSON an
/// integer is `{"int":"12"}`, a real `{"real":"1.5"}` (or `"inf"`, `"-inf"`),
/// text `{"text":"ada"}`, a blob `{"blob":[0,255]}`, and NULL `"null"`.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Value {
    Null,
    Int(String),
    Real(String),
    Text(String),
    Blob(Vec<u8>),
}

impl Value {
    fn of(value: ValueRef<'_>) -> Self {
        match value {
            ValueRef::Null => Self::Null,
            ValueRef::Integer(i) => Self::Int(i.to_string()),
            ValueRef::Real(f) => Self::Real(f.to_string()),
            ValueRef::Text(bytes) => Self::Text(String::from_utf8_lossy(bytes).into_owned()),
            ValueRef::Blob(bytes) => Self::Blob(bytes.to_vec()),
        }
    }

    /// The value to bind, or why it cannot be.
    fn bound(&self) -> Result<Sqlite, SqlError> {
        Ok(match self {
            Self::Null => Sqlite::Null,
            Self::Int(digits) => Sqlite::Integer(
                digits
                    .parse()
                    .map_err(|_| SqlError::failed(format!("{digits} does not fit an INTEGER")))?,
            ),
            Self::Real(digits) => {
                let f: f64 = digits
                    .parse()
                    .map_err(|_| SqlError::failed(format!("{digits} is not a REAL")))?;
                if f.is_nan() {
                    return Err(SqlError::failed("a NaN is not a REAL".to_string()));
                }
                Sqlite::Real(f)
            }
            Self::Text(text) => Sqlite::Text(text.clone()),
            Self::Blob(bytes) => Sqlite::Blob(bytes.clone()),
        })
    }
}

/// What the page reads a failure by: `failed` for the statement's own reason
/// (SQL that does not parse, a constraint broken), `busy` when another
/// connection held its lock past the timeout, `interrupted` when the
/// connection was closed under it, `gone` for a connection that is not open.
/// The message is SQLite's words, or ours, for a person to read.
#[derive(Debug, PartialEq, Serialize)]
pub struct SqlError {
    pub kind: &'static str,
    pub message: String,
}

impl SqlError {
    fn failed(message: String) -> Self {
        Self {
            kind: "failed",
            message,
        }
    }

    fn gone() -> Self {
        Self {
            kind: "gone",
            message: "the connection is closed".to_string(),
        }
    }
}

impl From<rusqlite::Error> for SqlError {
    fn from(error: rusqlite::Error) -> Self {
        let kind = match error.sqlite_error_code() {
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => "busy",
            Some(ErrorCode::OperationInterrupted) => "interrupted",
            _ => "failed",
        };
        let message = match error {
            rusqlite::Error::Empty => "no statement".to_string(),
            rusqlite::Error::MultipleStatement => "more than one statement".to_string(),
            rusqlite::Error::SqliteFailure(_, Some(words)) => words,
            // SQLite's words, without the SQL and offset rusqlite adds: the
            // program has its SQL.
            rusqlite::Error::SqlInputError { msg, .. } => msg,
            other => other.to_string(),
        };
        Self { kind, message }
    }
}

/// A statement's rows, a batch of them. `columns` and the counts are the
/// statement's; `done` says no rows are left, and the statement is over.
/// `changes` is the rows the statement and its triggers inserted, updated or
/// deleted so far, and `rowid` the connection's last inserted row id.
#[derive(Debug, PartialEq, Serialize)]
pub struct Batch {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub done: bool,
    pub changes: u64,
    pub rowid: i64,
}

type Reply<T> = mpsc::Sender<Result<T, SqlError>>;

/// What a connection's thread is asked.
enum Ask {
    /// Prepare `sql`, bind `params`, and step up to `rows` rows (at least one
    /// step, so a statement that changes rows has changed them).
    Run {
        sql: String,
        params: Vec<Value>,
        busy_ms: u64,
        rows: usize,
        reply: Reply<Batch>,
    },
    /// The running statement's next rows.
    Next { rows: usize, reply: Reply<Batch> },
    /// End the running statement, its rows unread.
    End { reply: Reply<()> },
}

struct Connected {
    asks: mpsc::Sender<Ask>,
    interrupt: Arc<InterruptHandle>,
}

/// The open connections, by number, and the folder their databases are in.
pub struct Databases {
    folder: PathBuf,
    next: Mutex<u64>,
    open: Mutex<HashMap<u64, Arc<Connected>>>,
}

/// The file a database name names, folded to lower case, or why it is no name.
fn file_of(name: &str) -> Result<String, SqlError> {
    let valid = (1..=64).contains(&name.len())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if valid {
        Ok(format!("{}.db", name.to_ascii_lowercase()))
    } else {
        Err(SqlError::failed(format!(
            "{name}: a database's name is 1 to 64 letters, digits, - and _"
        )))
    }
}

/// Up to `n` of `rows`, at least one step; whether they were the last.
fn take(rows: &mut Rows<'_>, n: usize) -> Result<(Vec<Vec<Value>>, bool), SqlError> {
    let mut out = Vec::new();
    while out.len() < n.max(1) {
        match rows.next()? {
            None => return Ok((out, true)),
            Some(row) => {
                let count = row.as_ref().column_count();
                let mut values = Vec::with_capacity(count);
                for i in 0..count {
                    values.push(Value::of(row.get_ref(i)?));
                }
                out.push(values);
            }
        }
    }
    Ok((out, false))
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// A connection's thread: one statement at a time, its rows kept between
/// asks, until the sender is dropped.
fn serve(conn: Connection, asks: mpsc::Receiver<Ask>) {
    while let Ok(ask) = asks.recv() {
        match ask {
            Ask::Run {
                sql,
                params,
                busy_ms,
                rows,
                reply,
            } => {
                let _ = conn.busy_timeout(Duration::from_millis(busy_ms));
                let before = conn.total_changes();
                let batch = |done, rows| Batch {
                    columns: Vec::new(),
                    rows,
                    done,
                    changes: conn.total_changes() - before,
                    rowid: conn.last_insert_rowid(),
                };
                let mut stmt = match conn.prepare(&sql) {
                    Ok(stmt) => stmt,
                    Err(e) => {
                        let _ = reply.send(Err(e.into()));
                        continue;
                    }
                };
                let wanted = stmt.parameter_count();
                if wanted != params.len() {
                    let given = params.len();
                    let _ = reply.send(Err(SqlError::failed(format!(
                        "the statement takes {}, and {given} {} given",
                        plural(wanted, "parameter", "parameters"),
                        if given == 1 { "was" } else { "were" }
                    ))));
                    continue;
                }
                let bound = params.iter().enumerate().try_for_each(|(i, p)| {
                    stmt.raw_bind_parameter(i + 1, p.bound()?)
                        .map_err(SqlError::from)
                });
                if let Err(e) = bound {
                    let _ = reply.send(Err(e));
                    continue;
                }
                let columns: Vec<String> = stmt.column_names().map(str::to_string).collect();
                let mut stepping = stmt.raw_query();
                match take(&mut stepping, rows) {
                    Err(e) => {
                        let _ = reply.send(Err(e));
                        continue;
                    }
                    Ok((first, done)) => {
                        let _ = reply.send(Ok(Batch {
                            columns,
                            ..batch(done, first)
                        }));
                        if done {
                            continue;
                        }
                    }
                }
                loop {
                    match asks.recv() {
                        Ok(Ask::Next { rows, reply }) => {
                            let taken = take(&mut stepping, rows);
                            let over = !matches!(taken, Ok((_, false)));
                            let _ = reply.send(taken.map(|(rows, done)| batch(done, rows)));
                            if over {
                                break;
                            }
                        }
                        Ok(Ask::End { reply }) => {
                            let _ = reply.send(Ok(()));
                            break;
                        }
                        Ok(Ask::Run { reply, .. }) => {
                            let _ = reply.send(Err(SqlError::failed(
                                "a statement is still running".to_string(),
                            )));
                        }
                        Err(_) => return,
                    }
                }
            }
            Ask::Next { reply, .. } => {
                let _ = reply.send(Err(SqlError::failed("no statement is running".to_string())));
            }
            Ask::End { reply } => {
                let _ = reply.send(Ok(()));
            }
        }
    }
}

impl Databases {
    pub fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            next: Mutex::new(0),
            open: Mutex::new(HashMap::new()),
        }
    }

    fn connected(&self, id: u64) -> Result<Arc<Connected>, SqlError> {
        self.open
            .lock()
            .ok()
            .and_then(|open| open.get(&id).cloned())
            .ok_or_else(SqlError::gone)
    }

    /// Ask a connection's thread, and wait for its answer.
    fn ask<T>(&self, id: u64, ask: impl FnOnce(Reply<T>) -> Ask) -> Result<T, SqlError> {
        let connected = self.connected(id)?;
        let (reply, answer) = mpsc::channel();
        connected
            .asks
            .send(ask(reply))
            .map_err(|_| SqlError::gone())?;
        answer.recv().map_err(|_| SqlError::gone())?
    }

    /// Open the database `name` names, in WAL mode, as a new connection; its
    /// number.
    pub fn open(&self, name: &str) -> Result<u64, SqlError> {
        let file = file_of(name)?;
        fs::create_dir_all(&self.folder)
            .map_err(|e| SqlError::failed(format!("{}: {e}", self.folder.display())))?;
        let conn = Connection::open(self.folder.join(file))?;
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
        let interrupt = Arc::new(conn.get_interrupt_handle());
        let (asks, taken) = mpsc::channel();
        thread::Builder::new()
            .name(format!("sql {name}"))
            .spawn(move || serve(conn, taken))
            .map_err(|e| SqlError::failed(e.to_string()))?;
        let id = {
            let mut next = self.next.lock().map_err(|_| SqlError::gone())?;
            *next += 1;
            *next
        };
        self.open
            .lock()
            .map_err(|_| SqlError::gone())?
            .insert(id, Arc::new(Connected { asks, interrupt }));
        Ok(id)
    }

    /// Run one statement with its parameters, and its first rows.
    pub fn run(
        &self,
        id: u64,
        sql: String,
        params: Vec<Value>,
        busy_ms: u64,
        rows: usize,
    ) -> Result<Batch, SqlError> {
        self.ask(id, |reply| Ask::Run {
            sql,
            params,
            busy_ms,
            rows,
            reply,
        })
    }

    /// The running statement's next rows.
    pub fn next(&self, id: u64, rows: usize) -> Result<Batch, SqlError> {
        self.ask(id, |reply| Ask::Next { rows, reply })
    }

    /// End the running statement, interrupting it if it is still stepping.
    pub fn end(&self, id: u64) -> Result<(), SqlError> {
        self.connected(id)?.interrupt.interrupt();
        self.ask(id, |reply| Ask::End { reply })
    }

    /// Close a connection, interrupting a statement still running; a
    /// transaction left open is rolled back. Closing one that is not open does
    /// nothing.
    pub fn close(&self, id: u64) {
        let gone = self.open.lock().ok().and_then(|mut open| open.remove(&id));
        if let Some(connected) = gone {
            connected.interrupt.interrupt();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{file_of, Databases, Value};
    use std::path::PathBuf;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wdos-sql-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn int(i: i64) -> Value {
        Value::Int(i.to_string())
    }

    fn text(s: &str) -> Value {
        Value::Text(s.to_string())
    }

    /// A name is letters, digits, - and _, folded to lower case, and nothing
    /// that could leave the folder.
    #[test]
    fn a_database_is_a_name() {
        assert_eq!(file_of("Notes_2-a").unwrap(), "notes_2-a.db");
        for refused in [
            "",
            "..",
            "a/b",
            "a\\b",
            "c:x",
            "a.db",
            "notes ",
            &"x".repeat(65),
        ] {
            assert_eq!(file_of(refused).unwrap_err().kind, "failed", "{refused:?}");
        }
    }

    /// A table made, rows put in with parameters, and read back: every type
    /// both ways, a 64-bit integer exact, the counts a statement answers.
    #[test]
    fn statements_run_in_turn_on_one_connection() {
        let dir = folder("turns");
        let dbs = Databases::new(dir.clone());
        let id = dbs.open("Notes").unwrap();
        assert!(dir.join("notes.db").is_file());

        let made = dbs
            .run(
                id,
                "create table t (i integer, r real, s text, b blob, n)".into(),
                vec![],
                5000,
                64,
            )
            .unwrap();
        assert!(made.done && made.rows.is_empty() && made.columns.is_empty());
        assert_eq!(made.changes, 0);

        let big = Value::Int(i64::MAX.to_string());
        let put = dbs
            .run(
                id,
                "insert into t values (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)".into(),
                vec![
                    big.clone(),
                    Value::Real("1.5".into()),
                    text("ada\nlovelace"),
                    Value::Blob(vec![0, 255]),
                    Value::Null,
                    int(-1),
                    Value::Real("inf".into()),
                    text(""),
                    Value::Blob(vec![]),
                    int(0),
                ],
                5000,
                64,
            )
            .unwrap();
        assert_eq!((put.done, put.changes, put.rowid), (true, 2, 2));

        let read = dbs
            .run(
                id,
                "select * from t order by i desc".into(),
                vec![],
                5000,
                64,
            )
            .unwrap();
        assert_eq!(read.columns, ["i", "r", "s", "b", "n"]);
        assert!(read.done);
        assert_eq!(
            read.rows,
            vec![
                vec![
                    big,
                    Value::Real("1.5".into()),
                    text("ada\nlovelace"),
                    Value::Blob(vec![0, 255]),
                    Value::Null
                ],
                vec![
                    int(-1),
                    Value::Real("inf".into()),
                    text(""),
                    Value::Blob(vec![]),
                    int(0)
                ],
            ]
        );
        dbs.close(id);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Rows come a batch at a time, the statement kept between batches; one
    /// ended early is over, and the next statement runs.
    #[test]
    fn rows_come_in_batches() {
        let dir = folder("batches");
        let dbs = Databases::new(dir.clone());
        let id = dbs.open("n").unwrap();
        let counting = "with recursive c(x) as (select 1 union all select x + 1 from c where x < 5) select x from c";
        let first = dbs.run(id, counting.into(), vec![], 5000, 2).unwrap();
        assert_eq!((first.rows.len(), first.done), (2, false));
        assert_eq!(
            dbs.run(id, "select 1".into(), vec![], 5000, 2)
                .unwrap_err()
                .message,
            "a statement is still running"
        );
        let second = dbs.next(id, 2).unwrap();
        assert_eq!(second.rows, vec![vec![int(3)], vec![int(4)]]);
        let last = dbs.next(id, 2).unwrap();
        assert_eq!((last.rows.clone(), last.done), (vec![vec![int(5)]], true));
        assert_eq!(
            dbs.next(id, 2).unwrap_err().message,
            "no statement is running"
        );

        let again = dbs.run(id, counting.into(), vec![], 5000, 1).unwrap();
        assert!(!again.done);
        dbs.end(id).unwrap();
        assert_eq!(
            dbs.run(id, "select 7".into(), vec![], 5000, 1)
                .unwrap()
                .rows,
            vec![vec![int(7)]]
        );
        dbs.close(id);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A statement refused says why, in SQLite's words or ours, and the
    /// connection goes on.
    #[test]
    fn refusals_say_why() {
        let dir = folder("refusals");
        let dbs = Databases::new(dir.clone());
        let id = dbs.open("r").unwrap();
        let why =
            |sql: &str, params: Vec<Value>| dbs.run(id, sql.into(), params, 5000, 8).unwrap_err();
        assert_eq!(
            why("selec 1", vec![]).message,
            "near \"selec\": syntax error"
        );
        assert_eq!(
            why("select 1; select 2", vec![]).message,
            "more than one statement"
        );
        assert_eq!(why("  -- nothing", vec![]).message, "no statement");
        assert_eq!(
            why("select ?", vec![]).message,
            "the statement takes 1 parameter, and 0 were given"
        );
        assert_eq!(
            why("select ?, ?", vec![int(1)]).message,
            "the statement takes 2 parameters, and 1 was given"
        );
        assert_eq!(
            why("select ?", vec![Value::Int("9223372036854775808".into())]).message,
            "9223372036854775808 does not fit an INTEGER"
        );
        assert_eq!(
            why("select ?", vec![Value::Real("NaN".into())]).message,
            "a NaN is not a REAL"
        );
        dbs.run(id, "create table u (k text unique)".into(), vec![], 5000, 8)
            .unwrap();
        dbs.run(id, "insert into u values ('a')".into(), vec![], 5000, 8)
            .unwrap();
        let broken = why("insert into u values ('a')", vec![]);
        assert_eq!(
            (broken.kind, broken.message.as_str()),
            ("failed", "UNIQUE constraint failed: u.k")
        );
        assert_eq!(
            dbs.run(id, "select 1; -- after".into(), vec![], 5000, 8)
                .unwrap()
                .rows,
            vec![vec![int(1)]]
        );
        dbs.close(id);
        assert_eq!(
            dbs.run(id, "select 1".into(), vec![], 5000, 8)
                .unwrap_err()
                .kind,
            "gone"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Two connections on one database: a transaction is one connection's
    /// until it commits, a lock held past the timeout is `busy`, and one left
    /// open when its connection closes is rolled back.
    #[test]
    fn transactions_and_locks() {
        let dir = folder("locks");
        let dbs = Databases::new(dir.clone());
        let a = dbs.open("shared").unwrap();
        let b = dbs.open("shared").unwrap();
        let run = |id, sql: &str| dbs.run(id, sql.into(), vec![], 100, 8);
        run(a, "create table t (x)").unwrap();
        run(a, "begin immediate").unwrap();
        run(a, "insert into t values (1)").unwrap();
        assert_eq!(
            run(b, "select count(*) from t").unwrap().rows,
            vec![vec![int(0)]]
        );
        let locked = run(b, "insert into t values (2)").unwrap_err();
        assert_eq!(locked.kind, "busy");
        run(a, "commit").unwrap();
        assert_eq!(
            run(b, "select count(*) from t").unwrap().rows,
            vec![vec![int(1)]]
        );

        run(b, "begin").unwrap();
        run(b, "insert into t values (3)").unwrap();
        dbs.close(b);
        assert_eq!(
            run(a, "select count(*) from t").unwrap().rows,
            vec![vec![int(1)]]
        );
        dbs.close(a);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
