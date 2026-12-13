//! Optional, explicit counters on imported JSON posts. Never derive audience
//! measurements from a caption, media attachment, account log or list length.
use serde_json::Value;
use std::collections::BTreeMap;

pub(super) type Counters = BTreeMap<&'static str, u64>;

pub(super) fn counters(post: &Value) -> Counters {
    let mut result = Counters::new();
    for (metric, singular, plural) in [
        ("views", "view_count", "views_count"),
        ("likes", "like_count", "likes_count"),
        ("comments", "comment_count", "comments_count"),
        ("shares", "share_count", "shares_count"),
        ("reactions", "reaction_count", "reactions_count"),
    ] {
        let mut values = [singular, plural, metric]
            .into_iter()
            .filter_map(|key| post.get(key))
            .filter(|v| v.is_number());
        let Some(first) = values.next().and_then(Value::as_u64) else {
            continue;
        };
        if first <= 9_007_199_254_740_991 && values.all(|v| v.as_u64() == Some(first)) {
            result.insert(metric, first);
        }
    }
    result
}

// The file category alone cannot tell us what happened. Only classify a
// single structured action in a reactions/comments record, never a post total.
pub(super) fn action(category: &str, item: &Value) -> Option<&'static str> {
    if category != "engagement" {
        return None;
    }
    let [data] = item.get("data")?.as_array()?.as_slice() else {
        return None;
    };
    match (data.get("reaction"), data.get("comment")) {
        (Some(reaction), None) => {
            let name = reaction.get("reaction")?.as_str()?.trim();
            if name.eq_ignore_ascii_case("like") {
                Some("like")
            } else if ["love", "care", "haha", "wow", "sad", "angry", "sorry"]
                .iter()
                .any(|kind| name.eq_ignore_ascii_case(kind))
            {
                Some("otherReaction")
            } else {
                None
            }
        }
        (None, Some(comment)) if !comment.get("comment")?.as_str()?.trim().is_empty() => {
            Some("comment")
        }
        _ => None,
    }
}
