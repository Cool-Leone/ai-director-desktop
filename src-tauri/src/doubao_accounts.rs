use super::*;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default)]
    pub identity: Option<String>,
    #[serde(default)]
    pub login_verified: bool,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default = "unknown")]
    pub quota_status: String,
    #[serde(default)]
    pub remaining: Option<u64>,
    #[serde(default)]
    pub checked_at: Option<String>,
    #[serde(default)]
    pub exhausted_on: Option<String>,
    #[serde(default)]
    pub image_quota_status: Option<String>,
    #[serde(default)]
    pub image_remaining: Option<u64>,
    #[serde(default)]
    pub image_exhausted_on: Option<String>,
    #[serde(default)]
    pub chat_quota_status: Option<String>,
    #[serde(default)]
    pub chat_exhausted_on: Option<String>,
}
fn unknown() -> String {
    "unknown".to_owned()
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Accounts {
    pub auto_switch: bool,
    #[serde(default)]
    pub isolated_profiles: bool,
    #[serde(default)]
    pub shared_profile_id: Option<String>,
    pub accounts: Vec<Account>,
}
impl Default for Accounts {
    fn default() -> Self {
        Self {
            auto_switch: true,
            isolated_profiles: true,
            shared_profile_id: Some("default".to_owned()),
            accounts: vec![Account {
                id: "default".to_owned(),
                name: "原豆包账号".to_owned(),
                enabled: true,
                deleted: false,
                identity: None,
                login_verified: true,
                profile_id: None,
                quota_status: unknown(),
                remaining: None,
                checked_at: None,
                exhausted_on: None,
                image_quota_status: None,
                image_remaining: None,
                image_exhausted_on: None,
                chat_quota_status: None,
                chat_exhausted_on: None,
            }],
        }
    }
}
pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}
fn valid_profile_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}
pub(crate) fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}
pub(crate) fn profile(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("豆包账号编号无效。".to_owned());
    }
    super::doubao_browser::ensure_isolated_accounts(app)?;
    let settings = read(app)?;
    let account = settings
        .accounts
        .iter()
        .find(|account| account.id == id)
        .ok_or("账号配置不存在。")?;
    profile_path(app, account.profile_id.as_deref().unwrap_or(&account.id))
}
pub(crate) fn profile_path(app: &AppHandle, profile_id: &str) -> Result<PathBuf, String> {
    if !valid_profile_id(profile_id) {
        return Err("账号浏览器资料编号无效。".to_owned());
    }
    let root = app_data_directory(app)?;
    Ok(if profile_id == "default" {
        root.join("doubao-browser-profile")
    } else {
        root.join("doubao-account-profiles").join(profile_id)
    })
}

/// Preserve the shared profile only for its verified current identity. Other
/// accounts get fresh directories and must verify their own independent login.
pub(crate) fn migrate_isolated(settings: &mut Accounts, current_identity: Option<&str>) {
    let legacy = settings
        .shared_profile_id
        .clone()
        .unwrap_or_else(|| legacy_shared_profile(settings));
    let matches = settings
        .accounts
        .iter()
        .filter(|a| {
            !a.deleted && a.identity.as_deref() == current_identity && current_identity.is_some()
        })
        .count();
    for account in &mut settings.accounts {
        if matches == 1 && account.identity.as_deref() == current_identity && !account.deleted {
            account.profile_id = Some(legacy.clone());
        } else {
            // Never copy cookies or reuse an old shared directory for a different login.
            account.profile_id = Some(format!("isolated-{}", account.id));
            account.login_verified = false;
        }
    }
    settings.isolated_profiles = true;
}

