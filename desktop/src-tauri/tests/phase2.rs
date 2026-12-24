use happylog::{Library, Rule};
use serde_json::{Value, json};
use std::{fs, thread, time::Duration};

fn fixtures(entries: &[(&str, &str)]) -> (tempfile::TempDir, Library) {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::default();
    let paths = entries
        .iter()
        .map(|(name, data)| {
            let path = dir.path().join(name);
            fs::write(&path, data).unwrap();
            path
        })
        .collect();
    assert_eq!(library.add(paths).len(), entries.len());
    (dir, library)
}

fn run(library: &mut Library, token: u64, mut options: Value) -> Value {
    if options.get("ids").is_none() {
        options["ids"] = json!([1, 2]);
    }
    library
        .search(token, serde_json::from_value(options).unwrap())
        .unwrap();
    for _ in 0..3000 {
        let progress = library.poll_query(token).unwrap();
        if let Some(summary) = progress.get("summary") {
            assert_eq!(summary["errors"], json!([]));
            return summary.clone();
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("query timed out")
}

#[test]
fn sorted_page_preserves_source_order_offsets_and_wide_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut library = Library::default();
    let mut expected = Vec::new();
    let mut paths = Vec::new();
    for source in 1..=2 {
        let path = dir.path().join(format!("{source}.jsonl"));
        let mut data = if source == 1 {
            vec![0xff, 0xfe]
        } else {
            vec![]
        };
        for line in 1..=111 {
            let duration = (line * 73 + source * 13) % 107;
            let raw = json!({"duration_ms":duration,"message":format!("记录 {source}:{line} {}", "长".repeat(if line==24 { 9000 } else { line }))}).to_string();
            expected.push((duration, source, line, data.len(), raw.clone()));
            let record = if line == 111 {
                raw
            } else {
                format!("{raw}\r\n")
            };
            if source == 1 {
                data.extend(record.encode_utf16().flat_map(u16::to_le_bytes));
            } else {
                data.extend(record.as_bytes());
            }
        }
        fs::write(&path, data).unwrap();
        paths.push(path);
    }
    assert_eq!(library.add(paths.clone()), vec![1, 2]);
    run(&mut library, 1, json!({}));
    run(&mut library, 2, json!({"sort":"duration"}));
    expected.sort_unstable();
    for start in [0, 61, 120, 214] {
        let page = library.query_window(2, start, 100, None).unwrap();
        let rows = page["rows"].as_array().unwrap();
        assert_eq!(rows.len(), (expected.len() - start).min(100));
        for (row, (_, source, line, offset, raw)) in rows.iter().zip(&expected[start..]) {
            assert_eq!(row["id"], *source);
            assert_eq!(row["line"], *line);
            assert_eq!(row["offset"], *offset);
            assert_eq!(row["raw"], raw.as_str());
        }
    }
    fs::write(&paths[1], "{}\n").unwrap();
    assert!(library.query_page(2, 0, None).is_err());
}

#[test]
fn parallel_blocks_and_sources_follow_serial_order() {
    let mut data = String::new();
    for index in 0..1100 {
        let row = json!({"level":if index%3==0{"ERROR"}else{"INFO"},"message":if index%5==0{"target"}else{"normal"},"duration":index%11,"pad":"x".repeat(1950)});
        data.push_str(&format!("{row}\r\n"));
    }
    assert!(data.len() > 2 * 1024 * 1024);
    let (_dir, mut library) = fixtures(&[
        ("a.jsonl", &data),
        ("b.ndjson", "{\"level\":\"WARN\",\"message\":\"target\"}\n"),
    ]);
    let options = json!({"ids":[1],"text":"target","find":true,"sort":"duration","desc":true});
    let parallel = run(&mut library, 1, options.clone());
    assert_eq!(parallel["count"], 1100);
    assert_eq!(parallel["hits"], 220);
    let pages = |lib: &Library, token| {
        (0..1100)
            .step_by(256)
            .map(|start| lib.query_window(token, start, 256, None).unwrap())
            .collect::<Vec<_>>()
    };
    let expected = pages(&library, 1);
    library
        .update(
            1,
            "reload",
            Some(Rule {
                start: "^".into(),
                format: "jsonl".into(),
                ..Default::default()
            }),
        )
        .unwrap();
    assert_eq!(run(&mut library, 2, options), parallel);
    assert_eq!(pages(&library, 2), expected);
    let merged = run(&mut library, 3, json!({"text":"target","find":true}));
    assert_eq!(merged["count"], 1101);
    assert_eq!(merged["hits"], 221);
    assert_eq!(merged["levels"], json!({"ERROR":367,"INFO":733,"WARN":1}));
    let last = library.query_window(3, 1099, 2, None).unwrap();
    assert_eq!(last["rows"][0]["line"], 1100);
    assert_eq!(last["rows"][1]["id"], 2);
}

#[test]
fn literal_filter_preserves_unicode_and_ansi() {
    let (_dir, mut library) =
        fixtures(&[("mixed.log", "AbC\nabc\nA\x1b[31mbC\x1b[0m\n中文\nKelvin\n")]);
    for (term, sensitive, expected) in [
        ("AbC", true, 2),
        ("ABC", false, 3),
        ("中文", false, 1),
        ("中文", true, 1),
        ("kelvin", false, 1),
    ] {
        let result = run(&mut library, 1, json!({"text":term,"sensitive":sensitive}));
        assert_eq!(result["count"], expected);
        assert_eq!(result["hits"], expected);
    }
}

#[test]
fn cache_candidates_preserve_level_facets() {
    let data=(0..10).map(|index|format!("{}\n",json!({"time":1700000000+index,"level":if index%2==0{"ERROR"}else{"INFO"},"service":"api","message":"success","status":200}))).collect::<String>();
    let (_dir, mut library) = fixtures(&[("api.jsonl", &data)]);
    run(&mut library, 1, json!({}));
    run(&mut library, 2, json!({"text":"missing"}));
    let options = json!({"text":"success","within":[{"text":"api"}],"expression":"status = 200","range":[1700000002000000_i64,1700000008000000_i64],"include":{"level":["INFO"],"service":["api"]}});
    let mut cached = run(&mut library, 3, options.clone());
    assert_eq!(cached["reused"], true);
    assert_eq!(cached["levelTotal"], 6);
    assert_eq!(cached["levels"], json!({"ERROR":3,"INFO":3}));
    assert_eq!(cached["count"], 3);
    let pinned = run(&mut library, 4, json!({"pins":[[1,3]],"text":"api"}));
    assert_eq!(pinned["reused"], true);
    assert_eq!(pinned["count"], 1);
    library.cancel_query(0);
    cached["reused"] = json!(false);
    assert_eq!(run(&mut library, 5, options), cached);
}

#[test]
fn indexed_groups_match_scans_and_keep_dense_positions() {
    let mut data = String::new();
    for index in 0..317 {
        let level = ["WARN", "INFO", "ERROR", "", "CUSTOM"][index % 5];
        let service = ["api", "", "db"][index % 3];
        let mut event = json!({"level":level,"service":service,"status":index%4,"message":index});
        if index % 7 != 0 {
            event["ts"] = json!(format!(
                "{}T10:00:{:02}.123456Z",
                if index % 11 == 0 {
                    "1969-12-30"
                } else {
                    "2026-02-03"
                },
                index % 60
            ));
        }
        if level == "ERROR" {
            event["trace"] = json!("failed");
            event["errorOnly"] = json!(true);
        }
        if index % 4 != 0 {
            event["duration_ms"] = json!(index % 9);
        }
        data.push_str(&format!("{event}\n"));
    }
    let entries = [
        ("group.jsonl", data.as_str()),
        ("extra.log", "INFO service=db extra=1\n  at example\n"),
    ];
    let (_dir, mut library) = fixtures(&entries);
    let (_reference_dir, mut reference) = fixtures(&entries);
    let initial = run(&mut library, 1, json!({"sort":"time","desc":true}));
    assert_eq!(initial["count"], 318);
    for (index, options) in [
        json!({"include":{"service":["api"]}}),
        json!({"include":{"level":["ERROR"]}}),
        json!({"include":{"service":["api"]}}),
        json!({"include":{"level":["ERROR"]}}),
        json!({"include":{"level":["ERROR"],"service":["api"]}}),
        json!({"include":{"level":["DEBUG"]}}),
        json!({"include":{"level":["INFO","WARN","INFO"]},"exclude":{"service":["db"]}}),
        json!({"exclude":{"level":["ERROR","CUSTOM",""]}}),
        json!({"include":{"service":["api","db"]},"exclude":{"level":["WARN"]},"sort":"duration","desc":true}),
        json!({"include":{"level":["ERROR"]},"sort":"service","second":"level","second_desc":true}),
        json!({"include":{"service":["api"]},"sort":"level","second":"trace"}),
        json!({"include":{"level":["INFO"]},"exclude":{"level":["INFO"]}}),
        json!({"include":{"level":["INFO"]},"facet_fields":["message"]}),
        json!({"include":{"level":["INFO"]},"range":[0,2_000_000_000_000_000i64]}),
        json!({"sort":"duration","second":"service","second_desc":true}),
        json!({}),
    ].into_iter().enumerate() {
        let token = index as u64 + 2;
        let mut scan = options.clone();
        scan["expression"] = json!("level = INFO OR NOT level = INFO");
        let expected = run(&mut reference,token,scan);
        let mut actual = run(&mut library,token,options);
        assert_eq!(actual["reused"],true);
        actual["reused"] = json!(false);
        assert_eq!(actual,expected,"case {index}");
        for start in (0..=actual["count"].as_u64().unwrap() as usize + 37).step_by(37) {
            assert_eq!(library.query_window(token,start,37,None).unwrap(),
                reference.query_window(token,start,37,None).unwrap(),"case {index} page {start}");
        }
        for target in [json!({"kind":"next","position":5}),json!({"kind":"previous","position":0}),
            json!({"kind":"line","id":2,"line":2}),json!({"kind":"position","position":54}),
            json!({"kind":"time","stamp":0})] {
            assert_eq!(library.locate(token,target.clone()),reference.locate(token,target));
        }
        assert_eq!(library.facet_values(token,"service","a",40).unwrap(),reference.facet_values(token,"service","a",40).unwrap());
    }
}

#[test]
fn duration_permutation_matches_sql_for_sparse_dense_and_unordered_data() {
    for mode in ["sparse", "dense", "unordered", "missing"] {
        let mut data = String::new();
        for row in 0..347 {
            let mut event = json!({"message":row,"level":"INFO"});
            if row < 320 {
                let second = if mode == "unordered" {
                    59 - row % 60
                } else {
                    row / 10
                };
                event["ts"] = json!(format!("10:00:{second:02}"));
            }
            if mode == "dense"
                || (mode != "missing" && matches!(row, 0 | 1 | 2 | 54 | 66 | 112 | 320 | 342 | 346))
            {
                event["duration_ms"] = json!((row % 4) as f64 * 0.25);
            }
            data.push_str(&format!("{event}\n"));
        }
        let entries = [("permutation.jsonl", data.as_str())];
        let (_dir, mut library) = fixtures(&entries);
        let (_reference_dir, mut reference) = fixtures(&entries);
        run(&mut library, 1, json!({}));
        for (index, (desc, secondary)) in
            [(true, false), (true, false), (false, false), (false, true)]
                .into_iter()
                .enumerate()
        {
            let token = index as u64 + 2;
            let options =
                json!({"sort":"duration","desc":desc,"second":"time","second_desc":secondary});
            let mut expected = options.clone();
            expected["expression"] = json!("level = INFO");
            run(&mut reference, token, expected);
            let summary = run(&mut library, token, options);
            assert_eq!(summary["count"], 347);
            assert_eq!(
                library.query_window(token, 0, 512, None).unwrap(),
                reference.query_window(token, 0, 512, None).unwrap(),
                "{mode} {index}"
            );
            if mode == "sparse" && index == 0 {
                for start in [8, 9, 59, 60, 320, 346, 347] {
                    assert_eq!(
                        library.query_window(token, start, 13, None).unwrap(),
                        reference.query_window(token, start, 13, None).unwrap(),
                        "sparse offset {start}"
                    );
                }
            }
        }
    }
}

#[test]
fn repeated_records_preserve_offsets_facets_and_time_ranges() {
    let data = format!(
        "{}{}{}",
        "{\"ts\":\"10:00:00\",\"region\":\"east\",\"level\":\"INFO\"}\r\n".repeat(69),
        "{\"ts\":\"11:00:00\",\"region\":\"west\",\"level\":\"WARN\"}\n".repeat(35),
        "{\"region\":\"west\",\"level\":\"ERROR\"}"
    );
    let (_dir, mut library) = fixtures(&[("repeat.jsonl", &data)]);
    let summary = run(&mut library, 1, json!({}));
    assert_eq!(summary["count"], 105);
    let all = library.query_window(1, 0, 512, None).unwrap();
    assert_eq!(all["rows"][104]["line"], 105);
    assert_eq!(all["rows"][104]["level"], "ERROR");
    let stamp = summary["firstStamp"].as_i64().unwrap();
    let subset = run(
        &mut library,
        2,
        json!({"range":[stamp,stamp+3_600_000_000i64]}),
    );
    assert_eq!(subset["count"], 69);
    assert_eq!(subset["levelTotal"], 69);
    assert_eq!(
        library.query_page(2, 68, None).unwrap()["rows"][0],
        all["rows"][68]
    );
    library.cancel_query(0);
    let custom = run(&mut library, 3, json!({"facet_fields":["region"]}));
    assert_eq!(
        custom["facets"]["region"],
        json!([["east", 69], ["west", 36]])
    );
}

#[test]
fn grouped_field_limit_and_high_cardinality_fallback() {
    let data = (0..320).map(|index| {
        let mut row = json!({"level":if index%2==0 {"INFO"} else {"WARN"},"service":format!("s{}",index/2)});
        row[format!("field{index}")] = json!(index);
        format!("{row}\n")
    }).collect::<Vec<_>>();
    for len in [180, 320] {
        let content = data[..len].concat();
        let (_dir, mut library) = fixtures(&[("data.jsonl", &content)]);
        let options = json!({"include":{"level":["WARN"]}});
        let expected = run(&mut library, 1, options.clone());
        assert_eq!(expected["knownFields"].as_array().unwrap().len(), 64);
        run(&mut library, 2, json!({}));
        let mut actual = run(&mut library, 3, options);
        assert_eq!(actual["reused"], true);
        actual["reused"] = json!(false);
        assert_eq!(actual, expected);
    }
}

#[test]
fn arbitrary_windows_keep_masked_marks() {
    let data = "{\"message\":\"hello\",\"password\":\"secret123\"}\n".repeat(600);
    let (_dir, mut library) = fixtures(&[("window.jsonl", &data)]);
    run(&mut library, 1, json!({"text":"hello","find":true}));
    while library.status()["files"][0]["done"] != true {
        thread::sleep(Duration::from_millis(5))
    }
    for (limit, expected) in [(0, 1), (17, 17), (600, 512)] {
        let view = library.view_window(&[1], 7, limit, false).unwrap();
        assert_eq!(view.as_array().unwrap().len(), expected);
        assert_eq!(view[0]["line"], 8);
        let page = library.query_window(1, 7, limit, None).unwrap();
        assert_eq!(page["rows"].as_array().unwrap().len(), expected);
        let first = &page["rows"][0];
        assert_eq!(first["line"], 8);
        assert_eq!(first["messageMarks"], json!([[0, 5]]));
        assert_eq!(first["fieldMarks"]["message"], json!([[0, 5]]));
        assert_eq!(first["marks"].as_array().unwrap().len(), 1);
        assert!(!page.to_string().contains("secret123"));
    }
    assert_eq!(library.query_window(1, 0, 3, Some(7)).unwrap()["focus"], 1)
}

#[test]
fn tail_discards_fragments_and_masks() {
    let prefix = "x".repeat(300000) + "\r\n";
    let data = prefix.clone() + "password=notpublic\u{7}\r\n中文\n";
    let (_dir, library) = fixtures(&[
        ("tail.log", &data),
        ("array.json", "[{\"password\":\"notpublic\"},{\"x\":2}]"),
    ]);
    let rows = library.tail_preview(1, 10).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["offset"], prefix.len());
    assert_eq!(rows[1]["raw"], "中文");
    assert!(!rows.to_string().contains("notpublic"));
    assert!(!rows[0]["raw"].as_str().unwrap().contains('\u{7}'));
    let tail = library.tail_preview(2, 1).unwrap();
    assert_eq!(tail[0]["fields"]["x"], "2");
}

