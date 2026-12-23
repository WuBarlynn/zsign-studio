use base64::Engine;
use plist::Value;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

use crate::paths::default_output_dir;
use crate::settings::get_settings;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpaInfo {
    pub path: String,
    pub file_name: String,
    pub size: u64,
    pub modified_at: u64,
    pub bundle_id: String,
    pub name: String,
    pub version: String,
    pub build: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_os: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executable: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_folder_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
}

struct CacheEntry {
    mtime: u128,
    size: u64,
    used_at: u64,
    info: IpaInfo,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppBundleInfo {
    pub bundle_id: String,
    pub version: String,
    pub build: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_os: Option<String>,
}

static CACHE: OnceLock<Mutex<HashMap<String, CacheEntry>>> = OnceLock::new();

const CACHE_LIMIT: usize = 8;

fn cache() -> &'static Mutex<HashMap<String, CacheEntry>> {
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// Keeps the most recently used entries; icons can be large, so the cache is bounded.
fn trim_cache(entries: &mut HashMap<String, CacheEntry>, limit: usize) {
    while entries.len() > limit {
        let Some(oldest) = entries
            .iter()
            .min_by_key(|(_, entry)| entry.used_at)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        entries.remove(&oldest);
    }
}

fn as_string(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_string).map(str::to_string)
}

fn collect_icon_names(info: &plist::Dictionary) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut add = |value: Option<&Value>| {
        if let Some(text) = value.and_then(Value::as_string) {
            if !text.is_empty() && !names.iter().any(|name| name == text) {
                names.push(text.to_string());
            }
        }
    };

    if let Some(icons) = info.get("CFBundleIcons").and_then(Value::as_dictionary) {
        if let Some(primary) = icons
            .get("CFBundlePrimaryIcon")
            .and_then(Value::as_dictionary)
        {
            if let Some(files) = primary.get("CFBundleIconFiles").and_then(Value::as_array) {
                for file in files {
                    add(Some(file));
                }
            }
            add(primary.get("CFBundleIconName"));
        }
    }
    if let Some(icons) = info.get("CFBundleIcons~ipad").and_then(Value::as_dictionary) {
        if let Some(primary) = icons
            .get("CFBundlePrimaryIcon")
            .and_then(Value::as_dictionary)
        {
            if let Some(files) = primary.get("CFBundleIconFiles").and_then(Value::as_array) {
                for file in files {
                    add(Some(file));
                }
            }
        }
    }
    if let Some(files) = info.get("CFBundleIconFiles").and_then(Value::as_array) {
        for file in files {
            add(Some(file));
        }
    }
    add(info.get("CFBundleIconName"));
    names
}

const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

struct NormalizedImage {
    mime: &'static str,
    data: Vec<u8>,
}

fn png_chunk(chunk_type: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 12);
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let mut hasher = crc32fast::Hasher::new();
    hasher.update(chunk_type);
    hasher.update(data);
    out.extend_from_slice(&hasher.finalize().to_be_bytes());
    out
}

fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let a = a as i32;
    let b = b as i32;
    let c = c as i32;
    let p = a + b - c;
    let pa = (p - a).abs();
    let pb = (p - b).abs();
    let pc = (p - c).abs();
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

