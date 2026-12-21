//! The failure codes the native side can send, read from the sources of this
//! crate and of the store: every code a `CommandError` is made with.
//!
//! A `CommandError` takes its code as a string (`CommandError::new(code, …)`,
//! `CommandError::context_coded(code, …)`), written as a literal or a
//! `const`. Where the code is chosen at run time instead (the `From` impls in
//! error.rs match a cause to one of several consts), the codes it can be are
//! the literals and consts the enclosing function names, plus what its callers
//! pass for the parameter it forwards. Anything this cannot follow fails the
//! scan, naming the place, rather than leaving a code out.
//!
//! Test code (`#[cfg(test)]` items, `*_tests.rs`, `tests.rs`) is skipped: its
//! codes never reach the webview.
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use syn::visit::{self, Visit};
use syn::{Expr, ExprCall, ExprLit, ExprPath, FnArg, ImplItemFn, Item, ItemFn, Lit, Pat};

/// The roots whose code can make a `CommandError` that reaches the webview.
fn roots() -> [PathBuf; 2] {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    [
        manifest.join("src"),
        manifest.join("../../../crates/store/src"),
    ]
}

pub(crate) fn sources(dir: &Path, files: &mut Vec<PathBuf>) {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    entries.sort();
    for path in entries {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if path.is_dir() {
            sources(&path, files);
        } else if name.ends_with(".rs") && !name.ends_with("_tests.rs") && name != "tests.rs" {
            files.push(path);
        }
    }
}

fn is_test_only(attrs: &[syn::Attribute]) -> bool {
    attrs.iter().any(|attr| {
        attr.path().is_ident("cfg")
            && attr
                .parse_args::<syn::Meta>()
                .is_ok_and(|meta| meta.path().is_ident("test"))
    })
}

/// A code argument: what it names, before consts are resolved.
#[derive(Clone, Debug)]
enum Code {
    Literal(String),
    Const(String),
    /// A function parameter the enclosing function forwards: its callers
    /// choose the code.
    Parameter {
        function: String,
        index: usize,
    },
    /// A local chosen at run time from what the enclosing function names.
    Local,
}

#[derive(Default)]
struct Scan {
    consts: BTreeMap<String, BTreeSet<String>>,
    /// Every code argument of a `CommandError` constructor, where it is.
    codes: Vec<(String, Code)>,
    /// Literals, consts and parameters each function names anywhere, by
    /// `file (function)`.
    named: BTreeMap<String, Vec<Code>>,
    /// Arguments of each call to a plain function, by callee and position.
    calls: BTreeMap<(String, usize), Vec<Code>>,
}

struct Visitor<'a> {
    scan: &'a mut Scan,
    file: String,
    /// The function being read, and its parameters by name.
    function: Option<(String, Vec<String>)>,
    /// Inside `impl … CommandError`, where `Self::new` constructs one.
    in_command_error: bool,
}

impl Visitor<'_> {
    fn code(&self, expr: &Expr) -> Code {
        match expr {
            Expr::Lit(ExprLit {
                lit: Lit::Str(code),
                ..
            }) => Code::Literal(code.value()),
            Expr::Path(ExprPath { path, .. }) if path.segments.len() == 1 => {
                let name = path.segments[0].ident.to_string();
                match &self.function {
                    Some((function, parameters)) if parameters.contains(&name) => Code::Parameter {
                        function: function.clone(),
                        index: parameters
                            .iter()
                            .position(|parameter| *parameter == name)
                            .unwrap(),
                    },
                    _ if name
                        .chars()
                        .all(|c| c.is_ascii_uppercase() || c == '_' || c.is_ascii_digit()) =>
                    {
                        Code::Const(name)
                    }
                    _ => Code::Local,
                }
            }
            Expr::Path(ExprPath { path, .. }) => {
                Code::Const(path.segments.last().unwrap().ident.to_string())
            }
            Expr::Reference(reference) => self.code(&reference.expr),
            _ => Code::Local,
        }
    }

    fn enter(
        &mut self,
        name: String,
        inputs: &syn::punctuated::Punctuated<FnArg, syn::Token![,]>,
    ) -> Option<(String, Vec<String>)> {
        let parameters = inputs
            .iter()
            .map(|input| match input {
                FnArg::Typed(typed) => match &*typed.pat {
                    Pat::Ident(ident) => ident.ident.to_string(),
                    _ => String::new(),
                },
                FnArg::Receiver(_) => "self".into(),
            })
            .collect();
        self.function.replace((name, parameters))
    }

    fn location(&self) -> String {
        let function = self
            .function
            .as_ref()
            .map(|(name, _)| name.as_str())
            .unwrap_or("?");
        format!("{} ({function})", self.file)
    }
}

