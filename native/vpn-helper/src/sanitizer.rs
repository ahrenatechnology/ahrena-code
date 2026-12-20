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
pub struct SanitizedProfile {
    text: String,
    federated: bool,
}

impl SanitizedProfile {
    pub fn as_str(&self) -> &str {
        &self.text
    }

    /// The profile asked for AWS federated (SAML) sign-in. The directive is
    /// not in `as_str`: stock OpenVPN does not know it.
    pub fn is_federated(&self) -> bool {
        self.federated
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
    federated: bool,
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
        Ok(SanitizedProfile {
            text: self.text,
            federated: self.federated,
        })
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
        Some(name) => Some(BlockTag::Close(name.to_owned())),
        None => Some(BlockTag::Open(inner.to_owned())),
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
        // OpenVPN left-trims a body line and closes the block when it starts
        // with the close tag, so `</ca>x` would end the block early and let
        // what follows be read as directives. Only the exact tag is accepted.
        if raw.trim_start().starts_with("</") {
            if raw.trim() != format!("</{tag}>") {
                return Err(malformed(line, "inline block body contains a closing tag"));
            }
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
    let name = first.strip_prefix("--").unwrap_or(first).to_owned();
    if name == "</connection>" || name == "<connection>" {
        return Err(malformed(line, "unexpected connection tag"));
    }
    let checked = if is_directive_name(&name) {
        check_directive(&name, args)
    } else {
        Err("name is outside the directive alphabet")
    };
    if let Err(reason) = checked {
        return Err(SanitizeError::Rejected {
            line,
            directive: printable(&name),
            reason,
        });
    }
    out.persist_key |= name == "persist-key";
    out.directives += 1;
    if name == "auth-federate" {
        out.federated = true;
        return Ok(());
    }
    out.push_line(&render(&name, args));
    Ok(())
}

/// `^[a-z0-9][a-z0-9-]*$`: nothing OpenVPN could read as a different name.
fn is_directive_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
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

/// The OpenVPN 2.6 client directives a profile may use. Anything else,
/// including every directive added by a later release, is refused until it
/// has been read and added here.
const ALLOWED_DIRECTIVES: &[&str] = &[
    "allow-compression",
    "allow-pull-fqdn",
    "auth",
    "auth-federate",
    "auth-nocache",
    "auth-retry",
    "block-outside-dns",
    "bind",
    "cipher",
    "client",
    "comp-lzo",
    "compat-mode",
    "compress",
    "connect-retry",
    "connect-retry-max",
    "connect-timeout",
    "data-ciphers",
    "data-ciphers-fallback",
    "dev",
    "dev-type",
    "dhcp-option",
    "dhcp-release",
    "dhcp-renew",
    "disable-dco",
    "dns",
    "ecdh-curve",
    "errors-to-stderr",
    "explicit-exit-notify",
    "fast-io",
    "float",
    "fragment",
    "hand-window",
    "http-proxy",
    "http-proxy-option",
    "http-proxy-retry",
    "http-proxy-timeout",
    "ifconfig-ipv6",
    "ifconfig-noexec",
    "ifconfig-nowarn",
    "inactive",
    "ip-win32",
    "keepalive",
    "key-direction",
    "key-method",
    "keysize",
    "link-mtu",
    "local",
    "lport",
    "machine-readable-output",
    "mark",
    "mlock",
    "mssfix",
    "mtu-disc",
    "mtu-test",
    "mute",
    "mute-replay-warnings",
    "ncp-ciphers",
    "ncp-disable",
    "nobind",
    "ns-cert-type",
    "opt-verify",
    "peer-fingerprint",
    "peer-id",
    "persist-key",
    "persist-local-ip",
    "persist-remote-ip",
    "persist-tun",
    "ping",
    "ping-exit",
    "ping-restart",
    "ping-timer-rem",
    "port",
    "proto",
    "proto-force",
    "pull",
    "pull-filter",
    "push-peer-info",
    "rcvbuf",
    "redirect-gateway",
    "redirect-private",
    "register-dns",
    "remote",
    "remote-cert-eku",
    "remote-cert-ku",
    "remote-cert-tls",
    "remote-random",
    "remote-random-hostname",
    "reneg-bytes",
    "reneg-pkts",
    "reneg-sec",
    "replay-window",
    "resolv-retry",
    "route",
    "route-delay",
    "route-gateway",
    "route-ipv6",
    "route-metric",
    "route-noexec",
    "route-nopull",
    "rport",
    "server-poll-timeout",
    "sndbuf",
    "socket-flags",
    "socks-proxy",
    "socks-proxy-retry",
    "static-challenge",
    "suppress-timestamps",
    "tap-sleep",
    "tcp-queue-limit",
    "tls-cert-profile",
    "tls-cipher",
    "tls-ciphersuites",
    "tls-client",
    "tls-exit",
    "tls-groups",
    "tls-timeout",
    "tls-version-max",
    "tls-version-min",
    "topology",
    "tran-window",
    "tun-mtu",
    "txqueuelen",
    "verify-hash",
    "verify-x509-name",
    "windows-driver",
    "x509-track",
    "x509-username-field",
    // Checked further in `check_directive`.
    "http-proxy-user-pass",
    "script-security",
    "setenv",
    "verb",
    // Take a file path as an argument, so only the bare or inline form passes.
    "askpass",
    "auth-user-pass",
    "ca",
    "cert",
    "crl-verify",
    "dh",
    "extra-certs",
    "key",
    "pkcs12",
    "port-share",
    "replay-persist",
    "secret",
    "tls-auth",
    "tls-crypt",
    "tls-crypt-v2",
];

/// Allowed names whose argument is a file the engine would read or write as
/// root. A profile carries the content inline instead.
const FILE_ARGUMENT_DIRECTIVES: &[&str] = &[
    "askpass",
    "auth-user-pass",
    "ca",
    "cert",
    "crl-verify",
    "dh",
    "extra-certs",
    "http-proxy-user-pass",
    "key",
    "pkcs12",
    "port-share",
    "replay-persist",
    "secret",
    "tls-auth",
    "tls-crypt",
    "tls-crypt-v2",
];

/// Server-side directives, named only to give a clearer reason.
const SERVER_DIRECTIVES: &[&str] = &[
    "mode",
    "server",
    "server-bridge",
    "tls-server",
    "client-to-client",
    "client-crresponse",
];

/// Highest `verb` the helper accepts; higher levels log key material.
const MAX_VERB: u8 = 4;

fn check_directive(name: &str, args: &[String]) -> Result<(), &'static str> {
    if SERVER_DIRECTIVES.contains(&name) {
        return Err("server mode is not supported");
    }
    if !ALLOWED_DIRECTIVES.contains(&name) {
        return Err("not on the list of allowed client directives");
    }
    if FILE_ARGUMENT_DIRECTIVES.contains(&name) && !args.is_empty() {
        return Err("reads a file path as root, embed it inline");
    }
    match name {
        "script-security" => check_script_security(args),
        "verb" => check_verb(args),
        "auth-federate" if !args.is_empty() => Err("takes no argument"),
        "http-proxy" | "socks-proxy" => check_proxy_auth(args, 2),
        "setenv" => check_setenv(args),
        _ => Ok(()),
    }
}

fn check_verb(args: &[String]) -> Result<(), &'static str> {
    match args {
        [level] if level.parse::<u8>().is_ok_and(|n| n <= MAX_VERB) => Ok(()),
        _ => Err("verb above 4 can log secrets"),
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

/// `setenv NAME value` sets a variable for scripts, which never run. The
/// `opt` form would smuggle an option past this list, so only a name made of
/// upper-case letters, digits and `_` passes, and not one that steers loading.
fn check_setenv(args: &[String]) -> Result<(), &'static str> {
    let Some(name) = args.first() else {
        return Err("setenv needs a variable name");
    };
    let plain = name.starts_with(|c: char| c.is_ascii_uppercase())
        && name
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !plain || name.starts_with("DYLD_") || name.starts_with("LD_") || name == "PATH" {
        return Err("setenv may only set a plain variable");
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
    fn allows_the_directives_aws_federated_sign_in_needs() {
        let profile = format!("{BASE}auth-federate\nauth-retry interact\nreneg-sec 0\n");
        assert!(sanitize(&profile).is_ok());
    }

    #[test]
    fn federated_profile_is_recorded_and_the_directive_is_removed() {
        let profile = format!("{BASE}auth-federate\nauth-retry interact\nreneg-sec 0\n");
        let clean = sanitize(&profile).expect("federated profile");
        assert!(clean.is_federated());
        assert!(!clean.as_str().contains("auth-federate"));
        assert!(clean.as_str().contains("auth-retry \"interact\""));
        assert!(!sanitize(BASE).expect("plain").is_federated());
    }

    #[test]
    fn auth_federate_takes_no_argument() {
        let profile = format!("{BASE}auth-federate yes\n");
        assert_eq!(
            rejected_directive(&profile).as_deref(),
            Some("auth-federate")
        );
    }

    /// Shaped like the profile AWS Client VPN hands out, with a placeholder
    /// certificate and no secrets.
    #[test]
    fn accepts_an_aws_client_vpn_profile_as_downloaded() {
        let profile = "client\ndev tun\nproto udp\nremote cvpn-endpoint-0123.prod.clientvpn.us-east-1.amazonaws.com 443\n\
            remote-random-hostname\nresolv-retry infinite\nnobind\nremote-cert-tls server\n\
            cipher AES-256-GCM\nverb 3\n<ca>\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n</ca>\n\
            auth-user-pass\nauth-federate\nauth-retry interact\nreneg-sec 0\n";
        let clean = sanitize(profile).expect("aws profile");
        assert!(clean.is_federated());
        assert!(!clean.as_str().contains("auth-federate"));
        assert!(clean.as_str().contains("<ca>"));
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

    fn refused(profile: &str) -> bool {
        sanitize(profile).is_err()
    }

    #[test]
    fn bypass_a_whole_directive_line_in_quotes_is_refused() {
        for line in [
            "\"plugin /tmp/x.dylib\"",
            "\"up /tmp/x.sh\"",
            "'plugin /tmp/x.dylib'",
            "\"remote vpn.test 1194\"",
        ] {
            assert!(refused(&format!("{BASE}{line}\n")), "{line}");
        }
    }

    #[test]
    fn bypass_setenv_opt_and_ignore_unknown_option_are_refused() {
        for line in [
            "setenv opt plugin /tmp/x.dylib",
            "setenv opt \"up /tmp/x.sh\"",
            "setenv-safe opt up /tmp/x.sh",
            "setenv-safe FOO bar",
            "ignore-unknown-option plugin",
            "ignore-unknown-option up",
            "setenv DYLD_INSERT_LIBRARIES /tmp/x.dylib",
        ] {
            assert!(refused(&format!("{BASE}{line}\n")), "{line}");
        }
        assert!(sanitize(&format!("{BASE}setenv UV_NAME vpn\n")).is_ok());
    }

    #[test]
    fn bypass_an_inline_block_closed_by_a_prefix_is_refused() {
        for close in [
            "</ca>x",
            "  </ca>x",
            "\t</ca> trailing",
            "</ca>plugin /tmp/x.dylib",
            "</CA>",
        ] {
            let profile = format!("{BASE}<ca>\nabc\n{close}\nplugin /tmp/x.dylib\n</ca>\n");
            assert!(refused(&profile), "{close:?}");
        }
        for body in ["</key>", "  </cert>", "</anything"] {
            let profile = format!("{BASE}<ca>\nabc\n{body}\n</ca>\n");
            assert!(refused(&profile), "{body:?}");
        }
        assert!(sanitize(&format!("{BASE}<ca>\nabc\n  </ca>\n")).is_ok());
    }

    #[test]
    fn bypass_the_providers_directive_is_refused() {
        assert!(refused(&format!("{BASE}providers /tmp/x.dylib\n")));
        assert!(refused(&format!("{BASE}providers legacy default\n")));
    }

    #[test]
    fn bypass_a_name_token_outside_the_directive_alphabet_is_refused() {
        for name in [
            "Client",
            "Up",
            "UP",
            "-up",
            "---up",
            "u_p",
            "up;",
            "up,",
            "u p",
            "up/",
            "\u{ff55}p",
            "up\u{200b}",
            ".up",
            "up.",
            "<up>",
        ] {
            assert!(refused(&format!("{BASE}{name} /tmp/x.sh\n")), "{name:?}");
        }
        assert!(sanitize(&format!("{BASE}--verb 3\n")).is_ok());
        assert!(refused(&format!("{BASE}----verb 3\n")));
    }

    #[test]
    fn unknown_directives_are_refused_by_default() {
        for line in ["frobnicate 1", "ncp-frob yes", "totally-new-2-7-option"] {
            assert!(refused(&format!("{BASE}{line}\n")), "{line}");
        }
    }

    #[test]
    fn server_mode_is_refused() {
        for line in [
            "mode server",
            "server 10.8.0.0 255.255.255.0",
            "server-bridge",
            "tls-server",
            "client-to-client",
            "client-crresponse x",
            "ifconfig-pool 10.8.0.2 10.8.0.9",
            "push \"route 10.0.0.0\"",
        ] {
            assert!(refused(&format!("{BASE}{line}\n")), "{line}");
        }
    }

    #[test]
    fn verb_above_four_is_refused() {
        for line in ["verb 5", "verb 11", "verb x", "verb", "verb 3 4", "verb -1"] {
            assert!(refused(&format!("{BASE}{line}\n")), "{line}");
        }
        for level in 0..=4 {
            assert!(
                sanitize(&format!("{BASE}verb {level}\n")).is_ok(),
                "verb {level}"
            );
        }
    }

    #[test]
    fn path_directives_are_allowed_only_without_a_file_argument() {
        for name in [
            "ca",
            "cert",
            "key",
            "tls-auth",
            "tls-crypt",
            "tls-crypt-v2",
            "auth-user-pass",
            "askpass",
            "replay-persist",
            "port-share",
            "dh",
            "pkcs12",
            "crl-verify",
            "extra-certs",
            "secret",
        ] {
            assert!(
                refused(&format!("{BASE}{name} /var/root/file\n")),
                "{name} with a path"
            );
            assert!(
                refused(&format!("{BASE}{name} localhost /var/root\n")),
                "{name} with a dir"
            );
        }
        assert!(sanitize(&format!("{BASE}auth-user-pass\naskpass\n")).is_ok());
    }
}
