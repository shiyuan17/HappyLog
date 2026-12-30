use encoding_rs::{Encoding, GB18030, GBK};

fn chinese_score(text: &str) -> usize {
    const TERMS: &[&str] = &[
        "请求", "处理", "成功", "失败", "错误", "异常", "警告", "信息", "日志", "时间", "开始",
        "结束", "完成", "操作", "执行", "结果", "返回", "响应", "收到", "发送", "用户", "系统",
        "服务", "连接", "网络", "超时", "接口", "参数", "状态", "数据", "获取", "查询", "添加",
        "删除", "更新", "保存", "文件", "读取", "写入", "加载", "登录", "退出", "验证", "权限",
        "访问", "配置", "启动", "关闭", "测试", "中文",
    ];
    TERMS.iter().filter(|term| text.contains(**term)).count()
}

pub(super) fn detect_legacy(head: &[u8]) -> &'static Encoding {
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(head, true);
    let guess = detector.guess(None, true);
    if guess == GBK || guess == GB18030 {
        return GB18030;
    }
    let mut decoder = GB18030.new_decoder_without_bom_handling();
    let mut chinese = String::with_capacity(decoder.max_utf8_buffer_length(head.len()).unwrap());
    let (_, _, malformed) = decoder.decode_to_string(head, &mut chinese, false);
    if malformed {
        return guess;
    }
    let score = chinese_score(&chinese);
    if score >= 2 && score > chinese_score(&guess.decode_without_bom_handling(head).0) {
        GB18030
    } else {
        guess
    }
}
