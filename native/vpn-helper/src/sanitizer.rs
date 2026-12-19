//! Profile sanitizer: decides whether an OpenVPN profile may reach the engine.

use thiserror::Error;

/// Largest profile the helper accepts, inline key material included.
pub const MAX_PROFILE_BYTES: usize = 512 * 1024;

/// Why a profile was refused. Never carries a directive's arguments.
#[derive(Debug, Error, PartialEq, Eq)]
#[non_exhaustive]
pub enum SanitizeError {
    #[error("profile has no directives")]
    Empty,
    #[error("profile is larger than {MAX_PROFILE_BYTES} bytes")]
    TooLarge,
    #[error("line {line}: directive `{directive}` is not allowed: {reason}")]
    Rejected {
        line: usize,
        directive: String,
        reason: &'static str,
    },
    #[error("line {line}: {reason}")]
    Malformed { line: usize, reason: &'static str },
}

/// A profile the helper vetted, re-serialised from what it parsed.
#[derive(Debug, PartialEq, Eq)]
pub struct SanitizedProfile(String);

impl SanitizedProfile {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Parse `profile`, refuse anything that runs a program or touches a path,
/// and return the canonical text with `persist-key` added.
pub fn sanitize(profile: &str) -> Result<SanitizedProfile, SanitizeError> {
    if profile.len() > MAX_PROFILE_BYTES {
        return Err(SanitizeError::TooLarge);
    }
    let mut out = Output::default();
    let mut lines = profile.split('\n').enumerate().map(|(i, raw)| (i + 1, raw));
    while let Some((line, raw)) = lines.next() {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        match block_tag(raw.trim()) {
            Some(BlockTag::Open(tag)) => read_block(&tag, line, &mut lines, &mut out)?,
            Some(BlockTag::Close(name)) if name == "connection" && out.in_connection => {
                out.in_connection = false;
                out.push_line("</connection>");
            }
            Some(BlockTag::Close(_)) => {
                return Err(malformed(line, "closing tag with no opening tag"));
            }
            None => read_directive(raw, line, &mut out)?,
        }
    }
    out.finish()
}

#[derive(Default)]
struct Output {
    text: String,
    directives: usize,
    persist_key: bool,
    in_connection: bool,
}

impl Output {
    fn push_line(&mut self, line: &str) {
        self.text.push_str(line);
        self.text.push('\n');
    }

