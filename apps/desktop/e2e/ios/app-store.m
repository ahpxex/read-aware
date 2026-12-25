// Sells ReadAware's plans in the simulator without App Store Connect: mobile.ts
// compiles this and loads it into the app under test (DYLD_INSERT_LIBRARIES),
// where it opens a StoreKit test session on plans.storekit, whose path comes in
// READAWARE_E2E_STOREKIT. Purchases are signed by the session, not by Apple.
//
// A session asks XCTest which app it is for, and aborts where XCTest is not
// loaded; there is one app here, so the answer is replaced.
#import <Foundation/Foundation.h>
#import <StoreKitTest/StoreKitTest.h>
#import <objc/runtime.h>

static SKTestSession *session;

__attribute__((constructor)) static void sell(void) {
  const char *path = getenv("READAWARE_E2E_STOREKIT");
  if (!path) return;
  Method asked = class_getInstanceMethod(SKTestSession.class, NSSelectorFromString(@"bundleID"));
  if (asked) {
    method_setImplementation(asked, imp_implementationWithBlock(^NSString *(id self) {
                               return NSBundle.mainBundle.bundleIdentifier;
                             }));
  }
  NSError *error = nil;
  session = [[SKTestSession alloc] initWithContentsOfURL:[NSURL fileURLWithPath:@(path)] error:&error];
  if (!session) {
    NSLog(@"The StoreKit test session did not start: %@", error);
    return;
  }
  [session resetToDefaultState];
  [session clearTransactions];
  session.disableDialogs = YES;
}