pub(crate) fn read(app: &AppHandle) -> Result<Accounts, String> {
    let path = app_data_directory(app)?.join("doubao-accounts.json");
    if !path.exists() {
        return Ok(Accounts::default());
    }
    let mut value: Accounts =
        serde_json::from_slice(&fs::read(path).map_err(|error| error.to_string())?)
            .map_err(|error| format!("无法读取豆包账号配置：{error}"))?;
    validate(&value)?;
    if value.shared_profile_id.is_none() {
        value.shared_profile_id = Some(legacy_shared_profile(&value));
        write(app, &value)?;
    }
    Ok(value)
}
fn legacy_shared_profile(settings: &Accounts) -> String {
    settings
        .accounts
        .iter()
        .filter(|account| !account.deleted)
        .find(|account| account.enabled && account.login_verified && account.identity.is_some())
        .or_else(|| {
            settings
                .accounts
                .iter()
                .find(|account| !account.deleted && account.enabled)
        })
        .or_else(|| settings.accounts.iter().find(|account| !account.deleted))
        .map(|account| {
            account
                .profile_id
                .clone()
                .unwrap_or_else(|| account.id.clone())
        })
        .unwrap_or_else(|| "default".to_owned())
}
// The website's enabled menu rows are logged-in identities in the shared
// session. Preserve user exclusions and bind legacy name-only placeholders.
#[cfg(test)]
pub(crate) fn sync_menu_accounts(settings: &mut Accounts, identities: &[String]) {
    use std::hash::{Hash, Hasher};
    let profile_id = settings
        .shared_profile_id
        .clone()
        .unwrap_or_else(|| legacy_shared_profile(settings));
    for identity in identities {
        if identity.trim().is_empty()
            || identity.len() > 200
            || identities.iter().filter(|other| *other == identity).count() != 1
            || settings.accounts.iter().any(|account| {
                account.deleted
                    && (account.identity.as_ref() == Some(identity) || &account.name == identity)
            })
        {
            continue;
        }
        let matches: Vec<usize> = settings
            .accounts
            .iter()
            .enumerate()
            .filter(|(_, account)| {
                !account.deleted
                    && (account.identity.as_ref() == Some(identity)
                        || (account.identity.is_none() && &account.name == identity))
            })
            .map(|(index, _)| index)
            .collect();
        if matches.len() > 1 {
            continue;
        }
        if let Some(index) = matches.first() {
            let account = &mut settings.accounts[*index];
            if account.identity.is_none() && account.checked_at.is_none() {
                account.enabled = true;
            }
            account.identity = Some(identity.clone());
            account.login_verified = true;
            account.profile_id = Some(profile_id.clone());
            continue;
        }
        if settings
            .accounts
            .iter()
            .filter(|account| !account.deleted)
            .count()
            >= 20
        {
            continue;
        }
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        (profile_id.as_str(), identity.as_str()).hash(&mut hash);
        let id = format!("web-{:016x}", hash.finish());
        if settings.accounts.iter().any(|account| account.id == id) {
            continue;
        }
        settings.accounts.push(Account {
            id,
            name: identity.clone(),
            enabled: true,
            deleted: false,
            identity: Some(identity.clone()),
            login_verified: true,
            profile_id: Some(profile_id.clone()),
            quota_status: unknown(),
            remaining: None,
            checked_at: None,
            exhausted_on: None,
            image_quota_status: None,
            image_remaining: None,
            image_exhausted_on: None,
            chat_quota_status: None,
            chat_exhausted_on: None,
        });
    }
}
static CONFIG_LOCK: Mutex<()> = Mutex::new(());
pub(crate) fn update<T>(
    app: &AppHandle,
    action: impl FnOnce(&mut Accounts) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = CONFIG_LOCK.lock().map_err(|e| e.to_string())?;
    let mut settings = read(app)?;
    let result = action(&mut settings)?;
    write(app, &settings)?;
    Ok(result)
}
pub(crate) fn write(app: &AppHandle, value: &Accounts) -> Result<(), String> {
    validate(value)?;
    let root = app_data_directory(app)?;
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    super::project_storage::atomic_write(
        &root.join("doubao-accounts.json"),
        &serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?,
    )
}
fn validate(value: &Accounts) -> Result<(), String> {
    if value
        .shared_profile_id
        .as_deref()
        .is_some_and(|id| !valid_id(id))
    {
        return Err("共享浏览器资料编号无效。".to_owned());
    }
    let mut ids = HashSet::new();
    if value
        .accounts
        .iter()
        .filter(|account| !account.deleted)
        .count()
        > 20
    {
        return Err("最多可配置 20 个豆包账号。".to_owned());
    }
    for account in &value.accounts {
        if !valid_id(&account.id)
            || !ids.insert(&account.id)
            || account.name.trim().is_empty()
            || account.name.len() > 200
        {
            return Err("账号编号重复或名称无效。".to_owned());
        }
        if account
            .profile_id
            .as_deref()
            .is_some_and(|profile| !valid_profile_id(profile))
        {
            return Err("账号浏览器资料编号无效。".to_owned());
        }
    }
    Ok(())
}
pub(crate) fn next<'a>(settings: &'a Accounts, attempted: &[String]) -> Option<&'a Account> {
    let today = today();
    settings.accounts.iter().find(|account| {
        !account.deleted
            && account.enabled
            && account.login_verified
            && !attempted.contains(&account.id)
            && account.exhausted_on.as_deref() != Some(today.as_str())
    })
}
pub(crate) fn first(settings: &Accounts) -> Option<&Account> {
    if settings.auto_switch {
        next(settings, &[])
    } else {
        settings
            .accounts
            .iter()
            .find(|account| !account.deleted && account.enabled && account.login_verified)
            .filter(|account| account.exhausted_on.as_deref() != Some(today().as_str()))
    }
}