fn convert_cgbi_png(data: &[u8]) -> Option<Vec<u8>> {
    let mut offset = 8usize;
    let mut ihdr: Option<&[u8]> = None;
    let mut idat: Vec<u8> = Vec::new();

    while offset + 12 <= data.len() {
        let length = u32::from_be_bytes([
            data[offset],
            data[offset + 1],
            data[offset + 2],
            data[offset + 3],
        ]) as usize;
        let chunk_type = &data[offset + 4..offset + 8];
        let body_start = offset + 8;
        let body_end = body_start.checked_add(length)?;
        if body_end + 4 > data.len() {
            break;
        }
        match chunk_type {
            b"IHDR" => ihdr = Some(&data[body_start..body_end]),
            b"IDAT" => idat.extend_from_slice(&data[body_start..body_end]),
            b"IEND" => break,
            _ => {}
        }
        offset = body_end + 4;
    }

    let ihdr = ihdr?;
    if ihdr.len() < 13 || idat.is_empty() {
        return None;
    }
    let width = u32::from_be_bytes([ihdr[0], ihdr[1], ihdr[2], ihdr[3]]) as usize;
    let height = u32::from_be_bytes([ihdr[4], ihdr[5], ihdr[6], ihdr[7]]) as usize;
    let bit_depth = ihdr[8];
    let color_type = ihdr[9];
    let interlace = ihdr[12];
    if bit_depth != 8
        || interlace != 0
        || (color_type != 6 && color_type != 2)
        || width == 0
        || height == 0
        || width.saturating_mul(height) > 16_000_000
    {
        return None;
    }

    let mut raw = Vec::new();
    {
        let mut decoder = flate2::read::DeflateDecoder::new(Cursor::new(&idat));
        if decoder.read_to_end(&mut raw).is_err() {
            raw.clear();
            let mut decoder = flate2::read::ZlibDecoder::new(Cursor::new(&idat));
            if decoder.read_to_end(&mut raw).is_err() {
                return None;
            }
        }
    }

    let bpp = if color_type == 6 { 4 } else { 3 };
    let row_size = width.checked_mul(bpp)?;
    let has_filter_bytes = raw.len() >= height.saturating_mul(row_size + 1);
    if !has_filter_bytes && raw.len() < height.saturating_mul(row_size) {
        return None;
    }

    let mut pixels = vec![0u8; height * row_size];
    if has_filter_bytes {
        for y in 0..height {
            let filter = raw[y * (row_size + 1)];
            let src_row = y * (row_size + 1) + 1;
            let dst_row = y * row_size;
            for i in 0..row_size {
                let value = raw[src_row + i];
                let left = if i >= bpp { pixels[dst_row + i - bpp] } else { 0 };
                let up = if y > 0 {
                    pixels[(y - 1) * row_size + i]
                } else {
                    0
                };
                let up_left = if y > 0 && i >= bpp {
                    pixels[(y - 1) * row_size + i - bpp]
                } else {
                    0
                };
                let restored = match filter {
                    0 => value,
                    1 => value.wrapping_add(left),
                    2 => value.wrapping_add(up),
                    3 => value.wrapping_add(((left as u16 + up as u16) / 2) as u8),
                    4 => value.wrapping_add(paeth_predictor(left, up, up_left)),
                    _ => return None,
                };
                pixels[dst_row + i] = restored;
            }
        }
    } else {
        pixels.copy_from_slice(&raw[..height * row_size]);
    }

    let mut out = vec![0u8; height * (row_size + 1)];
    for y in 0..height {
        let dst_row = y * (row_size + 1);
        out[dst_row] = 0;
        for x in 0..width {
            let src = y * row_size + x * bpp;
            let dst = dst_row + 1 + x * bpp;
            let blue = pixels[src];
            let green = pixels[src + 1];
            let red = pixels[src + 2];
            if bpp == 4 {
                let alpha = pixels[src + 3];
                if alpha == 0 {
                    out[dst] = 0;
                    out[dst + 1] = 0;
                    out[dst + 2] = 0;
                } else {
                    let a = alpha as u32;
                    out[dst] = ((red as u32 * 255) / a).min(255) as u8;
                    out[dst + 1] = ((green as u32 * 255) / a).min(255) as u8;
                    out[dst + 2] = ((blue as u32 * 255) / a).min(255) as u8;
                }
                out[dst + 3] = alpha;
            } else {
                out[dst] = red;
                out[dst + 1] = green;
                out[dst + 2] = blue;
            }
        }
    }

    let mut ihdr_data = [0u8; 13];
    ihdr_data[0..4].copy_from_slice(&(width as u32).to_be_bytes());
    ihdr_data[4..8].copy_from_slice(&(height as u32).to_be_bytes());
    ihdr_data[8] = 8;
    ihdr_data[9] = color_type;
    ihdr_data[10] = 0;
    ihdr_data[11] = 0;
    ihdr_data[12] = 0;

    let mut encoder =
        flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(&out).ok()?;
    let compressed = encoder.finish().ok()?;

    let mut png = Vec::new();
    png.extend_from_slice(&PNG_SIGNATURE);
    png.extend_from_slice(&png_chunk(b"IHDR", &ihdr_data));
    png.extend_from_slice(&png_chunk(b"IDAT", &compressed));
    png.extend_from_slice(&png_chunk(b"IEND", &[]));
    Some(png)
}

