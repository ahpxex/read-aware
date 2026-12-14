// Alarm reminders as real alarms on iOS 26+ (AlarmKit): they ring through
// silent mode and Focus, full screen on the Lock Screen, until stopped.
//
// Rust (`reminders_mobile.rs`) hands over the plan as JSON from its blocking
// pool and waits for the answer; ReminderAlarmBridge.m registers these entry
// points with Rust at load time, like the other bridges. Before iOS 26 there
// is nothing to ask and nothing to set: alarm reminders ring as notifications.
//
// The end of this file covers what the notification plugin cannot do on iOS
// for the notifications the app schedules (reminders, reading notifications):
// schedule one at an instant, list the pending ones, and present and open
// them.

import AlarmKit
import CryptoKit
import Foundation
import SwiftUI
import UserNotifications

private struct ReminderAlarmPlan: Decodable, Sendable {
  struct Labels: Decodable, Sendable {
    let stop: String
    let snooze: String
    let snoozeMinutes: Int
  }

  /// One alarm as `reminder_delivery::native_alarm_plan` writes it: a one-off
  /// has `at` (Unix ms); a repeating one has `hour`/`minute` and, unless it is
  /// daily, a Sunday-first `weekday` (1 = Sunday).
  struct Alarm: Decodable, Sendable {
    let id: Int32
    let reminderId: String
    let title: String
    let at: Int64?
    let weekday: Int?
    let hour: Int?
    let minute: Int?
  }

  let labels: Labels
  let alarms: [Alarm]
}

@available(iOS 26.0, *)
private struct ReminderAlarmMetadata: AlarmMetadata {
  let reminderId: String
}

/// A stable AlarmKit id per (reminder, slot): a re-plan finds the alarm it
/// set before, ringing or snoozed, instead of adding another.
private func alarmUUID(_ alarm: ReminderAlarmPlan.Alarm) -> UUID {
  var bytes = Array(SHA256.hash(data: Data("readaware-alarm/\(alarm.reminderId)/\(alarm.id)".utf8)).prefix(16))
  bytes[6] = (bytes[6] & 0x0F) | 0x50  // version 5 (name-based)
  bytes[8] = (bytes[8] & 0x3F) | 0x80  // RFC 4122 variant
  return UUID(uuid: (
    bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
    bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
  ))
}

private let sundayFirstWeekdays: [Locale.Weekday] = [
  .sunday, .monday, .tuesday, .wednesday, .thursday, .friday, .saturday,
]

@available(iOS 26.0, *)
private func schedule(of alarm: ReminderAlarmPlan.Alarm) -> Alarm.Schedule? {
  if let at = alarm.at {
    return .fixed(Date(timeIntervalSince1970: TimeInterval(at) / 1000))
  }
  guard let hour = alarm.hour, let minute = alarm.minute else { return nil }
  let days: [Locale.Weekday]
  if let weekday = alarm.weekday {
    guard (1...7).contains(weekday) else { return nil }
    days = [sundayFirstWeekdays[weekday - 1]]
  } else {
    days = sundayFirstWeekdays
  }
  return .relative(.init(time: .init(hour: hour, minute: minute), repeats: .weekly(days)))
}

@available(iOS 26.0, *)
private func configuration(
  of alarm: ReminderAlarmPlan.Alarm,
  schedule: Alarm.Schedule,
  labels: ReminderAlarmPlan.Labels
) -> AlarmManager.AlarmConfiguration<ReminderAlarmMetadata> {
  let snoozeSeconds = TimeInterval(min(max(labels.snoozeMinutes, 1), 60) * 60)
  let alert = AlarmPresentation.Alert(
    title: LocalizedStringResource(stringLiteral: alarm.title),
    stopButton: AlarmButton(
      text: LocalizedStringResource(stringLiteral: labels.stop),
      textColor: .white,
      systemImageName: "stop.fill"
    ),
    secondaryButton: AlarmButton(
      text: LocalizedStringResource(stringLiteral: labels.snooze),
      textColor: .white,
      systemImageName: "zzz"
    ),
    // The snooze button counts down `postAlert` and rings again.
    secondaryButtonBehavior: .countdown
  )
  let attributes = AlarmAttributes(
    presentation: AlarmPresentation(
      alert: alert,
      countdown: AlarmPresentation.Countdown(title: LocalizedStringResource(stringLiteral: alarm.title))
    ),
    metadata: ReminderAlarmMetadata(reminderId: alarm.reminderId),
    // Stone 500: legible on the Lock Screen in light and dark.
    tintColor: Color(red: 0.47, green: 0.44, blue: 0.42)
  )
  return AlarmManager.AlarmConfiguration(
    countdownDuration: Alarm.CountdownDuration(preAlert: nil, postAlert: snoozeSeconds),
    schedule: schedule,
    attributes: attributes
  )
}

