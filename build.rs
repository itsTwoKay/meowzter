// The Linux build of Meowzter Hub (hub/bin/meowzter-hub), when it's there, goes inside the app, so
// "Run your own Hub" can put it on a server. Without it the app looks for the file at run time.
fn main() {
    println!("cargo::rustc-check-cfg=cfg(hub_bin)");
    println!("cargo:rerun-if-changed=hub/bin/meowzter-hub");
    if std::path::Path::new("hub/bin/meowzter-hub").exists() {
        println!("cargo:rustc-cfg=hub_bin");
    }
    // (v34) Windows: the disc icon and "Meowzter" on the program files (Explorer, the taskbar, Task
    // Manager). A machine without the resource compiler still builds, just with the plain icon.
    println!("cargo:rerun-if-changed=packaging/windows/meowzter.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut r = winresource::WindowsResource::new();
        r.set_icon("packaging/windows/meowzter.ico").set("FileDescription", "Meowzter").set("ProductName", "Meowzter").set("CompanyName", "itsTwoKay").set("LegalCopyright", "itsTwoKay");
        if let Err(e) = r.compile() {
            println!("cargo:warning=no icon on the .exe ({e})");
        }
    }
}
