//! Content detection for Go-templated YAML files (such as Docker stacks) that
//! keep a `.yaml` or `.yml` extension outside a Helm chart's `templates/` folder.

/// Maximum prefix inspected when checking a YAML file for Go template actions.
const SCAN_LIMIT: usize = 64 * 1024;

/// Go `text/template` control keywords that start an action (`{{ if … }}`, `{{- end }}`).
const KEYWORDS: &[&str] = &["if", "else", "end", "range", "with", "define", "template", "block", "break", "continue"];

/// Whether `text` (a `.yaml` / `.yml` file outside a Helm chart's `templates/`
/// folder) contains Go `text/template` actions or comments, rather than plain
/// YAML, GitHub Actions `${{ … }}`, Jinja2/Ansible `{{ var }}`, or an embedded
/// shell flag like `run: docker inspect -f '{{.State.Running}}' app`.
pub fn is_go_template_yaml(text: &str) -> bool {
    let limit = text.floor_char_boundary(text.len().min(SCAN_LIMIT));
    let mut in_comment = false;

    for raw in text[..limit].lines() {
        let line = raw.trim_end_matches('\r');
        let trimmed = line.trim_start();
        if in_comment {
            if trimmed.contains("*/") && trimmed.contains("}}") {
                in_comment = false;
            }
            continue;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(matched) = scan_line(trimmed, &mut in_comment)
            && matched
        {
            return true;
        }
    }
    false
}

/// Scans one non-empty, non-comment YAML line for a Go template action in YAML context.
fn scan_line(trimmed: &str, in_comment: &mut bool) -> Option<bool> {
    let bytes = trimmed.as_bytes();
    let mut i = 0usize;
    let mut in_quote: Option<u8> = None;
    // Whether the current quote started a YAML scalar (right after `: `, `- `, or at line start),
    // as opposed to an embedded shell quote inside an unquoted scalar (e.g. `run: cmd '{{.X}}'`).
    let mut yaml_quoted_scalar = false;

    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == b'\\' && q == b'"' && i + 1 < bytes.len() {
                i += 2;
                continue;
            }
            if b == q {
                in_quote = None;
                yaml_quoted_scalar = false;
                i += 1;
                continue;
            }
            if b == b'{'
                && bytes.get(i + 1) == Some(&b'{')
                && yaml_quoted_scalar
                && !preceded_by_dollar(bytes, i)
                && check_action(trimmed, i, in_comment) == Some(true)
            {
                return Some(true);
            }
            i += 1;
            continue;
        }

        // Unquoted `#` after whitespace starts a YAML end-of-line comment.
        if b == b'#' && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
            break;
        }

        if b == b'"' || b == b'\'' {
            in_quote = Some(b);
            yaml_quoted_scalar = is_yaml_scalar_start(&trimmed[..i]);
            i += 1;
            continue;
        }

        if b == b'{'
            && bytes.get(i + 1) == Some(&b'{')
            && !preceded_by_dollar(bytes, i)
            && check_action(trimmed, i, in_comment) == Some(true)
        {
            return Some(true);
        }

        i += 1;
    }
    Some(false)
}

/// `${{ … }}` is GitHub Actions / Azure Pipelines expression syntax, not a Go template.
fn preceded_by_dollar(bytes: &[u8], i: usize) -> bool {
    i > 0 && bytes[i - 1] == b'$'
}

/// Whether a quote at the end of `prefix` opens a YAML scalar value (mapping value,
/// sequence item, or line-start continuation), rather than a sub-argument inside an
/// unquoted command string such as `run: docker inspect -f '{{.State.Running}}'`.
fn is_yaml_scalar_start(prefix: &str) -> bool {
    let p = prefix.trim_end();
    if p.is_empty() {
        return true;
    }
    if p == "-" || p.ends_with(':') {
        return true;
    }
    // Flow collection element (`[ "{{ .A }}" ]`, `{ a: "{{ .A }}" }`, `, "{{ .A }}"`).
    matches!(p.as_bytes().last(), Some(b'[' | b',' | b'{'))
}

/// Checks whether `line[open..]` (starting at `{{`) is a Go `text/template` action or comment.
fn check_action(line: &str, open: usize, in_comment: &mut bool) -> Option<bool> {
    let rest = &line[open + 2..];
    // Trim marker `{{-` must be followed by whitespace (Go `text/template` spec) or `/*`.
    let after_open = if let Some(after_dash) = rest.strip_prefix('-') {
        if after_dash.starts_with(|c: char| c.is_ascii_whitespace()) {
            after_dash.trim_start()
        } else {
            return Some(false);
        }
    } else {
        rest.trim_start()
    };

    // Go template comment: `{{/* … */}}` or `{{- /* … */ -}}` (may span multiple lines).
    if let Some(after_comment) = after_open.strip_prefix("/*") {
        if !(after_comment.contains("*/") && after_comment.contains("}}")) {
            *in_comment = true;
        }
        return Some(true);
    }

    let close = after_open.find("}}")?;
    let body = after_open[..close].trim_end();
    let body = body.strip_suffix('-').filter(|s| s.is_empty() || s.ends_with(char::is_whitespace)).unwrap_or(body);
    let body = body.trim();
    if body.is_empty() {
        return Some(false);
    }

    Some(is_go_template_body(body))
}

