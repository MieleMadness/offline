use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs::File, io::Read, time::Duration};

// Google DeepMind EmbeddingGemma 2 (Apache-2.0). Current bridge uses local Ollama.
const TEXT_MODEL: &str = "embeddinggemma-2:440m";
const IMAGE_MODEL: &str = TEXT_MODEL;
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Candidate {
    id: String,
    text: String,
}
#[derive(Serialize)]
pub struct Match {
    pub id: String,
    pub reason: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchStatus {
    text_ready: bool,
    images_ready: bool,
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|_| "Local AI client unavailable".into())
}

async fn read_response(mut response: reqwest::Response) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err("The local model could not complete this request. Check that Ollama is running and has enough free memory.".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Local model response interrupted")?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err("Local model response exceeded the safety limit.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Local model returned invalid data.".into())
}

async fn installed(client: &reqwest::Client, model: &str) -> Result<bool, String> {
    let response = client
        .get("http://127.0.0.1:11434/api/tags")
        .send()
        .await
        .map_err(|_| "Start Ollama to use local AI search.")?;
    let value = read_response(response).await?;
    Ok(value["models"].as_array().is_some_and(|models| {
        models
            .iter()
            .any(|m| m["name"] == model && m["size"].as_u64().unwrap_or(0) > 1_000_000)
    }))
}

#[tauri::command]
pub async fn ai_search_status() -> Result<SearchStatus, String> {
    let client = client()?;
    Ok(SearchStatus {
        text_ready: installed(&client, TEXT_MODEL).await?,
        images_ready: installed(&client, IMAGE_MODEL).await?,
    })
}

// Only model assets are downloaded. This command accepts no archive or query input.
#[tauri::command]
pub async fn ai_install_search_model(images: bool) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(1800))
        .build()
        .map_err(|_| "Local AI client unavailable")?;
    let model = if images { IMAGE_MODEL } else { TEXT_MODEL };
    let response = client
        .post("http://127.0.0.1:11434/api/pull")
        .json(&json!({"model":model,"stream":false}))
        .send()
        .await
        .map_err(|_| "Model download interrupted. Start Ollama and try again.")?;
    let value = read_response(response).await?;
    if value["status"] != "success" {
        return Err("Model download did not finish. Try again.".into());
    }
    Ok(())
}

async fn embeddings(
    client: &reqwest::Client,
    inputs: Vec<String>,
) -> Result<Vec<Vec<f64>>, String> {
    if !installed(client, TEXT_MODEL).await? {
        return Err("Download the text search model first.".into());
    }
    let count = inputs.len();
    let response = client
        .post("http://127.0.0.1:11434/api/embed")
        .json(&json!({"model":TEXT_MODEL,"input":inputs,"truncate":false,"keep_alive":0}))
        .send()
        .await
        .map_err(|_| "Local text search interrupted.")?;
    let value = read_response(response).await?;
    let vectors: Vec<Vec<f64>> = serde_json::from_value(value["embeddings"].clone())
        .map_err(|_| "The text model returned invalid embeddings.")?;
    let dimensions = vectors.first().map_or(0, Vec::len);
    if vectors.len() != count
        || dimensions == 0
        || dimensions > 4096
        || vectors
            .iter()
            .any(|v| local_ai_contract::validate_vector(v, dimensions).is_err())
    {
        return Err("The text model returned incompatible embeddings.".into());
    }
    Ok(vectors)
}

fn cosine(left: &[f64], right: &[f64]) -> f64 {
    let dot: f64 = left.iter().zip(right).map(|(a, b)| a * b).sum();
    let left_norm: f64 = left.iter().map(|x| x * x).sum();
    let right_norm: f64 = right.iter().map(|x| x * x).sum();
    let divisor = (left_norm * right_norm).sqrt();
    if divisor == 0.0 {
        return 0.0;
    }
    (dot / divisor).clamp(-1.0, 1.0)
}

async fn rank(
    client: &reqwest::Client,
    query: &str,
    candidates: Vec<Candidate>,
) -> Result<Vec<Match>, String> {
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    let mut inputs = vec![format!("task: search result | query: {query}")];
    inputs.extend(
        candidates
            .iter()
            .map(|c| format!("title: Archive | text: {}", c.text)),
    );
    let vectors = embeddings(client, inputs).await?;
    let mut scored: Vec<_> = candidates
        .into_iter()
        .zip(&vectors[1..])
        .map(|(c, v)| (cosine(&vectors[0], v), c))
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(scored
        .into_iter()
        .take(10)
        .map(|(score, c)| Match {
            id: c.id,
            reason: format!("Similarity {score:.3} · {}", c.text),
        })
        .collect())
}