fn normalize_image(data: &[u8]) -> Option<NormalizedImage> {
    if data.len() < 8 {
        return None;
    }
    if data[0..8] == PNG_SIGNATURE {
        if data.windows(4).any(|window| window == b"CgBI") {
            let converted = convert_cgbi_png(data)?;
            return Some(NormalizedImage {
                mime: "image/png",
                data: converted,
            });
        }
        return Some(NormalizedImage {
            mime: "image/png",
            data: data.to_vec(),
        });
    }
    if data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff {
        return Some(NormalizedImage {
            mime: "image/jpeg",
            data: data.to_vec(),
        });
    }
    if data.len() >= 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        return Some(NormalizedImage {
            mime: "image/webp",
            data: data.to_vec(),
        });
    }
    if data.len() >= 3 && &data[0..3] == b"GIF" {
        return Some(NormalizedImage {
            mime: "image/gif",
            data: data.to_vec(),
        });
    }
    None
}

fn is_artwork(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("itunesartwork") else {
        return false;
    };
    matches!(
        rest,
        "" | "@2x" | ".png" | "@2x.png" | ".jpg" | "@2x.jpg" | ".jpeg" | "@2x.jpeg"
    )
}

struct EntryMeta {
    index: usize,
    name: String,
    size: u64,
}

fn icon_candidates(
    entries: &[EntryMeta],
    app_folder: &str,
    icon_names: &[String],
) -> Vec<usize> {
    let prefix = format!("Payload/{app_folder}/");
    let mut named: Vec<&EntryMeta> = Vec::new();
    let mut artwork: Vec<&EntryMeta> = Vec::new();
    let mut loose: Vec<&EntryMeta> = Vec::new();

    for entry in entries {
        if entry.name.ends_with('/') {
            continue;
        }
        if is_artwork(&entry.name) {
            artwork.push(entry);
            continue;
        }
        let Some(relative) = entry.name.strip_prefix(&prefix) else {
            continue;
        };
        if relative.contains('/') {
            continue;
        }
        let lower = relative.to_ascii_lowercase();
        if !(lower.ends_with(".png")
            || lower.ends_with(".jpg")
            || lower.ends_with(".jpeg")
            || lower.ends_with(".webp"))
        {
            continue;
        }
        let base = relative
            .rsplit_once('.')
            .map(|(stem, _)| stem)
            .unwrap_or(relative);
        let matched_by_name = icon_names.iter().any(|name| {
            base == name
                || base.starts_with(&format!("{name}@"))
                || base.starts_with(&format!("{name}~"))
        });
        let lower_base = base.to_ascii_lowercase();
        let looks_like_icon =
            lower_base.starts_with("appicon") || lower_base.starts_with("icon");
        if matched_by_name || looks_like_icon {
            named.push(entry);
        } else {
            loose.push(entry);
        }
    }

    let by_size = |a: &&EntryMeta, b: &&EntryMeta| b.size.cmp(&a.size);
    named.sort_by(by_size);
    artwork.sort_by(by_size);
    loose.sort_by(by_size);
    named
        .into_iter()
        .chain(artwork)
        .chain(loose)
        .map(|entry| entry.index)
        .collect()
}

