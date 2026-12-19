//! Redaction of secrets from anything the helper logs.

use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;

/// What replaces a secret in a log line.
pub const REDACTED: &str = "[REDACTED]";

/// The secrets the helper currently holds, shared by every log writer.
#[derive(Clone, Default)]
pub struct SecretRegistry {
    secrets: Arc<Mutex<Vec<String>>>,
}

impl SecretRegistry {
    /// Remember `secret` and its encoded forms so none of them is logged.
    pub fn register(&self, secret: &str) {
        if secret.is_empty() {
            return;
        }
        let escaped = secret.replace('\\', "\\\\").replace('"', "\\\"");
        let encoded = BASE64.encode(secret.as_bytes());
        let mut secrets = self.lock();
        for form in [secret.to_owned(), escaped, encoded] {
            if !secrets.contains(&form) {
                secrets.push(form);
            }
        }
        // Longest first, so a secret that contains another is not left half
        // visible.
        secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    }

    /// Forget every secret, when the session that held them ends.
    pub fn clear(&self) {
        self.lock().clear();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<String>> {
        // A poisoned lock still holds a usable list; redaction must go on.
        self.secrets.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn replace_all(&self, line: &str) -> String {
        let mut out = line.to_owned();
        for secret in self.lock().iter() {
            out = out.replace(secret.as_str(), REDACTED);
        }
        out
    }

    /// A scrubber for one stream of lines.
    pub fn scrubber(&self) -> LineScrubber {
        LineScrubber {
            registry: self.clone(),
            in_pem_block: false,
        }
    }
}

/// Scrubs one stream of log lines. It is stateful because a PEM block spans
/// lines.
pub struct LineScrubber {
    registry: SecretRegistry,
    in_pem_block: bool,
}

impl LineScrubber {
    pub fn scrub(&mut self, line: &str) -> String {
        if self.in_pem_block || line.contains("-----BEGIN") {
            self.in_pem_block = !line.contains("-----END");
            return REDACTED_KEY_MATERIAL.to_owned();
        }
        let line = self.registry.replace_all(line);
        redact_credential_shapes(&line)
    }
}

const REDACTED_KEY_MATERIAL: &str = "[REDACTED KEY MATERIAL]";

/// Shapes that carry a credential whether or not it was registered: the
/// management `username`/`password` commands and OpenVPN's `SCRV1:` challenge
/// response.
fn redact_credential_shapes(line: &str) -> String {
    let line = redact_scrv1(line);
    let trimmed = line.trim_start();
    let command = trimmed.trim_start_matches("> sent: ");
    let is_credential_command =
        command.starts_with("password ") || command.starts_with("username ");
    if !is_credential_command {
        return line;
    }
    let offset = line.len() - command.len();
    let mut parts = command.splitn(2, ' ');
    let verb = parts.next().unwrap_or_default();
    let rest = parts.next().unwrap_or_default();
    let name_end = quoted_end(rest);
    format!("{}{verb} {} {REDACTED}", &line[..offset], &rest[..name_end])
}

/// Index just past a leading `"quoted name"`, or 0 when there is none.
fn quoted_end(text: &str) -> usize {
    let Some(inner) = text.strip_prefix('"') else {
        return 0;
    };
    inner.find('"').map_or(0, |close| close + 2)
}

fn redact_scrv1(line: &str) -> String {
    let Some(start) = line.find("CRV1:") else {
        return line.to_owned();
    };
    let tail = &line[start..];
    let end = tail
        .find(|c: char| c.is_whitespace() || c == '"')
        .unwrap_or(tail.len());
    format!("{}{REDACTED}{}", &line[..start], &tail[end..])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scrub_all(registry: &SecretRegistry, lines: &[&str]) -> Vec<String> {
        let mut scrubber = registry.scrubber();
        lines.iter().map(|l| scrubber.scrub(l)).collect()
    }

    #[test]
    fn removes_a_registered_password_wherever_it_appears() {
        let registry = SecretRegistry::default();
        registry.register("hunter2-correct");
        let out = scrub_all(
            &registry,
            &["auth failed for hunter2-correct twice hunter2-correct"],
        );
        assert!(!out[0].contains("hunter2-correct"));
        assert!(out[0].contains(REDACTED));
    }

    #[test]
    fn removes_the_encoded_forms_of_a_secret() {
        let registry = SecretRegistry::default();
        registry.register("pa\"ss\\word");
        let base64 = BASE64.encode("pa\"ss\\word");
        let out = scrub_all(
            &registry,
            &["escaped pa\\\"ss\\\\word", &format!("SCRV1 part {base64}")],
        );
        assert!(!out[0].contains("ss\\\\word"));
        assert!(!out[1].contains(&base64));
    }

    #[test]
    fn removes_an_otp_and_ignores_an_empty_secret() {
        let registry = SecretRegistry::default();
        registry.register("");
        registry.register("493021");
        let out = scrub_all(&registry, &["challenge answer 493021 accepted"]);
        assert_eq!(out[0], format!("challenge answer {REDACTED} accepted"));
    }

    #[test]
    fn removes_management_credential_commands_even_for_unregistered_values() {
        let registry = SecretRegistry::default();
        let out = scrub_all(
            &registry,
            &[
                "password \"Auth\" \"s3cret\"",
                "username \"Auth\" \"alice\"",
                "> sent: password \"Private Key\" \"k3y\"",
                "got SCRV1:cGFzcw==:b3Rw end",
            ],
        );
        for line in &out {
            assert!(!line.contains("s3cret") && !line.contains("alice"));
            assert!(!line.contains("k3y") && !line.contains("cGFzcw=="));
        }
        assert!(out[0].starts_with("password \"Auth\""));
    }

    #[test]
    fn removes_pem_blocks_line_by_line() {
        let registry = SecretRegistry::default();
        let out = scrub_all(
            &registry,
            &[
                "before",
                "-----BEGIN PRIVATE KEY-----",
                "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
                "-----END PRIVATE KEY-----",
                "after",
            ],
        );
        assert_eq!(out[0], "before");
        assert_eq!(out[4], "after");
        assert!(
            out[1..4]
                .iter()
                .all(|l| !l.contains("MIIE") && !l.contains("PRIVATE"))
        );
    }

    #[test]
    fn forgets_secrets_when_cleared() {
        let registry = SecretRegistry::default();
        registry.register("short-lived");
        registry.clear();
        let out = scrub_all(&registry, &["short-lived"]);
        assert_eq!(out[0], "short-lived");
    }

    #[test]
    fn removes_a_crv1_token_with_a_long_response() {
        let registry = SecretRegistry::default();
        let long = "R".repeat(16 * 1024);
        let out = scrub_all(
            &registry,
            &[&format!("sent password \"Auth\" \"CRV1::sid::{long}\" ok")],
        );
        assert!(!out[0].contains("RRRRRRRR"));
        assert!(!out[0].contains("sid"));
    }
}