    fn finish(mut self) -> Result<SanitizedProfile, SanitizeError> {
        if self.in_connection {
            return Err(malformed(0, "<connection> block is not closed"));
        }
        if self.directives == 0 {
            return Err(SanitizeError::Empty);
        }
        if !self.persist_key {
            self.push_line("persist-key");
        }
        Ok(SanitizedProfile(self.text))
    }
}

fn malformed(line: usize, reason: &'static str) -> SanitizeError {
    SanitizeError::Malformed { line, reason }
}

enum BlockTag {
    Open(String),
    Close(String),
}

fn block_tag(trimmed: &str) -> Option<BlockTag> {
    let inner = trimmed.strip_prefix('<')?.strip_suffix('>')?;
    match inner.strip_prefix('/') {
        Some(name) => Some(BlockTag::Close(name.to_ascii_lowercase())),
        None => Some(BlockTag::Open(inner.to_ascii_lowercase())),
    }
}

/// Inline blocks whose body is key material or a certificate, passed through
/// untouched. Any other tag is refused because its body cannot be vetted.
const OPAQUE_BLOCKS: &[&str] = &[
    "ca",
    "cert",
    "key",
    "dh",
    "pkcs12",
    "tls-auth",
    "tls-crypt",
    "tls-crypt-v2",
    "crl-verify",
    "extra-certs",
    "secret",
    "peer-fingerprint",
    "auth-user-pass",
    "http-proxy-user-pass",
];

fn read_block<'a>(
    tag: &str,
    open_line: usize,
    lines: &mut impl Iterator<Item = (usize, &'a str)>,
    out: &mut Output,
) -> Result<(), SanitizeError> {
    if tag == "connection" {
        if out.in_connection {
            return Err(malformed(open_line, "nested <connection> block"));
        }
        out.in_connection = true;
        out.push_line("<connection>");
        return Ok(());
    }
    if !OPAQUE_BLOCKS.contains(&tag) {
        return Err(SanitizeError::Rejected {
            line: open_line,
            directive: printable(tag),
            reason: "inline block whose content cannot be vetted",
        });
    }
    out.push_line(&format!("<{tag}>"));
    for (line, raw) in lines {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        if raw
            .chars()
            .any(|c| c == '\0' || (c.is_control() && c != '\t'))
        {
            return Err(malformed(line, "control character in inline block"));
        }
        if matches!(block_tag(raw.trim()), Some(BlockTag::Close(name)) if name == tag) {
            out.push_line(&format!("</{tag}>"));
            out.directives += 1;
            return Ok(());
        }
        out.push_line(raw);
    }
    Err(malformed(open_line, "inline block is not closed"))
}

fn read_directive(raw: &str, line: usize, out: &mut Output) -> Result<(), SanitizeError> {
    if raw.chars().any(|c| c.is_control() && c != '\t') {
        return Err(malformed(line, "control character in directive"));
    }
    let tokens = tokenize(raw).map_err(|reason| malformed(line, reason))?;
    let Some((first, args)) = tokens.split_first() else {
        return Ok(());
    };
    let name = first
        .strip_prefix("--")
        .unwrap_or(first)
        .to_ascii_lowercase();
    if name == "</connection>" || name == "<connection>" {
        return Err(malformed(line, "unexpected connection tag"));
    }
    if let Err(reason) = check_directive(&name, args) {
        return Err(SanitizeError::Rejected {
            line,
            directive: printable(&name),
            reason,
        });
    }
    out.persist_key |= name == "persist-key";
    out.directives += 1;
    out.push_line(&render(&name, args));
    Ok(())
}

/// A directive name that is safe to put in an error message.
fn printable(name: &str) -> String {
    let plain = name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if plain {
        name.to_owned()
    } else {
        "<invalid>".to_owned()
    }
}

fn render(name: &str, args: &[String]) -> String {
    let mut line = name.to_owned();
    for arg in args {
        line.push_str(" \"");
        for c in arg.chars() {
            if c == '\\' || c == '"' {
                line.push('\\');
            }
            line.push(c);
        }
        line.push('"');
    }
    line
}

#[derive(Clone, Copy, PartialEq)]
enum Quote {
    None,
    Single,
    Double,
}

/// Split a line the way OpenVPN's own parser does: whitespace separates,
/// quotes group, `\\`, `\"` and `\ ` are the only escapes, and a `#` or `;`
/// that starts a token ends the line.
fn tokenize(line: &str) -> Result<Vec<String>, &'static str> {
    let mut tokens = Vec::new();
    let mut current: Option<String> = None;
    let mut quote = Quote::None;
    let mut escaped = false;
    for c in line.chars() {
        if escaped {
            if !(c == '\\' || c == '"' || c == ' ' || c == '\t') {
                return Err("unsupported backslash escape");
            }
            current.get_or_insert_with(String::new).push(c);
            escaped = false;
        } else if c == '\\' && quote != Quote::Single {
            escaped = true;
        } else if let Some(open) = quote_toggle(c, quote) {
            quote = open;
            current.get_or_insert_with(String::new);
        } else if quote == Quote::None && c.is_whitespace() {
            tokens.extend(current.take());
        } else if current.is_none() && quote == Quote::None && (c == '#' || c == ';') {
            break;
        } else {
            current.get_or_insert_with(String::new).push(c);
        }
    }
    if escaped || quote != Quote::None {
        return Err("unterminated quote or escape");
    }
    tokens.extend(current);
    Ok(tokens)
}

fn quote_toggle(c: char, quote: Quote) -> Option<Quote> {
    match (c, quote) {
        ('"', Quote::None) => Some(Quote::Double),
        ('"', Quote::Double) => Some(Quote::None),
        ('\'', Quote::None) => Some(Quote::Single),
        ('\'', Quote::Single) => Some(Quote::None),
        _ => None,
    }
}

/// Directives that run a program, load code or take over the engine's I/O.
const PROGRAM_DIRECTIVES: &[&str] = &[
    "up",
    "down",
    "down-pre",
    "up-restart",
    "route-up",
    "route-pre-down",
    "ipchange",
    "tls-verify",
    "auth-user-pass-verify",
    "client-connect",
    "client-disconnect",
    "learn-address",
    "tls-crypt-v2-verify",
    "dns-updown",
    "iproute",
    "plugin",
    "pkcs11-providers",
    "provider",
    "engine",
    "config",
    "inetd",
    "daemon",
    "syslog",
    "genkey",
    "mktun",
    "rmtun",
    "test-crypto",
];

/// Directives that write, or point the engine at, a path on disk.
const PATH_DIRECTIVES: &[&str] = &[
    "log",
    "log-append",
    "status",
    "writepid",
    "memstats",
    "cd",
    "chroot",
    "tmp-dir",
    "tls-export-cert",
    "ifconfig-pool-persist",
    "dev-node",
    "client-config-dir",
    "auth-gen-token-secret",
    "user",
    "group",
    "setcon",
];

/// Directives whose argument is a file the engine would read as root. A
/// profile carries these inline instead; the bare form is allowed where the
/// engine then asks the management interface.
const FILE_ARGUMENT_DIRECTIVES: &[&str] = &[
    "ca",
    "capath",
    "cert",
    "key",
    "dh",
    "pkcs12",
    "tls-auth",
    "tls-crypt",
    "tls-crypt-v2",
    "crl-verify",
    "extra-certs",
    "secret",
    "askpass",
    "auth-user-pass",
    "http-proxy-user-pass",
    "peer-fingerprint-file",
];

fn check_directive(name: &str, args: &[String]) -> Result<(), &'static str> {
    if PROGRAM_DIRECTIVES.contains(&name) {
        return Err("runs a program, loads code or redirects the engine");
    }
    if PATH_DIRECTIVES.contains(&name) {
        return Err("writes to or depends on a path on disk");
    }
    if name.starts_with("management") {
        return Err("the helper owns the management interface");
    }
    if name.starts_with("show-") {
        return Err("informational command, not a connection setting");
    }
    if FILE_ARGUMENT_DIRECTIVES.contains(&name) && !args.is_empty() {
        return Err("reads a file path as root, embed it inline");
    }
    match name {
        "script-security" => check_script_security(args),
        "http-proxy" => check_proxy_auth(args, 2),
        "socks-proxy" => check_proxy_auth(args, 2),
        "setenv" | "setenv-safe" => check_setenv(args),
        _ => Ok(()),
    }
}

