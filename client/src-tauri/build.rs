fn main() {
    // tauri.conf.json reads the product version from the parent package.json.
    // Cargo must rerun resource generation when that external file changes.
    println!("cargo:rerun-if-changed=../package.json");
    tauri_build::build()
}
