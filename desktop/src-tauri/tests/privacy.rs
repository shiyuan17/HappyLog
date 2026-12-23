use happylog::{PrivacyConfig, masked, privacy_config};
use serde_json::json;

#[test]
fn custom_and_optional_masks_are_atomic() {
    let colored = "\x1b[31mERROR\x1b[0m token=abc500 status=500";
    let event = masked(json!({"raw":colored,"fields":{"status":"500","token":"abc500"}}));
    assert_eq!(event["raw"], "\x1b[31mERROR\x1b[0m token=•••• status=500");
    assert_eq!(event["fields"]["status"], "500");
    let config = PrivacyConfig {
        phone: true,
        email: true,
        id_card: true,
        bank_card: true,
        private_ip: true,
        custom_keys: vec!["account".into()],
        custom_patterns: vec!["ticket-[0-9]+".into()],
    };
    privacy_config(Some(config)).unwrap();
    assert!(
        privacy_config(Some(PrivacyConfig {
            custom_patterns: vec!["(".into()],
            ..Default::default()
        }))
        .is_err()
    );
    let row = masked(
        json!({"raw":"account=private status=500 13812345678 demo@example.com 11010119900101123X 6222021234567890 192.168.1.23 ticket-345","fields":{"account":"private","status":"500"}}),
    );
    assert_eq!(
        row["raw"],
        "account=•••• status=500 •••• •••• •••• •••• •••• ••••"
    );
    assert_eq!(row["fields"]["account"], "••••");
    assert_eq!(row["fields"]["status"], "500");
    let csv = masked(
        json!({"raw":"500,\"secret,abc\"","message":"500,\"secret,abc\"","fields":{"status":"500","account":"secret,abc"}}),
    );
    assert_eq!(csv["raw"], "500,••••");
    assert!(!csv.to_string().contains("secret"));
    assert!(privacy_config(None).unwrap().phone);
    privacy_config(Some(PrivacyConfig::default())).unwrap();
}
