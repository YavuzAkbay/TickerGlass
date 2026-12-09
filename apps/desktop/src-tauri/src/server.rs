//! Remote mode: which server addresses are acceptable and how a server is checked.
//!
//! The rules (pure, unit-tested): an address without a scheme gets `https://`; `https` is always
//! fine; plain `http` only for IP addresses on this computer or the private network (loopback,
//! 10/8, 172.16/12, 192.168/16, link-local, 100.64/10) and for names that are single words
//! (`nas`) or end in `.local` / `.localhost` (the traffic never leaves the user's network, and
//! the chooser says it is not encrypted). Such a name is only *syntactically* local: the check
//! also requires the address that actually answered to be private, so a name that resolves to a
//! public address is refused. Only the origin is kept (`https://host[:port]`).
//!
//! The check asks `GET <origin>/api/health` and wants TickerGlass's answer
//! (`{"status":"ok","version":"x.y.z"}`). It uses reqwest with rustls and the operating system's
//! certificate verifier (what the computer trusts works; a self-signed certificate is refused:
//! there is no way to switch certificate checks off). Redirects are not followed: the answer of
//! the exact address typed is what counts, and where it points is reported. No system proxy is
//! used for private targets. At most 64 KiB of the answer are read.

use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use serde::Serialize;
use tauri::{Url, WebviewWindow};

use crate::runtime::APP_VERSION;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(10);
/// The health answer is tiny; anything bigger is not TickerGlass.
const MAX_BODY_BYTES: u64 = 64 * 1024;

const NOT_TICKERGLASS: &str = "That address answered, but it does not look like a TickerGlass server. Check the address and the port.";

/// A server address that passed the rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerAddr {
    /// `https://host[:port]` (no path, no trailing slash): what is stored and what the IPC
    /// capability is pinned to.
    pub origin: String,
    /// The page to open (the origin with a `/` path).
    pub url: Url,
    /// `host` or `host:port`, for messages.
    pub host: String,
    /// Plain http on a private network: works, but nothing is encrypted.
    pub unencrypted: bool,
}

/// Whether plain `http` is acceptable for this host *as written* (as `Url::host_str` gives it:
/// lowercase, IPv4 in dotted form, IPv6 in brackets): a private-network IP address, or a name
/// with no dot (`nas`) or ending in `.local` / `.localhost`. Never a public address or a dotted
/// public name. For a name this says nothing about where it resolves: `probe` checks the
/// address that answered.
pub fn is_local_host(host: &str) -> bool {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    match bare.parse::<IpAddr>() {
        Ok(ip) => is_private_ip(ip),
        Err(_) => {
            let name = bare.trim_end_matches('.').to_ascii_lowercase();
            !name.is_empty()
                && (!name.contains('.') || name.ends_with(".local") || name.ends_with(".localhost"))
        }
    }
}

/// Loopback, private, link-local and carrier-grade-NAT (100.64.0.0/10, Tailscale) addresses.
pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_private_v4(ip),
        IpAddr::V6(ip) => is_private_v6(ip),
    }
}

fn is_private_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    // 127/8, 10/8, 172.16/12, 192.168/16, link-local 169.254/16 and 100.64/10.
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || (o[0] == 100 && (o[1] & 0xc0) == 0x40)
}

fn is_private_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_private_v4(v4);
    }
    let first = ip.segments()[0];
    // ::1, fc00::/7 (unique local) and fe80::/10 (link-local).
    ip.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
}

/// `is_local_host` for a parsed URL (false when it has no host).
pub fn url_is_local(url: &Url) -> bool {
    url.host_str().is_some_and(is_local_host)
}

/// Turns what the user typed into a checked server address.
pub fn normalize_server_url(input: &str) -> Result<ServerAddr, String> {
    let typed = input.trim();
    if typed.is_empty() {
        return Err("Enter the address of your server.".into());
    }
    let with_scheme = if typed.contains("://") {
        typed.to_string()
    } else {
        format!("https://{typed}")
    };
    let parsed = Url::parse(&with_scheme)
        .map_err(|_| "That does not look like a server address.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// addresses are supported.".into());
    }
    if parsed.host().is_none() {
        return Err("That does not look like a server address.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Addresses with a user name or password are not supported.".into());
    }
    let unencrypted = parsed.scheme() == "http";
    if unencrypted && !url_is_local(&parsed) {
        return Err("A plain http:// address is only allowed for this computer, private network addresses (like 192.168.x.x), .local names and single-word names (like nas). Use https:// for a server on the internet.".into());
    }
    let origin = parsed.origin().ascii_serialization();
    let url = Url::parse(&format!("{origin}/"))
        .map_err(|_| "That does not look like a server address.".to_string())?;
    let host = match parsed.port() {
        Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or_default()),
        None => parsed.host_str().unwrap_or_default().to_string(),
    };
    Ok(ServerAddr {
        origin,
        url,
        host,
        unencrypted,
    })
}

