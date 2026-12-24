#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// The window native sheets present from: a foreground scene's key window, else
// its visible window with a root controller. The app's window is not key while
// another app holds focus (iPad multitasking, or the Mac app hosting the
// Simulator), yet the app is on screen and the user is acting in it.
static inline UIWindow *ra_presenting_window(void) {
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

// The topmost controller of that window: a sheet already on screen presents the next one.
static inline UIViewController *ra_presenting_controller(void) {
  UIViewController *controller = ra_presenting_window().rootViewController;
  while (controller.presentedViewController != nil) controller = controller.presentedViewController;
  return controller;
}

// The app's page: the webview in `view`, or nil.
static inline WKWebView *ra_find_webview(UIView *view) {
  if ([view isKindOfClass:[WKWebView class]]) return (WKWebView *)view;
  for (UIView *child in view.subviews) {
    WKWebView *found = ra_find_webview(child);
    if (found != nil) return found;
  }
  return nil;
}
