// The page ends where the on-screen keyboard begins.
//
// WebKit lays the keyboard over the page and scrolls the whole document up, once,
// to show the field that took the caret: the page's own header left the screen
// with it, and a keyboard that grew afterwards (a candidate row, another input
// method) covered the field again. The app's page is a fixed screen, not a
// document to scroll, so the webview gives the keyboard its room instead and the
// page lays itself out in the rest, as on Android (MainActivity's insets
// listener). Its bottom safe area is then the keyboard's, and `env()` says so.
//
// Nothing calls this: a load-time constructor starts listening.

#import "PresentingWindow.h"

// How much of the page's bottom the keyboard takes. One that floats over the page
// (iPad) or stands apart from its bottom edge takes none.
static CGFloat ra_keyboard_height(NSNotification *note, UIView *parent) {
  CGRect screenFrame = [note.userInfo[UIKeyboardFrameEndUserInfoKey] CGRectValue];
  UIScreen *screen = parent.window.windowScene.screen ?: UIScreen.mainScreen;
  CGRect frame = [parent convertRect:screenFrame fromCoordinateSpace:screen.coordinateSpace];
  CGRect bounds = parent.bounds;
  if (CGRectIsEmpty(frame) || CGRectGetMinY(frame) >= CGRectGetMaxY(bounds)) return 0;
  BOOL docked = CGRectGetMaxY(frame) >= CGRectGetMaxY(bounds) - 1 &&
                CGRectGetMinX(frame) <= CGRectGetMinX(bounds) + 1 &&
                CGRectGetMaxX(frame) >= CGRectGetMaxX(bounds) - 1;
  return docked ? CGRectGetMaxY(bounds) - MAX(CGRectGetMinY(frame), CGRectGetMinY(bounds)) : 0;
}

static void ra_keyboard_changed(NSNotification *note) {
  WKWebView *webview = ra_find_webview(ra_presenting_window());
  UIView *parent = webview.superview;
  if (parent == nil) return;
  // WebKit answers the same notifications by insetting and scrolling the page,
  // which would make room for the keyboard twice.
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  for (NSNotificationName name in @[
         UIKeyboardWillShowNotification, UIKeyboardDidShowNotification, UIKeyboardWillHideNotification,
         UIKeyboardDidHideNotification, UIKeyboardWillChangeFrameNotification,
         UIKeyboardDidChangeFrameNotification
       ]) {
    [center removeObserver:webview name:name object:nil];
  }
  CGRect frame = parent.bounds;
  frame.size.height -= ra_keyboard_height(note, parent);
  if (CGRectEqualToRect(webview.frame, frame)) return;
  // Seen for as long as the keyboard takes to slide in over it.
  parent.backgroundColor = webview.underPageBackgroundColor;
  webview.frame = frame;
}

__attribute__((constructor))
static void ra_install_keyboard_bridge(void) {
  // Sent for every change, showing and hiding included.
  [NSNotificationCenter.defaultCenter addObserverForName:UIKeyboardWillChangeFrameNotification
                                                  object:nil
                                                   queue:nil
                                              usingBlock:^(NSNotification *note) {
                                                ra_keyboard_changed(note);
                                              }];
}