// Only adopt identities configured in the browser profile already being used.
#[cfg(test)]
pub(crate) fn current_in_profile<'a>(
    settings: &'a Accounts,
    browser_account: &str,
    identity: &str,
) -> Option<&'a Account> {
    let owner = settings
        .accounts
        .iter()
        .find(|account| account.id == browser_account)?;
    let profile = owner.profile_id.as_deref().unwrap_or(&owner.id);
    let mut matches = settings.accounts.iter().filter(|account| {
        !account.deleted
            && account.enabled
            && account.identity.as_deref() == Some(identity)
            && account.profile_id.as_deref().unwrap_or(&account.id) == profile
    });
    let account = matches.next()?;
    matches.next().is_none().then_some(account)
}
pub(crate) fn exhausted(app: &AppHandle, id: &str) -> Result<(), String> {
    update(app, |settings| {
        if let Some(account) = settings
            .accounts
            .iter_mut()
            .find(|account| account.id == id)
        {
            account.quota_status = "exhausted".to_owned();
            account.remaining = Some(0);
            account.exhausted_on = Some(today());
            account.checked_at = Some(Utc::now().to_rfc3339());
        }
        Ok(())
    })
}

#[tauri::command]
pub fn get_doubao_accounts(app: AppHandle) -> Result<serde_json::Value, String> {
    super::doubao_browser::account_view(&app)
}
#[tauri::command]
pub fn delete_doubao_account(app: AppHandle, account_id: String) -> Result<Accounts, String> {
    super::doubao_browser::ensure_isolated_accounts(&app)?;
    let profile = profile(&app, &account_id)?;
    let lock = super::doubao_browser::pool::operation(&profile)?;
    let _guard = lock
        .try_lock()
        .map_err(|_| "此账号正在操作浏览器，请稍后删除。")?;
    for project in read_project_index(&app)? {
        let tasks = Path::new(&project.path).join("assets/web-video-tasks");
        if !tasks.exists() {
            continue;
        }
        for entry in fs::read_dir(tasks).map_err(|error| error.to_string())? {
            let directory = entry.map_err(|error| error.to_string())?.path();
            if !directory.join("发送记录.json").exists() {
                continue;
            }
            let delivery = super::doubao_browser::read_delivery(&directory)?;
            if delivery.account_id.as_deref().unwrap_or("default") == account_id
                && delivery.status == "sending"
            {
                return Err("此账号仍有正在发送的任务，请等待发送完成后删除。".to_owned());
            }
        }
    }
    update(&app, |settings| {
        let account = settings
            .accounts
            .iter_mut()
            .find(|account| account.id == account_id && !account.deleted)
            .ok_or("账号已不存在。")?;
        // Keep profile routing for historical tasks and shared browser profiles.
        account.deleted = true;
        account.enabled = false;
        Ok(settings.clone())
    })
}
#[tauri::command]
pub async fn check_doubao_account(app: AppHandle, account_id: String) -> Result<Accounts, String> {
    tauri::async_runtime::spawn_blocking(move || {
        super::doubao_browser::inspect_account(&app, &account_id)
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn refresh_doubao_accounts(app: AppHandle) -> Result<Accounts, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _ = super::doubao_browser::refresh_open_account_states(&app);
        read(&app)
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub fn save_doubao_accounts(app: AppHandle, settings: Accounts) -> Result<Accounts, String> {
    super::doubao_browser::ensure_isolated_accounts(&app)?;
    update(&app, |old| {
        let mut updated = settings;
        updated.shared_profile_id = old.shared_profile_id.clone();
        updated.isolated_profiles = true;
        for account in &mut updated.accounts {
            if let Some(saved) = old.accounts.iter().find(|saved| saved.id == account.id) {
                let (name, enabled) = (account.name.trim().to_owned(), account.enabled);
                *account = saved.clone();
                account.name = name;
                account.enabled = enabled && !account.deleted;
            } else {
                account.deleted = false;
                account.identity = None;
                account.login_verified = false;
                account.profile_id = Some(format!("isolated-{}", account.id));
                account.quota_status = unknown();
                account.remaining = None;
                account.checked_at = None;
                account.exhausted_on = None;
                account.image_quota_status = None;
                account.image_remaining = None;
                account.image_exhausted_on = None;
                account.chat_quota_status = None;
                account.chat_exhausted_on = None;
            }
        }
        // Disabled accounts remain readable for tasks already using their profile.
        for account in &old.accounts {
            if !updated.accounts.iter().any(|item| item.id == account.id) {
                return Err("请停用账号以保留已有任务的登录资料。".to_owned());
            }
        }
        *old = updated.clone();
        Ok(updated)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_migration_preserves_only_the_actual_login_and_keeps_legacy_anchor() {
        let mut settings = Accounts::default();
        settings.isolated_profiles = false;
        settings.shared_profile_id = Some("legacy-profile".into());
        settings.accounts[0].identity = Some("橙光".into());
        let a = settings.accounts[0].clone();
        settings.accounts.push(Account {
            id: "backup".into(),
            name: "橙光1号".into(),
            identity: Some("橙光1号".into()),
            ..a
        });
        migrate_isolated(&mut settings, Some("橙光1号"));
        assert_eq!(
            settings.accounts[1].profile_id.as_deref(),
            Some("legacy-profile")
        );
        assert!(settings.accounts[1].login_verified);
        assert_eq!(
            settings.accounts[0].profile_id.as_deref(),
            Some("isolated-default")
        );
        assert!(!settings.accounts[0].login_verified);
        assert!(settings.accounts[0].enabled); // User preference survives re-login.
        assert_eq!(
            settings.shared_profile_id.as_deref(),
            Some("legacy-profile")
        );
        assert!(settings.isolated_profiles);
        assert!(validate(&settings).is_ok());
        let restored: Accounts =
            serde_json::from_slice(&serde_json::to_vec(&settings).unwrap()).unwrap();
        assert_ne!(
            restored.accounts[0].profile_id,
            restored.accounts[1].profile_id
        );
    }
    #[test]
    fn unverified_legacy_login_is_retained_for_history_but_not_assigned_to_new_tasks() {
        let mut settings = Accounts::default();
        settings.accounts[0].identity = Some("橙光".into());
        migrate_isolated(&mut settings, None);
        assert_eq!(settings.shared_profile_id.as_deref(), Some("default"));
        assert_eq!(
            settings.accounts[0].profile_id.as_deref(),
            Some("isolated-default")
        );
        assert!(first(&settings).is_none());
        assert!(validate(&settings).is_ok());
    }
    #[test]
    fn removed_accounts_keep_profile_routing_but_never_receive_new_tasks() {
        let mut settings = Accounts::default();
        settings.accounts[0].identity = Some("旧账号".to_owned());
        settings.accounts[0].deleted = true;
        settings.accounts[0].enabled = true; // Even stale enabled flags cannot reactivate it.
        settings.accounts.push(Account {
            id: "shared".to_owned(),
            profile_id: Some("default".to_owned()),
            identity: Some("备用账号".to_owned()),
            deleted: false,
            ..settings.accounts[0].clone()
        });
        assert!(validate(&settings).is_ok());
        assert_eq!(first(&settings).unwrap().id, "shared");
        assert!(current_in_profile(&settings, "shared", "旧账号").is_none());
        settings.accounts[1].deleted = true;
        assert!(first(&settings).is_none());
        assert!(validate(&settings).is_ok());
    }
    #[test]
    fn current_login_wins_order_only_for_enabled_accounts_in_same_profile() {
        let mut settings = Accounts::default();
        settings.accounts[0].identity = Some("橙光1号".to_owned());
        let first = settings.accounts[0].clone();
        settings.accounts.push(Account {
            id: "shared".to_owned(),
            identity: Some("橙光".to_owned()),
            profile_id: Some("default".to_owned()),
            ..first.clone()
        });
        settings.accounts.push(Account {
            id: "separate".to_owned(),
            identity: Some("其他账号".to_owned()),
            ..first.clone()
        });
        assert_eq!(
            current_in_profile(&settings, "default", "橙光").unwrap().id,
            "shared"
        );
        assert_eq!(
            current_in_profile(&settings, "shared", "橙光1号")
                .unwrap()
                .id,
            "default"
        );
        assert!(current_in_profile(&settings, "default", "其他账号").is_none());
        assert!(current_in_profile(&settings, "default", "未配置账号").is_none());
        settings.accounts[1].enabled = false;
        assert!(current_in_profile(&settings, "default", "橙光").is_none());
        settings.accounts[1].enabled = true;
        settings.accounts.push(Account {
            id: "duplicate".to_owned(),
            ..settings.accounts[1].clone()
        });
        assert!(current_in_profile(&settings, "default", "橙光").is_none());
    }
    #[test]
    fn routing_uses_only_authorized_logged_in_accounts_and_stops_after_one_pass() {
        let mut settings = Accounts::default();
        let first = settings.accounts[0].clone();
        for (id, enabled, verified) in [
            ("disabled", false, true),
            ("unlogged", true, false),
            ("backup", true, true),
        ] {
            settings.accounts.push(Account {
                id: id.to_owned(),
                enabled,
                login_verified: verified,
                ..first.clone()
            });
        }
        let mut attempted = vec!["default".to_owned()];
        assert_eq!(next(&settings, &attempted).unwrap().id, "backup");
        attempted.push("backup".to_owned());
        assert!(next(&settings, &attempted).is_none());
        settings.accounts[0].exhausted_on = Some(today());
        assert_eq!(next(&settings, &[]).unwrap().id, "backup");
        settings.accounts[0].exhausted_on = Some("2000-01-01".to_owned());
        assert_eq!(next(&settings, &[]).unwrap().id, "default");
        assert!(!valid_id("../profile"));
        assert!(!valid_id("C:\\profile"));
    }

    #[test]
    fn menu_accounts_join_the_shared_rotation_and_preserve_disabled_accounts() {
        let mut settings = Accounts::default();
        settings.shared_profile_id = Some("default".to_owned());
        settings.accounts[0].identity = Some("橙光".to_owned());
        settings.accounts[0].login_verified = true;
        settings.accounts[0].quota_status = "exhausted".to_owned();
        settings.accounts[0].remaining = Some(0);
        settings.accounts[0].exhausted_on = Some(today());
        settings.accounts.push(Account {
            id: "backup".to_owned(),
            name: "橙光1号".to_owned(),
            enabled: false,
            identity: None,
            login_verified: false,
            quota_status: unknown(),
            remaining: None,
            exhausted_on: None,
            ..settings.accounts[0].clone()
        });
        sync_menu_accounts(&mut settings, &["橙光".to_owned(), "橙光1号".to_owned()]);
        let backup = settings
            .accounts
            .iter()
            .find(|account| account.id == "backup")
            .unwrap();
        assert_eq!(backup.identity.as_deref(), Some("橙光1号"));
        assert!(backup.enabled && backup.login_verified);
        assert_eq!(backup.profile_id.as_deref(), Some("default"));
        assert_eq!(settings.accounts[0].remaining, Some(0));
        assert_eq!(
            settings.accounts[0].exhausted_on.as_deref(),
            Some(today().as_str())
        );
        assert_eq!(next(&settings, &[]).unwrap().id, "backup");
        assert_eq!(
            next(&settings, &["default".to_owned()]).unwrap().id,
            "backup"
        );

        settings.accounts[1].enabled = false;
        sync_menu_accounts(&mut settings, &["橙光".to_owned(), "橙光1号".to_owned()]);
        assert!(!settings.accounts[1].enabled);
    }

    #[test]
    fn menu_discovery_never_resurrects_deleted_or_ambiguous_identities() {
        let mut settings = Accounts::default();
        settings.accounts[0].name = "橙光".to_owned();
        settings.accounts[0].identity = Some("橙光".to_owned());
        settings.accounts[0].login_verified = true;
        settings.accounts[0].deleted = true;
        settings.accounts.push(Account {
            id: "deleted-name".to_owned(),
            name: "已移除账号".to_owned(),
            deleted: true,
            ..settings.accounts[0].clone()
        });
        settings.accounts.push(Account {
            id: "duplicate-a".to_owned(),
            name: "重复".to_owned(),
            identity: Some("重复".to_owned()),
            deleted: false,
            ..settings.accounts[0].clone()
        });
        settings.accounts.push(Account {
            id: "duplicate-b".to_owned(),
            name: "重复".to_owned(),
            identity: Some("重复".to_owned()),
            deleted: false,
            ..settings.accounts[0].clone()
        });
        sync_menu_accounts(
            &mut settings,
            &[
                "橙光".to_owned(),
                "已移除账号".to_owned(),
                "重复".to_owned(),
                "新账号".to_owned(),
            ],
        );
        assert!(
            settings
                .accounts
                .iter()
                .find(|account| account.name == "橙光")
                .unwrap()
                .deleted
        );
        assert!(
            settings
                .accounts
                .iter()
                .find(|account| account.name == "已移除账号")
                .unwrap()
                .deleted
        );
        assert_eq!(
            settings
                .accounts
                .iter()
                .filter(|account| account.identity.as_deref() == Some("重复"))
                .count(),
            2
        );
        assert!(settings
            .accounts
            .iter()
            .any(|account| account.identity.as_deref() == Some("新账号")));
    }

    #[test]
    fn legacy_migration_anchor_prefers_existing_logged_in_session_and_stays_stable() {
        let mut settings = Accounts::default();
        settings.accounts[0].id = "old-primary".to_owned();
        settings.accounts[0].profile_id = Some("old-profile".to_owned());
        settings.accounts[0].identity = Some("橙光".to_owned());
        settings.accounts[0].login_verified = true;
        settings.accounts.push(Account {
            id: "backup".to_owned(),
            profile_id: None,
            enabled: true,
            identity: Some("橙光1号".to_owned()),
            login_verified: true,
            ..settings.accounts[0].clone()
        });
        assert_eq!(legacy_shared_profile(&settings), "old-profile");
        settings.accounts[0].enabled = false;
        assert_eq!(legacy_shared_profile(&settings), "backup");
        settings.accounts[1].deleted = true;
        assert_eq!(legacy_shared_profile(&settings), "old-profile");
        settings.shared_profile_id = Some("old-profile".to_owned());
        settings.accounts.reverse();
        sync_menu_accounts(&mut settings, &["新登录账号".to_owned()]);
        let reloaded: Accounts =
            serde_json::from_str(&serde_json::to_string(&settings).unwrap()).unwrap();
        assert_eq!(reloaded.shared_profile_id.as_deref(), Some("old-profile"));
        assert_eq!(
            reloaded.accounts.last().unwrap().profile_id.as_deref(),
            Some("old-profile")
        );
    }
}