/// `major.minor` of a version like `0.4.2` or `0.5.0-rc1`.
fn major_minor(version: &str) -> Option<(u32, u32)> {
    let mut parts = version.trim().trim_start_matches('v').split('.');
    let major = parts.next()?.parse().ok()?;
    let minor_raw = parts.next()?;
    let digits: String = minor_raw
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    Some((major, digits.parse().ok()?))
}

/// A warning (not a blocker) when the server's `major.minor` is not the app's.
pub fn version_warning(app: &str, server: &str) -> Option<String> {
    match (major_minor(app), major_minor(server)) {
        (Some(a), Some(s)) if a != s => Some(format!(
            "This server runs TickerGlass {server} and this app is {app}. They may not work well together; update the older one."
        )),
        (Some(_), None) => Some(format!(
            "Could not read the server's version ({server}). It may not work well with this app ({app})."
        )),
        _ => None,
    }
}

/// What the server answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    /// TickerGlass answered: its version.
    Verified { version: String },
    /// Something in front of the server wants a sign-in first (a login portal or reverse-proxy
    /// authentication); the user decides whether to go on.
    Unverified { reason: String },
}

/// The version string of a health answer: `{"status":"ok","version":"..."}`.
pub fn parse_health(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    if v.get("status")?.as_str()? != "ok" {
        return None;
    }
    let version = v.get("version")?.as_str()?.trim();
    let sane = !version.is_empty()
        && version.len() <= 64
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_'));
    sane.then(|| version.to_string())
}

/// Decides what an HTTP answer means. `redirect` is where a 3xx points (absolute), when known.
pub fn classify(
    addr: &ServerAddr,
    code: u16,
    body: &str,
    redirect: Option<&str>,
) -> Result<Reply, String> {
    match code {
        200 => parse_health(body)
            .map(|version| Reply::Verified { version })
            .ok_or_else(|| NOT_TICKERGLASS.to_string()),
        301 | 302 | 303 | 307 | 308 => {
            let target = redirect.and_then(|r| Url::parse(r).ok());
            match target {
                // The same host under another scheme or port (http -> https): that is the
                // address to use, not a login.
                Some(t)
                    if t.host_str() == addr.url.host_str()
                        && t.origin().ascii_serialization() != addr.origin =>
                {
                    Err(format!(
                        "The server redirects to {}. Use that address instead.",
                        t.origin().ascii_serialization()
                    ))
                }
                _ => Ok(Reply::Unverified {
                    reason: "The server sends you to a sign-in page before TickerGlass can be checked.".into(),
                }),
            }
        }
        401 | 403 => Ok(Reply::Unverified {
            reason: "The server asks for a sign-in before TickerGlass can be checked.".into(),
        }),
        404 | 405 => Err(NOT_TICKERGLASS.to_string()),
        500..=599 => Err(format!(
            "The server answered with an error ({code}). It may still be starting: try again in a minute."
        )),
        _ => Err(NOT_TICKERGLASS.to_string()),
    }
}

/// What went wrong, as far as the caller needs to tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailKind {
    /// The certificate is not trusted (self-signed, expired, wrong name): never worked around.
    Certificate,
    /// The secure handshake went nowhere (the server may speak plain http).
    Handshake,
    Refused,
    Timeout,
    Dns,
    /// Anything else, including answers that are not TickerGlass and refused peers.
    Other,
}

/// Why a check failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeFail {
    pub message: String,
    pub kind: FailKind,
}

impl ProbeFail {
    fn other(message: String) -> Self {
        Self {
            message,
            kind: FailKind::Other,
        }
    }

    /// The secure handshake did not work in a way that suggests the server speaks plain http (a
    /// certificate problem is not this: that one is never worked around).
    pub fn suggests_plain_http(&self) -> bool {
        self.kind == FailKind::Handshake
    }
}

/// What is known about a failed request, read from its error chain.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ErrorFacts {
    pub timeout: bool,
    pub refused: bool,
    /// The lowercased messages of the error chain (without the request URL).
    pub text: String,
}

