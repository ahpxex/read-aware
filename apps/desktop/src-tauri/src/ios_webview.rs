//! The iOS webview covers the window edge to edge, as the page is told it does.
//!
//! WebKit starts every web view with a scroll view that keeps its content clear
//! of the safe area, and stops once the page's `viewport-fit=cover` arrives. The
//! layout size it took in between stays until the window next changes size, so an
//! app launched in landscape was laid out 124pt narrower than an iPhone's screen,
//! with a blank strip beside it. The page clears the safe area itself
//! (`--ra-safe-*` in index.css); wry offers no setting for it, nor a hook before
//! the web view is in its window.

use objc2::{msg_send, runtime::AnyObject};
use objc2_foundation::{CGPoint, CGRect, CGSize};

/// `UIScrollViewContentInsetAdjustmentNever`.
const INSET_ADJUSTMENT_NEVER: isize = 2;

pub fn fill_window(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        // SAFETY: `inner()` is the live WKWebView, and `with_webview` runs this
        // on the main thread UIKit requires.
        unsafe {
            let webview: *mut AnyObject = webview.inner().cast();
            let scroll_view: *mut AnyObject = msg_send![webview, scrollView];
            let _: () = msg_send![
                scroll_view,
                setContentInsetAdjustmentBehavior: INSET_ADJUSTMENT_NEVER
            ];
            // WebKit measures its layout again only when the view's size changes.
            let frame: CGRect = msg_send![webview, frame];
            let other = CGRect::new(
                CGPoint::new(frame.origin.x, frame.origin.y),
                CGSize::new(frame.size.width, frame.size.height + 1.0),
            );
            let _: () = msg_send![webview, setFrame: other];
            let _: () = msg_send![webview, setFrame: frame];
        }
    })
}
