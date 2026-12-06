//! Per-profile browser operations and active task ownership. No browser I/O
//! runs under the pool mutex; accounts can generate independently.
use super::*;
use std::sync::{Arc, LazyLock};

static OPERATIONS: LazyLock<Mutex<BTreeMap<PathBuf, Arc<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));
static CLAIMS: Mutex<()> = Mutex::new(());
pub(crate) const IMAGE_ACCOUNT_CONCURRENCY: usize = 20;
static RUNNING: LazyLock<Mutex<BTreeMap<PathBuf, usize>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));
static RECONCILED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
static IMAGE_WAITERS: LazyLock<Mutex<BTreeMap<usize, Vec<(u64, bool)>>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));
static NEXT_IMAGE_WAITER: AtomicU64 = AtomicU64::new(0);

pub(crate) struct RunningTask(PathBuf);
impl RunningTask {
    pub(crate) fn new(task: &Path) -> Result<Self, String> {
        let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
        super::stop::check(task)?;
        *running.entry(task.to_owned()).or_default() += 1;
        Ok(Self(task.to_owned()))
    }
}
impl Drop for RunningTask {
    fn drop(&mut self) {
        if let Ok(mut running) = RUNNING.lock() {
            if let Some(count) = running.get_mut(&self.0) {
                *count -= 1;
                if *count == 0 {
                    running.remove(&self.0);
                }
            }
        }
    }
}
pub(crate) fn running(task: &Path) -> bool {
    RUNNING
        .lock()
        .map(|tasks| tasks.contains_key(task))
        .unwrap_or(true)
}

pub(crate) fn request_stop(task: &Path) -> Result<(), String> {
    let _guard = RUNNING.lock().map_err(|e| e.to_string())?;
    fs::create_dir_all(task).map_err(|e| e.to_string())?;
    super::super::project_storage::atomic_write(&task.join("停止请求.json"), b"true")
}

/// A generic loading/stop indicator is not evidence that a generation began:
/// the site also shows it while returning an explicit quota rejection.
pub(crate) fn quota_rejected(state: &Value, generation_observed: bool) -> bool {
    state["quota"]["status"] == "exhausted"
        && state["busy"] == false
        && state["hasResults"] != true
        && !generation_observed
}

pub(crate) const ACCOUNTS_BUSY: &str =
    "未发送：账号均忙碌，请稍后手动重试。提示词和附件已保留，本次尝试已结束。";

pub(crate) fn unavailable_message(
    settings: &super::super::doubao_accounts::Accounts,
    kind: &str,
) -> String {
    let accounts: Vec<_> = settings.accounts.iter().filter(|a| !a.deleted).collect();
    let enabled: Vec<_> = accounts.iter().filter(|a| a.enabled).collect();
    let logged: Vec<_> = enabled.iter().filter(|a| a.login_verified).collect();
    let reason = if accounts.is_empty() {
        "未配置账号"
    } else if enabled.is_empty() {
        "账号均已禁用"
    } else if logged.is_empty() {
        "已启用账号均未登录或登录未核验"
    } else if !settings.auto_switch {
        "当前账号额度不足，自动切换已关闭"
    } else {
        "已启用且登录核验通过的账号额度均不足，或本次已全部尝试"
    };
    let kind = match kind {
        "chat" => "对话",
        "image" => "图片",
        _ => "视频",
    };
    format!("未发送：没有可用的豆包{kind}账号（{reason}）。请检查账号登录、启用状态和对应额度后手动重试。提示词和附件已保留，本次尝试已结束。")
}

pub(crate) fn operation(key: &Path) -> Result<Arc<Mutex<()>>, String> {
    Ok(OPERATIONS
        .lock()
        .map_err(|e| e.to_string())?
        .entry(key.to_owned())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone())
}

/// Waiting for another image's browser operation must remain cancellable.
pub(crate) fn image_operation_guard<'a>(
    lock: &'a Mutex<()>,
    task: &Path,
) -> Result<std::sync::MutexGuard<'a, ()>, String> {
    wait_image_operation(lock, task, false)
}

pub(crate) fn image_result_guard<'a>(
    lock: &'a Mutex<()>,
    task: &Path,
) -> Result<std::sync::MutexGuard<'a, ()>, String> {
    wait_image_operation(lock, task, true)
}