impl<'ast> Visit<'ast> for Visitor<'_> {
    fn visit_item(&mut self, item: &'ast Item) {
        let attrs = match item {
            Item::Fn(item) => &item.attrs,
            Item::Mod(item) => &item.attrs,
            Item::Impl(item) => &item.attrs,
            Item::Const(item) => &item.attrs,
            _ => return visit::visit_item(self, item),
        };
        if !is_test_only(attrs) {
            visit::visit_item(self, item);
        }
    }

    fn visit_item_const(&mut self, item: &'ast syn::ItemConst) {
        if let Expr::Lit(ExprLit {
            lit: Lit::Str(value),
            ..
        }) = &*item.expr
        {
            self.scan
                .consts
                .entry(item.ident.to_string())
                .or_default()
                .insert(value.value());
        }
        visit::visit_item_const(self, item);
    }

    fn visit_item_impl(&mut self, item: &'ast syn::ItemImpl) {
        let outer = self.in_command_error;
        self.in_command_error = matches!(&*item.self_ty, syn::Type::Path(path)
            if path.path.segments.last().is_some_and(|segment| segment.ident == "CommandError"));
        visit::visit_item_impl(self, item);
        self.in_command_error = outer;
    }

    fn visit_item_fn(&mut self, item: &'ast ItemFn) {
        let outer = self.enter(item.sig.ident.to_string(), &item.sig.inputs);
        visit::visit_item_fn(self, item);
        self.function = outer;
    }

    fn visit_impl_item_fn(&mut self, item: &'ast ImplItemFn) {
        if is_test_only(&item.attrs) {
            return;
        }
        let outer = self.enter(item.sig.ident.to_string(), &item.sig.inputs);
        visit::visit_impl_item_fn(self, item);
        self.function = outer;
    }

    fn visit_expr(&mut self, expr: &'ast Expr) {
        // Every literal and const a function names may be the code it picks.
        let named = match expr {
            Expr::Lit(ExprLit {
                lit: Lit::Str(_), ..
            })
            | Expr::Path(_) => Some(self.code(expr)),
            _ => None,
        };
        if let (
            Some(code @ (Code::Literal(_) | Code::Const(_) | Code::Parameter { .. })),
            Some((function, _)),
        ) = (named, &self.function)
        {
            self.scan
                .named
                .entry(format!("{} ({function})", self.file))
                .or_default()
                .push(code);
        }
        visit::visit_expr(self, expr);
    }

    fn visit_pat(&mut self, pat: &'ast Pat) {
        // A match arm naming a const (`CODE_X => …`) names it too.
        if let (Pat::Path(path), Some((function, _))) = (pat, &self.function) {
            let name = path.path.segments.last().unwrap().ident.to_string();
            self.scan
                .named
                .entry(format!("{} ({function})", self.file))
                .or_default()
                .push(Code::Const(name));
        }
        visit::visit_pat(self, pat);
    }

    fn visit_expr_call(&mut self, call: &'ast ExprCall) {
        if let Expr::Path(ExprPath { path, .. }) = &*call.func {
            let segments: Vec<String> = path
                .segments
                .iter()
                .map(|segment| segment.ident.to_string())
                .collect();
            let constructor = match segments.as_slice() {
                [.., owner, method]
                    if owner == "CommandError" || (owner == "Self" && self.in_command_error) =>
                {
                    method == "new" || method == "context_coded"
                }
                _ => false,
            };
            // `new` and `context_coded` pass their own parameter on: their
            // callers are the sites.
            let forwarding = self.in_command_error
                && self
                    .function
                    .as_ref()
                    .is_some_and(|(name, _)| name == "new" || name == "context_coded");
            if constructor && !forwarding {
                if let Some(code) = call.args.first() {
                    let code = self.code(code);
                    let location = self.location();
                    self.scan.codes.push((location, code));
                }
            } else if let [function] = segments.as_slice() {
                for (index, argument) in call.args.iter().enumerate() {
                    let code = self.code(argument);
                    self.scan
                        .calls
                        .entry((function.clone(), index))
                        .or_default()
                        .push(code);
                }
            }
        }
        visit::visit_expr_call(self, call);
    }
}

