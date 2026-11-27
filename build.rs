// The Linux build of Meowzter Hub (hub/bin/meowzter-hub), when it's there, goes inside the app, so
// "Run your own Hub" can put it on a server. Without it the app looks for the file at run time.
fn main() {
    println!("cargo::rustc-check-cfg=cfg(hub_bin)");
    println!("cargo:rerun-if-changed=hub/bin/meowzter-hub");
    if std::path::Path::new("hub/bin/meowzter-hub").exists() {
        println!("cargo:rustc-cfg=hub_bin");
    }
}