pub fn inspect_ipa(ipa_path: &str) -> Result<IpaInfo, String> {
    let absolute = std::fs::canonicalize(ipa_path)
        .unwrap_or_else(|_| PathBuf::from(ipa_path));
    let metadata = std::fs::metadata(&absolute)
        .map_err(|_| format!("无法读取文件：{}", absolute.display()))?;
    if !metadata.is_file() {
        return Err("请选择 .ipa 文件".to_string());
    }

    let mtime = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let size = metadata.len();
    let key = absolute.display().to_string();

    if let Some(entry) = cache().lock().unwrap().get_mut(&key) {
        if entry.mtime == mtime && entry.size == size {
            entry.used_at = now_ms();
            return Ok(entry.info.clone());
        }
    }

    let file = File::open(&absolute).map_err(|_| "无法读取 IPA，文件可能已损坏".to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "无法读取 IPA，文件可能已损坏".to_string())?;

    let mut entries: Vec<EntryMeta> = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        if let Ok(entry) = archive.by_index(index) {
            entries.push(EntryMeta {
                index,
                name: entry.name().to_string(),
                size: entry.size(),
            });
        }
    }

    let mut info_index: Option<usize> = None;
    let mut app_folder = String::new();
    for entry in &entries {
        let name = &entry.name;
        let Some(rest) = name.strip_prefix("Payload/") else {
            continue;
        };
        let Some((folder, file)) = rest.split_once('/') else {
            continue;
        };
        if file.eq_ignore_ascii_case("Info.plist") && folder.to_ascii_lowercase().ends_with(".app") {
            info_index = Some(entry.index);
            app_folder = folder.to_string();
            break;
        }
    }

    let info_index = info_index
        .ok_or_else(|| "IPA 中未找到 Payload/*.app/Info.plist，不是有效的 iOS 应用包".to_string())?;

    let mut info_bytes = Vec::new();
    {
        let mut entry = archive
            .by_index(info_index)
            .map_err(|_| "无法读取 IPA 中的 Info.plist".to_string())?;
        entry
            .read_to_end(&mut info_bytes)
            .map_err(|_| "无法读取 IPA 中的 Info.plist".to_string())?;
    }
    let plist_value = Value::from_reader(Cursor::new(&info_bytes))
        .map_err(|_| "无法解析 IPA 中的 Info.plist".to_string())?;
    let info = plist_value
        .as_dictionary()
        .ok_or_else(|| "无法解析 IPA 中的 Info.plist".to_string())?;

    let file_stem = absolute
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "App".to_string());
    let display_name = as_string(info.get("CFBundleDisplayName"))
        .or_else(|| as_string(info.get("CFBundleName")))
        .or_else(|| {
            let folder = app_folder.clone();
            Some(folder.trim_end_matches(".app").trim_end_matches(".APP").to_string())
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| file_stem.clone());

    let mut result = IpaInfo {
        path: absolute.display().to_string(),
        file_name: absolute
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| file_stem.clone()),
        size,
        modified_at: mtime as u64,
        bundle_id: as_string(info.get("CFBundleIdentifier")).unwrap_or_else(|| "未知".to_string()),
        name: display_name,
        version: as_string(info.get("CFBundleShortVersionString"))
            .or_else(|| as_string(info.get("CFBundleVersion")))
            .unwrap_or_else(|| "1.0".to_string()),
        build: as_string(info.get("CFBundleVersion")).unwrap_or_else(|| "1".to_string()),
        min_os: as_string(info.get("MinimumOSVersion")),
        executable: as_string(info.get("CFBundleExecutable")),
        app_folder_name: Some(app_folder.clone()),
        icon_data_url: None,
    };

    let icon_names = collect_icon_names(info);
    for index in icon_candidates(&entries, &app_folder, &icon_names) {
        let Ok(mut entry) = archive.by_index(index) else {
            continue;
        };
        if entry.size() > 4 * 1024 * 1024 {
            continue;
        }
        let mut data = Vec::new();
        if entry.read_to_end(&mut data).is_err() || data.is_empty() {
            continue;
        }
        if let Some(image) = normalize_image(&data) {
            let encoded = base64::engine::general_purpose::STANDARD.encode(image.data);
            result.icon_data_url = Some(format!("data:{};base64,{}", image.mime, encoded));
            break;
        }
    }

    {
        let mut entries = cache().lock().unwrap();
        entries.insert(
            key,
            CacheEntry {
                mtime,
                size,
                used_at: now_ms(),
                info: result.clone(),
            },
        );
        trim_cache(&mut entries, CACHE_LIMIT);
    }
    Ok(result)
}

