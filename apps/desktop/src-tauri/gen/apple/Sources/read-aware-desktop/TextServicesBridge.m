// Look Up for selected book text: the system dictionary
// (UIReferenceLibraryViewController), offered by the reader's own selection
// menu because the native edit menu never appears over a book.
//
// Called from Rust (src/text_services.rs, `text_service_look_up`) over plain
// C FFI. A load-time constructor hands the entry point over, since release
// builds strip the export table a runtime symbol lookup would need (see
// FolderPickBridge.m). The arguments are the UTF-8 term and the text's first
// line box in CSS pixels, which are the webview's points: iPhone presents
// the dictionary as a sheet, iPad as a popover pointing at that rect. When no
// dictionary is downloaded the controller itself offers to manage them.
// Returns whether a window was there to present from.

#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// Defined in the Rust crate (src/text_services.rs); resolved when the app links libapp.a.
extern void ra_register_text_look_up_bridge(bool (*bridge)(const char *, double, double, double,
                                                           double));

// The window to present from: a foreground scene's key window, else its
// visible window with a root controller. The app's window is not key while
// another app holds focus (iPad multitasking, or the Mac app hosting the
// Simulator), yet the reader is on screen and the user is acting in it.
static UIWindow *ra_text_presenting_window(void) {
  UIWindow *visible = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    if (scene.activationState != UISceneActivationStateForegroundActive &&
        scene.activationState != UISceneActivationStateForegroundInactive) {
      continue;
    }
    UIWindowScene *windowScene = (UIWindowScene *)scene;
    if (windowScene.keyWindow.rootViewController != nil) return windowScene.keyWindow;
    for (UIWindow *window in windowScene.windows) {
      if (visible == nil && !window.hidden && window.rootViewController != nil) visible = window;
    }
  }
  return visible;
}

static WKWebView *ra_text_find_webview(UIView *view) {
  if ([view isKindOfClass:[WKWebView class]]) return (WKWebView *)view;
  for (UIView *child in view.subviews) {
    WKWebView *found = ra_text_find_webview(child);
    if (found != nil) return found;
  }
  return nil;
}

static bool ra_text_look_up_on_main(NSString *term, CGRect anchor) {
  UIWindow *window = ra_text_presenting_window();
  UIViewController *presenter = window.rootViewController;
  while (presenter.presentedViewController != nil) presenter = presenter.presentedViewController;
  if (presenter == nil) return false;

  UIReferenceLibraryViewController *dictionary =
      [[UIReferenceLibraryViewController alloc] initWithTerm:term];
  if (UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPad) {
    // A popover needs a source; without one UIKit raises on iPad.
    UIView *source = ra_text_find_webview(window) ?: presenter.view;
    dictionary.modalPresentationStyle = UIModalPresentationPopover;
    dictionary.popoverPresentationController.sourceView = source;
    dictionary.popoverPresentationController.sourceRect = anchor;
    dictionary.popoverPresentationController.permittedArrowDirections =
        UIPopoverArrowDirectionUp | UIPopoverArrowDirectionDown;
  }
  [presenter presentViewController:dictionary animated:YES completion:nil];
  return true;
}

static bool ra_text_look_up(const char *text, double left, double top, double width,
                            double height) {
  NSString *term = text == NULL ? nil : [NSString stringWithUTF8String:text];
  if (term.length == 0) return false;
  CGRect anchor = CGRectMake(left, top, MAX(width, 1.0), MAX(height, 1.0));
  if ([NSThread isMainThread]) return ra_text_look_up_on_main(term, anchor);
  __block bool presented = false;
  dispatch_sync(dispatch_get_main_queue(), ^{
    presented = ra_text_look_up_on_main(term, anchor);
  });
  return presented;
}

__attribute__((constructor)) static void ra_install_text_look_up_bridge(void) {
  ra_register_text_look_up_bridge(ra_text_look_up);
}
