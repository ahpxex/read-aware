// Alarm reminders (ReminderAlarms.swift, AlarmKit on iOS 26+).
//
// Called from Rust (`reminders_mobile.rs`) over plain C FFI: this load-time
// constructor registers the Swift entry points with the Rust side, since
// release builds strip the export table a runtime symbol lookup would need —
// the same arrangement as BatteryBridge.m. Swift has no load-time
// constructors, hence this file.

#include <stdbool.h>
#include <stdint.h>

// ReminderAlarms.swift (`@_cdecl`).
extern int32_t ra_reminder_alarm_access(bool request);
extern char *ra_reminder_alarm_replace(const char *plan);
extern void ra_reminder_alarm_free(char *answer);
extern char *ra_pending_notification_ids(void);
extern char *ra_schedule_notifications(const char *notices);
extern void ra_route_notifications(void (*opened)(const char *extra));

// Defined in the Rust crate (src/reminders_mobile.rs); resolved when the app links libapp.a.
extern void ra_register_alarm_bridge(int32_t (*access)(bool),
                                     char *(*replace)(const char *),
                                     void (*release)(char *),
                                     char *(*pending)(void),
                                     char *(*schedule)(const char *),
                                     void (*route)(void (*)(const char *)));

__attribute__((constructor))
static void ra_install_reminder_alarm_bridge(void) {
  ra_register_alarm_bridge(ra_reminder_alarm_access, ra_reminder_alarm_replace,
                           ra_reminder_alarm_free, ra_pending_notification_ids,
                           ra_schedule_notifications, ra_route_notifications);
}