/// Reads only the main app metadata, without icon extraction. Used to verify signed output.
pub fn read_app_bundle_info(ipa_path: &Path) -> Result<AppBundleInfo, String> {
    let file =
        File::open(ipa_path).map_err(|_| format!("无法读取 IPA：{}", ipa_path.display()))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "IPA 不是有效的 ZIP 归档".to_string())?;

    let mut info_index: Option<usize> = None;
    for index in 0..archive.len() {
        let Ok(entry) = archive.by_index(index) else {
            continue;
        };
        let name = entry.name().to_string();
        let Some(rest) = name.strip_prefix("Payload/") else {
            continue;
        };
        let Some((folder, file_name)) = rest.split_once('/') else {
            continue;
        };
        if file_name.eq_ignore_ascii_case("Info.plist")
            && folder.to_ascii_lowercase().ends_with(".app")
        {
            info_index = Some(index);
            break;
        }
    }

    let index = info_index.ok_or_else(|| "IPA 中未找到主应用 Info.plist".to_string())?;
    let mut bytes = Vec::new();
    {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| "无法读取 IPA 中的 Info.plist".to_string())?;
        entry
            .read_to_end(&mut bytes)
            .map_err(|_| "无法读取 IPA 中的 Info.plist".to_string())?;
    }
    let value = Value::from_reader(Cursor::new(&bytes))
        .map_err(|_| "无法解析 IPA 中的 Info.plist".to_string())?;
    let info = value
        .as_dictionary()
        .ok_or_else(|| "无法解析 IPA 中的 Info.plist".to_string())?;

    Ok(AppBundleInfo {
        bundle_id: as_string(info.get("CFBundleIdentifier")).unwrap_or_default(),
        version: as_string(info.get("CFBundleShortVersionString"))
            .or_else(|| as_string(info.get("CFBundleVersion")))
            .unwrap_or_default(),
        build: as_string(info.get("CFBundleVersion")).unwrap_or_default(),
        min_os: as_string(info.get("MinimumOSVersion")),
    })
}

fn sanitize_file_name(value: &str) -> String {
    let mut cleaned = String::with_capacity(value.len());
    for ch in value.chars() {
        if "\\/:*?\"<>|".contains(ch) {
            cleaned.push('_');
        } else {
            cleaned.push(ch);
        }
    }
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.trim().chars().take(80).collect()
}

pub fn suggest_output_path(app: &AppHandle, ipa_path: &str, app_name: Option<&str>) -> String {    let settings = get_settings(app);
    let dir = if settings.output_dir.trim().is_empty() {
        default_output_dir(app)
    } else {
        crate::paths::ensure_dir(Path::new(&settings.output_dir))
    };
    let fallback = Path::new(ipa_path)
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "App".to_string());
    let base = sanitize_file_name(app_name.filter(|value| !value.trim().is_empty()).unwrap_or(&fallback));
    let base = if base.is_empty() { "App".to_string() } else { base };
    let mut candidate = dir.join(format!("{base}-signed.ipa"));
    let mut index = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{base}-signed-{index}.ipa"));
        index += 1;
    }
    candidate.display().to_string()
}

/// macOS archive tools often leave AppleDouble metadata such as
/// `Payload/._App.app` or `__MACOSX/...` in an IPA. iOS treats those entries
/// as app bundles and fails installation with IXErrorDomain 10
/// ("Failed to create CFBundle ... File not found").
pub fn is_apple_double(name: &str) -> bool {
    name.split('/').any(|part| part.starts_with("._"))
        || name.split('/').any(|part| part == "__MACOSX")
}