const CERT_WORDS: &[&str] = &[
    "certificate",
    "unknownissuer",
    "notvalidforname",
    "self signed",
    "self-signed",
    "local issuer",
];
const DNS_WORDS: &[&str] = &[
    "dns error",
    "failed to lookup",
    "name or service not known",
    "nodename nor servname",
    "no such host",
    "name resolution",
    "no address associated",
];
const HANDSHAKE_WORDS: &[&str] = &[
    "tls",
    "handshake",
    "corrupt message",
    "invalid message",
    "close_notify",
    "unexpected eof",
    "unexpected end",
    "connection reset",
    "alert",
    "incompatible",
];

/// A plain-language reason for a failed request. An untrusted certificate is checked before the
/// other TLS problems: it is the one the user can act on, and it is never retried.
pub fn classify_error(facts: &ErrorFacts, host: &str) -> ProbeFail {
    let has = |words: &[&str]| words.iter().any(|w| facts.text.contains(w));
    let (kind, message) = if facts.timeout {
        (
            FailKind::Timeout,
            format!(
                "{host} did not answer in time. Check that the server is running and reachable."
            ),
        )
    } else if facts.refused || facts.text.contains("connection refused") {
        (
            FailKind::Refused,
            format!(
                "{host} refused the connection. Check the port and that the server is running."
            ),
        )
    } else if has(CERT_WORDS) {
        (
            FailKind::Certificate,
            format!(
                "{host} has a security certificate this computer does not trust (self-signed, expired or for another name). TickerGlass will not connect over an untrusted connection. Use a certificate from a trusted authority (for example Let's Encrypt), or install your own certificate authority on this computer."
            ),
        )
    } else if has(DNS_WORDS) {
        (
            FailKind::Dns,
            format!(
                "Could not find {host}. Check the spelling and that you are on the right network."
            ),
        )
    } else if has(HANDSHAKE_WORDS) {
        (
            FailKind::Handshake,
            format!(
                "A secure connection to {host} could not be made. Check that the address uses the right scheme (https:// or http://) and port."
            ),
        )
    } else {
        (
            FailKind::Other,
            format!(
                "Could not connect to {host}. Check the address and that the server is running."
            ),
        )
    };
    ProbeFail { message, kind }
}

/// Reads the error chain of a failed request.
fn facts_of(e: &reqwest::Error) -> ErrorFacts {
    let mut facts = ErrorFacts {
        timeout: e.is_timeout(),
        ..ErrorFacts::default()
    };
    // The first link's text carries the request URL (a host name could look like a TLS word):
    // only what is below it is read.
    let mut cur = std::error::Error::source(e);
    while let Some(err) = cur {
        if let Some(io) = err.downcast_ref::<std::io::Error>() {
            match io.kind() {
                std::io::ErrorKind::ConnectionRefused => facts.refused = true,
                std::io::ErrorKind::TimedOut => facts.timeout = true,
                _ => {}
            }
        }
        facts.text.push_str(&err.to_string().to_lowercase());
        facts.text.push(' ');
        cur = err.source();
    }
    facts
}

/// Whether an address (or name) is one the user's own network serves, so that the connection
/// bypasses a system proxy and may be plain http: it is checked again against the address that
/// answered.
fn private_target(addr: &ServerAddr) -> bool {
    addr.url.host_str().is_some_and(is_local_host)
}

fn build_client(private: bool) -> Result<reqwest::blocking::Client, ProbeFail> {
    // rustls with the operating system's certificate verifier (macOS Keychain, Windows, the
    // Linux CA bundle): what the computer trusts works, and nothing here can switch the
    // checks off. No redirects: the answer of the exact address typed is what counts.
    let mut builder = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(TOTAL_TIMEOUT)
        .user_agent(format!("TickerGlass-Desktop/{APP_VERSION}"));
    if private {
        // Traffic to the user's own network must not go through a system (web) proxy.
        builder = builder.no_proxy();
    }
    builder.build().map_err(|e| {
        log::warn!("cannot create the HTTP client: {e}");
        ProbeFail::other(
            "This computer cannot check the server (no secure connection support).".into(),
        )
    })
}

/// A server's raw answer.
#[derive(Debug)]
struct Answer {
    code: u16,
    body: String,
    /// `Location` of a redirect, made absolute.
    location: Option<String>,
    /// The address that answered.
    peer: Option<IpAddr>,
}

