use happylog::{Library, Rule, presets::*};
use std::{fs, process::Command};

#[test]
fn template_lifecycle() {
    if std::env::var_os("HAPPYLOG_TEST_TEMPLATE").is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert!(
            Command::new(std::env::current_exe().unwrap())
                .env("HAPPYLOG_CONFIG_DIR", dir.path())
                .env("HAPPYLOG_TEST_TEMPLATE", "1")
                .status()
                .unwrap()
                .success()
        );
        return;
    }
    let path = std::path::PathBuf::from(std::env::var_os("HAPPYLOG_CONFIG_DIR").unwrap());
    let mut template = RuleTemplate {
        name: "access".into(),
        file_glob: "nginx-*.log".into(),
        rule: Rule::default(),
    };
    save_rule_template(template.clone()).unwrap();
    template.rule.format = "nginx_access".into();
    save_rule_template(template).unwrap();
    assert_eq!(list_rule_templates().unwrap().len(), 1);
    let file = path.join("nginx-today.log");
    fs::write(&file, "INFO demo").unwrap();
    let mut library = Library::default();
    library.add(vec![file]);
    assert_eq!(
        library.status()["files"][0]["rule"]["format"],
        "nginx_access"
    );
    delete_rule_template("access").unwrap();
    assert!(list_rule_templates().unwrap().is_empty());
}
