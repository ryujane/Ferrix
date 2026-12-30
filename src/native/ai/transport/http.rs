//! A client lives for one request. Never carry credentials, cookies, routes or
//! pooled connections into a different provider's request.
use super::*;
use reqwest::{
    Client, Proxy, Response,
    header::{HeaderMap, HeaderName, HeaderValue},
};
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::LazyLock,
};
use url::{Host, Url};

fn invalid() -> JsError {
    error(
        "AI_INVALID_PROVIDER",
        "Invalid AI endpoint, proxy, headers or parameters",
    )
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        Some(Host::Domain("localhost")) => true,
        _ => false,
    }
}

// Validate the original spelling too. URL parsing silently strips controls,
// empty userinfo and dot segments, which would remain in saved settings.
pub(super) fn endpoint(p: &AiProvider, models: bool) -> Result<Url, JsError> {
    let suffix = match p.protocol.as_str() {
        "openai" => "/chat/completions",
        "responses" => "/responses",
        "anthropic" => "/messages",
        _ => return Err(invalid()),
    };
    let raw = &p.base_url;
    let (scheme, rest) = raw.split_once("://").ok_or_else(invalid)?;
    static SECRET: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"(?i)(?:^|[./_-])(?:sk-|rk-|AIza|gh[pousr]_|eyJ[A-Za-z0-9_-]*\.|",
            r"(?:api[-_]?key|access[-_]?token|token|secret|password|bearer)(?:[./_:-]|$))"
        ))
        .unwrap()
    });
    if !matches!(scheme, "https" | "http")
        || raw.len() > 2048
        || rest.starts_with('/')
        || SECRET.is_match(rest)
        || !rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~:/[]".contains(&b))
        || rest
            .split('/')
            .any(|s| matches!(s, "." | "..") || s.len() > 255)
        || rest
            .split_once('/')
            .is_some_and(|(_, path)| path.contains([':', '[', ']']))
    {
        return Err(invalid());
    }
    let mut url = Url::parse(raw).map_err(|_| invalid())?;
    if url.host().is_none()
        || url.port() == Some(0)
        || !(url.scheme() == "https" || url.scheme() == "http" && loopback(&url))
    {
        return Err(invalid());
    }
    let path = url.path().trim_end_matches('/');
    let base = path.strip_suffix(suffix);
    if p.full_url && !models {
        return Ok(url);
    }
    if p.full_url && base.is_none() {
        return Err(error(
            "AI_MODELS_UNAVAILABLE",
            "Cannot infer a models endpoint for this URL",
        ));
    }
    let prefix = base.unwrap_or(if path.is_empty() { "/v1" } else { path });
    let path = format!("{prefix}{}", if models { "/models" } else { suffix });
    url.set_path(&path);
    Ok(url)
}

fn proxy_url(p: &AiProvider) -> Result<Option<Url>, JsError> {
    let proxy = &p.proxy;
    let scheme = match proxy.kind.as_str() {
        "system" | "direct" => return Ok(None),
        "http" => "http",
        "socks5" => "socks5h",
        _ => return Err(invalid()),
    };
    let host = &proxy.host;
    if proxy.port == 0
        || host.is_empty()
        || host.len() > 253
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._:[]".contains(&b))
        || proxy.username.len() > 255
        || proxy.username.contains([':', '\r', '\n'])
    {
        return Err(invalid());
    }
    let host = if let Ok(ip) = host.parse::<Ipv6Addr>() {
        format!("[{ip}]")
    } else {
        host.clone()
    };
    Url::parse(&format!("{scheme}://{host}:{}", proxy.port))
        .map(Some)
        .map_err(|_| invalid())
}

fn header_name(name: &str) -> Result<HeaderName, JsError> {
    let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid())?;
    if name.as_str().starts_with("proxy-")
        || name.as_str().contains('_')
        || matches!(
            name.as_str(),
            "host"
                | "authorization"
                | "x-api-key"
                | "cookie"
                | "set-cookie"
                | "content-length"
                | "transfer-encoding"
                | "connection"
                | "keep-alive"
                | "upgrade"
                | "te"
                | "trailer"
                | "expect"
                | "content-type"
                | "accept"
                | "accept-encoding"
                | "content-encoding"
                | "forwarded"
                | "x-forwarded-host"
                | "x-original-url"
                | "x-rewrite-url"
        )
    {
        return Err(invalid());
    }
    Ok(name)
}

pub(crate) fn validate_provider(p: &AiProvider) -> Result<(), JsError> {
    endpoint(p, false)?;
    proxy_url(p)?;
    let mut names = HashSet::new();
    for name in &p.headers {
        if name.len() > 128 || !names.insert(header_name(name)?) {
            return Err(invalid());
        }
    }
    if names.len() > 64
        || !(1000..=600_000).contains(&p.timeout_ms)
        || !matches!(p.auth.as_str(), "bearer" | "x-api-key" | "none")
    {
        return Err(invalid());
    }
    for model in &p.models {
        super::request::validate_model(p, model)?;
    }
    Ok(())
}