fn fetch(addr: &ServerAddr) -> Result<Answer, ProbeFail> {
    let health = format!("{}/api/health", addr.origin);
    let client = build_client(private_target(addr))?;
    let response = client
        .get(&health)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .map_err(|e| {
            let facts = facts_of(&e);
            log::info!(
                "server check failed for {}: {}",
                addr.host,
                facts.text.trim()
            );
            classify_error(&facts, &addr.host)
        })?;
    let code = response.status().as_u16();
    let peer = response.remote_addr().map(|a| a.ip());
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|l| addr.url.join(l).ok())
        .map(String::from);
    let mut bytes = Vec::new();
    response
        .take(MAX_BODY_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|e| {
            log::info!(
                "server check for {}: reading the answer failed: {e}",
                addr.host
            );
            ProbeFail::other(format!(
                "The connection to {} was interrupted. Try again.",
                addr.host
            ))
        })?;
    Ok(Answer {
        code,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        location,
        peer,
    })
}

/// Whether plain http may talk to the address that answered: this computer, the private network,
/// link-local or carrier-grade NAT (100.64.0.0/10, e.g. Tailscale). A name that looked local
/// (`nas`, `x.local`) but resolved to a public address stops here.
pub fn check_peer(host: &str, peer: Option<IpAddr>) -> Result<(), ProbeFail> {
    match peer {
        Some(ip) if is_private_ip(ip) => Ok(()),
        Some(ip) => Err(ProbeFail::other(format!(
            "{host} resolved to {ip}, which is not on this computer or your private network. A plain http:// connection is only allowed to those. Use https:// for a server on the internet."
        ))),
        None => Err(ProbeFail::other(format!(
            "Could not tell which computer answered for {host}, so a plain http:// connection is refused. Use https:// instead."
        ))),
    }
}

/// A checked answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Probed {
    pub reply: Reply,
    /// The address that answered.
    pub peer: Option<IpAddr>,
}

/// Asks the server; blocks up to the total timeout.
pub fn probe(addr: &ServerAddr) -> Result<Probed, ProbeFail> {
    let answer = fetch(addr)?;
    if addr.unencrypted {
        check_peer(&addr.host, answer.peer)?;
    }
    let reply = classify(addr, answer.code, &answer.body, answer.location.as_deref())
        .map_err(ProbeFail::other)?;
    Ok(Probed {
        reply,
        peer: answer.peer,
    })
}

/// The chooser's view of a checked server.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerCheck {
    /// The normalised address to connect to.
    pub url: String,
    pub host: String,
    pub version: Option<String>,
    /// TickerGlass itself answered (false: a sign-in came first).
    pub verified: bool,
    /// Things the user should know before connecting (never blockers).
    pub warnings: Vec<String>,
}

/// A warning for a name with non-ASCII letters: look-alike names are a phishing tool, so both
/// spellings are shown. `host` is the ASCII (punycode) form, with an optional `:port`.
pub fn idn_warning(host: &str) -> Option<String> {
    let (name, port) = match host.rsplit_once(':') {
        Some((n, p)) if !n.contains(':') && p.chars().all(|c| c.is_ascii_digit()) => (n, Some(p)),
        _ => (host, None),
    };
    let (unicode, result) = idna::domain_to_unicode(name);
    if result.is_err() || unicode == name {
        return None;
    }
    let shown = match port {
        Some(p) => format!("{unicode}:{p}"),
        None => unicode,
    };
    Some(format!(
        "This address uses special (non-English) letters: it reads {shown}, and the computer knows it as {host}. Look-alike names are used to imitate real sites; make sure this is the server you mean."
    ))
}

pub fn check_server(addr: &ServerAddr) -> Result<ServerCheck, ProbeFail> {
    let probed = probe(addr)?;
    log::info!(
        "server check for {}: {:?} (answered from {})",
        addr.host,
        probed.reply,
        probed.peer.map(|p| p.to_string()).unwrap_or_default()
    );
    let mut warnings = Vec::new();
    if addr.unencrypted {
        let resolved = probed
            .peer
            .map(|ip| format!(" ({} resolved to {ip})", addr.host))
            .unwrap_or_default();
        warnings.push(format!("This connection is not encrypted (plain http){resolved}. That is fine on your own network, but do not use it over the internet."));
    }
    warnings.extend(idn_warning(&addr.host));
    let (version, verified) = match probed.reply {
        Reply::Verified { version } => {
            warnings.extend(version_warning(APP_VERSION, &version));
            (Some(version), true)
        }
        Reply::Unverified { reason } => {
            warnings.push(format!(
                "{reason} If this is your server, you can connect anyway and sign in inside the app."
            ));
            (None, false)
        }
    };
    Ok(ServerCheck {
        url: addr.origin.clone(),
        host: addr.host.clone(),
        version,
        verified,
        warnings,
    })
}

