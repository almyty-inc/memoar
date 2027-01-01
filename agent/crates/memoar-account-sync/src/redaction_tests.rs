//! Unit tests of the email windows, which the masking parity fixture does not reach.

use super::*;

#[test]
fn email_windows_preserve_matches_and_skip_unrelated_payloads() {
    let regex = Regex::new(EMAIL).unwrap();
    let sample = [
        "élève@example.test",
        "abc@example.testé",
        "test+one@example.test",
        r"\nabc@example.test",
        r"\u000aabc@example.test",
        "a@b.co.c@x.eu",
        "a@b.co!c@d.io",
        "雪a@b.test",
        "@@ab@example.test",
        "e@local",
        "a.@b.co",
        "a@b.c",
        "x@y.test\nsecond@work.example",
    ];
    for separator in (0u8..=127).map(char::from).chain(['🚲', 'é', '界']) {
        let text = sample.join(&separator.to_string());
        let expected: Vec<_> = regex.find_iter(&text).map(|m| m.range()).collect();
        let actual: Vec<_> = email_windows(&text)
            .flat_map(|(base, s)| {
                regex
                    .find_iter(s)
                    .map(move |m| base + m.start()..base + m.end())
            })
            .collect();
        assert_eq!(actual, expected, "{separator:?}");
    }
    let text = format!("雪 \"{}\" name@example.test", "A".repeat(1024 * 1024));
    assert_eq!(
        email_windows(&text).map(|(_, s)| s.len()).sum::<usize>(),
        "name@example.test".len()
    );
}

#[test]
fn large_transcript_email_mask_matches_full_scan() {
    let payload = "Az0/+".repeat(400_000);
    let mut text = format!("雪 \"{payload}\" example@example.test, a+b@example.test");
    let regex = Regex::new(EMAIL).unwrap();
    let now = std::time::Instant::now();
    let reference = regex.replace_all(&text, "[REDACTED_EMAIL]").into_owned();
    let full = now.elapsed();
    let now = std::time::Instant::now();
    assert_eq!(mask_emails(&mut text), 2);
    eprintln!(
        "email masking, 2 MB: full {full:?}, candidate runs {:?}",
        now.elapsed()
    );
    assert!(text == reference);
}