struct ImageWaiter {
    key: usize,
    ticket: u64,
}
impl ImageWaiter {
    fn new(lock: &Mutex<()>, result: bool) -> Result<Self, String> {
        let waiter = Self {
            key: lock as *const Mutex<()> as usize,
            ticket: NEXT_IMAGE_WAITER.fetch_add(1, Ordering::Relaxed),
        };
        IMAGE_WAITERS
            .lock()
            .map_err(|e| e.to_string())?
            .entry(waiter.key)
            .or_default()
            .push((waiter.ticket, result));
        Ok(waiter)
    }
    fn ready(&self) -> Result<bool, String> {
        let waiters = IMAGE_WAITERS.lock().map_err(|e| e.to_string())?;
        let queue = waiters.get(&self.key).ok_or("图片操作排队记录丢失。")?;
        // Results have priority over new sends. FIFO within each class prevents
        // the same polling worker from repeatedly winning a contended mutex.
        Ok(queue
            .iter()
            .find(|(_, result)| *result)
            .or_else(|| queue.first())
            .is_some_and(|(ticket, _)| *ticket == self.ticket))
    }
}
impl Drop for ImageWaiter {
    fn drop(&mut self) {
        if let Ok(mut waiters) = IMAGE_WAITERS.lock() {
            if let Some(queue) = waiters.get_mut(&self.key) {
                queue.retain(|(ticket, _)| *ticket != self.ticket);
                if queue.is_empty() {
                    waiters.remove(&self.key);
                }
            }
        }
    }
}

fn wait_image_operation<'a>(
    lock: &'a Mutex<()>,
    task: &Path,
    result: bool,
) -> Result<std::sync::MutexGuard<'a, ()>, String> {
    let waiter = ImageWaiter::new(lock, result)?;
    loop {
        super::stop::check(task)?;
        if !waiter.ready()? {
            std::thread::sleep(Duration::from_millis(50));
            continue;
        }
        match lock.try_lock() {
            Ok(guard) => {
                super::stop::check(task)?;
                return Ok(guard);
            }
            Err(std::sync::TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(error) => return Err(error.to_string()),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Claim {
    profile: String,
    task: PathBuf,
    kind: String,
    #[serde(default)]
    record_before: Option<Value>,
}

fn claims_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_directory(app)?.join("doubao-account-jobs.json"))
}
fn read_claims(path: &Path) -> Result<Vec<Claim>, String> {
    if !path.exists() {
        return Ok(vec![]);
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| format!("账号任务占用记录无法读取，未提交新任务：{e}"))
}
fn write_claims(path: &Path, claims: &[Claim]) -> Result<(), String> {
    super::super::project_storage::atomic_write(
        path,
        &serde_json::to_vec_pretty(claims).map_err(|e| e.to_string())?,
    )
}

fn busy_state(value: &Value, kind: &str) -> bool {
    // Receipt uncertainty is history, not evidence that a worker still runs.
    // A verified media generation can keep its account across app restarts.
    kind != "chat" && value["status"] == "sent" && value["generationStatus"] == "generating"
}
fn persisted_busy(task: &Path, value: &Value, kind: &str) -> bool {
    // Local cancellation survives deletion and restarts. The remote snapshot
    // stays intact for inspection, but must never restore a stopped task's slot.
    super::stop::check(task).is_ok() && busy_state(value, kind)
}
fn claim_busy(claim: &Claim) -> bool {
    if running(&claim.task) {
        return true;
    }
    let file = claim.task.join(if claim.kind == "chat" {
        "request.json"
    } else {
        "发送记录.json"
    });
    // Preparing/uploading workers are protected by RunningTask even before
    // their first record. Old snapshots alone never keep a claim alive.
    fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|value| persisted_busy(&claim.task, &value, &claim.kind))
}