/// Replace every scheduled alarm with the plan's; answers the ids it could
/// not set. An alarm ringing or snoozed right now is left alone: a one-off
/// drops out of the plan the moment it fires, and a re-plan then must not
/// silence it.
@available(iOS 26.0, *)
private func replaceAlarms(with plan: ReminderAlarmPlan) async -> [Int32] {
  let manager = AlarmManager.shared
  let existing: [Alarm]
  do {
    existing = try manager.alarms
  } catch {
    NSLog("[ReminderAlarms] the scheduled alarms are unreadable: \(error)")
    existing = []
  }
  var busy = Set<UUID>()
  for alarm in existing {
    if alarm.state == .scheduled {
      do {
        try manager.cancel(id: alarm.id)
      } catch {
        NSLog("[ReminderAlarms] alarm \(alarm.id) could not be cancelled: \(error)")
      }
    } else {
      busy.insert(alarm.id)
    }
  }
  guard manager.authorizationState == .authorized else {
    return plan.alarms.map(\.id)
  }
  var fallback: [Int32] = []
  for alarm in plan.alarms {
    let id = alarmUUID(alarm)
    if busy.contains(id) { continue }
    guard let schedule = schedule(of: alarm) else {
      fallback.append(alarm.id)
      continue
    }
    do {
      _ = try await manager.schedule(
        id: id,
        configuration: configuration(of: alarm, schedule: schedule, labels: plan.labels)
      )
    } catch {
      NSLog("[ReminderAlarms] alarm \(alarm.id) could not be set: \(error)")
      fallback.append(alarm.id)
    }
  }
  return fallback
}

/// Holds what a task hands back across the semaphore below.
private final class Handoff<T>: @unchecked Sendable {
  var value: T?
}

/// Run `work` to completion on the cooperative pool and wait for it here.
/// Rust calls in from its blocking pool, never the main thread.
private func waitFor<T>(_ work: @escaping @Sendable () async -> T) -> T {
  let done = DispatchSemaphore(value: 0)
  let handoff = Handoff<T>()
  Task.detached {
    handoff.value = await work()
    done.signal()
  }
  done.wait()
  return handoff.value!
}

/// -1 unsupported (before iOS 26), 0 not asked, 1 denied, 2 authorized:
/// `reminders_mobile::AlarmAccess`. With `request`, asks the reader first
/// when they have not answered yet.
@_cdecl("ra_reminder_alarm_access")
func ra_reminder_alarm_access(_ request: Bool) -> Int32 {
  guard #available(iOS 26.0, *) else { return -1 }
  let manager = AlarmManager.shared
  if request && manager.authorizationState == .notDetermined {
    _ = waitFor {
      do {
        return try await manager.requestAuthorization()
      } catch {
        NSLog("[ReminderAlarms] asking for alarm permission failed: \(error)")
        return manager.authorizationState
      }
    }
  }
  switch manager.authorizationState {
  case .authorized: return 2
  case .denied: return 1
  case .notDetermined: return 0
  @unknown default: return 0
  }
}

/// Takes the plan's JSON; answers `{"fallback":[ids]}` or `{"error":"…"}`,
/// to be released with `ra_reminder_alarm_free`.
@_cdecl("ra_reminder_alarm_replace")
func ra_reminder_alarm_replace(_ json: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
  let answer: [String: Any]
  do {
    let plan = try JSONDecoder().decode(ReminderAlarmPlan.self, from: Data(String(cString: json).utf8))
    if #available(iOS 26.0, *) {
      answer = ["fallback": waitFor { await replaceAlarms(with: plan) }]
    } else {
      answer = ["fallback": plan.alarms.map(\.id)]
    }
  } catch {
    answer = ["error": "unreadable alarm plan: \(error)"]
  }
  guard
    let data = try? JSONSerialization.data(withJSONObject: answer),
    let text = String(data: data, encoding: .utf8)
  else { return nil }
  return strdup(text)
}

@_cdecl("ra_reminder_alarm_free")
func ra_reminder_alarm_free(_ answer: UnsafeMutablePointer<CChar>?) {
  free(answer)
}

// ── Notifications the app schedules ─────────────────────────────────────────

