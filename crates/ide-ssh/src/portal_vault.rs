//! Flatpak credential storage encrypted with the per-application master key from
//! `org.freedesktop.portal.Secret`.
//!
//! Inside a Flatpak sandbox, direct access to `org.freedesktop.secrets` over D-Bus
//! is an unmediated sandbox hole. Instead, `ashpd::desktop::secret::retrieve()`
//! yields an application-scoped secret stored by the host keyring, which derives
//! the AES-256-GCM key protecting `$XDG_DATA_HOME/ai.l0ng.openidea/portal-secrets.v1`.

use crate::secrets::{StoreError, StoreResult, Vault};
use parking_lot::Mutex;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;
use std::sync::{LazyLock, OnceLock};

const HEADER: &[u8; 5] = b"OISV\x01";
const KEY_CONTEXT: &str = "openidea flatpak portal secret vault v1";
const VAULT_DIR: &str = "ai.l0ng.openidea";
const VAULT_FILE: &str = "portal-secrets.v1";

type SecretsMap = BTreeMap<String, BTreeMap<String, String>>;

fn derive_key(master_secret: &[u8]) -> [u8; 32] {
    blake3::derive_key(KEY_CONTEXT, master_secret)
}

fn platform_error(message: impl Into<String>) -> StoreError {
    StoreError::PlatformFailure(std::io::Error::other(message.into()).into())
}

fn storage_error(message: impl Into<String>) -> StoreError {
    StoreError::NoStorageAccess(std::io::Error::other(message.into()).into())
}

/// Encrypted local secret store keyed by a 256-bit key derived from the portal master secret.
pub(crate) struct EncryptedFileVault {
    path: PathBuf,
    key: [u8; 32],
    lock: Mutex<()>,
}

impl EncryptedFileVault {
    pub(crate) fn new(path: PathBuf, master_secret: &[u8]) -> StoreResult<Self> {
        if master_secret.is_empty() {
            return Err(storage_error("portal returned an empty master secret"));
        }
        Ok(Self { path, key: derive_key(master_secret), lock: Mutex::new(()) })
    }

    fn aead_key(&self) -> StoreResult<LessSafeKey> {
        let unbound =
            UnboundKey::new(&AES_256_GCM, &self.key).map_err(|_| platform_error("invalid AES-256-GCM key"))?;
        Ok(LessSafeKey::new(unbound))
    }

    fn read_map(&self) -> StoreResult<SecretsMap> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(BTreeMap::new()),
            Err(e) => return Err(StoreError::NoStorageAccess(Box::new(e))),
        };
        if bytes.len() < HEADER.len() + NONCE_LEN + AES_256_GCM.tag_len() || &bytes[..HEADER.len()] != HEADER {
            return Err(StoreError::BadStoreFormat("invalid portal vault header or length".into()));
        }
        let (nonce_bytes, ciphertext) = bytes[HEADER.len()..].split_at(NONCE_LEN);
        let nonce = Nonce::try_assume_unique_for_key(nonce_bytes)
            .map_err(|_| StoreError::BadStoreFormat("invalid portal vault nonce".into()))?;
        let mut buf = ciphertext.to_vec();
        let plaintext = self
            .aead_key()?
            .open_in_place(nonce, Aad::from(HEADER.as_slice()), &mut buf)
            .map_err(|e| StoreError::BadDataFormat(bytes.clone(), std::io::Error::other(e.to_string()).into()))?;
        serde_json::from_slice(plaintext).map_err(|e| StoreError::BadDataFormat(plaintext.to_vec(), Box::new(e)))
    }

    fn write_map(&self, map: &SecretsMap) -> StoreResult<()> {
        let Some(parent) = self.path.parent() else {
            return Err(storage_error("portal vault path has no parent directory"));
        };
        fs::create_dir_all(parent).map_err(|e| StoreError::NoStorageAccess(Box::new(e)))?;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));

        let mut plaintext = serde_json::to_vec(map).map_err(|e| platform_error(e.to_string()))?;
        let mut nonce_bytes = [0u8; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut nonce_bytes)
            .map_err(|_| platform_error("cannot generate nonce for portal vault"))?;
        let nonce = Nonce::assume_unique_for_key(nonce_bytes);
        self.aead_key()?
            .seal_in_place_append_tag(nonce, Aad::from(HEADER.as_slice()), &mut plaintext)
            .map_err(|e| platform_error(e.to_string()))?;

        let tmp = self.path.with_extension(format!("tmp.{}", std::process::id()));
        let write_result = (|| -> std::io::Result<()> {
            let mut file = OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
            file.write_all(HEADER)?;
            file.write_all(&nonce_bytes)?;
            file.write_all(&plaintext)?;
            file.sync_all()?;
            fs::rename(&tmp, &self.path)?;
            Ok(())
        })();
        if let Err(e) = write_result {
            let _ = fs::remove_file(&tmp);
            return Err(StoreError::NoStorageAccess(Box::new(e)));
        }
        Ok(())
    }

    pub(crate) fn get(&self, service: &str, key: &str) -> StoreResult<String> {
        let _guard = self.lock.lock();
        let map = self.read_map()?;
        map.get(service).and_then(|entries| entries.get(key)).cloned().ok_or(StoreError::NoEntry)
    }

    pub(crate) fn set(&self, service: &str, key: &str, secret: &str) -> StoreResult<()> {
        let _guard = self.lock.lock();
        let mut map = self.read_map()?;
        map.entry(service.to_owned()).or_default().insert(key.to_owned(), secret.to_owned());
        self.write_map(&map)
    }

    pub(crate) fn delete(&self, service: &str, key: &str) -> StoreResult<()> {
        let _guard = self.lock.lock();
        let mut map = self.read_map()?;
        let removed = if let Some(entries) = map.get_mut(service) {
            let had = entries.remove(key).is_some();
            if entries.is_empty() {
                map.remove(service);
            }
            had
        } else {
            false
        };
        if !removed {
            return Err(StoreError::NoEntry);
        }
        self.write_map(&map)
    }
}