pub(crate) fn reconcile(app: &AppHandle) -> Result<(), String> {
    let root = app_data_directory(app)?;
    let mut reconciled = RECONCILED.lock().map_err(|e| e.to_string())?;
    if reconciled.contains(&root) {
        return Ok(());
    }
    let _guard = CLAIMS.lock().map_err(|e| e.to_string())?;
    let path = claims_path(app)?;
    let mut claims = read_claims(&path)?;
    claims.retain(claim_busy);
    let settings = super::super::doubao_accounts::read(app)?;
    let legacy = settings.shared_profile_id.as_deref().unwrap_or("default");
    let mut roots = vec![
        (root.join("doubao-image-requests"), "image"),
        (root.join("doubao-chat/requests"), "chat"),
    ];
    for project in read_project_index(app)? {
        roots.push((
            Path::new(&project.path).join("assets/web-video-tasks"),
            "video",
        ));
    }
    for (directory, kind) in roots {
        if !directory.exists() {
            continue;
        }
        for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
            let task = entry.map_err(|e| e.to_string())?.path();
            let file = task.join(if kind == "chat" {
                "request.json"
            } else {
                "发送记录.json"
            });
            if !file.exists() || claims.iter().any(|claim| claim.task == task) {
                continue;
            }
            let value: Value = serde_json::from_slice(&fs::read(file).map_err(|e| e.to_string())?)
                .map_err(|e| format!("历史任务无法核验，未分配新任务：{e}"))?;
            if !matches!(
                value["status"].as_str(),
                Some("sent" | "sending" | "uncertain")
            ) || !persisted_busy(&task, &value, kind)
            {
                continue;
            }
            let delivery = if kind == "chat" {
                &value["delivery"]
            } else {
                &value
            };
            let profile = delivery["browserProfileId"]
                .as_str()
                .unwrap_or(legacy)
                .to_owned();
            claims.push(Claim {
                profile,
                task,
                kind: kind.to_owned(),
                record_before: None,
            });
        }
    }
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    write_claims(&path, &claims)?;
    reconciled.insert(root);
    Ok(())
}

fn has_capacity(claims: &[Claim], task: &Path, profile: &str, kind: &str) -> bool {
    let others: Vec<_> = claims
        .iter()
        .filter(|claim| claim.profile == profile && claim.task != task)
        .collect();
    if kind == "image" {
        others.len() < IMAGE_ACCOUNT_CONCURRENCY && others.iter().all(|claim| claim.kind == "image")
    } else {
        others.is_empty()
    }
}

fn choose<'a>(
    claims: &[Claim],
    task: &Path,
    kind: &str,
    candidates: &'a [super::super::doubao_accounts::Account],
) -> Option<&'a super::super::doubao_accounts::Account> {
    candidates.iter().find(|account| {
        let profile = account.profile_id.as_deref().unwrap_or(&account.id);
        has_capacity(claims, task, profile, kind)
    })
}

/// Atomically picks the first eligible profile with capacity in configured order.
/// Only a live worker or a verified generation occupies an account.
pub(crate) fn reserve(
    app: &AppHandle,
    task: &Path,
    kind: &str,
    candidates: &[super::super::doubao_accounts::Account],
) -> Result<Option<super::super::doubao_accounts::Account>, String> {
    reserve_at(&claims_path(app)?, task, kind, candidates)
}
fn reserve_at(
    path: &Path,
    task: &Path,
    kind: &str,
    candidates: &[super::super::doubao_accounts::Account],
) -> Result<Option<super::super::doubao_accounts::Account>, String> {
    let _guard = CLAIMS.lock().map_err(|e| e.to_string())?;
    let mut claims = read_claims(path)?;
    claims.retain(claim_busy);
    let Some(account) = choose(&claims, task, kind, candidates).cloned() else {
        // Allocation is a single attempt. Do not register an implicit queue.
        write_claims(path, &claims)?;
        return Ok(None);
    };
    claims.retain(|claim| claim.task != task);
    let record = task.join(if kind == "chat" {
        "request.json"
    } else {
        "发送记录.json"
    });
    let record_before = fs::read(record)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    claims.push(Claim {
        profile: account
            .profile_id
            .clone()
            .unwrap_or_else(|| account.id.clone()),
        task: task.to_owned(),
        kind: kind.to_owned(),
        record_before,
    });
    write_claims(path, &claims)?;
    Ok(Some(account))
}

