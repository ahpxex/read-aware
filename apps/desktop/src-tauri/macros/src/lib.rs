//! The desktop shell's IPC contract, as each command states it.
//!
//! `#[crate::ipc::contract]` goes directly above a command's
//! `#[tauri::command]`. It leaves the command as written and adds, for test
//! builds only, a function that describes it to `crate::ipc::Contract`: the
//! command's name, each argument under the key Tauri reads it from (camelCase
//! unless the command says `rename_all = "snake_case"`), and its result and
//! failure types. The types are the ones in the signature, resolved by the
//! compiler where the command is written, so the contract cannot drift from
//! the code.
//!
//! `contracts![a::command, …]` turns the list the invoke handler is built from
//! into those functions, so a registered command without `#[contract]` does
//! not compile. `src/ipc.rs` collects them into the checked-in contract.
use heck::{ToLowerCamelCase, ToSnakeCase};
use proc_macro::TokenStream;
use proc_macro2::TokenStream as TokenStream2;
use quote::{format_ident, quote, quote_spanned};
use syn::ext::IdentExt;
use syn::punctuated::Punctuated;
use syn::spanned::Spanned;
use syn::{
    Attribute, Expr, ExprLit, FnArg, GenericArgument, ItemFn, Lit, Meta, Pat, Path, PathArguments,
    ReturnType, Token, Type,
};

