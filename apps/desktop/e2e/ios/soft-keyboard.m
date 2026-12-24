// Brings up the keyboard on the screen when a field takes the caret, whether or
// not the simulator is connected to the Mac's own: that connection is a choice
// of whoever uses the simulator, and with it a field gets no keyboard at all.
// mobile.ts compiles this and loads it into the app under test
// (DYLD_INSERT_LIBRARIES). UIKit has no public switch for it; an input mode
// without a hardware layout, and a keyboard that does not minimize itself, are
// what it goes by.
#import <UIKit/UIKit.h>
#import <objc/message.h>

static void useScreenKeyboard(void) {
  SEL setHardwareLayout = NSSelectorFromString(@"setHardwareLayout:");
  for (UITextInputMode *mode in UITextInputMode.activeInputModes) {
    if ([mode respondsToSelector:setHardwareLayout])
      ((void (*)(id, SEL, id))objc_msgSend)(mode, setHardwareLayout, nil);
  }
  Class keyboard = NSClassFromString(@"UIKeyboardImpl");
  SEL shared = NSSelectorFromString(@"sharedInstance");
  SEL minimizes = NSSelectorFromString(@"setAutomaticMinimizationEnabled:");
  if (![keyboard respondsToSelector:shared]) return;
  id instance = ((id (*)(id, SEL))objc_msgSend)(keyboard, shared);
  if ([instance respondsToSelector:minimizes])
    ((void (*)(id, SEL, BOOL))objc_msgSend)(instance, minimizes, NO);
}

__attribute__((constructor)) static void listen(void) {
  [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidBecomeActiveNotification
                                                  object:nil
                                                   queue:NSOperationQueue.mainQueue
                                              usingBlock:^(NSNotification *note) {
                                                useScreenKeyboard();
                                              }];
}
