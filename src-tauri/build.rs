fn main() {
    // Track newly added offline models/scripts as well as existing resource files.
    println!("cargo:rerun-if-changed=binaries/transnetv2");
    println!("cargo:rerun-if-changed=binaries/faster-whisper");
    println!("cargo:rerun-if-changed=resources");
    tauri_build::build()
}
