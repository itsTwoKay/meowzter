//! Emails (confirming an address, resetting a password). Sent through Resend when RESEND_API_KEY is
//! set; otherwise the link is written to the log, so a small private hub works without any mail
//! service at all.

pub fn send(to: &str, subject: &str, text: &str) {
    let key = std::env::var("RESEND_API_KEY").unwrap_or_default();
    let from = std::env::var("HUB_MAIL_FROM").unwrap_or_default();
    if key.is_empty() || from.is_empty() {
        println!("[mail] (no RESEND_API_KEY / HUB_MAIL_FROM set) to {to}: {subject}\n{text}");
        return;
    }
    let body = serde_json::json!({ "from": from, "to": [to], "subject": subject, "text": text });
    let res = ureq::post("https://api.resend.com/emails").header("Authorization", &format!("Bearer {key}")).send_json(&body);
    if let Err(e) = res {
        eprintln!("[mail] couldn't send to {to}: {e}");
    }
}