#[test]
fn bounded_slices_stop_at_record_and_mask_across_boundary() {
    let prefix = "x".repeat(1_048_580);
    let data = format!("{prefix} 中 password=notpublic\n    at app.Main\nNEXT\n");
    let (_dir, library) = fixtures(&[("large.log", &data)]);
    let start = prefix.len() as u64;
    let first = library.read_raw_slice(1, 0, start, 2, false).unwrap();
    assert_eq!(first["text"], " 中");
    let position = first["next_start"].as_u64().unwrap();
    let left = library.read_raw_slice(1, 0, position, 13, false).unwrap();
    let right = library
        .read_raw_slice(1, 0, left["next_start"].as_u64().unwrap(), 65536, false)
        .unwrap();
    assert!(!left["text"].as_str().unwrap().contains("not"));
    assert!(!right["text"].as_str().unwrap().contains("public"));
    assert_eq!(right["has_more"], false);
    let clear = library.read_raw_slice(1, 0, position, 65536, true).unwrap();
    assert_eq!(clear["text"], " password=notpublic\n    at app.Main\n");
    assert_eq!(clear["next_start"], data.find("NEXT").unwrap());
}

#[test]
fn shift_orders_sources_and_filters_corrected_time() {
    let (_dir, mut library) = fixtures(&[
        ("a.jsonl", "{\"time\":1700000000}\n"),
        ("b.jsonl", "{\"time\":1700000001}\n"),
    ]);
    library
        .update(
            1,
            "reload",
            Some(Rule {
                time_shift_ms: 1500,
                ..Default::default()
            }),
        )
        .unwrap();
    run(&mut library, 1, json!({"sort":"time"}));
    let page = library.query_window(1, 0, 2, None).unwrap();
    assert_eq!(page["rows"][0]["id"], 2);
    assert!(page["rows"][0].get("shift_ms").is_none());
    assert_eq!(page["rows"][1]["time"], "1700000000");
    assert_eq!(page["rows"][1]["shift_ms"], 1500);
    let result = run(
        &mut library,
        2,
        json!({"range":[1700000001500000_i64,1700000001600000_i64]}),
    );
    assert_eq!(result["count"], 1);
    assert_eq!(library.query_page(2, 0, None).unwrap()["rows"][0]["id"], 1);
}