pub fn has_apple_double_entries(source: &Path) -> Result<bool, String> {
    let file = File::open(source).map_err(|_| "无法读取 IPA，文件可能已损坏".to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "IPA 不是有效的 ZIP 归档".to_string())?;
    for index in 0..archive.len() {
        if let Ok(entry) = archive.by_index(index) {
            if is_apple_double(entry.name()) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Rewrites the IPA without AppleDouble entries. Compression methods and unix
/// permissions are preserved so the app bundle itself stays untouched.
pub fn strip_apple_double_entries(source: &Path, destination: &Path) -> Result<bool, String> {
    let file = File::open(source).map_err(|_| "无法读取 IPA，文件可能已损坏".to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "IPA 不是有效的 ZIP 归档".to_string())?;
    let output =
        File::create(destination).map_err(|err| format!("无法创建临时 IPA：{err}"))?;
    let mut writer = zip::ZipWriter::new(output);
    let mut stripped = false;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| "无法读取 IPA 归档条目".to_string())?;
        let name = entry.name().to_string();
        if is_apple_double(&name) {
            stripped = true;
            continue;
        }
        let mut options = zip::write::SimpleFileOptions::default()
            .compression_method(entry.compression());
        if let Some(mode) = entry.unix_mode() {
            options = options.unix_permissions(mode);
        }
        if entry.is_dir() {
            writer
                .add_directory(name, options)
                .map_err(|err| format!("写入临时 IPA 失败：{err}"))?;
        } else {
            writer
                .start_file(name, options)
                .map_err(|err| format!("写入临时 IPA 失败：{err}"))?;
            std::io::copy(&mut entry, &mut writer)
                .map_err(|err| format!("写入临时 IPA 失败：{err}"))?;
        }
    }
    writer
        .finish()
        .map_err(|err| format!("完成临时 IPA 失败：{err}"))?;
    Ok(stripped)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(used_at: u64) -> CacheEntry {
        CacheEntry {
            mtime: 0,
            size: 0,
            used_at,
            info: IpaInfo {
                path: String::new(),
                file_name: String::new(),
                size: 0,
                modified_at: 0,
                bundle_id: String::new(),
                name: String::new(),
                version: String::new(),
                build: String::new(),
                min_os: None,
                executable: None,
                app_folder_name: None,
                icon_data_url: None,
            },
        }
    }

    #[test]
    fn recognizes_apple_double_entries() {
        assert!(is_apple_double("Payload/._Runner.app"));
        assert!(is_apple_double("Payload/App.app/._Info.plist"));
        assert!(is_apple_double("__MACOSX/._Runner.app"));
        assert!(is_apple_double("__MACOSX/Payload/._Runner.app"));
        assert!(!is_apple_double("Payload/Runner.app/Info.plist"));
    }

    #[test]
    fn strips_apple_double_entries_from_an_ipa() {
        let dir = std::env::temp_dir().join(format!("zsign-ipa-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.ipa");
        {
            let mut writer = zip::ZipWriter::new(File::create(&source).unwrap());
            let options = zip::write::SimpleFileOptions::default();
            for (name, body) in [
                ("Payload/Runner.app/Info.plist", &b"plist"[..]),
                ("Payload/._Runner.app", &b"junk"[..]),
                ("__MACOSX/._Runner.app", &b"junk"[..]),
            ] {
                writer.start_file(name, options).unwrap();
                writer.write_all(body).unwrap();
            }
            writer.finish().unwrap();
        }
        assert!(has_apple_double_entries(&source).unwrap());
        let target = dir.join("clean.ipa");
        assert!(strip_apple_double_entries(&source, &target).unwrap());
        assert!(!has_apple_double_entries(&target).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn trims_the_least_recently_used_ipa_entries() {
        let mut entries = HashMap::new();
        for (key, used) in [("a", 1u64), ("b", 2), ("c", 3)] {
            entries.insert(key.to_string(), entry(used));
        }
        trim_cache(&mut entries, 2);
        assert_eq!(entries.len(), 2);
        assert!(!entries.contains_key("a"));
        assert!(entries.contains_key("b"));
        assert!(entries.contains_key("c"));
    }
}