fn check_script_security(args: &[String]) -> Result<(), &'static str> {
    match args.first().map(String::as_str) {
        Some("0" | "1") if args.len() == 1 => Ok(()),
        _ => Err("script-security above 1 lets the profile run programs"),
    }
}

/// `http-proxy host port [authfile|auto|auto-nct]` and
/// `socks-proxy host [port] [authfile]`: a file in the auth slot is refused.
fn check_proxy_auth(args: &[String], auth_index: usize) -> Result<(), &'static str> {
    match args.get(auth_index).map(String::as_str) {
        None | Some("auto" | "auto-nct") => Ok(()),
        Some(_) => Err("proxy credentials read from a file path"),
    }
}

fn check_setenv(args: &[String]) -> Result<(), &'static str> {
    let key = args
        .first()
        .map(|k| k.to_ascii_uppercase())
        .unwrap_or_default();
    if key.starts_with("DYLD_") || key.starts_with("LD_") || key == "PATH" {
        return Err("changes how the engine loads code or finds programs");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "client\ndev tun\nproto udp\nremote vpn.example.test 1194\n";

    fn rejected_directive(profile: &str) -> Option<String> {
        match sanitize(profile) {
            Err(SanitizeError::Rejected { directive, .. }) => Some(directive),
            _ => None,
        }
    }

    #[test]
    fn rejects_every_directive_that_runs_a_program_or_writes_a_path() {
        let denied = [
            "up /tmp/x.sh",
            "down /tmp/x.sh",
            "down-pre",
            "up-restart",
            "route-up /tmp/x.sh",
            "route-pre-down /tmp/x.sh",
            "ipchange /tmp/x.sh",
            "tls-verify /tmp/x.sh",
            "auth-user-pass-verify /tmp/x.sh via-env",
            "client-connect /tmp/x.sh",
            "client-disconnect /tmp/x.sh",
            "learn-address /tmp/x.sh",
            "tls-crypt-v2-verify /tmp/x.sh",
            "dns-updown /tmp/x.sh",
            "iproute /tmp/x",
            "plugin /tmp/x.dylib",
            "pkcs11-providers /tmp/x.dylib",
            "provider /tmp/x.dylib",
            "engine dynamic",
            "script-security 2",
            "script-security 3",
            "script-security",
            "script-security two",
            "config /etc/other.ovpn",
            "management 127.0.0.1 7505",
            "management-client",
            "management-hold",
            "management-query-passwords",
            "management-external-key",
            "management-client-user root",
            "log /tmp/x.log",
            "log-append /tmp/x.log",
            "status /tmp/x.status 10",
            "writepid /tmp/x.pid",
            "memstats /tmp/x.mem",
            "cd /",
            "chroot /tmp",
            "daemon",
            "syslog",
            "inetd",
            "tmp-dir /tmp",
            "tls-export-cert /tmp",
            "ifconfig-pool-persist /tmp/x",
            "dev-node /dev/tun0",
            "user nobody",
            "group nobody",
            "genkey secret /tmp/x.key",
            "mktun",
            "rmtun",
            "test-crypto",
            "show-ciphers",
            "ca /etc/ssl/cert.pem",
            "cert /var/root/cert.pem",
            "key /var/root/.ssh/id_rsa",
            "dh /etc/dh.pem",
            "pkcs12 /var/root/x.p12",
            "tls-auth /var/root/ta.key 1",
            "tls-crypt /var/root/tc.key",
            "tls-crypt-v2 /var/root/tc2.key",
            "crl-verify /var/root/crl.pem",
            "extra-certs /var/root/extra.pem",
            "secret /var/root/static.key",
            "askpass /var/root/pass.txt",
            "auth-user-pass /etc/master.passwd",
            "http-proxy-user-pass /var/root/proxy",
            "http-proxy proxy.test 8080 /etc/master.passwd",
            "socks-proxy proxy.test 1080 /etc/master.passwd",
        ];
        for line in denied {
            let profile = format!("{BASE}{line}\n");
            assert!(
                rejected_directive(&profile).is_some(),
                "`{line}` must be rejected"
            );
        }
    }

    #[test]
    fn rejects_denied_directives_however_they_are_spelled() {
        let spellings = [
            "--up /tmp/x.sh",
            "UP /tmp/x.sh",
            "   \tup /tmp/x.sh",
            "\"up\" /tmp/x.sh",
            "'up' /tmp/x.sh",
            "up\t/tmp/x.sh",
            "u\\p /tmp/x.sh",
        ];
        for line in spellings {
            let profile = format!("{BASE}{line}\n");
            assert!(sanitize(&profile).is_err(), "`{line}` must be rejected");
        }
    }

    #[test]
    fn rejects_denied_directives_inside_a_connection_block() {
        let profile =
            format!("{BASE}<connection>\nremote a.test 1194\nup /tmp/x.sh\n</connection>\n");
        assert_eq!(rejected_directive(&profile).as_deref(), Some("up"));
    }

    #[test]
    fn rejects_inline_blocks_it_cannot_vet() {
        for tag in ["up", "plugin", "config", "unknown-thing"] {
            let profile = format!("{BASE}<{tag}>\nsomething\n</{tag}>\n");
            assert!(sanitize(&profile).is_err(), "<{tag}> must be rejected");
        }
        let unterminated = format!("{BASE}<ca>\nabc\n");
        assert!(matches!(
            sanitize(&unterminated),
            Err(SanitizeError::Malformed { .. })
        ));
    }

    #[test]
    fn keeps_inline_key_material_verbatim() {
        let profile = format!(
            "{BASE}<ca>\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n</ca>\n\
             <cert>\ncert-body\n</cert>\n<key>\nkey-body\n</key>\n<tls-crypt>\ncrypt-body\n</tls-crypt>\n"
        );
        let out = sanitize(&profile).expect("inline blocks are allowed");
        for block in [
            "<ca>\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n</ca>\n",
            "<cert>\ncert-body\n</cert>\n",
            "<key>\nkey-body\n</key>\n",
            "<tls-crypt>\ncrypt-body\n</tls-crypt>\n",
        ] {
            assert!(out.as_str().contains(block), "missing block {block:?}");
        }
    }

    #[test]
    fn allows_a_plain_client_profile_and_bare_prompting_directives() {
        let profile = format!(
            "{BASE}script-security 1\nscript-security 0\nauth-user-pass\nverb 3\ncipher AES-256-GCM\n\
             remote-cert-tls server\nhttp-proxy proxy.test 8080 auto\n"
        );
        assert!(sanitize(&profile).is_ok());
    }

    #[test]
    fn adds_persist_key_once() {
        let without = sanitize(BASE).expect("plain profile");
        assert_eq!(without.as_str().matches("persist-key").count(), 1);
        let with = sanitize(&format!("{BASE}persist-key\n")).expect("plain profile");
        assert_eq!(with.as_str().matches("persist-key").count(), 1);
    }

    #[test]
    fn re_serialises_so_comments_and_odd_quoting_never_reach_the_engine() {
        let profile = "client # trailing\n; comment line\n# another\nremote 'vpn.test' \"1194\"\n";
        let out = sanitize(profile).expect("valid profile");
        assert!(!out.as_str().contains('#'));
        assert!(!out.as_str().contains(';'));
        assert!(out.as_str().contains("remote \"vpn.test\" \"1194\"\n"));
    }

    #[test]
    fn refuses_malformed_input() {
        assert_eq!(sanitize("# only a comment\n"), Err(SanitizeError::Empty));
        assert!(matches!(
            sanitize("remote \"unterminated 1194\n"),
            Err(SanitizeError::Malformed { .. })
        ));
        assert!(matches!(
            sanitize("remote a\\q 1194\n"),
            Err(SanitizeError::Malformed { .. })
        ));
        assert!(matches!(
            sanitize("client\nremote a\0b 1194\n"),
            Err(SanitizeError::Malformed { .. })
        ));
        let huge = "verb 3\n".repeat(MAX_PROFILE_BYTES);
        assert_eq!(sanitize(&huge), Err(SanitizeError::TooLarge));
    }

    #[test]
    fn rejection_names_the_directive_and_line_but_not_its_arguments() {
        let err = sanitize("client\nup /tmp/very-secret-arg\n").expect_err("up is denied");
        let message = err.to_string();
        assert!(message.contains("line 2"));
        assert!(message.contains("`up`"));
        assert!(!message.contains("very-secret-arg"));
    }
}
