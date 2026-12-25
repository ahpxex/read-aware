// Sign in with Apple, the web sign-in sheet and the App Store
// (AppleServices.swift).
//
// Called from Rust (`apple_services.rs`) over plain C FFI: this load-time
// constructor registers the Swift entry points with the Rust side, since
// release builds strip the export table a runtime symbol lookup would need —
// the same arrangement as ReminderAlarmBridge.m.

#include <stdint.h>

// AppleServices.swift (`@_cdecl`).
extern void ra_apple_request(uint64_t id, const char *method, const char *arguments,
                             void (*answered)(uint64_t, const char *));
extern void ra_apple_watch_transactions(void (*changed)(void));

// Defined in the Rust crate (src/apple_services.rs); resolved when the app links libapp.a.
extern void ra_register_apple_services(void (*request)(uint64_t, const char *, const char *,
                                                       void (*)(uint64_t, const char *)),
                                       void (*watch)(void (*)(void)));

__attribute__((constructor))
static void ra_install_apple_services_bridge(void) {
  ra_register_apple_services(ra_apple_request, ra_apple_watch_transactions);
}
