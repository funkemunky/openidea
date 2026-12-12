//! Command-line arguments of `openidea`.

use crate::Target;
use std::path::Path;

pub const USAGE: &str = "\
Usage: openidea [options] [folder ...]
       openidea diff <left> <right> [<base>]

Opens repository folders, starting OpenIDEA if needed. Without a folder,
brings OpenIDEA to the front. Use diff to compare two files, or three files
with the third as their common base.

Options:
  -h, --help     Show this help
  -v, --version  Show the version
";

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Help,
    Version,
    Open(Vec<Target>),
    Diff(Vec<Target>),
}

/// Parses `args` (without the program name); relative paths resolve against `cwd`.
pub fn parse(args: &[String], cwd: &Path) -> Result<Command, String> {
    let diff = args.first().is_some_and(|arg| arg == "diff");
    let args = if diff { &args[1..] } else { args };
    let mut targets = Vec::new();
    let mut options = true;
    for arg in args {
        match arg.as_str() {
            "--" if options => options = false,
            "-h" | "--help" if options => return Ok(Command::Help),
            "-v" | "--version" if options && !diff => return Ok(Command::Version),
            a if options
                && (a == "--line"
                    || a.starts_with("--line=")
                    || a == "--column"
                    || a.starts_with("--column=")
                    || a == "--file"
                    || a.starts_with("--file=")) =>
            {
                return Err(
                    "Opening individual files or line positions is not supported; open a repository folder or use diff"
                        .into(),
                );
            }
            a if options && a.starts_with('-') && a != "-" => return Err(format!("unknown option: {a}")),
            _ => {
                let path = cwd.join(arg);
                if diff {
                    if !path.is_file() {
                        return Err(format!("{arg}: not an existing file"));
                    }
                } else if !path.is_dir() {
                    return Err(format!("{arg}: not an existing folder; use diff to compare files"));
                }
                targets.push(Target { path, line: None, column: None });
            }
        }
    }
    if diff {
        if !matches!(targets.len(), 2 | 3) {
            return Err("diff needs two or three files".into());
        }
        Ok(Command::Diff(targets))
    } else {
        Ok(Command::Open(targets))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn opens_folders_or_focuses_without_paths() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("repo")).unwrap();
        assert_eq!(parse(&[], dir.path()), Ok(Command::Open(vec![])));
        assert_eq!(
            parse(&args(&["repo"]), dir.path()),
            Ok(Command::Open(vec![Target { path: dir.path().join("repo"), line: None, column: None }]))
        );
        assert_eq!(parse(&args(&["--help"]), dir.path()), Ok(Command::Help));
        assert_eq!(parse(&args(&["--version"]), dir.path()), Ok(Command::Version));
    }

    #[test]
    fn rejects_loose_files_and_position_flags() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "a").unwrap();
        for value in
            [&["a.txt"][..], &["a.txt:2"], &["--line", "2", "a.txt"], &["--column=4", "a.txt"], &["--file", "a.txt"]]
        {
            assert!(parse(&args(value), dir.path()).is_err(), "{value:?}");
        }
    }

    #[test]
    fn compares_two_or_three_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["left", "right", "base"] {
            std::fs::write(dir.path().join(name), name).unwrap();
        }
        for values in [&["diff", "left", "right"][..], &["diff", "left", "right", "base"]] {
            assert!(
                matches!(parse(&args(values), dir.path()), Ok(Command::Diff(targets)) if targets.len() == values.len() - 1)
            );
        }
        assert!(parse(&args(&["diff", "left"]), dir.path()).is_err());
        assert!(parse(&args(&["diff", "left", "missing"]), dir.path()).is_err());
    }
}
