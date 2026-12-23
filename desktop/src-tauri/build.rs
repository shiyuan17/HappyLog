fn main() {
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-tests=/NOIMPLIB");
        println!("cargo:rustc-link-arg-tests=/NOEXP");
    }
    #[cfg(feature = "desktop")]
    tauri_build::build()
}