/// Describes the `#[tauri::command]` below it in the IPC contract.
#[proc_macro_attribute]
pub fn contract(attr: TokenStream, item: TokenStream) -> TokenStream {
    let function = syn::parse_macro_input!(item as ItemFn);
    let described = if attr.is_empty() {
        describe(&function)
    } else {
        Err(syn::Error::new(
            TokenStream2::from(attr).span(),
            "#[contract] takes no arguments",
        ))
    };
    let description = described.unwrap_or_else(syn::Error::into_compile_error);
    quote!(#function #description).into()
}

/// The contract functions of the listed commands, as
/// `[fn(&mut crate::ipc::Contract); N]`, in list order.
#[proc_macro]
pub fn contracts(input: TokenStream) -> TokenStream {
    let paths = syn::parse_macro_input!(input with Punctuated::<Path, Token![,]>::parse_terminated);
    let described = paths.into_iter().map(|mut path| {
        let last = path.segments.last_mut().expect("a path has a last segment");
        last.ident = contract_fn(&last.ident);
        quote!(#path as fn(&mut crate::ipc::Contract))
    });
    quote!([#(#described),*]).into()
}

fn contract_fn(command: &syn::Ident) -> syn::Ident {
    format_ident!("__ipc_contract_{}", command.unraw())
}

enum Case {
    Camel,
    Snake,
}

/// The parts of `#[tauri::command(...)]` that change what the webview sends.
fn command_case(attrs: &[Attribute]) -> syn::Result<Case> {
    let tauri = attrs
        .iter()
        .find(|attr| {
            let path = attr.path();
            path.segments.len() == 2
                && path.segments[0].ident == "tauri"
                && path.segments[1].ident == "command"
        })
        .ok_or_else(|| {
            syn::Error::new(
                proc_macro2::Span::call_site(),
                "#[contract] goes directly above the command's #[tauri::command]",
            )
        })?;
    let mut case = Case::Camel;
    if let Meta::List(list) = &tauri.meta {
        let options = list.parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)?;
        for option in options {
            match &option {
                Meta::Path(path) if path.is_ident("async") => {}
                Meta::NameValue(value) if value.path.is_ident("rename_all") => {
                    let Expr::Lit(ExprLit {
                        lit: Lit::Str(rename),
                        ..
                    }) = &value.value
                    else {
                        return Err(syn::Error::new(value.value.span(), "expected a string"));
                    };
                    case = match rename.value().as_str() {
                        "camelCase" => Case::Camel,
                        "snake_case" => Case::Snake,
                        _ => {
                            return Err(syn::Error::new(
                                rename.span(),
                                "expected \"camelCase\" or \"snake_case\"",
                            ))
                        }
                    };
                }
                _ => {
                    return Err(syn::Error::new(
                        option.span(),
                        "the IPC contract does not know this #[tauri::command] option",
                    ))
                }
            }
        }
    }
    Ok(case)
}

/// The last segment of a plain type path, with its generic arguments.
fn last_segment(ty: &Type) -> Option<&syn::PathSegment> {
    match ty {
        Type::Path(path) if path.qself.is_none() => path.path.segments.last(),
        Type::Group(group) => last_segment(&group.elem),
        Type::Paren(paren) => last_segment(&paren.elem),
        _ => None,
    }
}

fn type_arguments(segment: &syn::PathSegment) -> Vec<&Type> {
    match &segment.arguments {
        PathArguments::AngleBracketed(arguments) => arguments
            .args
            .iter()
            .filter_map(|argument| match argument {
                GenericArgument::Type(ty) => Some(ty),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// What Tauri hands a command itself instead of reading it from the call.
const INJECTED: &[&str] = &["AppHandle", "State", "Window", "WebviewWindow", "Webview"];

fn describe(function: &ItemFn) -> syn::Result<TokenStream2> {
    let case = command_case(&function.attrs)?;
    let name = function.sig.ident.unraw().to_string();
    let mut parts = Vec::new();
    for input in &function.sig.inputs {
        let FnArg::Typed(input) = input else {
            return Err(syn::Error::new(input.span(), "a command takes no self"));
        };
        let ty = &*input.ty;
        let segment = last_segment(ty);
        let kind = segment
            .map(|segment| segment.ident.to_string())
            .unwrap_or_default();
        if INJECTED.contains(&kind.as_str()) {
            continue;
        }
        if kind == "Request" {
            parts.push(quote_spanned!(ty.span()=> command.raw_body();));
            continue;
        }
        let Pat::Ident(pattern) = &*input.pat else {
            return Err(syn::Error::new(
                input.pat.span(),
                "the IPC contract needs a named argument",
            ));
        };
        let ident = pattern.ident.unraw().to_string();
        let key = match case {
            Case::Camel => ident.to_lower_camel_case(),
            Case::Snake => ident.to_snake_case(),
        };
        if kind == "Channel" {
            let message = segment.map(type_arguments).unwrap_or_default();
            let [message] = message.as_slice() else {
                return Err(syn::Error::new(ty.span(), "expected Channel<Message>"));
            };
            parts.push(quote_spanned!(ty.span()=> command.channel::<#message>(#key);));
            continue;
        }
        // Tauri reads a missing key as `None` and refuses it for anything else.
        let required = kind != "Option";
        parts.push(quote_spanned!(ty.span()=> command.arg::<#ty>(#key, #required);));
    }
    let (success, failure) = match &function.sig.output {
        ReturnType::Default => (None, quote!(command.infallible();)),
        ReturnType::Type(_, ty) => match last_segment(ty) {
            Some(segment) if segment.ident == "Result" => {
                let [success, failure] = type_arguments(segment)[..] else {
                    return Err(syn::Error::new(
                        ty.span(),
                        "expected Result<T, CommandError>",
                    ));
                };
                // A failure the webview can tell apart by its code; a bare
                // string would reach it as `ipc/unknown`.
                if !last_segment(failure).is_some_and(|segment| segment.ident == "CommandError") {
                    return Err(syn::Error::new(
                        failure.span(),
                        "a command fails with a CommandError",
                    ));
                }
                let failure = quote!(command.fails_with_code(););
                (Some(success), failure)
            }
            _ => (Some(&**ty), quote!(command.infallible();)),
        },
    };
    let success = match success {
        // A command without a return type answers `null`, as `()` does.
        None => quote!(command.returns::<()>();),
        Some(ty) if last_segment(ty).is_some_and(|segment| segment.ident == "Response") => {
            quote!(command.returns_raw();)
        }
        Some(ty) => quote_spanned!(ty.span()=> command.returns::<#ty>();),
    };
    let cfgs = function
        .attrs
        .iter()
        .filter(|attr| attr.path().is_ident("cfg"));
    let vis = &function.vis;
    let describer = contract_fn(&function.sig.ident);
    Ok(quote! {
        #(#cfgs)*
        #[cfg(test)]
        #[doc(hidden)]
        #vis fn #describer(contract: &mut crate::ipc::Contract) {
            let mut command = contract.command(#name);
            #(#parts)*
            #success
            #failure
            command.finish();
        }
    })
}
