//! Non-executing HTML adapter for recognizable Meta export layouts.
//! This parser never renders source HTML in the WebView or loads external resources.

use std::collections::BTreeMap;
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use scraper::{ElementRef, Html, Node, Selector};

use super::{
    category_for, media_reference, Conversation, DataCategory, DataRecord, Message, Post,
    MAX_CONVERSATIONS, MAX_DATA_RECORDS, MAX_MESSAGES, MAX_POSTS, MAX_TEXT_CHARS,
};

fn select(css: &str) -> Selector {
    Selector::parse(css).expect("static internal CSS selector should parse")
}

#[derive(Default)]
struct CardText {
    value: String,
    chars: usize,
    separator: Option<char>,
    truncated: bool,
}

impl CardText {
    fn line_break(&mut self) { self.separator = Some('\n'); }

    fn push(&mut self, ch: char) {
        if self.chars == MAX_TEXT_CHARS { self.truncated = true; }
        else { self.value.push(ch); self.chars += 1; }
    }

    fn append(&mut self, raw: &str) {
        for ch in raw.chars() {
            if self.truncated { break; }
            // Collapse HTML source whitespace, preserving non-breaking spaces.
            if ch.is_ascii_whitespace() {
                if self.separator.is_none() { self.separator = Some(' '); }
            } else {
                if let Some(separator) = self.separator.take() {
                    if !self.value.is_empty() { self.push(separator); }
                }
                self.push(ch);
            }
        }
    }

    fn finish(mut self) -> String {
        if self.truncated {
            self.value.truncate(self.value.trim_end().len());
            self.value.push('…');
        }
        self.value
    }
}

fn block_separator(tag: &str) -> bool {
    matches!(tag, "address" | "article" | "aside" | "blockquote" | "div" | "dl" | "dt" | "dd"
        | "figcaption" | "figure" | "footer" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
        | "header" | "hr" | "li" | "main" | "nav" | "ol" | "p" | "pre" | "section" | "tr" | "ul")
}

fn non_content(tag: &str) -> bool {
    matches!(tag, "script" | "style" | "template" | "noscript" | "iframe" | "object")
}

/// Walk iteratively so deeply nested, untrusted HTML cannot recurse on the Rust stack.
/// Extract text only: no HTML execution, CSS evaluation, URL resolution or remote loads.
fn append_text(node: ElementRef<'_>, out: &mut CardText) {
    // Selectors can find a body/heading inside an excluded subtree directly.
    if node.ancestors().any(|ancestor|
        ancestor.value().as_element().is_some_and(|element| non_content(element.name()))) { return; }
    let root = *node;
    let mut current = root;
    loop {
        let mut descend = true;
        match current.value() {
            Node::Text(text) => out.append(text),
            Node::Element(element) => {
                let tag = element.name();
                descend = !non_content(tag);
                if descend && (tag == "br" || block_separator(tag)) { out.line_break(); }
                if descend && matches!(tag, "td" | "th") && out.separator.is_none() {
                    out.separator = Some(' ');
                }
            }
            _ => {}
        }
        if out.truncated { return; }
        if descend {
            if let Some(child) = current.first_child() { current = child; continue; }
        }
        loop {
            if current.value().as_element().is_some_and(|element| block_separator(element.name())) {
                out.line_break();
            }
            if current.id() == root.id() { return; }
            if let Some(sibling) = current.next_sibling() { current = sibling; break; }
            let Some(parent) = current.parent() else { return; };
            current = parent;
        }
    }
}

fn text(node: ElementRef<'_>) -> String {
    let mut out = CardText::default();
    append_text(node, &mut out);
    out.finish()
}

fn first_text(node: ElementRef<'_>, selector: &Selector) -> String {
    node.select(selector).next().map(text).unwrap_or_default()
}

fn body_text(node: ElementRef<'_>, selector: &Selector) -> String {
    let mut out = CardText::default();
    let mut last_root = None;
    for part in node.select(selector) {
        // A matching nested body is already included in its outer body's text.
        if last_root.is_some_and(|id| part.ancestors().any(|ancestor| ancestor.id() == id)) { continue; }
        last_root = Some(part.id());
        out.line_break();
        append_text(part, &mut out);
        if out.truncated { break; }
    }
    out.finish()
}

