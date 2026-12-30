use happylog::{Library, Rule, SessionManager, ai::*, providers::*, settings::*};
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::Duration,
};

fn isolated(test: &str) -> Option<PathBuf> {
    if std::env::var("HAPPYLOG_PHASE4").as_deref() == Ok(test) {
        return Some(std::env::var_os("HAPPYLOG_CONFIG_DIR").unwrap().into());
    }
    let dir = tempfile::tempdir().unwrap();
    assert!(
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", test])
            .env("HAPPYLOG_PHASE4", test)
            .env("HAPPYLOG_CONFIG_DIR", dir.path())
            .env("HAPPYLOG_SSH_CONFIG", dir.path().join("ssh"))
            .status()
            .unwrap()
            .success()
    );
    None
}

#[test]
fn sessions() {
    let Some(dir) = isolated("sessions") else {
        return;
    };
    let mut manager = SessionManager::default();
    let first = dir.join("one.log");
    let second = dir.join("two.log");
    fs::write(&first, "one\n").unwrap();
    fs::write(&second, "two\n").unwrap();
    assert_eq!(manager.list_sessions()["active"], 1);
    manager.add(vec![first.clone()]);
    manager.create_session(None).unwrap();
    assert_eq!(manager.status()["files"], json!([]));
    manager.add(vec![second.clone()]);
    manager.rename_session(2, "two".into()).unwrap();
    assert_eq!(manager.status()["files"][0]["name"], "two.log");
    let settings = AppSettings {
        live_max_rows: 80000,
        ..Default::default()
    };
    manager.apply_settings(&settings).unwrap();
    assert_eq!(manager.live_config(None, None).unwrap()["maxRows"], 80000);
    assert_eq!(
        manager.switch_session(1).unwrap()["sessions"][1]["title"],
        "two"
    );
    assert_eq!(manager.live_config(None, None).unwrap()["maxRows"], 80000);
    assert_eq!(manager.status()["files"][0]["name"], "one.log");
    manager.close_session(2).unwrap();
    assert!(manager.switch_session(2).is_err());
    let workspace = dir.join("case.happylog");
    manager.save_workspace(&workspace, json!({})).unwrap();
    manager.close_session(1).unwrap();
    assert_eq!(manager.status()["files"], json!([]));
    assert_eq!(manager.live_config(None, None).unwrap()["maxRows"], 80000);
    assert_eq!(
        manager.list_sessions()["sessions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    manager.open_recent(&workspace, "workspace").unwrap();
    manager.open_recent(&first, "file").unwrap();
    manager.add_paste(None, "paste".into()).unwrap();
    let items = recent_items().unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items[0].path, first);
    assert_eq!(items[1].kind, "workspace");
    assert!(
        manager
            .open_recent(&dir.join("missing"), "file")
            .unwrap_err()
            .contains("不存在")
    );
    remove_recent(&first).unwrap();
    assert_eq!(recent_items().unwrap().len(), 2);
    remember(
        &(0..25)
            .map(|number| dir.join(number.to_string()))
            .collect::<Vec<_>>(),
        "file",
    )
    .unwrap();
    assert_eq!(recent_items().unwrap().len(), 20);
    clear_recent().unwrap();
    assert!(recent_items().unwrap().is_empty());
}
#[test]
fn privacy_persists_in_settings() {
    let Some(dir) = isolated("privacy_persists_in_settings") else {
        return;
    };
    let before = get_settings().unwrap();
    assert!(happylog::PrivacyConfig::default().mask_params);
    assert_eq!(before["privacy"]["mask_params"], true);
    assert_eq!(before["privacy"]["mask_reading"], false);
    let path = dir.join("settings.json");
    fs::write(&path, r#"{"privacy":{"email":true}}"#).unwrap();
    let mut privacy = load().unwrap().privacy;
    assert!(privacy.mask_params);
    assert!(privacy.mask_reading);
    privacy.mask_params = false;
    privacy.custom_keys.push("account".into());
    save_settings(json!({"privacy": privacy})).unwrap();
    assert!(save_settings(json!({"privacy":{"custom_patterns":["("]}})).is_err());
    save_settings(json!({"font_size": 15})).unwrap();
    assert_eq!(get_settings().unwrap()["privacy"], json!(privacy));
    let mut manager = SessionManager::default();
    assert_eq!(
        json!(happylog::privacy_config(None).unwrap()),
        json!(privacy)
    );
    assert_eq!(reset_settings().unwrap(), before);
    manager.apply_settings(&load().unwrap()).unwrap();
    assert_eq!(
        json!(happylog::privacy_config(None).unwrap()),
        before["privacy"]
    );
}

#[test]
fn settings() {
    let Some(dir) = isolated("settings") else {
        return;
    };
    let before = get_settings().unwrap();
    assert_eq!(before["ai"]["enabled"], false);
    assert_eq!(before["windows_font_mode"], false);
    let saved = save_settings(json!({
        "windows_font_mode":true,"font_size":17,"cache_dir":dir,"ai":{"api_key":"secret-key"}
    }))
    .unwrap();
    assert_eq!(saved["windows_font_mode"], true);
    assert_eq!(saved["ai"]["has_api_key"], true);
    assert!(!saved.to_string().contains("secret-key"));
    assert_eq!(get_settings().unwrap(), saved);
    save_settings(json!({"ai":{"model":"new"}})).unwrap();
    assert_eq!(load().unwrap().ai.api_key, "secret-key");
    let path = dir.join("settings.json");
    let raw = fs::read(&path).unwrap();
    for patch in [
        json!({"font_size":19}),
        json!({"live_max_rows":500001}),
        json!({"live_max_bytes":1}),
        json!({"timezone":"UTC+55"}),
        json!({"cache_dir":dir.join("missing")}),
        json!({"ai":{"endpoint":"file:///bad"}}),
    ] {
        assert!(save_settings(patch).is_err());
        assert_eq!(fs::read(&path).unwrap(), raw);
    }
    assert_eq!(reset_settings().unwrap(), before);
    assert!(load().unwrap().ai.api_key.is_empty());
    assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
}
#[test]
fn ssh_direct_user_host_and_port_validation() {
    let ssh = provider("ssh").unwrap();
    let target = json!({"host":"user@10.0.0.1","port":2222,"path":"/a b"});
    let command = ssh.build_command(&target).unwrap();
    let args: Vec<_> = command
        .get_args()
        .map(|arg| arg.to_str().unwrap())
        .collect();
    assert!(
        args.windows(4)
            .any(|part| part == ["-p", "2222", "--", "user@10.0.0.1"])
    );
    for option in [
        "BatchMode=yes",
        "PreferredAuthentications=publickey",
        "ConnectTimeout=8",
    ] {
        assert!(args.contains(&option));
    }
    assert!(
        ssh.build_command(&json!({"host":"user@2001:db8::1","port":"22","path":"/log"}))
            .is_ok()
    );
    for port in [
        json!(0),
        json!(70000),
        json!("22;id"),
        json!(-1),
        json!(1.5),
    ] {
        assert!(
            ssh.build_command(&json!({"host":"box","port":port,"path":"/log"}))
                .is_err()
        );
    }
    for host in [
        "-bad",
        "user@-bad",
        "host name",
        " box",
        "x;id",
        "x|id",
        "user@@box",
        "user@",
    ] {
        assert!(
            ssh.build_command(&json!({"host":host,"path":"/log"}))
                .is_err()
        );
    }
}

#[test]
fn providers() {
    let Some(dir) = isolated("providers") else {
        return;
    };
    fs::write(
        dir.join("ssh"),
        "Host box staging *.local ?old\nhost=live\n Host * !bad\nHostName host\n",
    )
    .unwrap();
    assert_eq!(ssh_hosts().unwrap(), ["box", "staging", "live"]);
    assert_eq!(quote_remote("a'b").unwrap(), "'a'\\''b'");
    for name in ["-x", "a;b", "a|b", "a\nb", "a\0"] {
        assert!(quote_remote(name).is_err());
        assert!(
            provider("docker")
                .unwrap()
                .build_command(&json!({"container":name}))
                .is_err()
        );
        assert!(
            provider("kubernetes")
                .unwrap()
                .build_command(&json!({"pod":"app","namespace":name}))
                .is_err()
        );
    }
    let ssh = provider("ssh").unwrap();
    assert!(
        ssh.build_command(&json!({"host":"box","password":"bad","path":"x"}))
            .is_err()
    );
    let command = ssh
        .build_command(&json!({"host":"box","path":"/a b","tail":12}))
        .unwrap();
    assert!(command.get_args().any(|arg| arg == "BatchMode=yes"));
    assert_eq!(command.get_args().last().unwrap(), "'/a b'");
    assert_eq!(list_providers().as_array().unwrap().len(), 4);
}

#[test]
fn child_cleanup() {
    if std::env::var_os("HAPPYLOG_PIPE_CHILD").is_some() {
        println!("INFO running");
        std::io::stdout().flush().unwrap();
        thread::sleep(Duration::from_secs(30));
        return;
    }
    for action in ["detach", "stop", "drop"] {
        let mut library = Library::default();
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "child_cleanup", "--nocapture"])
            .env("HAPPYLOG_PIPE_CHILD", "1")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let pid = child.id().to_string();
        let id = library
            .pipe_child("local".into(), Rule::default(), child)
            .unwrap();
        for _ in 0..100 {
            if library.status()["files"][0]["count"]
                .as_u64()
                .unwrap_or_default()
                > 0
            {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(library.status()["files"][0]["count"].as_u64().unwrap() > 0);
        if action == "drop" {
            drop(library)
        } else {
            library.stream_action(id, action, None).unwrap()
        }
        #[cfg(windows)]
        let output = Command::new("tasklist")
            .args(["/fi", &format!("PID eq {pid}"), "/fo", "csv", "/nh"])
            .output()
            .unwrap();
        #[cfg(not(windows))]
        let output = Command::new("ps")
            .args(["-p", &pid, "-o", "pid="])
            .output()
            .unwrap();
        assert!(!String::from_utf8_lossy(&output.stdout).contains(&pid));
    }
}

fn prepare(task: &str) -> Value {
    ai_prepare(AiPrepareRequest {
        task: task.into(),
        text: "\x1b[31mERROR\x1b[0m password=secret1 token=secret2 Bearer secret3".into(),
    })
    .unwrap()
}
fn execute(id: u64) -> Result<Value, String> {
    ai_execute(AiExecuteRequest {
        preview_id: id,
        confirmed: true,
    })
}
#[test]
fn privacy_gate() {
    let Some(_dir) = isolated("privacy_gate") else {
        return;
    };
    assert!(execute(1).unwrap_err().contains("默认关闭"));
    let preview = prepare("explain_issue");
    assert_eq!(preview["redactions"], 3);
    assert_eq!(
        preview["masked_preview"],
        "ERROR password=•••• token=•••• Bearer ••••"
    );
    save_settings(json!({"ai":{"enabled":true,"endpoint":"http://localhost:1"}})).unwrap();
    assert!(
        execute(preview["preview_id"].as_u64().unwrap())
            .unwrap_err()
            .contains("预览")
    );
}
#[test]
fn model_requests() {
    let Some(_dir) = isolated("model_requests") else {
        return;
    };
    for (task, provider, content) in [
        ("nl_to_query", "ollama", "level = ERROR"),
        (
            "generate_rule",
            "openai_compat",
            r#"{"format":"text","pattern":"(?P<level>INFO)"}"#,
        ),
        ("explain_issue", "ollama", "Check the timeout"),
        ("nl_to_query", "openai_compat", "level ="),
        ("generate_rule", "ollama", r#"{"pattern":"["}"#),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        save_settings(json!({"ai":{"enabled":true,"endpoint":format!("http://{address}"),"provider":provider,"api_key":"private-key","timeout_secs":5}})).unwrap();
        let preview = prepare(task);
        let id = preview["preview_id"].as_u64().unwrap();
        assert!(
            ai_execute(AiExecuteRequest {
                preview_id: id,
                confirmed: false
            })
            .is_err()
        );
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut headers = String::new();
            loop {
                if reader.read_line(&mut headers).unwrap() <= 2 {
                    break;
                }
            }
            let lower = headers.to_lowercase();
            let length = lower
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut bytes = vec![0; length];
            reader.read_exact(&mut bytes).unwrap();
            let body = String::from_utf8(bytes).unwrap();
            assert!(
                !body.contains("secret")
                    && !body.contains("private-key")
                    && !body.contains("\\u001b")
            );
            assert!(body.contains("••••"));
            let response = if provider == "ollama" {
                assert!(headers.starts_with("POST /api/generate "));
                assert!(!lower.contains("authorization:"));
                json!({"response":content})
            } else {
                assert!(headers.starts_with("POST /v1/chat/completions "));
                assert!(lower.contains("authorization: bearer private-key"));
                json!({"choices":[{"message":{"content":content}}]})
            }
            .to_string();
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        });
        let result = execute(id);
        server.join().unwrap();
        assert!(execute(id).is_err());
        match content {
            "level = ERROR" => assert_eq!(result.unwrap()["query"], content),
            "Check the timeout" => assert_eq!(result.unwrap()["advice"], content),
            _ if content.contains("INFO") => assert_eq!(result.unwrap()["rule"]["format"], "text"),
            _ => assert!(result.is_err()),
        }
    }
}
