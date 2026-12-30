//! Native AI requests, permission checks and provider protocols.

pub(crate) mod engine;
pub(crate) mod policy;
pub(crate) mod transport;
pub(crate) mod types;

use base64::{Engine, engine::general_purpose::STANDARD};
use nsh_core::{
    file_dialog::{FileFilter, SaveDialog},
    prelude::*,
};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
};
use types::AiAttachment;
use url::Url;

const MAX_ATTACHMENT: u64 = 5 * 1024 * 1024;

/// User-initiated file drops and exports. These are not model tools.
#[module]
pub struct AiFiles;

#[module]
impl AiFiles {
    /// Decode one local file dropped on the composer, without exposing its path.
    pub async fn read_attachment(uri: String) -> Result<String, JsError> {
        blocking(move || {
            let attachment = read_drop(&uri)?;
            serde_json::to_string(&attachment).map_err(|_| attachment_error())
        })
        .await
        .map_err(|_| attachment_error())?
    }

    /// Save Markdown or JSON through the system dialog. False means cancelled.
    pub async fn save_file(format: String, content: String) -> Result<bool, JsError> {
        let label = match format.as_str() {
            "md" => "Markdown",
            "json" => "JSON",
            _ => return Err(export_error()),
        };
        let dialog = SaveDialog::new()
            .file_name(format!("ferrix-ai.{format}"))
            .filter(FileFilter::new(label, [format]));
        let Some(path) = pick_save_path(dialog).await.map_err(|_| export_error())? else {
            return Ok(false);
        };
        blocking(move || save_export(&path, &content))
            .await
            .map_err(|_| export_error())?
            .map_err(|_| export_error())?;
        Ok(true)
    }
}

fn export_error() -> JsError {
    JsError::Error("Cannot save AI export".into()).with_code("EXPORT_FAILED")
}

fn save_export(path: &Path, content: &str) -> std::io::Result<()> {
    let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(content.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

fn attachment_error() -> JsError {
    JsError::Error("Invalid or unavailable AI attachment".into()).with_code("INVALID_ATTACHMENT")
}

fn read_drop(uri: &str) -> Result<AiAttachment, JsError> {
    let url = Url::parse(uri).map_err(|_| attachment_error())?;
    if url.scheme() != "file"
        || url.host().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path().starts_with("//")
    {
        return Err(attachment_error());
    }
    let path = url.to_file_path().map_err(|_| attachment_error())?;
    // Reject UNC, device and verbatim paths even after percent decoding.
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(std::path::Component::Prefix(prefix))
            if matches!(prefix.kind(), std::path::Prefix::Disk(_))
    ) {
        return Err(attachment_error());
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(attachment_error)?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .ok_or_else(attachment_error)?
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "txt" | "log" | "json" | "csv" | "lua" | "redis" => "text/plain",
        _ => return Err(attachment_error()),
    };
    let meta = fs::symlink_metadata(&path).map_err(|_| attachment_error())?;
    if !meta.is_file() || meta.len() > MAX_ATTACHMENT {
        return Err(attachment_error());
    }
    let file = File::open(&path).map_err(|_| attachment_error())?;
    if !file.metadata().map_err(|_| attachment_error())?.is_file() {
        return Err(attachment_error());
    }
    // A dropped file may grow between the metadata check and this read.
    let mut bytes = Vec::new();
    file.take(MAX_ATTACHMENT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| attachment_error())?;
    let size = bytes.len() as u32;
    if bytes.is_empty() || bytes.len() as u64 > MAX_ATTACHMENT {
        return Err(attachment_error());
    }
    let (kind, data) = if mime == "text/plain" {
        if bytes.contains(&0) {
            return Err(attachment_error());
        }
        (
            "text",
            String::from_utf8(bytes).map_err(|_| attachment_error())?,
        )
    } else {
        let matches = match mime {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
            "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        };
        if !matches {
            return Err(attachment_error());
        }
        ("image", STANDARD.encode(bytes))
    };
    Ok(AiAttachment {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.to_owned(),
        mime_type: mime.into(),
        kind: kind.into(),
        data,
        size,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropped_files_hide_paths_and_preserve_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("合成 数据.JsOn");
        fs::write(&path, r#"{"a":1}"#).unwrap();
        let attachment = read_drop(Url::from_file_path(&path).unwrap().as_str()).unwrap();
        assert_eq!(attachment.name, "合成 数据.JsOn");
        assert_eq!(attachment.data, r#"{"a":1}"#);
        assert_eq!(attachment.size, 7);
        assert_eq!(attachment.kind, "text");

        let path = dir.path().join("sample.gif");
        let image = STANDARD
            .decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")
            .unwrap();
        fs::write(&path, &image).unwrap();
        let attachment = read_drop(Url::from_file_path(&path).unwrap().as_str()).unwrap();
        assert_eq!(attachment.mime_type, "image/gif");
        assert_eq!(STANDARD.decode(attachment.data).unwrap(), image);
    }

    #[test]
    fn rejects_remote_non_regular_oversized_and_mismatched_drops() {
        for uri in [
            "https://example.invalid/a.txt",
            "file://server/a.txt",
            "file:////server/a.txt",
        ] {
            assert!(read_drop(uri).is_err());
        }
        let dir = tempfile::tempdir().unwrap();
        let reject = |name: &str| {
            assert!(
                read_drop(Url::from_file_path(dir.path().join(name)).unwrap().as_str()).is_err()
            );
        };
        fs::create_dir(dir.path().join("dir.txt")).unwrap();
        reject("dir.txt");
        File::create(dir.path().join("big.log"))
            .unwrap()
            .set_len(MAX_ATTACHMENT + 1)
            .unwrap();
        reject("big.log");
        for (name, bytes) in [
            ("bad.txt", &[0xff][..]),
            ("data.png", b"text"),
            ("file.exe", b"valid"),
        ] {
            fs::write(dir.path().join(name), bytes).unwrap();
            reject(name);
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path().join("file.exe"), dir.path().join("link.txt"))
                .unwrap();
            reject("link.txt");
        }
    }

    #[test]
    fn export_replaces_contents_without_partial_suffixes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("chat.md");
        fs::write(&path, "previous message").unwrap();
        save_export(&path, "# 会话").unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "# 会话");
    }
}
