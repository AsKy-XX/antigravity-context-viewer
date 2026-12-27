use serde_json::{json, Map, Value};
use std::io::Read;
use std::path::Path;

use crate::emit::to_py_pretty_json;
use crate::fsguard::{
    is_reg_nosym, open_rb_nofollow, save_state_atomic, try_acquire_session_lock, SessionFileLock,
};
use crate::py::json::parse_json_py;

pub const SCHEMA_VERSION: u64 = 2;
pub const SESSION_LOCK_NAME: &str = ".rehydrate_state.lock";

pub fn acquire_rehydrate_lock(logs_dir: &Path) -> Option<SessionFileLock> {
    try_acquire_session_lock(logs_dir, SESSION_LOCK_NAME)
}

pub fn load_state(path: &Path) -> (Map<String, Value>, bool) {
    if !is_reg_nosym(path) {
        return (Map::new(), false);
    }
    let Ok(mut f) = open_rb_nofollow(path) else {
        return (Map::new(), false);
    };
    let mut raw = Vec::new();
    if f.read_to_end(&mut raw).is_err() {
        return (Map::new(), false);
    }
    let s = String::from_utf8_lossy(&raw);
    match parse_json_py(&s) {
        Ok(Value::Object(map)) => (map, true),
        Ok(_) => (Map::new(), true),
        Err(_) => (Map::new(), false),
    }
}

pub fn save_state(path: &Path, state: &Map<String, Value>) -> bool {
    let mut out_state = Map::with_capacity(state.len() + 1);
    out_state.insert("schema_version".to_string(), json!(SCHEMA_VERSION));
    for (k, v) in state {
        out_state.insert(k.clone(), v.clone());
    }
    let raw = to_py_pretty_json(&Value::Object(out_state));
    save_state_atomic(path, "rehydrate_state", raw.as_bytes())
}