/// Checks what the user typed. An address typed without a scheme is tried with `https://`
/// first; when that handshake goes nowhere and the host is this computer or on the private
/// network, `http://` is tried too (the check then warns that it is not encrypted). A
/// certificate problem is never retried, and neither is a public host.
pub fn check_typed(input: &str) -> Result<ServerCheck, String> {
    let addr = normalize_server_url(input)?;
    match check_server(&addr) {
        Ok(check) => Ok(check),
        Err(fail) if retry_with_http(&fail, input, &addr) => {
            let plain = normalize_server_url(&format!("http://{}", input.trim()))?;
            check_server(&plain).map_err(|_| fail.message)
        }
        Err(fail) => Err(fail.message),
    }
}

/// Whether a failed `https://` check of an address typed without a scheme is worth a plain-http
/// try: only a dead handshake, only for a private target.
pub fn retry_with_http(fail: &ProbeFail, input: &str, addr: &ServerAddr) -> bool {
    fail.suggests_plain_http() && !input.contains("://") && url_is_local(&addr.url)
}

/// Chooser only: checks what the user typed.
#[tauri::command]
pub async fn test_server(window: WebviewWindow, url: String) -> Result<ServerCheck, String> {
    crate::mode::chooser_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || check_typed(&url))
        .await
        .map_err(|e| format!("the check failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(input: &str) -> ServerAddr {
        normalize_server_url(input).unwrap_or_else(|e| panic!("{input}: {e}"))
    }
    fn refused(input: &str) -> String {
        normalize_server_url(input).expect_err(input)
    }

    #[test]
    fn a_bare_host_gets_https() {
        let a = ok("tickerglass.example.com");
        assert_eq!(a.origin, "https://tickerglass.example.com");
        assert_eq!(a.url.as_str(), "https://tickerglass.example.com/");
        assert!(!a.unencrypted);
        assert_eq!(
            ok("  nas.example.com:8443  ").origin,
            "https://nas.example.com:8443"
        );
        assert_eq!(ok("nas.example.com:8443").host, "nas.example.com:8443");
    }

    #[test]
    fn https_is_allowed_everywhere_and_the_path_is_dropped() {
        assert_eq!(ok("https://8.8.8.8:8000/").origin, "https://8.8.8.8:8000");
        assert_eq!(
            ok("https://Example.COM/some/path?x=1#frag").origin,
            "https://example.com"
        );
        assert_eq!(ok("https://example.com:443").origin, "https://example.com");
    }

    #[test]
    fn http_is_only_for_this_computer_and_the_private_network() {
        for allowed in [
            "http://localhost:8000",
            "http://app.localhost",
            "http://127.0.0.1:8000",
            "http://127.255.255.254",
            "http://10.0.0.5",
            "http://10.255.255.255",
            "http://172.16.0.1",
            "http://172.31.255.255",
            "http://192.168.1.20:8000",
            "http://169.254.1.1",
            "http://[::1]:8000",
            "http://[fc00::1]",
            "http://[fd12:3456::1]:8000",
            "http://[fe80::1]",
            "http://[::ffff:192.168.1.1]",
            "http://nas.local",
            "http://My-NAS.LOCAL:5000",
            "http://nas.local.",
            "http://nas",
            "http://nas:8000",
            "http://local",
            "http://notlocalhost",
            "http://100.64.0.1",
            "http://100.127.255.255:8000",
            "http://[::ffff:100.64.0.1]",
            "http://münchen",
        ] {
            let a = ok(allowed);
            assert!(a.unencrypted, "{allowed}");
        }
        for refused_url in [
            "http://example.com",
            "http://8.8.8.8",
            "http://172.15.0.1",
            "http://172.32.0.1",
            "http://11.0.0.1",
            "http://192.169.0.1",
            "http://192.167.1.1",
            "http://0.0.0.0",
            "http://[2001:db8::1]",
            "http://[fe00::1]",
            "http://[::ffff:8.8.8.8]",
            "http://100.63.255.255",
            "http://100.128.0.1",
            "http://evil.com.local.example.com",
            "http://localhost.example.com",
        ] {
            assert!(
                refused(refused_url).contains("plain http://"),
                "{refused_url}"
            );
        }
    }

    #[test]
    fn schemes_users_and_junk_are_refused() {
        assert!(refused("").contains("Enter the address"));
        assert!(refused("   ").contains("Enter the address"));
        assert!(refused("ftp://example.com").contains("Only http"));
        assert!(refused("file:///etc/passwd").contains("Only http"));
        assert!(refused("javascript://x").contains("Only http"));
        assert!(refused("https://user:pw@example.com").contains("user name"));
        assert!(refused("https://user@example.com").contains("user name"));
        assert!(refused("https://").contains("server address"));
        assert!(refused("https://exa mple.com").contains("server address"));
        assert!(refused("https://example.com:99999").contains("server address"));
        assert!(refused("mailto:x@example.com").contains("user name"));
    }

    #[test]
    fn health_needs_the_tickerglass_shape() {
        assert_eq!(
            parse_health(r#"{"status":"ok","version":"0.4.2"}"#).as_deref(),
            Some("0.4.2")
        );
        assert_eq!(
            parse_health(r#"{"status":"ok","version":"0.5.0-rc.1","extra":1}"#).as_deref(),
            Some("0.5.0-rc.1")
        );
        for bad in [
            "",
            "not json",
            "[]",
            r#"{"status":"ok"}"#,
            r#"{"version":"0.4.2"}"#,
            r#"{"status":"fail","version":"0.4.2"}"#,
            r#"{"status":"ok","version":""}"#,
            r#"{"status":"ok","version":"<script>"}"#,
            r#"{"status":"ok","version":4}"#,
            "<html>nginx</html>",
        ] {
            assert_eq!(parse_health(bad), None, "{bad}");
        }
    }

    #[test]
    fn versions_warn_only_when_major_or_minor_differ() {
        assert_eq!(version_warning("0.4.2", "0.4.9"), None);
        assert_eq!(version_warning("0.4.2", "0.4.2-rc1"), None);
        assert_eq!(version_warning("0.4.2", "v0.4.0"), None);
        assert!(version_warning("0.4.2", "0.5.0").unwrap().contains("0.5.0"));
        assert!(version_warning("0.4.2", "1.4.2").is_some());
        assert!(version_warning("0.4.2", "0.3.9").is_some());
        assert!(version_warning("0.4.2", "weird")
            .unwrap()
            .contains("Could not read"));
    }

    #[test]
    fn answers_are_classified() {
        let a = ok("http://192.168.1.20:8000");
        let good = r#"{"status":"ok","version":"0.4.2"}"#;
        assert_eq!(
            classify(&a, 200, good, None),
            Ok(Reply::Verified {
                version: "0.4.2".into()
            })
        );
        assert!(classify(&a, 200, "<html>", None)
            .unwrap_err()
            .contains("does not look like"));
        assert!(classify(&a, 404, "", None)
            .unwrap_err()
            .contains("does not look like"));
        assert!(classify(&a, 502, "", None).unwrap_err().contains("(502)"));
        assert!(matches!(
            classify(&a, 401, "", None),
            Ok(Reply::Unverified { .. })
        ));
        assert!(matches!(
            classify(&a, 403, "", None),
            Ok(Reply::Unverified { .. })
        ));
        // A login portal on another host (reverse-proxy authentication): connect anyway.
        assert!(matches!(
            classify(&a, 302, "", Some("https://auth.example.com/?rd=x")),
            Ok(Reply::Unverified { .. })
        ));
        // The same origin redirecting (e.g. to /login): also a sign-in.
        assert!(matches!(
            classify(&a, 302, "", Some("http://192.168.1.20:8000/login")),
            Ok(Reply::Unverified { .. })
        ));
        // http -> https on the same host: tell the user the right address.
        let msg = classify(&a, 301, "", Some("https://192.168.1.20/api/health")).unwrap_err();
        assert!(msg.contains("https://192.168.1.20"), "{msg}");
    }

    fn facts(text: &str) -> ErrorFacts {
        ErrorFacts {
            text: text.to_lowercase(),
            ..ErrorFacts::default()
        }
    }

    #[test]
    fn an_untrusted_certificate_is_never_worked_around() {
        for text in [
            "invalid peer certificate: UnknownIssuer",
            "invalid peer certificate: NotValidForName",
            "invalid peer certificate: Expired",
            "invalid peer certificate: Other(OtherError(self-signed))",
        ] {
            let fail = classify_error(&facts(text), "nas.example.com");
            assert_eq!(fail.kind, FailKind::Certificate, "{text}");
            assert!(fail.message.contains("does not trust"), "{text}");
            assert!(fail.message.contains("will not connect"), "{text}");
            assert!(!fail.suggests_plain_http(), "{text}");
        }
    }

    #[test]
    fn failures_are_plain_language_and_typed() {
        assert_eq!(
            classify_error(
                &facts("dns error: failed to lookup address information"),
                "h"
            )
            .kind,
            FailKind::Dns
        );
        let refused = ErrorFacts {
            refused: true,
            ..ErrorFacts::default()
        };
        assert!(classify_error(&refused, "h").message.contains("refused"));
        let timeout = ErrorFacts {
            timeout: true,
            ..ErrorFacts::default()
        };
        let t = classify_error(&timeout, "h");
        assert_eq!(t.kind, FailKind::Timeout);
        assert!(t.message.contains("did not answer"));
        for hs in [
            "received corrupt message of type InvalidContentType",
            "peer closed connection without sending TLS close_notify",
            "connection reset by peer",
        ] {
            let f = classify_error(&facts(hs), "h");
            assert_eq!(f.kind, FailKind::Handshake, "{hs}");
            assert!(f.message.contains("secure connection"), "{hs}");
        }
        assert_eq!(classify_error(&facts("???"), "h").kind, FailKind::Other);
        // A timeout wins over words in the chain; a certificate over a handshake word.
        let both = ErrorFacts {
            timeout: true,
            text: "tls".into(),
            ..ErrorFacts::default()
        };
        assert_eq!(classify_error(&both, "h").kind, FailKind::Timeout);
        assert_eq!(
            classify_error(&facts("tls: invalid peer certificate: UnknownIssuer"), "h").kind,
            FailKind::Certificate
        );
    }

    #[test]
    fn only_a_dead_handshake_on_a_private_target_retries_with_http() {
        let local = ok("192.168.1.20:8000");
        let public = ok("example.com");
        let handshake = classify_error(&facts("tls handshake eof"), "h");
        let cert = classify_error(&facts("invalid peer certificate: UnknownIssuer"), "h");
        let refused = ProbeFail {
            message: String::new(),
            kind: FailKind::Refused,
        };
        assert!(retry_with_http(&handshake, "192.168.1.20:8000", &local));
        assert!(retry_with_http(&handshake, "nas", &ok("nas")));
        assert!(!retry_with_http(&handshake, "example.com", &public));
        assert!(!retry_with_http(&cert, "192.168.1.20:8000", &local));
        assert!(!retry_with_http(&refused, "192.168.1.20:8000", &local));
        // An explicit https:// is the user's word.
        assert!(!retry_with_http(&handshake, "https://192.168.1.20", &local));
    }

    #[test]
    fn plain_http_needs_a_private_peer() {
        let ip = |s: &str| Some(s.parse::<IpAddr>().unwrap());
        for good in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.0.9",
            "172.20.0.1",
            "169.254.9.9",
            "100.64.0.1",
            "100.127.255.254",
            "::1",
            "fd00::5",
            "fe80::1",
            "::ffff:10.0.0.1",
        ] {
            assert!(check_peer("nas", ip(good)).is_ok(), "{good}");
        }
        for bad in [
            "8.8.8.8",
            "100.63.255.255",
            "100.128.0.1",
            "2606:4700::1",
            "::ffff:8.8.8.8",
        ] {
            let e = check_peer("nas", ip(bad)).unwrap_err();
            assert!(
                e.message
                    .contains(&format!("resolved to {}", bad.parse::<IpAddr>().unwrap())),
                "{bad}"
            );
        }
        assert!(check_peer("nas", None)
            .unwrap_err()
            .message
            .contains("Could not tell"));
    }

    #[test]
    fn idn_hosts_show_both_spellings() {
        let w = idn_warning("xn--mnchen-3ya.example").unwrap();
        assert!(w.contains("münchen.example"), "{w}");
        assert!(w.contains("xn--mnchen-3ya.example"), "{w}");
        assert!(idn_warning("xn--mnchen-3ya.example:8443")
            .unwrap()
            .contains("münchen.example:8443"));
        assert_eq!(idn_warning("example.com"), None);
        assert_eq!(idn_warning("192.168.1.2:8000"), None);
        assert_eq!(idn_warning("localhost:8000"), None);
        let a = ok("https://MÜNCHEN.example");
        assert_eq!(a.host, "xn--mnchen-3ya.example");
    }

    /// A test server: answers each of the next `n` connections with `reply` (raw HTTP) after
    /// reading the first chunk the client sends (a request, or a TLS hello).
    fn serve_n(n: usize, reply: String) -> (u16, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            use std::io::Write;
            for _ in 0..n {
                let Ok((mut conn, _)) = listener.accept() else {
                    return;
                };
                let mut buf = [0u8; 4096];
                let _ = conn.read(&mut buf);
                let _ = conn.write_all(reply.as_bytes());
            }
        });
        (port, handle)
    }

    fn serve(reply: String) -> (u16, std::thread::JoinHandle<()>) {
        serve_n(1, reply)
    }

    fn http(status: &str, headers: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    fn local_addr(port: u16) -> ServerAddr {
        ok(&format!("http://127.0.0.1:{port}"))
    }

    #[test]
    fn the_probe_verifies_a_tickerglass_server_and_records_the_peer() {
        let (port, srv) = serve(http(
            "200 OK",
            "Content-Type: application/json\r\n",
            r#"{"status":"ok","version":"0.4.2"}"#,
        ));
        let probed = probe(&local_addr(port)).unwrap();
        srv.join().unwrap();
        assert_eq!(
            probed.reply,
            Reply::Verified {
                version: "0.4.2".into()
            }
        );
        assert_eq!(probed.peer, Some("127.0.0.1".parse().unwrap()));
    }

    #[test]
    fn the_probe_works_for_localhost_names() {
        let (port, srv) = serve(http("200 OK", "", r#"{"status":"ok","version":"0.4.2"}"#));
        let addr = ok(&format!("http://localhost:{port}"));
        let probed = probe(&addr).unwrap();
        srv.join().unwrap();
        assert!(matches!(probed.reply, Reply::Verified { .. }));
        assert!(probed.peer.is_some_and(|p| p.is_loopback()));
    }

    #[test]
    fn the_probe_reports_a_redirect_and_does_not_follow_it() {
        // One connection only: following the redirect would fail, not return this answer.
        let (port, srv) = serve(http(
            "301 Moved Permanently",
            "Location: https://127.0.0.1/api/health\r\n",
            "",
        ));
        let err = probe(&local_addr(port)).unwrap_err();
        srv.join().unwrap();
        assert!(err.message.contains("redirects"), "{}", err.message);
        let (port, srv) = serve(http("302 Found", "Location: /login\r\n", ""));
        let probed = probe(&local_addr(port)).unwrap();
        srv.join().unwrap();
        assert!(matches!(probed.reply, Reply::Unverified { .. }));
    }

    #[test]
    fn the_probe_reads_at_most_64_kib() {
        let body = "a".repeat(200 * 1024);
        let (port, srv) = serve(http("200 OK", "", &body));
        let err = probe(&local_addr(port)).unwrap_err();
        srv.join().unwrap();
        assert!(
            err.message.contains("does not look like"),
            "{}",
            err.message
        );
    }

    #[test]
    fn the_probe_tells_a_refused_connection() {
        let port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let err = probe(&local_addr(port)).unwrap_err();
        assert_eq!(err.kind, FailKind::Refused, "{}", err.message);
    }

    #[test]
    fn https_against_a_plain_http_server_suggests_plain_http() {
        let (port, srv) = serve(http("200 OK", "", "hello"));
        let addr = ok(&format!("https://127.0.0.1:{port}"));
        let err = probe(&addr).unwrap_err();
        srv.join().unwrap();
        assert_eq!(err.kind, FailKind::Handshake, "{}", err.message);
        assert!(err.suggests_plain_http());
    }

    #[test]
    fn a_typed_address_falls_back_to_plain_http_on_this_computer() {
        // No scheme: https is tried first (the handshake dies on the plain answer), then http.
        let (port, srv) = serve_n(
            2,
            http("200 OK", "", r#"{"status":"ok","version":"0.4.2"}"#),
        );
        let check = check_typed(&format!("127.0.0.1:{port}")).unwrap();
        srv.join().unwrap();
        assert!(check.verified);
        assert_eq!(check.url, format!("http://127.0.0.1:{port}"));
        assert!(
            check
                .warnings
                .iter()
                .any(|w| w.contains("not encrypted") && w.contains("resolved to 127.0.0.1")),
            "{:?}",
            check.warnings
        );
    }
}
