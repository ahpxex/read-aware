// The iOS status bar: shown or hidden for the reader's immersive view, and its
// clock and icons light or dark to suit the page behind them.
//
// Called from Rust (the `set_status_bar_hidden` and `set_system_bars_dark`
// commands) over plain C FFI: a load-time constructor registers the entry
// points with the Rust side, since release builds strip the export table a
// runtime symbol lookup would need. iOS status-bar appearance is
// view-controller driven, and the root view controller belongs to wry — so
// instead of subclassing it ahead of time we install `prefersStatusBarHidden`
// and `preferredStatusBarStyle` overrides on its concrete class at runtime
// (idempotent) and trigger an appearance update. On notched devices the top
// safe-area inset survives the hidden bar, so the app's own chrome keeps clear
// of the Dynamic Island.

#import <UIKit/UIKit.h>
#import <objc/runtime.h>

static BOOL raStatusBarHidden = NO;
// Until the page says otherwise the bar follows the system's appearance, as
// the launch screen does.
static UIStatusBarStyle raStatusBarStyle = UIStatusBarStyleDefault;

// A phone on its side shows no status bar, as UIKit has it for a controller
// that does not override this; its safe area leaves the bar no room there, and
// the clock would lie on the app's header.
static BOOL ra_prefersStatusBarHidden(id self, SEL _cmd) {
  UITraitCollection *traits = ((UIViewController *)self).traitCollection;
  return raStatusBarHidden || traits.verticalSizeClass == UIUserInterfaceSizeClassCompact;
}

static UIStatusBarStyle ra_preferredStatusBarStyle(id self, SEL _cmd) {
  return raStatusBarStyle;
}

static UIWindow *ra_app_window(void) {
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) {
      continue;
    }
    UIWindowScene *windowScene = (UIWindowScene *)scene;
    for (UIWindow *candidate in windowScene.windows) {
      if (candidate.isKeyWindow) {
        return candidate;
      }
    }
    if (windowScene.windows.firstObject != nil) {
      return windowScene.windows.firstObject;
    }
  }
  return nil;
}

static void ra_override(Class cls, SEL selector, IMP implementation, const char *types) {
  if (!class_addMethod(cls, selector, implementation, types)) {
    Method method = class_getInstanceMethod(cls, selector);
    if (method != NULL) {
      method_setImplementation(method, implementation);
    }
  }
}

static void ra_update_status_bar(void) {
  UIViewController *rootViewController = ra_app_window().rootViewController;
  if (rootViewController == nil) {
    return;
  }
  Class cls = object_getClass(rootViewController);
  ra_override(cls, @selector(prefersStatusBarHidden), (IMP)ra_prefersStatusBarHidden, "B@:");
  ra_override(cls, @selector(preferredStatusBarStyle), (IMP)ra_preferredStatusBarStyle, "q@:");
  [rootViewController setNeedsStatusBarAppearanceUpdate];
}

static void ra_set_status_bar_hidden(bool hidden) {
  dispatch_async(dispatch_get_main_queue(), ^{
    raStatusBarHidden = hidden ? YES : NO;
    ra_update_status_bar();
  });
}

static void ra_set_status_bar_dark(bool dark) {
  dispatch_async(dispatch_get_main_queue(), ^{
    raStatusBarStyle = dark ? UIStatusBarStyleLightContent : UIStatusBarStyleDarkContent;
    ra_update_status_bar();
  });
}

// Defined in the Rust crate (src/lib.rs); resolved when the app links libapp.a.
extern void ra_register_status_bar_bridge(void (*set_hidden)(bool), void (*set_dark)(bool));

__attribute__((constructor))
static void ra_install_status_bar_bridge(void) {
  ra_register_status_bar_bridge(ra_set_status_bar_hidden, ra_set_status_bar_dark);
}
