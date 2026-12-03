use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stream {
    Stdout,
    Stderr,
}

pub type LineHandler = Arc<dyn Fn(&str, Stream) + Send + Sync>;

#[derive(Clone, Default)]
pub struct RunOptions {
    pub timeout: Option<Duration>,
    pub cancel: Option<Arc<AtomicBool>>,
    pub on_line: Option<LineHandler>,
}

#[derive(Debug, Clone)]
pub struct RunResult {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub canceled: bool,
}

const MAX_TAIL_LINES: usize = 4000;

fn append_line(buffer: &Arc<Mutex<Vec<String>>>, line: &str) {
    let mut lines = buffer.lock().unwrap();
    lines.push(line.to_string());
    if lines.len() > MAX_TAIL_LINES {
        let excess = lines.len() - MAX_TAIL_LINES;
        lines.drain(0..excess);
    }
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(&next) = chars.peek() {
                    chars.next();
                    if next.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn read_stream<R: Read + Send + 'static>(
    reader: R,
    stream: Stream,
    buffer: Arc<Mutex<Vec<String>>>,
    on_line: Option<LineHandler>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut raw = String::new();
        loop {
            raw.clear();
            match reader.read_line(&mut raw) {
                Ok(0) => break,
                Ok(_) => {
                    let clean = strip_ansi(&raw).replace('\r', "");
                    let clean = clean.trim_end_matches('\n').to_string();
                    if clean.is_empty() {
                        continue;
                    }
                    append_line(&buffer, &clean);
                    if let Some(handler) = &on_line {
                        handler(&clean, stream);
                    }
                }
                Err(_) => break,
            }
        }
    })
}

#[cfg(windows)]
fn kill_child(child: &mut Child) {
    let pid = child.id();
    let _ = Command::new("taskkill")
        .args(["/pid", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
}

#[cfg(not(windows))]
fn kill_child(child: &mut Child) {
    let _ = child.kill();
}

pub fn run_command(program: &str, args: &[String], options: RunOptions) -> Result<RunResult, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0")
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    let mut child = command.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            format!("找不到可执行文件：{program}")
        } else if err.kind() == std::io::ErrorKind::PermissionDenied {
            format!("没有执行权限：{program}")
        } else {
            err.to_string()
        }
    })?;

    let stdout_buffer = Arc::new(Mutex::new(Vec::new()));
    let stderr_buffer = Arc::new(Mutex::new(Vec::new()));
    let stdout_reader = child.stdout.take().map(|stream| {
        read_stream(
            stream,
            Stream::Stdout,
            stdout_buffer.clone(),
            options.on_line.clone(),
        )
    });
    let stderr_reader = child.stderr.take().map(|stream| {
        read_stream(
            stream,
            Stream::Stderr,
            stderr_buffer.clone(),
            options.on_line.clone(),
        )
    });

    let started = Instant::now();
    let mut canceled = false;
    let mut timed_out = false;
    let mut killed = false;
    let mut kill_at: Option<Instant> = None;
    let code;

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                code = status.code().unwrap_or(-1);
                break;
            }
            Ok(None) => {}
            Err(_) => {}
        }

        if !killed {
            let cancel_requested = options
                .cancel
                .as_ref()
                .map(|flag| flag.load(Ordering::SeqCst))
                .unwrap_or(false);
            if cancel_requested {
                canceled = true;
            }
            if let Some(timeout) = options.timeout {
                if started.elapsed() >= timeout {
                    timed_out = true;
                }
            }
            if canceled || timed_out {
                kill_child(&mut child);
                killed = true;
                kill_at = Some(Instant::now());
            }
        } else if let Some(at) = kill_at {
            if at.elapsed() > Duration::from_secs(3) {
                code = -1;
                break;
            }
        }
        thread::sleep(Duration::from_millis(40));
    }

    let _ = child.wait();
    if let Some(handle) = stdout_reader {
        let _ = handle.join();
    }
    if let Some(handle) = stderr_reader {
        let _ = handle.join();
    }

    let stdout = stdout_buffer.lock().unwrap().join("\n");
    let stderr = stderr_buffer.lock().unwrap().join("\n");
    Ok(RunResult {
        code,
        stdout,
        stderr,
        timed_out,
        canceled,
    })
}

pub fn tail_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let start = lines.len().saturating_sub(count);
    lines[start..].join("\n")
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0)
}
