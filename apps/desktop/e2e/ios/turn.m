// Turns the simulated phone, which neither simctl nor a headless simulator can:
// mobile.ts compiles this and loads it into the app under test
// (DYLD_INSERT_LIBRARIES), then posts one of these notifications to turn it.
// The window turns through UIKit as it does when the phone is turned by hand,
// with the safe areas and the status bar of the new orientation.
#import <UIKit/UIKit.h>
#import <notify.h>

static void turnOn(const char *notification, UIInterfaceOrientationMask orientation) {
  int token;
  notify_register_dispatch(notification, &token, dispatch_get_main_queue(), ^(int received) {
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
      if (![scene isKindOfClass:UIWindowScene.class]) continue;
      UIWindowSceneGeometryPreferencesIOS *geometry =
          [[UIWindowSceneGeometryPreferencesIOS alloc] initWithInterfaceOrientations:orientation];
      [(UIWindowScene *)scene requestGeometryUpdateWithPreferences:geometry
                                                      errorHandler:^(NSError *error) {
                                                        NSLog(@"The window did not turn: %@", error);
                                                      }];
    }
  });
}

__attribute__((constructor)) static void listen(void) {
  turnOn("com.readaware.e2e.turn.portrait", UIInterfaceOrientationMaskPortrait);
  turnOn("com.readaware.e2e.turn.landscape", UIInterfaceOrientationMaskLandscapeRight);
}