pub(crate) fn validate_query(query: &str) -> Result<(), String> {
    if query.trim().is_empty() || query.len() > 1000 {
        return Err("Enter a query of at most 1000 UTF-8 bytes.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn ai_text_search(
    query: String,
    candidates: Vec<Candidate>,
) -> Result<Vec<Match>, String> {
    validate_query(&query)?;
    if candidates.len() > 30
        || candidates
            .iter()
            .any(|c| c.text.len() > 2000 || c.id.len() > 100)
    {
        return Err("Search up to 30 preview records per request.".into());
    }
    rank(&client()?, &query, candidates).await
}

fn image_members(file: &mut File) -> Result<Vec<(String, String)>, String> {
    let mut zip = crate::faces::open_verified_zip(file)?;
    if zip.len() > 250_000 {
        return Err("Too many ZIP entries.".into());
    }
    let mut images = Vec::new();
    for i in 0..zip.len() {
        if images.len() == 8 {
            break;
        }
        let mut entry = zip.by_index(i).map_err(|_| "Unreadable ZIP entry.")?;
        let name = entry.name().to_owned();
        let lower = name.to_ascii_lowercase();
        if !lower.ends_with(".jpg") && !lower.ends_with(".jpeg") && !lower.ends_with(".png") {
            continue;
        }
        if entry.enclosed_name().is_none()
            || name.len() > 4096
            || name.contains('\\')
            || name.contains(':')
            || name.chars().any(char::is_control)
            || entry.size() > 4 * 1024 * 1024
        {
            continue;
        }
        let mut bytes = Vec::new();
        entry
            .by_ref()
            .take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Image read failed.")?;
        if bytes.len() > 4 * 1024 * 1024 {
            continue;
        }
        if !(bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.starts_with(b"\xff\xd8\xff")) {
            continue;
        }
        let dimensions =
            imagesize::blob_size(&bytes).map_err(|_| "Image header is damaged or unsupported.")?;
        if dimensions.width == 0
            || dimensions.height == 0
            || dimensions.width.saturating_mul(dimensions.height) > 25_000_000
        {
            continue;
        }
        images.push((
            name,
            base64::engine::general_purpose::STANDARD.encode(bytes),
        ));
    }
    Ok(images)
}

#[tauri::command]
pub async fn ai_image_search(
    query: String, token: String, sources: tauri::State<'_, crate::faces::MediaSources>,
) -> Result<Vec<Match>, String> {
    search_verified_images(query, token, &sources).await
}

async fn search_verified_images(
    query: String, token: String, sources: &crate::faces::MediaSources,
) -> Result<Vec<Match>, String> {
    sources.source(&token)?;
    validate_query(&query)?;
    let client = client()?;
    if !installed(&client, IMAGE_MODEL).await? {
        return Err("Download the image search model first.".into());
    }
    let images = sources.source(&token)?.read(image_members).await?;
    if images.is_empty() { return Ok(Vec::new()); }
    // EmbeddingGemma 2 maps text and images into one embedding space.
    // An embedding model does not produce image captions.
    let query_vector = embeddings(&client, vec![format!("task: search result | query: {query}")])
        .await?.remove(0);
    let mut scored = Vec::new();
    for (name, image) in images {
        sources.source(&token)?;
        let response = client.post("http://127.0.0.1:11434/api/embed")
            .json(&json!({"model":IMAGE_MODEL,"input":[{"image":image}],
                "truncate":false,"keep_alive":0}))
            .send().await.map_err(|_| "Local image embedding interrupted.")?;
        let value = read_response(response).await?;
        let mut vectors: Vec<Vec<f64>> = serde_json::from_value(value["embeddings"].clone())
            .map_err(|_| "The local image model returned invalid embeddings.")?;
        if vectors.len() != 1 || local_ai_contract::validate_vector(&vectors[0], query_vector.len()).is_err() {
            return Err("The image model returned incompatible embedding dimensions.".into());
        }
        scored.push((cosine(&query_vector, &vectors.remove(0)), name));
    }
    scored.sort_by(|a,b| b.0.total_cmp(&a.0));
    sources.source(&token)?;
    Ok(scored.into_iter().take(8).map(|(score,name)| Match {
        id: name, reason: format!("Visual similarity {score:.3} · EmbeddingGemma 2"),
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_direction_independently_of_vector_length_and_handles_zero() {
        assert!((cosine(&[2.0, 0.0], &[1.0, 0.0]) - 1.0).abs() < 1e-9);
        assert_eq!(cosine(&[1.0, 0.0], &[-1.0, 0.0]), -1.0);
        assert_eq!(cosine(&[1.0, 0.0], &[0.0, 1.0]), 0.0);
        assert_eq!(cosine(&[0.0, 0.0], &[1.0, 0.0]), 0.0);
    }

    #[test]
    fn rejects_invalid_inputs_before_contacting_a_model() {
        tauri::async_runtime::block_on(async {
            assert!(ai_text_search(" ".into(), vec![]).await.is_err());
            let candidates = (0..31)
                .map(|i| Candidate {
                    id: i.to_string(),
                    text: "synthetic".into(),
                })
                .collect();
            assert!(ai_text_search("weather".into(), candidates).await.is_err());
            assert!(ai_embed_texts(vec!["synthetic".into(); 17], false).await.is_err());
            assert!(ai_embed_texts(vec!["one".into(), "two".into()], true).await.is_err());
            assert!(ai_embed_texts(vec!["x".repeat(2001)], false).await.is_err());
        });
    }

    // Fully synthetic 2x2 test pixels encoded directly in source.
    fn fixture_png(red: bool) -> Vec<u8> {
        let encoded = if red {
            "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=="
        } else {
            "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNgYPgPRmAKABf2A/1+6zfzAAAAAElFTkSuQmCC"
        };
        base64::engine::general_purpose::STANDARD.decode(encoded).unwrap()
    }

    fn fixture_zip(entries: &[(&str, &[u8])]) -> std::path::PathBuf {
        use std::io::Write;
        use zip::write::SimpleFileOptions;
        let name = format!(
            "offline-ai-fixture-{}-{}.zip",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let path = std::env::temp_dir().join(name);
        let file = File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        for (name, bytes) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn excludes_unsafe_and_oversized_image_members() {
        let png = fixture_png(true);
        let mut oversized = png.to_vec();
        oversized[16..20].copy_from_slice(&100_000_u32.to_be_bytes());
        oversized[20..24].copy_from_slice(&100_000_u32.to_be_bytes());
        let path = fixture_zip(&[
            ("../private.png", &png),
            ("huge.png", &oversized),
            ("photos/valid.png", &png),
        ]);
        let result = image_members(&mut File::open(&path).unwrap());
        std::fs::remove_file(path).unwrap();
        let images = result.unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0].0, "photos/valid.png");
    }

    #[test]
    #[ignore = "Requires local Ollama and EmbeddingGemma 2:440m"]
    fn local_text_inference_ranks_by_meaning() {
        let results = tauri::async_runtime::block_on(ai_text_search(
            "rainy weather".into(),
            vec![
                Candidate {
                    id: "umbrella".into(),
                    text: "I packed an umbrella and waterproof boots.".into(),
                },
                Candidate {
                    id: "pasta".into(),
                    text: "We cooked pasta with tomato sauce.".into(),
                },
            ],
        ))
        .unwrap();
        assert_eq!(results[0].id, "umbrella");
    }

    #[test]
    #[ignore = "Requires local Ollama and EmbeddingGemma 2:440m"]
    fn local_image_inference_ranks_by_visual_content() {
        let red = fixture_png(true);
        let blue = fixture_png(false);
        let path = fixture_zip(&[
            ("photos/red-square.png", &red),
            ("photos/blue-square.png", &blue),
        ]);
        let sources = crate::faces::MediaSources::default();
        let token = sources.register(File::open(&path).unwrap(), sources.generation()).unwrap();
        let result = tauri::async_runtime::block_on(search_verified_images(
            "a red square".into(), token, &sources,
        ));
        drop(sources);
        std::fs::remove_file(path).unwrap();
        assert_eq!(result.unwrap()[0].id, "photos/red-square.png");
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingBatch {
    model_revision: String,
    vectors: Vec<Vec<f64>>,
}

#[tauri::command]
pub async fn ai_text_model_revision() -> Result<String, String> {
    let response = client()?
        .get("http://127.0.0.1:11434/api/tags")
        .send()
        .await
        .map_err(|_| "Start Ollama to use local search.")?;
    let value = read_response(response).await?;
    value["models"]
        .as_array()
        .and_then(|models| models.iter().find(|m| m["name"] == TEXT_MODEL))
        .and_then(|m| m["digest"].as_str())
        .map(str::to_owned)
        .ok_or("Download the text search model first.".into())
}

#[tauri::command]
pub async fn ai_embed_texts(texts: Vec<String>, query: bool) -> Result<EmbeddingBatch, String> {
    if texts.is_empty()
        || texts.len() > 16
        || (query && texts.len() != 1)
        || texts
            .iter()
            .any(|text| text.len() > if query { 1000 } else { 2000 })
    {
        return Err("The search batch exceeds the supported size.".into());
    }
    let revision = ai_text_model_revision().await?;
    let inputs = texts
        .into_iter()
        .map(|text| {
            if query {
                format!("task: search result | query: {text}")
            } else {
                format!("title: Archive | text: {text}")
            }
        })
        .collect();
    let vectors = embeddings(&client()?, inputs).await?;
    if ai_text_model_revision().await? != revision {
        return Err("The search model changed. Rebuild the workspace index.".into());
    }
    Ok(EmbeddingBatch {
        model_revision: revision,
        vectors,
    })
}
