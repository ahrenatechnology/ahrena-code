//! The helper's log: every line goes through the redactor before a sink.

use std::io::Write;
use std::sync::{Arc, Mutex};

use crate::redact::{LineScrubber, SecretRegistry};

/// Where finished, already-scrubbed lines go.
pub trait LogSink: Send + Sync {
    fn write_line(&self, line: &str);
}

/// The production sink: standard error, which the launchd plist
/// sends to /Library/Logs/technology.ahrena.code.vpn-helper.log.
#[non_exhaustive]
pub struct StderrSink;

impl StderrSink {
    pub fn new() -> Self {
        Self
    }
}

impl Default for StderrSink {
    fn default() -> Self {
        Self::new()
    }
}

impl LogSink for StderrSink {
    fn write_line(&self, line: &str) {
        // A failed log write has nowhere better to be reported.
        let _ = writeln!(std::io::stderr().lock(), "{line}");
    }
}

/// Keeps lines in memory, for tests that inspect what was logged.
#[derive(Default)]
pub struct MemorySink {
    lines: Mutex<Vec<String>>,
}

impl MemorySink {
    pub fn lines(&self) -> Vec<String> {
        self.lines.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

impl LogSink for MemorySink {
    fn write_line(&self, line: &str) {
        self.lines
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(line.to_owned());
    }
}

#[derive(Clone)]
pub struct Logger {
    sink: Arc<dyn LogSink>,
    secrets: SecretRegistry,
}

impl Logger {
    pub fn new(sink: Arc<dyn LogSink>, secrets: SecretRegistry) -> Self {
        Self { sink, secrets }
    }

    /// The registry that decides what is scrubbed.
    pub fn secrets(&self) -> &SecretRegistry {
        &self.secrets
    }

    /// A scrubber for one stream of engine output.
    pub fn scrubber(&self) -> LineScrubber {
        self.secrets.scrubber()
    }

    /// Log a message the helper wrote itself. It is scrubbed too, so a value
    /// that slips into a message by mistake still does not reach the sink.
    pub fn info(&self, message: &str) {
        let line = self.scrubber().scrub(message);
        self.sink.write_line(&format!("ahrena-vpn-helper: {line}"));
    }

    /// Log one line of engine output through `scrubber`.
    pub fn engine_line(&self, scrubber: &mut LineScrubber, line: &str) {
        let line = scrubber.scrub(line);
        self.sink.write_line(&format!("engine: {line}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn info_scrubs_a_registered_secret() {
        let sink = Arc::new(MemorySink::default());
        let logger = Logger::new(sink.clone(), SecretRegistry::default());
        logger.secrets().register("opensesame");
        logger.info("user typed opensesame");
        assert_eq!(
            sink.lines(),
            vec!["ahrena-vpn-helper: user typed [REDACTED]".to_owned()]
        );
    }

    #[test]
    fn engine_lines_are_prefixed_and_scrubbed_with_pem_state() {
        let sink = Arc::new(MemorySink::default());
        let logger = Logger::new(sink.clone(), SecretRegistry::default());
        let mut scrubber = logger.scrubber();
        for line in [
            "-----BEGIN PRIVATE KEY-----",
            "AAAA",
            "-----END PRIVATE KEY-----",
            "ok",
        ] {
            logger.engine_line(&mut scrubber, line);
        }
        let lines = sink.lines();
        assert!(
            lines[..3]
                .iter()
                .all(|l| !l.contains("AAAA") && !l.contains("PRIVATE"))
        );
        assert_eq!(lines[3], "engine: ok");
    }
}