/// Process-wide Flatpak secret vault backed by `org.freedesktop.portal.Secret`.
pub(crate) struct PortalVault {
    vault: OnceLock<Result<EncryptedFileVault, String>>,
}

impl PortalVault {
    pub(crate) fn global() -> &'static Self {
        static INSTANCE: OnceLock<PortalVault> = OnceLock::new();
        INSTANCE.get_or_init(|| Self { vault: OnceLock::new() })
    }

    fn init_vault() -> Result<EncryptedFileVault, String> {
        let data_dir = dirs::data_dir().ok_or_else(|| "cannot resolve XDG data directory".to_owned())?;
        let path = data_dir.join(VAULT_DIR).join(VAULT_FILE);
        let secret = retrieve_portal_secret()?;
        EncryptedFileVault::new(path, &secret).map_err(|e| e.to_string())
    }

    fn inner(&self) -> StoreResult<&EncryptedFileVault> {
        match self.vault.get_or_init(Self::init_vault) {
            Ok(v) => Ok(v),
            Err(msg) => Err(storage_error(msg.clone())),
        }
    }
}

impl Vault for PortalVault {
    fn available(&self) -> bool {
        match self.inner() {
            Ok(_) => true,
            Err(e) => {
                static WARNED: std::sync::Once = std::sync::Once::new();
                WARNED.call_once(|| tracing::warn!("saved passwords: no portal secret store: {e}"));
                false
            }
        }
    }

    fn get(&self, service: &str, key: &str) -> StoreResult<String> {
        self.inner()?.get(service, key)
    }

    fn set(&self, service: &str, key: &str, secret: &str) -> StoreResult<()> {
        self.inner()?.set(service, key, secret)
    }

    fn delete(&self, service: &str, key: &str) -> StoreResult<()> {
        self.inner()?.delete(service, key)
    }
}

fn block_on_portal<F, T>(future: F) -> T
where
    F: std::future::Future<Output = T> + Send,
    T: Send,
{
    static RT: LazyLock<tokio::runtime::Runtime> = LazyLock::new(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("openidea-secret-portal")
            .enable_all()
            .build()
            .expect("secret portal tokio runtime")
    });
    if tokio::runtime::Handle::try_current().is_ok() {
        std::thread::scope(|s| s.spawn(|| RT.block_on(future)).join().expect("secret portal thread"))
    } else {
        RT.block_on(future)
    }
}

fn retrieve_portal_secret() -> Result<Vec<u8>, String> {
    let bytes = block_on_portal(async { ashpd::desktop::secret::retrieve().await }).map_err(|e| e.to_string())?;
    if bytes.is_empty() {
        return Err("org.freedesktop.portal.Secret returned an empty secret".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_secrets_encrypted_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault/portal-secrets.v1");
        let vault = EncryptedFileVault::new(path.clone(), b"portal-master-key-material").unwrap();

        assert!(matches!(vault.get("svc-a", "user"), Err(StoreError::NoEntry)));

        vault.set("svc-a", "user", "s3cr3t-password").unwrap();
        vault.set("svc-b", "user", "other-secret").unwrap();
        assert_eq!(vault.get("svc-a", "user").unwrap(), "s3cr3t-password");
        assert_eq!(vault.get("svc-b", "user").unwrap(), "other-secret");

        let raw = fs::read(&path).unwrap();
        assert!(raw.starts_with(HEADER));
        assert!(!raw.windows(b"s3cr3t-password".len()).any(|w| w == b"s3cr3t-password"));
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let reopened = EncryptedFileVault::new(path, b"portal-master-key-material").unwrap();
        assert_eq!(reopened.get("svc-a", "user").unwrap(), "s3cr3t-password");

        reopened.delete("svc-a", "user").unwrap();
        assert!(matches!(reopened.get("svc-a", "user"), Err(StoreError::NoEntry)));
        assert!(matches!(reopened.delete("svc-a", "user"), Err(StoreError::NoEntry)));
        assert_eq!(reopened.get("svc-b", "user").unwrap(), "other-secret");
    }

    #[test]
    fn rejects_empty_master_secret_wrong_key_and_tampering() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("portal-secrets.v1");
        assert!(EncryptedFileVault::new(path.clone(), b"").is_err());

        let vault = EncryptedFileVault::new(path.clone(), b"key-one").unwrap();
        vault.set("svc", "k", "secret").unwrap();

        let wrong_key = EncryptedFileVault::new(path.clone(), b"key-two").unwrap();
        assert!(matches!(wrong_key.get("svc", "k"), Err(StoreError::BadDataFormat(_, _))));

        let mut bytes = fs::read(&path).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 0xff;
        fs::write(&path, &bytes).unwrap();
        assert!(matches!(vault.get("svc", "k"), Err(StoreError::BadDataFormat(_, _))));

        fs::write(&path, b"short").unwrap();
        assert!(matches!(vault.get("svc", "k"), Err(StoreError::BadStoreFormat(_))));
    }
}