/// Every code the native side can fail a command with, sorted.
pub(crate) fn native_error_codes() -> Vec<String> {
    let mut scan = Scan::default();
    let mut files = Vec::new();
    for root in roots() {
        sources(&root, &mut files);
    }
    for path in &files {
        let source = fs::read_to_string(path).unwrap();
        let file =
            syn::parse_file(&source).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        let mut visitor = Visitor {
            scan: &mut scan,
            file: path.display().to_string(),
            function: None,
            in_command_error: false,
        };
        visitor.visit_file(&file);
    }
    let mut codes = BTreeSet::new();
    let mut unresolved = Vec::new();
    for (location, code) in &scan.codes {
        resolve(&scan, location, code, &mut codes, &mut unresolved, 0);
    }
    assert!(
        unresolved.is_empty(),
        "these CommandError codes cannot be read from the source; write them as a literal or a const:\n{}",
        unresolved.join("\n")
    );
    codes.into_iter().collect()
}

fn resolve(
    scan: &Scan,
    location: &str,
    code: &Code,
    codes: &mut BTreeSet<String>,
    unresolved: &mut Vec<String>,
    depth: usize,
) {
    match code {
        Code::Literal(code) => {
            codes.insert(code.clone());
        }
        Code::Const(name) => match scan.consts.get(name) {
            Some(values) => codes.extend(values.iter().cloned()),
            None => unresolved.push(format!("{location}: const {name} is not a string const")),
        },
        Code::Local => {
            // A code chosen at run time is one of the consts the function
            // names (match arms pick among them, as the `From` impls in
            // error.rs do), or one its callers pass for a parameter it names.
            let function = location.split(" ← ").next();
            let mut chosen = BTreeSet::new();
            for named in function
                .and_then(|function| scan.named.get(function))
                .into_iter()
                .flatten()
            {
                match named {
                    Code::Const(name) => {
                        if let Some(values) = scan.consts.get(name) {
                            if values.iter().all(|value| looks_like_code(value)) {
                                chosen.extend(values.iter().cloned());
                            }
                        }
                    }
                    Code::Parameter { function, index } => {
                        for argument in scan
                            .calls
                            .get(&(function.clone(), *index))
                            .into_iter()
                            .flatten()
                        {
                            match argument {
                                Code::Literal(value) if looks_like_code(value) => {
                                    chosen.insert(value.clone());
                                }
                                Code::Const(name) => {
                                    if let Some(values) = scan.consts.get(name) {
                                        if values.iter().all(|value| looks_like_code(value)) {
                                            chosen.extend(values.iter().cloned());
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    _ => {}
                }
            }
            if chosen.is_empty() {
                unresolved.push(format!(
                    "{location}: a code chosen at run time from nothing the function names"
                ));
            }
            codes.extend(chosen);
        }
        Code::Parameter { function, index } => {
            // The callers choose: follow each call's argument.
            match scan.calls.get(&(function.clone(), *index)) {
                Some(arguments) if depth < 4 => {
                    for argument in arguments {
                        resolve(
                            scan,
                            &format!("{location} ← caller of {function}"),
                            argument,
                            codes,
                            unresolved,
                            depth + 1,
                        );
                    }
                }
                _ => unresolved.push(format!(
                    "{location}: parameter {index} of {function} has no caller to follow"
                )),
            }
        }
    }
}

/// `domain/cause` (or the bare `internal`), lower-case.
fn looks_like_code(value: &str) -> bool {
    value == "internal"
        || value.split_once('/').is_some_and(|(domain, cause)| {
            [domain, cause].iter().all(|part| {
                !part.is_empty()
                    && part
                        .chars()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            })
        })
}

#[test]
fn every_native_code_reads_as_domain_and_cause() {
    let codes = native_error_codes();
    let malformed: Vec<_> = codes.iter().filter(|code| !looks_like_code(code)).collect();
    assert!(malformed.is_empty(), "malformed error codes: {malformed:?}");
    // The classified causes every command can fail with.
    for code in [
        "internal",
        "db/locked",
        "db/error",
        "fs/not-found",
        "fs/no-space",
        "fs/permission",
    ] {
        assert!(codes.iter().any(|known| known == code), "{code} is missing");
    }
}