pub(crate) fn release(app: &AppHandle, task: &Path) -> Result<(), String> {
    let _guard = CLAIMS.lock().map_err(|e| e.to_string())?;
    let path = claims_path(app)?;
    let mut claims = read_claims(&path)?;
    claims.retain(|claim| claim.task != task);
    write_claims(&path, &claims)
}

pub(crate) fn status(app: &AppHandle, profile: &str) -> Result<Option<String>, String> {
    let _guard = CLAIMS.lock().map_err(|e| e.to_string())?;
    let path = claims_path(app)?;
    let mut claims = read_claims(&path)?;
    claims.retain(claim_busy);
    let image_count = claims
        .iter()
        .filter(|claim| claim.profile == profile && claim.kind == "image")
        .count();
    if image_count > 0
        && claims
            .iter()
            .filter(|claim| claim.profile == profile)
            .all(|claim| claim.kind == "image")
    {
        write_claims(&path, &claims)?;
        return Ok(Some(format!(
            "图片任务 {image_count}/{IMAGE_ACCOUNT_CONCURRENCY}"
        )));
    }
    write_claims(&path, &claims)?;
    let Some(claim) = claims
        .iter()
        .find(|claim| claim.profile == profile && claim_busy(claim))
    else {
        return Ok(None);
    };
    let file = claim.task.join(if claim.kind == "chat" {
        "request.json"
    } else {
        "发送记录.json"
    });
    let value: Value = fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let state = if running(&claim.task)
        && matches!(value["status"].as_str(), Some("uncertain" | "sending"))
    {
        "正在核验发送结果"
    } else if claim.kind == "chat" {
        "对话中"
    } else if claim.kind == "image" {
        "图片生成中"
    } else {
        "视频生成中"
    }
    .to_owned();
    Ok(Some(format!("{state} · 任务 {}", task_id(&claim.task))))
}

fn task_id(task: &Path) -> &str {
    task.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("未知")
}
fn blocking_description(claim: &Claim) -> String {
    let kind = match claim.kind.as_str() {
        "image" => "图片",
        "chat" => "对话",
        _ => "视频",
    };
    let reason = if running(&claim.task) {
        "本地流程正在执行"
    } else {
        "网页已确认排队或生成中"
    };
    format!("{kind}任务 {}（{reason}）", task_id(&claim.task))
}
pub(crate) fn busy_message(
    app: &AppHandle,
    task: &Path,
    candidates: &[super::super::doubao_accounts::Account],
) -> Result<String, String> {
    let _guard = CLAIMS.lock().map_err(|e| e.to_string())?;
    let claims = read_claims(&claims_path(app)?)?;
    let blockers: Vec<_> = candidates
        .iter()
        .filter_map(|account| {
            let profile = account.profile_id.as_deref().unwrap_or(&account.id);
            claims
                .iter()
                .find(|claim| claim.profile == profile && claim.task != task && claim_busy(claim))
                .map(|claim| format!("{}：{}", account.name, blocking_description(claim)))
        })
        .collect();
    Ok(if blockers.is_empty() {
        ACCOUNTS_BUSY.to_owned()
    } else {
        format!(
            "未发送：账号均忙碌。{}。请稍后手动重试。提示词和附件已保留，本次尝试已结束。",
            blockers.join("；")
        )
    })
}