/// The ids of the notification requests iOS still holds for this app, as a
/// JSON array to be released with `ra_reminder_alarm_free`. The notification
/// plugin's own listing cannot be read on iOS: its Swift side sends no
/// `schedule`, which its Rust side requires of every pending request.
@_cdecl("ra_pending_notification_ids")
func ra_pending_notification_ids() -> UnsafeMutablePointer<CChar>? {
  let ids: [Int] = waitFor {
    await UNUserNotificationCenter.current().pendingNotificationRequests()
      .compactMap { Int($0.identifier) }
  }
  guard
    let data = try? JSONSerialization.data(withJSONObject: ids),
    let text = String(data: data, encoding: .utf8)
  else { return nil }
  return strdup(text)
}

/// One notification at one instant, as `reminder_delivery::native_notifications`
/// writes it: `at` is Unix ms; `extra` is what a tap hands back.
private struct ScheduledNotification: Decodable, Sendable {
  let id: Int32
  let at: Int64
  let title: String
  let body: String?
  let extra: [String: String]
}

/// Schedule notifications that each come once, at an instant. Not through
/// the notification plugin: it reads the instant's UTC time as local time, so
/// a notice came hours early or was refused as past. Takes a JSON array;
/// answers `{"scheduled":n}` or `{"error":"…"}`, to be released with
/// `ra_reminder_alarm_free`. Withdrawing is by id (`cancel`), as before.
@_cdecl("ra_schedule_notifications")
func ra_schedule_notifications(_ json: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
  let answer: [String: Any]
  do {
    let notices = try JSONDecoder().decode(
      [ScheduledNotification].self, from: Data(String(cString: json).utf8))
    let failure: String? = waitFor {
      let center = UNUserNotificationCenter.current()
      for notice in notices {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        if let body = notice.body { content.body = body }
        // Where a tap finds them (`NotificationRouter`), as the plugin keeps them.
        content.userInfo = ["__EXTRA__": notice.extra]
        let date = Date(timeIntervalSince1970: TimeInterval(notice.at) / 1000)
        let when = Calendar.current.dateComponents(
          [.year, .month, .day, .hour, .minute, .second], from: date)
        let trigger = UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
        let request = UNNotificationRequest(
          identifier: String(notice.id), content: content, trigger: trigger)
        do {
          try await center.add(request)
        } catch {
          return "notification \(notice.id) could not be scheduled: \(error)"
        }
      }
      return nil
    }
    answer = failure.map { ["error": $0] } ?? ["scheduled": notices.count]
  } catch {
    answer = ["error": "unreadable notifications: \(error)"]
  }
  guard
    let data = try? JSONSerialization.data(withJSONObject: answer),
    let text = String(data: data, encoding: .utf8)
  else { return nil }
  return strdup(text)
}

/// Rust's handler for a tapped notification: its extras as JSON.
typealias NotificationOpened = @convention(c) (UnsafePointer<CChar>) -> Void

/// Presents and opens every notification the app posts, in place of the
/// notification plugin's delegate. That one force-unwraps each notification's
/// entry in a table it fills only for the requests made since launch, so it
/// would crash on any other — a reminder or reading notification scheduled on
/// an earlier run, arriving with the app open or tapped to open it — and it
/// hands a tap on without the notification's extras, so a tap could not say
/// where to go. With this delegate the plugin's own `notification` and
/// `actionPerformed` events no longer fire on iOS; nothing in the app listens
/// to them (taps reach Rust here, as `on_action` does elsewhere).
private final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
  private let opened: NotificationOpened

  init(opened: @escaping NotificationOpened) {
    self.opened = opened
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    defer { completionHandler() }
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
    // Where the plugin keeps a notification's extras.
    let extra = response.notification.request.content.userInfo["__EXTRA__"] as? [String: Any] ?? [:]
    guard
      JSONSerialization.isValidJSONObject(extra),
      let data = try? JSONSerialization.data(withJSONObject: extra),
      let text = String(data: data, encoding: .utf8)
    else {
      NSLog("[ReminderAlarms] a tapped notification's extras could not be read")
      return
    }
    text.withCString { opened($0) }
  }
}

/// The notification center keeps its delegate weakly.
@MainActor private var notificationRouter: NotificationRouter?

/// Become the notification center's delegate, after the notification plugin
/// made itself one at load: Rust calls this from the app's setup, still
/// inside launch, so a tap that launched the app reaches `opened`.
@_cdecl("ra_route_notifications")
func ra_route_notifications(_ opened: @escaping NotificationOpened) {
  let install: @MainActor () -> Void = {
    let router = NotificationRouter(opened: opened)
    notificationRouter = router
    UNUserNotificationCenter.current().delegate = router
  }
  if Thread.isMainThread {
    MainActor.assumeIsolated(install)
  } else {
    DispatchQueue.main.sync { MainActor.assumeIsolated(install) }
  }
}