/// Some exports use human-readable local time without a zone.
/// Interpret such timestamps as UTC for approximate sorting ONLY; source dates may differ
/// from the display timezone. Avoid inventing timestamps when the format is ambiguous.
fn time_from_html(raw: &str) -> Option<i64> {
    let s = raw.trim().split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() { return None; }
    if let Ok(value) = DateTime::parse_from_rfc3339(&s) {
        return Some(value.timestamp());
    }
    let patterns = [
        "%b %e, %Y %I:%M:%S %p",
        "%B %e, %Y %I:%M:%S %p",
        "%b %e, %Y %I:%M %p",
        "%B %e, %Y %I:%M %p",
        "%b %e, %Y at %I:%M:%S %p",
        "%B %e, %Y at %I:%M:%S %p",
        "%b %e, %Y at %I:%M %p",
        "%B %e, %Y at %I:%M %p",
        "%b %e, %Y, %I:%M %p",
        "%B %e, %Y, %I:%M %p",
        "%e %B %Y at %H:%M",
        "%e %b %Y, %H:%M",
        "%e %B %Y %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
    ];
    for pattern in patterns {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&s, pattern) {
            return Some(dt.and_utc().timestamp());
        }
    }
    for pattern in ["%b %e, %Y", "%B %e, %Y", "%e %B %Y", "%e %b %Y", "%Y-%m-%d"] {
        if let Ok(date) = NaiveDate::parse_from_str(&s, pattern) {
            return date.and_hms_opt(12, 0, 0).map(|v| v.and_utc().timestamp());
        }
    }
    None
}

fn card_time(block: ElementRef<'_>, selector: &Selector) -> Option<i64> {
    for node in block.select(selector) {
        if let Some(date) = node.attr("datetime").and_then(time_from_html) {
            return Some(date);
        }
        if let Some(date) = node.attr("data-utime").filter(|s| !s.is_empty() && s.len() <= 10 && s.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|s| s.parse::<i64>().ok()) { return Some(date); }
        if let Some(date) = time_from_html(&text(node)) { return Some(date); }
    }
    None
}


fn local_media_paths(block: ElementRef<'_>, selector: &Selector, source: &str) -> Vec<String> {
    let mut result = Vec::new();
    for node in block.select(selector).take(12) {
        let src = node.value().attr("src").or_else(|| {
            if node.value().name() != "video" {return None;}
            node.child_elements().find(|el|el.value().name()=="source")?.attr("src")
        });
        if let Some(path) = src
            .and_then(|uri| media_reference(source, uri, true)) {
            if !result.contains(&path) { result.push(path); }
            if result.len() >= 8 { break; }
        }
    }
    result
}

fn post_card(block: ElementRef<'_>, path: &str, index: usize, heading: &Selector,
    body: &Selector, timestamp: &Selector, media: &Selector) -> Option<Post> {
    let author = first_text(block, heading);
    let content = body_text(block, body);
    let attachments = block.select(media).count();
    if content.is_empty() && attachments == 0 { return None; }
    Some(Post {engagement: Default::default(), id: format!("{path}#{index}"), timestamp: card_time(block, timestamp),
        author: (!author.is_empty()).then_some(author), text: content, media_count: attachments,
        media_paths: local_media_paths(block, media, path), source_path: path.into()})
}

fn message_card(block: ElementRef<'_>, path: &str, index: usize, heading: &Selector,
    body: &Selector, timestamp: &Selector, media: &Selector) -> Option<Message> {
    let sender = first_text(block, heading);
    let content = body_text(block, body);
    let attachments = block.select(media).count();
    if content.is_empty() && attachments == 0 { return None; }
    Some(Message {id: format!("{path}#{index}"), sender: if sender.is_empty() {"Unknown sender".into()} else {sender},
        timestamp: card_time(block, timestamp), text: content, attachments,
        media_paths: local_media_paths(block, media, path)})
}

fn data_card(block: ElementRef<'_>, path: &str, heading: &Selector,
    body: &Selector, timestamp: &Selector) -> Option<DataRecord> {
    let title = first_text(block, heading);
    let detail = body_text(block, body);
    if title.is_empty() && detail.is_empty() { return None; }
    Some(DataRecord {interaction: None, title: if title.is_empty() {"Exported entry".into()} else {title}, detail,
        timestamp: card_time(block, timestamp), source_path: path.into()})
}

fn card_selector(dom: &Html, expanded: bool) -> Selector {
    let original = select("div._a6-g, article._a6-g");
    if !expanded || dom.select(&original).next().is_some() { original }
    else { select("section._a6-g, li._a6-g") }
}