#[test]
fn v2_layout_and_legacy_validation() {
    let (dir, mut library) = fixtures(&[("a.log", "hello")]);
    let path = dir.path().join("test.happylog");
    let view = json!({"start":7,"wrap":true,"layout":{"order":["time"],"pinned":["time"],"hidden":[],"widths":{}},"highlights":[{"text":"hello","color":"#ff6b6b","enabled":true,"regex":false,"sensitive":false}]});
    library.save_workspace(&path, view.clone()).unwrap();
    let mut file: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(file["version"], 2);
    assert_eq!(library.open_workspace(&path).unwrap()["view"], view);
    for pointer in [
        "/view/highlights/0/regex",
        "/view/layout/pinned/0",
        "/view/wrap",
    ] {
        let mut bad = file.clone();
        *bad.pointer_mut(pointer).unwrap() = json!(4);
        fs::write(&path, bad.to_string()).unwrap();
        assert!(library.open_workspace(&path).is_err());
    }
    file["version"] = json!(1);
    file["view"] = json!({"start":7});
    fs::write(&path, file.to_string()).unwrap();
    assert!(library.open_workspace(&path).is_err());
    file["view"] = json!({"start":64});
    fs::write(&path, file.to_string()).unwrap();
    assert_eq!(library.open_workspace(&path).unwrap()["view"]["start"], 64);
}