/// Check the spelling that will be persisted, before URL normalization.
/// The vault also calls this with the old material on destination changes.
pub(crate) fn validate_credentials(p: &AiProvider, secret: &AiSecret) -> Result<(), JsError> {
    let address = p.base_url.split_once("://").ok_or_else(invalid)?.1;
    // Match the endpoint policy even when called independently. This rejects
    // mixed and nested percent escapes without guessing how a gateway decodes.
    if address.contains('%') {
        return Err(invalid());
    }
    let (authority, path) = address.split_at(address.find('/').unwrap_or(address.len()));
    let path = path.trim_end_matches('/');
    let host = authority.split(':').next().unwrap_or_default();
    let domain = !authority.starts_with('[') && host.parse::<Ipv4Addr>().is_err();
    let embedded = |value: &str, proxy: bool| {
        if value.is_empty() {
            return false;
        }
        if value.contains(['/', ':']) {
            return address.contains(value);
        }
        // Do not substring-match numeric ports or IP literals. A one-letter
        // proxy password should not disable every DNS name with that letter.
        let in_domain = domain
            && if proxy && value.len() == 1 {
                host.split('.').any(|label| label == value)
            } else {
                host.contains(value)
            };
        let custom_path = if proxy {
            path.strip_suffix("/v1").unwrap_or(path)
        } else {
            path
        };
        in_domain || authority.split(':').any(|part| part == value) || custom_path.contains(value)
    };
    if secret
        .api_key
        .iter()
        .chain(secret.headers.iter().flat_map(|headers| headers.values()))
        .any(|value| embedded(value, false))
        || secret
            .proxy_password
            .as_deref()
            .is_some_and(|value| embedded(value, true))
    {
        return Err(invalid());
    }
    Ok(())
}

fn sensitive(value: &str) -> Result<HeaderValue, JsError> {
    if value.trim().is_empty() || value.len() > 16_384 {
        return Err(invalid());
    }
    let mut header = HeaderValue::from_str(value).map_err(|_| invalid())?;
    header.set_sensitive(true);
    Ok(header)
}

fn headers(resolved: &AiResolvedProvider) -> Result<HeaderMap, JsError> {
    let AiResolvedProvider {
        provider: p,
        secret,
    } = resolved;
    let mut map = HeaderMap::new();
    if p.protocol == "anthropic" {
        map.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
    }
    if p.auth != "none" {
        let key = secret
            .api_key
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| error("AI_MISSING_KEY", "Missing AI provider credential"))?;
        match p.auth.as_str() {
            "bearer" => {
                let auth = zeroize::Zeroizing::new(format!("Bearer {key}"));
                map.insert("authorization", sensitive(&auth)?);
            }
            "x-api-key" => {
                map.insert("x-api-key", sensitive(key)?);
            }
            _ => return Err(invalid()),
        }
    }
    for name in &p.headers {
        let value = secret
            .headers
            .as_ref()
            .and_then(|map| map.get(name))
            .ok_or_else(invalid)?;
        map.insert(header_name(name)?, sensitive(value)?);
    }
    Ok(map)
}

fn client(resolved: &AiResolvedProvider, url: &Url) -> Result<Client, JsError> {
    let p = &resolved.provider;
    // reqwest's rustls-no-provider needs a process default even before the
    // first Redis connection. Let rustls install the sole enabled provider
    // (ring), leaving reqwest's platform certificate verifier intact.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::ClientConfig::builder();
    }
    let mut builder = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .pool_max_idle_per_host(0)
        .timeout(Duration::from_millis(p.timeout_ms.into()));
    if loopback(url) || p.proxy.kind == "direct" {
        builder = builder.no_proxy();
        if url.host_str() == Some("localhost") {
            // Never let DNS or a system proxy route cleartext off the machine.
            builder = builder.resolve_to_addrs(
                "localhost",
                &[
                    (IpAddr::V4(Ipv4Addr::LOCALHOST), 0).into(),
                    (IpAddr::V6(Ipv6Addr::LOCALHOST), 0).into(),
                ],
            );
        }
    } else if let Some(proxy_url) = proxy_url(p)? {
        let mut proxy = Proxy::all(proxy_url).map_err(|_| invalid())?;
        let password = resolved
            .secret
            .proxy_password
            .as_deref()
            .unwrap_or_default();
        if !p.proxy.username.is_empty() {
            if password.len() > 255 && p.proxy.kind == "socks5" {
                return Err(invalid());
            }
            // reqwest passes these through Url setters before percent-decoding
            // for the proxy handshake. Preserve literal percent sequences.
            let password = zeroize::Zeroizing::new(password.replace('%', "%25"));
            proxy = proxy.basic_auth(&p.proxy.username.replace('%', "%25"), &password);
        } else if !password.is_empty() {
            return Err(invalid());
        }
        builder = builder.no_proxy().proxy(proxy);
    }
    builder.build().map_err(network_error)
}

pub(super) fn network_error(err: reqwest::Error) -> JsError {
    if err.is_timeout() {
        timeout_error()
    } else {
        error("AI_NETWORK", "AI request failed or was interrupted")
    }
}

pub(super) async fn send(
    resolved: &AiResolvedProvider,
    body: Option<Value>,
    stream: bool,
) -> Result<Response, JsError> {
    validate_provider(&resolved.provider)?;
    validate_credentials(&resolved.provider, &resolved.secret)?;
    let url = endpoint(&resolved.provider, body.is_none())?;
    let headers = headers(resolved)?;
    let client = client(resolved, &url)?;
    let request = match body {
        Some(value) => client.post(url).json(&value),
        None => client.get(url),
    };
    let response = request
        .headers(headers)
        .header(
            "accept",
            if stream {
                "text/event-stream"
            } else {
                "application/json"
            },
        )
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status();
    if !status.is_success() {
        // No reason phrase, provider body, URL, credentials or request details.
        return Err(
            JsError::Error(format!("AI provider HTTP {}", status.as_u16())).with_code("AI_HTTP"),
        );
    }
    Ok(response)
}
