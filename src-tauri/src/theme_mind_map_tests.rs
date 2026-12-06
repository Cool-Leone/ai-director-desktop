use super::*;

#[test]
fn theme_mind_map_survives_native_project_serialization() {
    let map = serde_json::json!({
        "version": 1,
        "nodes": [
            { "id": "root", "parentId": null, "text": "作品" },
            { "id": "people", "parentId": "root", "text": "人物", "collapsed": true }
        ],
        "textPanelRatio": 0.43,
        "viewport": { "x": 12, "y": -30, "zoom": 0.8 }
    });
    let input = serde_json::json!({ "outline": [], "themeMindMap": map,
        "categoryDrafts": { "故事表达": { "outline": [], "themeMindMap": map } } });
    let content: ProjectContent = serde_json::from_value(input).unwrap();
    let saved = serde_json::to_value(content).unwrap();
    assert_eq!(saved["themeMindMap"], map);
    assert_eq!(saved["categoryDrafts"]["故事表达"]["themeMindMap"], map);
}

#[test]
fn theme_mind_map_is_optional_for_legacy_projects() {
    let content: ProjectContent = serde_json::from_value(serde_json::json!({ "outline": [] })).unwrap();
    assert!(content.theme_mind_map.is_none());
    assert!(serde_json::to_value(content).unwrap().get("themeMindMap").is_none());
    assert!(starter_project_content().theme_mind_map.is_none());
}