/// A completed historical task must not switch the login of another running
/// task that still uses the legacy shared browser.
pub(crate) fn check_access(app: &AppHandle, task: &Path, profile: &str) -> Result<(), String> {
    let _guard = CLAIMS.lock().map_err(|e| e.to_string())?;
    let path = claims_path(app)?;
    let mut claims = read_claims(&path)?;
    claims.retain(claim_busy);
    if claims
        .iter()
        .any(|claim| claim.profile == profile && claim.task == task && claim_busy(claim))
    {
        return Ok(());
    }
    let kind = if task.join("request.json").exists() {
        "chat"
    } else if task.join("图片任务.json").exists() {
        "image"
    } else {
        "video"
    };
    if !has_capacity(&claims, task, profile, kind) {
        let claim = claims
            .iter()
            .find(|claim| claim.profile == profile && claim.task != task)
            .unwrap();
        return Err(format!(
            "此账号正在处理{}，请等待完成后读取该历史任务。",
            blocking_description(claim)
        ));
    }
    // A resumed historical query has its own local worker. Reserve its pinned
    // account before I/O so a new request cannot race that recovery.
    if running(task) {
        claims.push(Claim {
            profile: profile.to_owned(),
            task: task.to_owned(),
            kind: kind.into(),
            record_before: None,
        });
    }
    write_claims(&path, &claims)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unavailable_accounts_explain_which_configuration_needs_attention() {
        let mut settings = super::super::super::doubao_accounts::Accounts::default();
        settings.accounts.clear();
        assert!(unavailable_message(&settings, "image").contains("未配置账号"));
        let mut account =
            super::super::super::doubao_accounts::Accounts::default().accounts[0].clone();
        account.enabled = false;
        settings.accounts.push(account);
        assert!(unavailable_message(&settings, "chat").contains("账号均已禁用"));
        settings.accounts[0].enabled = true;
        settings.accounts[0].login_verified = false;
        assert!(unavailable_message(&settings, "image").contains("未登录"));
        settings.accounts[0].login_verified = true;
        settings.auto_switch = false;
        assert!(unavailable_message(&settings, "video").contains("自动切换已关闭"));
        settings.auto_switch = true;
        assert!(unavailable_message(&settings, "image").contains("额度均不足"));
    }
    #[test]
    fn quota_rotation_requires_explicit_rejection_without_generation_evidence() {
        let rejection = json!({"quota":{"status":"exhausted"},"busy":false});
        assert!(quota_rejected(&rejection, false));
        assert!(!quota_rejected(&rejection, true));
        assert!(!quota_rejected(
            &json!({"quota":{"status":"exhausted"},"busy":true}),
            false
        ));
        assert!(!quota_rejected(
            &json!({"quota":{"status":"exhausted"},"busy":false,"hasResults":true}),
            false
        ));
        assert!(!quota_rejected(
            &json!({"quota":{"status":"unknown"},"busy":false}),
            false
        ));
    }
    #[test]
    fn allocation_preserves_order_and_history_alone_is_not_generation_evidence() {
        let a = super::super::super::doubao_accounts::Accounts::default().accounts[0].clone();
        let b = super::super::super::doubao_accounts::Account {
            id: "backup".into(),
            profile_id: Some("backup".into()),
            ..a.clone()
        };
        let candidates = vec![a, b];
        let claims = vec![Claim {
            profile: "default".into(),
            task: "task-a".into(),
            kind: "image".into(),
            record_before: None,
        }];
        assert_eq!(
            choose(&claims, Path::new("task-b"), "video", &candidates)
                .unwrap()
                .id,
            "backup"
        );
        assert_eq!(
            choose(&claims, Path::new("task-a"), "video", &candidates)
                .unwrap()
                .id,
            "default"
        );
        assert!(choose(&claims, Path::new("task-b"), "chat", &candidates[..1]).is_none());
        for kind in ["image", "video"] {
            assert!(!busy_state(&json!({"status":"uncertain"}), kind));
            assert!(!busy_state(&json!({"status":"sending"}), kind));
            assert!(!busy_state(
                &json!({"status":"sent","generationStatus":"waiting"}),
                kind
            ));
            assert!(busy_state(
                &json!({"status":"sent","generationStatus":"generating"}),
                kind
            ));
            assert!(!busy_state(
                &json!({"status":"sent","generationStatus":"complete"}),
                kind
            ));
            assert!(!busy_state(
                &json!({"status":"pending","generationStatus":"quota-exhausted"}),
                kind
            ));
        }
        assert!(!busy_state(&json!({"status":"sending"}), "chat"));
        assert!(!busy_state(&json!({"status":"complete"}), "chat"));
    }
    #[test]
    fn operation_locks_are_shared_within_profile_and_independent_between_profiles() {
        let a = operation(Path::new("pool-test-a")).unwrap();
        let same = operation(Path::new("pool-test-a")).unwrap();
        let b = operation(Path::new("pool-test-b")).unwrap();
        let _guard = a.lock().unwrap();
        assert!(same.try_lock().is_err());
        assert!(b.try_lock().is_ok());
    }
    #[test]
    fn stopped_media_releases_only_its_claim_after_worker_exit_and_cannot_restore_it() {
        for kind in ["image", "video"] {
            let root = std::env::temp_dir().join(format!(
                "aidy-stopped-claim-{kind}-{}",
                Utc::now().timestamp_nanos_opt().unwrap()
            ));
            fs::create_dir_all(&root).unwrap();
            let path = root.join("claims.json");
            let stopped = root.join("stopped");
            let other = root.join("other");
            let next = root.join("next");
            let receipt = json!({"status":"sent","generationStatus":"generating"});
            for task in [&stopped, &other] {
                fs::create_dir_all(task).unwrap();
                fs::write(task.join("发送记录.json"), receipt.to_string()).unwrap();
            }
            let account = super::super::super::doubao_accounts::Accounts::default().accounts[0].clone();
            let backup = super::super::super::doubao_accounts::Account {
                id: "backup".into(),
                profile_id: Some("backup".into()),
                ..account.clone()
            };
            let worker = RunningTask::new(&stopped).unwrap();
            reserve_at(&path, &stopped, kind, &[account.clone()]).unwrap().unwrap();
            reserve_at(&path, &other, kind, &[backup]).unwrap().unwrap();
            request_stop(&stopped).unwrap();
            // Do not free a slot while its cancelled worker can still be in I/O.
            assert!(reserve_at(&path, &next, "video", &[account.clone()]).unwrap().is_none());
            drop(worker);
            assert!(RunningTask::new(&stopped).is_err());
            assert_eq!(reserve_at(&path, &next, "video", &[account]).unwrap().unwrap().id, "default");
            let claims = read_claims(&path).unwrap();
            assert!(claims.iter().all(|claim| claim.task != stopped));
            assert!(claims.iter().any(|claim| claim.task == other && claim_busy(claim)));
            // Restart reconciliation must also ignore the preserved generation
            // snapshot, including legacy deleted tasks with only a stop marker.
            assert!(!persisted_busy(&stopped, &receipt, kind));
            assert!(persisted_busy(&other, &receipt, kind));
            assert_eq!(fs::read_to_string(stopped.join("发送记录.json")).unwrap(), receipt.to_string());
            fs::remove_dir_all(root).unwrap();
        }
    }
    #[test]
    fn live_workers_block_concurrent_sends_but_uncertain_history_releases_in_order() {
        let root = std::env::temp_dir().join(format!(
            "aidy-pool-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("claims.json");
        let a = super::super::super::doubao_accounts::Accounts::default().accounts[0].clone();
        let b = super::super::super::doubao_accounts::Account {
            id: "backup".into(),
            profile_id: Some("backup".into()),
            ..a.clone()
        };
        let candidates = vec![a, b];
        for name in ["a", "b", "c"] {
            fs::create_dir_all(root.join(name)).unwrap();
            fs::write(
                root.join(name).join("发送记录.json"),
                r#"{"status":"pending"}"#,
            )
            .unwrap();
        }
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let live_a = RunningTask::new(&root.join("a")).unwrap();
        let live_b = RunningTask::new(&root.join("b")).unwrap();
        let jobs: Vec<_> = ["a", "b"]
            .into_iter()
            .map(|name| {
                let (root, path, barrier, candidates) = (
                    root.clone(),
                    path.clone(),
                    barrier.clone(),
                    candidates.clone(),
                );
                std::thread::spawn(move || {
                    barrier.wait();
                    reserve_at(&path, &root.join(name), "video", &candidates)
                        .unwrap()
                        .unwrap()
                        .id
                })
            })
            .collect();
        let ids: Vec<_> = jobs.into_iter().map(|job| job.join().unwrap()).collect();
        assert_ne!(ids[0], ids[1]);
        // Persisted claims plus the live worker, including gaps between polls.
        assert_eq!(read_claims(&path).unwrap().len(), 2);
        assert!(reserve_at(&path, &root.join("c"), "video", &candidates)
            .unwrap()
            .is_none());
        assert!(read_claims(&path)
            .unwrap()
            .iter()
            .all(|claim| claim.task != root.join("c")));
        fs::write(root.join("a/发送记录.json"), r#"{"status":"uncertain"}"#).unwrap();
        assert!(reserve_at(&path, &root.join("c"), "video", &candidates)
            .unwrap()
            .is_none());
        drop(live_a);
        drop(live_b);
        let live_c = RunningTask::new(&root.join("c")).unwrap();
        // Ending execution releases uncertain history, not its task files.
        assert_eq!(
            reserve_at(&path, &root.join("c"), "video", &candidates)
                .unwrap()
                .unwrap()
                .id,
            "default"
        );
        assert_eq!(
            fs::read_to_string(root.join("a/发送记录.json")).unwrap(),
            r#"{"status":"uncertain"}"#
        );
        assert_eq!(read_claims(&path).unwrap().len(), 1);
        drop(live_c);
        // The old record_before == pending snapshot must not lock an account.
        assert_eq!(
            reserve_at(&path, &root.join("a"), "video", &candidates)
                .unwrap()
                .unwrap()
                .id,
            "default"
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn verified_generation_stays_reserved_after_worker_exit_and_restart() {
        let root = std::env::temp_dir().join(format!(
            "aidy-verified-pool-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(root.join("original")).unwrap();
        let record = root.join("original/发送记录.json");
        fs::write(&record, r#"{"status":"sent","generationStatus":"generating","conversationUrl":"https://www.doubao.com/chat/original"}"#).unwrap();
        let path = root.join("claims.json");
        let accounts = super::super::super::doubao_accounts::Accounts::default().accounts;
        reserve_at(&path, &root.join("original"), "video", &accounts)
            .unwrap()
            .unwrap();
        assert!(reserve_at(&path, &root.join("new"), "video", &accounts)
            .unwrap()
            .is_none());
        assert!(blocking_description(&read_claims(&path).unwrap()[0])
            .contains("网页已确认排队或生成中"));
        fs::write(
            &record,
            r#"{"status":"sent","generationStatus":"complete"}"#,
        )
        .unwrap();
        assert!(reserve_at(&path, &root.join("new"), "video", &accounts)
            .unwrap()
            .is_some());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn image_slots_are_atomic_fill_twenty_before_switching_and_resume_after_release() {
        let root = std::env::temp_dir().join(format!(
            "aidy-image-slots-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("claims.json");
        let a = super::super::super::doubao_accounts::Accounts::default().accounts[0].clone();
        let b = super::super::super::doubao_accounts::Account {
            id: "backup".into(),
            profile_id: Some("backup".into()),
            ..a.clone()
        };
        let accounts = vec![a, b];
        let tasks: Vec<_> = (0..41).map(|i| root.join(format!("task-{i}"))).collect();
        let mut workers: Vec<_> = tasks
            .iter()
            .map(|task| Some(RunningTask::new(task).unwrap()))
            .collect();
        let barrier = Arc::new(std::sync::Barrier::new(41));
        let jobs: Vec<_> = tasks
            .iter()
            .cloned()
            .map(|task| {
                let (path, accounts, barrier) = (path.clone(), accounts.clone(), barrier.clone());
                std::thread::spawn(move || {
                    barrier.wait();
                    let account = reserve_at(&path, &task, "image", &accounts).unwrap();
                    if let Some(ref account) = account {
                        // Under the same atomic allocator, backup only starts when the first profile is full.
                        if account.id == "backup" {
                            let _guard = CLAIMS.lock().unwrap();
                            assert_eq!(
                                read_claims(&path)
                                    .unwrap()
                                    .iter()
                                    .filter(|c| c.profile == "default")
                                    .count(),
                                20
                            );
                        }
                    }
                    (task, account.map(|a| a.id))
                })
            })
            .collect();
        let assignments: Vec<_> = jobs.into_iter().map(|j| j.join().unwrap()).collect();
        assert_eq!(
            assignments
                .iter()
                .filter(|(_, a)| a.as_deref() == Some("default"))
                .count(),
            20
        );
        assert_eq!(
            assignments
                .iter()
                .filter(|(_, a)| a.as_deref() == Some("backup"))
                .count(),
            20
        );
        let waiting = &assignments.iter().find(|(_, a)| a.is_none()).unwrap().0;
        assert_eq!(read_claims(&path).unwrap().len(), 40);
        assert!(reserve_at(&path, waiting, "image", &accounts)
            .unwrap()
            .is_none());
        assert!(reserve_at(&path, waiting, "video", &accounts)
            .unwrap()
            .is_none());
        assert!(reserve_at(&path, waiting, "chat", &accounts)
            .unwrap()
            .is_none());
        let existing = &assignments
            .iter()
            .find(|(_, a)| a.as_deref() == Some("default"))
            .unwrap()
            .0;
        // Re-reserving a task does not consume a second slot, even at capacity.
        assert_eq!(
            reserve_at(&path, existing, "image", &accounts)
                .unwrap()
                .unwrap()
                .id,
            "default"
        );
        assert_eq!(read_claims(&path).unwrap().len(), 40);
        // Verified remote generation keeps its slot after the worker exits (restart/recovery).
        fs::create_dir_all(existing).unwrap();
        fs::write(
            existing.join("发送记录.json"),
            r#"{"status":"sent","generationStatus":"generating"}"#,
        )
        .unwrap();
        workers[tasks.iter().position(|t| t == existing).unwrap()].take();
        assert!(reserve_at(&path, waiting, "image", &accounts)
            .unwrap()
            .is_none());
        // Completion frees precisely one slot; the waiting task uses that account.
        fs::write(
            existing.join("发送记录.json"),
            r#"{"status":"sent","generationStatus":"complete"}"#,
        )
        .unwrap();
        assert_eq!(
            reserve_at(&path, waiting, "image", &accounts)
                .unwrap()
                .unwrap()
                .id,
            "default"
        );
        assert_eq!(read_claims(&path).unwrap().len(), 40);
        drop(workers);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn image_waiting_for_profile_can_stop_without_waiting_for_another_task() {
        let root = std::env::temp_dir().join(format!(
            "aidy-image-lock-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let lock = Arc::new(Mutex::new(()));
        let guard = lock.lock().unwrap();
        let (task, waiting_lock) = (root.clone(), lock.clone());
        let (tx, rx) = std::sync::mpsc::channel();
        let job = std::thread::spawn(move || {
            tx.send(image_operation_guard(&waiting_lock, &task).map(|_| ()))
                .unwrap();
        });
        assert!(rx.recv_timeout(Duration::from_millis(150)).is_err());
        request_stop(&root).unwrap();
        assert!(rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap_err()
            .contains("停止"));
        // Other work still owns the browser; stopping the waiter never released its lock.
        assert!(lock.try_lock().is_err());
        job.join().unwrap();
        drop(guard);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn completed_images_download_before_queued_sends_and_cancelled_waiters_do_not_block() {
        let root = std::env::temp_dir().join(format!(
            "aidy-image-priority-{}",
            Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let lock = Arc::new(Mutex::new(()));
        let active_upload = lock.lock().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let key = Arc::as_ptr(&lock) as usize;
        let mut jobs = Vec::new();
        // Queue a send, a result that will be cancelled, and two completed results.
        for (name, result) in [
            ("send", false),
            ("cancelled", true),
            ("download-a", true),
            ("download-b", true),
        ] {
            let (lock, task, tx) = (lock.clone(), root.join(name), tx.clone());
            jobs.push(std::thread::spawn(move || {
                let outcome = wait_image_operation(&lock, &task, result);
                tx.send((name, outcome.is_ok())).unwrap();
            }));
            let deadline = Instant::now();
            loop {
                let count = IMAGE_WAITERS
                    .lock()
                    .unwrap()
                    .get(&key)
                    .map_or(0, |q| q.len());
                if count == jobs.len() {
                    break;
                }
                assert!(deadline.elapsed() < Duration::from_secs(3));
                std::thread::yield_now();
            }
        }
        request_stop(&root.join("cancelled")).unwrap();
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            ("cancelled", false)
        );
        drop(active_upload);
        for expected in ["download-a", "download-b", "send"] {
            assert_eq!(
                rx.recv_timeout(Duration::from_secs(3)).unwrap(),
                (expected, true)
            );
        }
        for job in jobs {
            job.join().unwrap();
        }
        assert!(!IMAGE_WAITERS.lock().unwrap().contains_key(&key));
        fs::remove_dir_all(root).unwrap();
    }
}