/// Whether the trimmed content inside `{{ … }}` is unmistakably Go `text/template` syntax.
fn is_go_template_body(body: &str) -> bool {
    // Dot context (`.` or `.Field.Sub`) or variable (`$`, `$var`, `$.Field`, `$x := …`).
    if let Some(after_dot) = body.strip_prefix('.') {
        return after_dot.is_empty()
            || after_dot
                .starts_with(|c: char| c.is_ascii_alphabetic() || c == '_' || c.is_ascii_whitespace() || c == '|');
    }
    if let Some(after_dollar) = body.strip_prefix('$') {
        return after_dollar.is_empty()
            || after_dollar.starts_with(|c: char| {
                c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ' ' | '\t' | '|' | ':' | '=')
            });
    }

    // Parenthesized expression starting with `.` or `$`, e.g. `{{ (.Values.a) }}`.
    if let Some(inner) = body.strip_prefix('(') {
        let inner = inner.trim_start();
        if inner.starts_with('.') || inner.starts_with('$') {
            return true;
        }
    }

    // Leading identifier: Go template control keyword or function call with Go arguments/pipeline.
    let word_len = body.bytes().take_while(|b| b.is_ascii_alphanumeric() || *b == b'_').count();
    if word_len == 0 {
        return false;
    }
    let word = &body[..word_len];
    let tail = &body[word_len..];
    if KEYWORDS.contains(&word) {
        return tail.is_empty()
            || tail.starts_with(|c: char| c.is_ascii_whitespace() || matches!(c, '(' | '"' | '\'' | '`'));
    }

    // Function / pipeline invocation using Go template syntax (`:=`, or a space-separated `.field` / `$var` / `|` pipeline).
    if body.contains(":=") {
        return true;
    }
    // In Go templates, arguments are whitespace-separated (not `func(a, b)`): e.g. `printf "%s" .Name`, `env "FOO" | default "bar"`.
    if tail.starts_with(char::is_whitespace) {
        let has_go_arg = tail.split_whitespace().any(|tok| {
            let tok = tok.trim_start_matches('(').trim_end_matches(')');
            tok == "."
                || tok == "$"
                || tok.starts_with('.') && tok[1..].starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
                || tok.starts_with('$')
                    && tok[1..].starts_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.'))
        });
        if has_go_arg {
            return true;
        }
        // Pipeline with a quoted argument (`{{ env "FOO" | default "bar" }}`) — distinct from Jinja `{{ x | lower }}`.
        if tail.contains('|') && (tail.contains('"') || tail.contains('`')) {
            return true;
        }
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_go_templated_yaml_files() {
        // Docker stack with Go template control structures and dot expressions.
        assert!(is_go_template_yaml(
            "version: \"3.8\"\nservices:\n  web:\n    image: myapp:{{ .Tag }}\n    {{- if .Debug }}\n    ports:\n      - \"8080:8080\"\n    {{- end }}\n"
        ));
        // Docker Swarm stack with quoted Go template placeholders.
        assert!(is_go_template_yaml(
            "services:\n  app:\n    image: nginx:alpine\n    hostname: \"{{.Node.Hostname}}-{{.Service.Name}}\"\n"
        ));
        // Sequence item with quoted Go template placeholder.
        assert!(is_go_template_yaml("services:\n  app:\n    volumes:\n      - \"/data/{{.Task.Slot}}:/app/data\"\n"));
        // Variable declaration and pipeline call.
        assert!(is_go_template_yaml("{{- $tag := .Tag -}}\nimage: app:{{ printf \"%s\" $tag }}\n"));
        // Function pipeline with quoted args (gomplate / env style).
        assert!(is_go_template_yaml("host: {{ env \"APP_HOST\" | default \"localhost\" }}\n"));
        // Go template comment.
        assert!(is_go_template_yaml("{{/* generated stack */}}\nservices:\n  app:\n    image: nginx\n"));
        // Unquoted control block only.
        assert!(is_go_template_yaml("{{ define \"base\" }}\nname: app\n{{ end }}\n"));
    }

    #[test]
    fn ignores_plain_yaml_and_other_template_dialects() {
        // Plain Docker Compose with `${VAR}` shell substitution.
        assert!(!is_go_template_yaml(
            "services:\n  db:\n    image: postgres:${PG_VERSION:-16}\n    ports:\n      - \"5432:5432\"\n"
        ));
        // GitHub Actions workflow with `${{ ... }}` and an embedded `docker inspect` format flag.
        assert!(!is_go_template_yaml(
            "name: CI\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo \"${{ github.ref }}\"\n      - run: docker inspect --format '{{.State.Running}}' app\n      - run: go list -f '{{range .Deps}}{{.}}{{end}}' ./...\n"
        ));
        // Ansible / Jinja2 YAML.
        assert!(!is_go_template_yaml(
            "- hosts: webservers\n  tasks:\n    - name: Install\n      apt:\n        name: \"{{ package_name }}\"\n        state: \"{{ state | default('present') }}\"\n"
        ));
        // Handlebars / Mustache.
        assert!(!is_go_template_yaml("name: \"{{#if prod}}prod{{/if}}\"\n"));
        // Go template syntax only inside YAML `#` comments.
        assert!(!is_go_template_yaml("# Example: {{ .Values.name }}\nname: plain\n"));
        assert!(!is_go_template_yaml("name: plain # {{ .Values.name }}\n"));
    }
}