/// The paged reader and preview share the same inert card-to-record adapters.
pub(super) fn visit_history(path: &str, contents: &str, expanded: bool,
    mut visit: impl FnMut(usize, Option<(&'static str, serde_json::Value)>) -> Result<bool, String>) -> Result<(), String> {
    let dom = Html::parse_document(contents);
    let blocks = card_selector(&dom, expanded);
    let (heading, body, timestamp, media) = (select("._a6-h"), select("._a6-p"), select("._a72d, time, abbr[data-utime]"), select("img, video"));
    let lower = path.to_ascii_lowercase();
    let basename = lower.rsplit('/').next().unwrap_or("");
    if basename == "index.html" || basename == "index.htm" { return Ok(()); }
    let folder = path.rsplit_once('/').map_or(path, |(parent, _)| parent);
    let title = dom.select(&select("h1")).next().map(text).filter(|s| !s.is_empty())
        .unwrap_or_else(|| folder.rsplit('/').next().unwrap_or("Conversation").into());
    let (category, label) = category_for(path);
    for (index, block) in dom.select(&blocks).enumerate() {
        let record = if lower.contains("messages/") && basename.starts_with("message") {
            message_card(block, path, index, &heading, &body, &timestamp, &media).map(|message|
                ("message", serde_json::json!({"conversationId":folder,"title":title,"participants":[],"sourcePath":path,"message":message})))
        } else if super::post_document(&lower, expanded) {
            post_card(block, path, index, &heading, &body, &timestamp, &media)
                .map(|post| ("post", serde_json::json!(post)))
        } else {
            data_card(block, path, &heading, &body, &timestamp).map(|record|
                ("data", serde_json::json!({"categoryId":category,"categoryLabel":label,"record":record})))
        };
        if !visit(index, record)? { break; }
    }
    Ok(())
}

pub(super) fn ingest_html(
    path: &str, contents: &str,
    posts: &mut Vec<Post>,
    conversations: &mut BTreeMap<String, Conversation>,
    categories: &mut BTreeMap<String, DataCategory>,
    message_total: &mut usize,
    record_total: &mut usize,
) {
    let lower = path.to_ascii_lowercase();
    let basename = lower.rsplit('/').next().unwrap_or("");
    // An HTML index is navigational; it is not a post or message.
    if basename == "index.html" || basename == "index.htm" { return; }

    let dom = Html::parse_document(contents);
    let blocks = card_selector(&dom, true);
    let heading = select("._a6-h");
    let body = select("._a6-p");
    let timestamp = select("._a72d, time, abbr[data-utime]");
    let media = select("img, video");
    let document_title = select("h1");

    if lower.contains("messages/") && basename.starts_with("message") {
        if *message_total >= MAX_MESSAGES { return; }
        let folder = path.rsplit_once('/').map_or(path, |(parent, _)| parent);
        if !conversations.contains_key(folder) && conversations.len() >= MAX_CONVERSATIONS { return; }
        let thread_title = dom.select(&document_title).next().map(text)
            .filter(|x| !x.is_empty()).unwrap_or_else(|| {
                folder.rsplit('/').next().unwrap_or("Conversation").to_owned()
            });
        for (index, block) in dom.select(&blocks).enumerate() {
            if *message_total >= MAX_MESSAGES { break; }
            let Some(message) = message_card(block, path, index, &heading, &body, &timestamp, &media) else { continue; };
            let thread = conversations.entry(folder.to_owned()).or_insert_with(|| Conversation {
                id: folder.to_owned(), title: thread_title.clone(),
                participants: Vec::new(), last_timestamp: None, messages: Vec::new(),
            });
            thread.messages.push(message);
            *message_total += 1;
        }
        return;
    }

    if super::post_document(&lower, true) {
        for (index, block) in dom.select(&blocks).enumerate() {
            if posts.len() >= MAX_POSTS { break; }
            if let Some(post) = post_card(block, path, index, &heading, &body, &timestamp, &media) { posts.push(post); }
        }
        return;
    }

    // Unrecognized HTML data pages stay categorized by source, without claiming
    // that we decoded every field Meta includes.
    let (id, label) = category_for(path);
    let cat = categories.entry(id.to_owned()).or_insert_with(|| DataCategory {
        id: id.to_owned(), label: label.to_owned(), file_count: 0, records: Vec::new(),
    });
    cat.file_count += 1;
    for block in dom.select(&blocks).take(50) {
        if *record_total >= MAX_DATA_RECORDS { break; }
        let Some(record) = data_card(block, path, &heading, &body, &timestamp) else { continue; };
        cat.records.push(record);
        *record_total += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_keeps_inline_words_breaks_and_sibling_blocks_without_nested_duplicates() {
        let dom = Html::parse_fragment(r#"<article>
            <div class="_a6-p">Hel<strong>lo</strong>, <em>Zoë</em> &amp; 李!<br>Next line.
                <p>New paragraph.</p><div class="_a6-p">Nested text.</div>
            </div><div class="_a6-p">Last block.</div>
        </article>"#);
        let article = dom.select(&select("article")).next().unwrap();
        assert_eq!(body_text(article, &select("._a6-p")),
            "Hello, Zoë & 李!\nNext line.\nNew paragraph.\nNested text.\nLast block.");
    }

    #[test]
    fn card_text_excludes_non_content_subtrees_and_remains_plain_text() {
        let dom = Html::parse_fragment(r#"<div>Safe<script>script payload</script><style>style payload</style><template>template payload</template><iframe src="https://example.invalid/">frame payload</iframe><object>object payload</object> text &lt;script&gt;quoted&lt;/script&gt;.</div>"#);
        assert_eq!(text(dom.select(&select("div")).next().unwrap()),
            "Safe text <script>quoted</script>.");
        let nested = Html::parse_fragment(r#"<article><object><div class="_a6-p">excluded body</div></object><template><div class="_a6-p">excluded template</div></template><div class="_a6-p">Real body.</div></article>"#);
        assert_eq!(body_text(nested.select(&select("article")).next().unwrap(), &select("._a6-p")), "Real body.");
    }

    #[test]
    fn deeply_nested_and_multiblock_text_stays_within_one_unicode_budget() {
        let contents = format!("<article><div class='_a6-p'>{}{}{}<br></div><div class='_a6-p'>omitted</div></article>",
            "<span>".repeat(2_000), "🦊".repeat(MAX_TEXT_CHARS), "</span>".repeat(2_000));
        let dom = Html::parse_fragment(&contents);
        let article = dom.select(&select("article")).next().unwrap();
        assert_eq!(body_text(article, &select("._a6-p")), format!("{}…", "🦊".repeat(MAX_TEXT_CHARS)));
        let exact = Html::parse_fragment(&format!("<p>{}</p>", "🦊".repeat(MAX_TEXT_CHARS)));
        assert_eq!(text(exact.select(&select("p")).next().unwrap()), "🦊".repeat(MAX_TEXT_CHARS));
    }

    #[test]
    fn accepts_common_explicit_html_dates_but_not_ambiguous_strings() {
        let a = time_from_html("May 12, 2024 at 5:30 PM");
        let b = time_from_html("May 12, 2024, 5:30 PM");
        let c = time_from_html("2024-05-12T17:30:00Z");
        assert_eq!(time_from_html("12 May 2024 at 17:30"), c);
        assert_eq!(time_from_html("2024-05-12T17:30"), c);
        assert_eq!(time_from_html("May 12, 2024"), time_from_html("12 May 2024"));
        assert_eq!(a, b);
        assert_eq!(b, c);
        assert_eq!(time_from_html("05/12/24"), None);
        assert_eq!(time_from_html("yesterday"), None);
    }

    #[test]
    fn parses_familiar_html_post_cards() {
        let mut posts = Vec::new();
        let mut conversations = BTreeMap::new();
        let mut categories = BTreeMap::new();
        let (mut messages, mut records) = (0, 0);
        ingest_html("your_facebook_activity/posts/your_posts_1.html",
            r#"<html><div class="_a6-g"><div class="_a6-h">Taylor</div><div class="_a6-p">The picnic was wonderful!</div><div class="_a72d">2020-06-01T10:30:00Z</div><img src="../photos/image.jpg"><video><source src="../videos/first.webm"></video></div></html>"#,
            &mut posts, &mut conversations, &mut categories, &mut messages, &mut records);
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].text, "The picnic was wonderful!");
        assert_eq!(posts[0].author.as_deref(), Some("Taylor"));
        assert_eq!(posts[0].media_count, 2);
        assert_eq!(posts[0].media_paths, vec!["your_facebook_activity/photos/image.jpg", "your_facebook_activity/videos/first.webm"]);
        assert!(posts[0].timestamp.is_some());
    }

    #[test]
    fn combines_html_message_parts_into_one_thread() {
        let mut posts = Vec::new();
        let mut conversations = BTreeMap::new();
        let mut categories = BTreeMap::new();
        let (mut messages, mut records) = (0, 0);
        for page in ["message_1.html", "message_2.html"] {
            let path = format!("messages/inbox/example_001/{page}");
            ingest_html(&path,
                r#"<h1>Example Friend</h1><div class="_a6-g"><div class="_a6-h">Example Friend</div><div class="_a6-p">See you soon.</div><div class="_a72d">2021-05-11T10:00:00Z</div></div>"#,
                &mut posts, &mut conversations, &mut categories, &mut messages, &mut records);
        }
        assert_eq!(conversations.len(), 1);
        assert_eq!(conversations.values().next().unwrap().messages.len(), 2);
    }

    #[test]
    fn never_executes_source_html_or_fabricates_undetected_posts() {
        let mut posts = Vec::new();
        let mut conversations = BTreeMap::new();
        let mut categories = BTreeMap::new();
        let (mut messages, mut records) = (0, 0);
        ingest_html("posts/index.html", "<script>alert('private')</script>",
            &mut posts, &mut conversations, &mut categories, &mut messages, &mut records);
        assert!(posts.is_empty());
        assert!(conversations.is_empty());
    }
}
