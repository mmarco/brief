// EventKit binding for Brief (Increment 8; Calendar as Content, 2026-09-13).
//
// Surface (mirrored in src/connectors/apple-calendar/native/index.ts):
//
//   getAuthStatus()                     → 'fullAccess' | 'writeOnly' | 'denied'
//                                         | 'restricted' | 'notDetermined'
//   diagnostics()                       → {status, calendars, sources}
//   listCalendars()                     → RawCalendar[]
//   fetchEventsInRange(startMs, endMs [, calendarIdentifiers])
//                                       → Promise<RawEvent[]>
//   subscribeChanges(cb)                → unsubscribe()
//
// Notes vs. apple-contacts (Inc 6):
//
//   - This binding is Brief's ONLY source of Calendar authorization status
//     (docs/designs/calendar-data.md, decision 4A). node-mac-permissions shows
//     the prompt but reports write-only access as "not determined".
//   - EventKit expands recurring events automatically when you fetch with a
//     date predicate. Each occurrence in the window comes back as its own
//     EKEvent with the same `calendarItemExternalIdentifier`. The TS layer
//     keys rows on externalId + the occurrence's start so each occurrence is
//     its own Content row.
//   - Enums (event status, availability, participant status/role/type) cross
//     as raw integers; event-mapper.ts names them.
//   - The change observer is coarse-grained: any mutation in the user's
//     calendars fires one `EKEventStoreChangedNotification`. Nothing drives
//     it today; Calendar changes arrive at launch and on Connect.
//
// File layout (read in order; ARC is on, no manual retain):
//
//   §1  helpers
//   §2  field readers (EKEvent → JS)
//   §3  field writers (JS → EKEvent)  ── reserved; see comment
//   §4  exported entry points
//   §5  Init
//
// Read-only by design. EKEventStore exposes saveEvent/removeEvent;
// we do not import them. CLAUDE.md core rule #1.

#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>
#include <napi.h>
#include <cmath>

namespace {

// ────────────────────────────────────────────────────────────────
// §1  Helpers
// ────────────────────────────────────────────────────────────────

std::string utf8(NSString* s) {
  if (s == nil) return std::string();
  const char* c = [s UTF8String];
  return c ? std::string(c) : std::string();
}

// The five EKAuthorizationStatus values by raw number (EKTypes.h):
// 0 notDetermined, 1 restricted, 2 denied, 3 fullAccess (the pre-macOS 14
// `Authorized` is an alias of it), 4 writeOnly. Switching on the number keeps
// one mapping for every SDK. Only fullAccess reads events.
const char* AuthStatusToString(EKAuthorizationStatus s) {
  switch ((NSInteger)s) {
    case 0: return "notDetermined";
    case 1: return "restricted";
    case 2: return "denied";
    case 3: return "fullAccess";
    case 4: return "writeOnly";
    default: return "notDetermined";
  }
}

EKAuthorizationStatus AuthStatusNow() {
  return [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
}

// ────────────────────────────────────────────────────────────────
// §2  Field readers — EKEvent → JS
// ────────────────────────────────────────────────────────────────

// NSDate carries sub-millisecond precision, so the raw product is fractional
// (a real store's event came back as 1758326400000.0001). Every consumer
// treats these as whole unix milliseconds — the source payload validator
// refuses anything else — so the rounding happens once, here.
double DateToMs(NSDate* d) {
  if (d == nil) return 0;
  return std::round([d timeIntervalSince1970] * 1000.0);
}

// `YYYY-MM-DD` of the day holding `d` in `cal`'s zone.
std::string DayString(NSCalendar* cal, NSDate* d) {
  NSDateComponents* c = [cal components:(NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay) fromDate:d];
  return utf8([NSString stringWithFormat:@"%04ld-%02ld-%02ld", (long)c.year, (long)c.month, (long)c.day]);
}

// An all-day event's civil dates as EventKit resolved them
// (fix-all-day-calendar-dates): the store's own all-day notation, so the TS
// layer never works a date out of an instant in another zone cache. EventKit
// starts an all-day event at midnight and ends it at the last moment of its
// last day (23:59:59), in the event's zone or, when it has none (the usual
// case), the process default zone. The days are read in that same zone here.
// `endDay` is exclusive: the day after the one holding `endDate - 1 ms`, right
// for a 23:59:59 end and for a next-midnight end alike, and never earlier than
// the day after `startDay`. Both are '' for a timed event.
void SetAllDayDays(Napi::Object& o, EKEvent* e) {
  if (!e.isAllDay || e.startDate == nil) {
    o.Set("startDay", "");
    o.Set("endDay", "");
    return;
  }
  NSCalendar* cal = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
  cal.timeZone = e.timeZone ?: [NSTimeZone defaultTimeZone];
  NSDate* start = [cal startOfDayForDate:e.startDate];
  NSDate* lastMoment = e.endDate != nil ? [e.endDate dateByAddingTimeInterval:-0.001] : e.startDate;
  NSDate* lastDay = [cal startOfDayForDate:lastMoment];
  if ([lastDay compare:start] == NSOrderedAscending) lastDay = start;
  NSDate* endDay = [cal dateByAddingUnit:NSCalendarUnitDay value:1 toDate:lastDay options:0];
  o.Set("startDay", DayString(cal, start));
  o.Set("endDay", DayString(cal, endDay));
}

// An NSArray<NSNumber*> as a JS number array; nil becomes an empty array.
Napi::Array NumbersToJs(Napi::Env env, NSArray<NSNumber*>* values) {
  NSUInteger count = values == nil ? 0 : values.count;
  Napi::Array out = Napi::Array::New(env, count);
  for (NSUInteger i = 0; i < count; i++)
    out[i] = Napi::Number::New(env, values[i].doubleValue);
  return out;
}

// An attendee or organizer. `url` is `mailto:` for people and
// `urn:apple:resource:` for rooms; event-mapper.ts owns all parsing.
Napi::Object ParticipantToJs(Napi::Env env, EKParticipant* p) {
  Napi::Object o = Napi::Object::New(env);
  o.Set("name", utf8(p.name));
  o.Set("url", utf8(p.URL.absoluteString));
  o.Set("status", Napi::Number::New(env, (double)p.participantStatus));
  o.Set("role", Napi::Number::New(env, (double)p.participantRole));
  o.Set("type", Napi::Number::New(env, (double)p.participantType));
  o.Set("isCurrentUser", Napi::Boolean::New(env, p.isCurrentUser));
  return o;
}

// A calendar and the account (EKSource) that owns it. `accountIdentifier` is
// the account's own identifier: the key an Apple Calendar source account is
// stored under. The calendar's identifier is deliberately NOT that key — a
// full calendar resync replaces it (dec-5aa0e00a).
Napi::Object EkCalendarToJs(Napi::Env env, EKCalendar* c) {
  Napi::Object o = Napi::Object::New(env);
  o.Set("identifier", utf8(c.calendarIdentifier));
  o.Set("title", utf8(c.title));
  o.Set("type", Napi::Number::New(env, (double)c.type));
  o.Set("immutable", Napi::Boolean::New(env, c.immutable));
  o.Set("subscribed", Napi::Boolean::New(env, c.subscribed));
  o.Set("allowsModifications",
        Napi::Boolean::New(env, c.allowsContentModifications));
  o.Set("accountIdentifier", utf8(c.source.sourceIdentifier));
  o.Set("accountTitle", utf8(c.source.title));
  o.Set("accountType", Napi::Number::New(env, (double)c.source.sourceType));
  return o;
}

// One EKRecurrenceRule as its structured fields. EventKit has no public RRULE
// serializer, so nothing here invents a rule string: recurrence.ts turns these
// numbers into RFC 5545 lines and says `unavailable` for what it cannot express.
Napi::Object EkRecurrenceRuleToJs(Napi::Env env, EKRecurrenceRule* r) {
  Napi::Object o = Napi::Object::New(env);
  o.Set("frequency", Napi::Number::New(env, (double)r.frequency));
  o.Set("interval", Napi::Number::New(env, (double)r.interval));
  o.Set("firstDayOfTheWeek", Napi::Number::New(env, (double)r.firstDayOfTheWeek));

  NSArray<EKRecurrenceDayOfWeek*>* days = r.daysOfTheWeek;
  Napi::Array daysOut = Napi::Array::New(env, days == nil ? 0 : days.count);
  for (NSUInteger i = 0; days != nil && i < days.count; i++) {
    Napi::Object d = Napi::Object::New(env);
    d.Set("dayOfTheWeek", Napi::Number::New(env, (double)days[i].dayOfTheWeek));
    d.Set("weekNumber", Napi::Number::New(env, (double)days[i].weekNumber));
    daysOut[i] = d;
  }
  o.Set("daysOfTheWeek", daysOut);
  o.Set("daysOfTheMonth", NumbersToJs(env, r.daysOfTheMonth));
  o.Set("daysOfTheYear", NumbersToJs(env, r.daysOfTheYear));
  o.Set("weeksOfTheYear", NumbersToJs(env, r.weeksOfTheYear));
  o.Set("monthsOfTheYear", NumbersToJs(env, r.monthsOfTheYear));
  o.Set("setPositions", NumbersToJs(env, r.setPositions));

  EKRecurrenceEnd* end = r.recurrenceEnd;
  // An open-ended rule has no end; a rule ends either after a count or on a
  // date, never both. `0`/nil stay absent rather than becoming a fake bound.
  if (end != nil && end.occurrenceCount > 0)
    o.Set("endCount", Napi::Number::New(env, (double)end.occurrenceCount));
  else
    o.Set("endCount", env.Null());
  if (end != nil && end.endDate != nil)
    o.Set("endDateMs", Napi::Number::New(env, DateToMs(end.endDate)));
  else
    o.Set("endDateMs", env.Null());
  return o;
}

Napi::Object EkEventToJs(Napi::Env env, EKEvent* e) {
  Napi::Object o = Napi::Object::New(env);
  // calendarItemExternalIdentifier is stable across launches AND across
  // recurring expansions (every occurrence shares the same id). The TS
  // layer combines it with the occurrence's start to key rows.
  o.Set("externalId", utf8(e.calendarItemExternalIdentifier));
  o.Set("eventIdentifier", utf8(e.eventIdentifier));
  o.Set("title", utf8(e.title));
  o.Set("location", utf8(e.location));
  o.Set("structuredLocationTitle", utf8(e.structuredLocation.title));
  o.Set("notes", utf8(e.notes));
  o.Set("url", utf8(e.URL.absoluteString));
  // nil for a floating event (all-day events, mostly).
  o.Set("timeZone", utf8(e.timeZone.name));
  o.Set("startMs", Napi::Number::New(env, DateToMs(e.startDate)));
  o.Set("endMs", Napi::Number::New(env, DateToMs(e.endDate)));
  o.Set("allDay", Napi::Boolean::New(env, e.isAllDay));
  SetAllDayDays(o, e);
  o.Set("isDetached", Napi::Boolean::New(env, e.isDetached));
  o.Set("hasRecurrenceRules", Napi::Boolean::New(env, e.hasRecurrenceRules));
  o.Set("status", Napi::Number::New(env, (double)e.status));
  o.Set("availability", Napi::Number::New(env, (double)e.availability));
  o.Set("calendarTitle", utf8(e.calendar.title));
  o.Set("calendarIdentifier", utf8(e.calendar.calendarIdentifier));
  o.Set("calendarType", Napi::Number::New(env, (double)e.calendar.type));
  o.Set("calendarSubscribed", Napi::Boolean::New(env, e.calendar.subscribed));
  o.Set("calendarImmutable", Napi::Boolean::New(env, e.calendar.immutable));
  o.Set("sourceTitle", utf8(e.calendar.source.title));
  // The account a source account is keyed on (EKSource.sourceIdentifier).
  o.Set("sourceIdentifier", utf8(e.calendar.source.sourceIdentifier));
  o.Set("sourceType", Napi::Number::New(env, (double)e.calendar.source.sourceType));

  NSArray<EKParticipant*>* attendees = e.attendees;
  NSUInteger count = attendees == nil ? 0 : attendees.count;
  Napi::Array list = Napi::Array::New(env, count);
  for (NSUInteger i = 0; i < count; i++) {
    list[i] = ParticipantToJs(env, attendees[i]);
  }
  o.Set("attendees", list);
  EKParticipant* org = e.organizer;
  o.Set("organizer", org ? Napi::Value(ParticipantToJs(env, org)) : env.Null());

  o.Set("creationMs", Napi::Number::New(env, DateToMs(e.creationDate)));
  o.Set("lastModifiedMs", Napi::Number::New(env, DateToMs(e.lastModifiedDate)));

  // occurrenceDate is this occurrence's ORIGINAL start in the series, which a
  // detached (edited) occurrence keeps while its own startDate moves. 0 when
  // EventKit has none; the mapper treats 0 as absent rather than 1970.
  o.Set("occurrenceStartMs", Napi::Number::New(env, DateToMs(e.occurrenceDate)));

  NSArray<EKRecurrenceRule*>* rules = e.recurrenceRules;
  NSUInteger ruleCount = rules == nil ? 0 : rules.count;
  Napi::Array rulesOut = Napi::Array::New(env, ruleCount);
  for (NSUInteger i = 0; i < ruleCount; i++)
    rulesOut[i] = EkRecurrenceRuleToJs(env, rules[i]);
  o.Set("recurrenceRules", rulesOut);
  return o;
}

// ────────────────────────────────────────────────────────────────
// §3  Field writers — JS → EKEvent   (RESERVED)
//
// Brief is read-only against user data today (CLAUDE.md core rule #1).
// When a future increment adds create/edit/delete:
//
//   - Add `static EKEvent* JsToEkEvent(Napi::Object js, EKEventStore* store)`
//   - Add exported entry points `saveEvent` / `removeEvent` that wrap
//     `[store saveEvent:event span:EKSpanThisEvent commit:YES error:&err]`
//     and the symmetric removeEvent: predicate.
//   - Permissions: write requires the same `EKEntityTypeEvent` grant
//     that reads do; on macOS 14+ specifically `fullAccess`, not
//     `writeOnly` (writeOnly events can be created but not read back).
//
// Do NOT add stub functions here today. They'd be dead code and bit-rot
// against the reader signatures.
// ────────────────────────────────────────────────────────────────

// ────────────────────────────────────────────────────────────────
// §4  Exported entry points
// ────────────────────────────────────────────────────────────────

Napi::Value GetAuthStatus(const Napi::CallbackInfo& info) {
  return Napi::String::New(info.Env(), AuthStatusToString(AuthStatusNow()));
}

// The Phase 1 evidence behind "connected, 0 events"
// (docs/designs/calendar-data.md §3): the raw EKAuthorizationStatus integer
// and what a fresh store, the kind FetchEventsInRange builds, can see. Counts
// only; nothing from an event.
Napi::Value Diagnostics(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  EKEventStore* store = [[EKEventStore alloc] init];
  Napi::Object o = Napi::Object::New(env);
  o.Set("status", Napi::Number::New(env, (double)AuthStatusNow()));
  o.Set("calendars", Napi::Number::New(
      env, (double)[store calendarsForEntityType:EKEntityTypeEvent].count));
  o.Set("sources", Napi::Number::New(env, (double)store.sources.count));
  return o;
}

// Every event calendar this Mac exposes, with the account that owns it.
// Metadata only: titles and identifiers, never an event. The driver groups
// these by accountIdentifier to discover Apple Calendar source accounts and to
// scope each account's fetch.
Napi::Value ListCalendars(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  EKEventStore* store = [[EKEventStore alloc] init];
  NSArray<EKCalendar*>* calendars = [store calendarsForEntityType:EKEntityTypeEvent];
  if (calendars == nil) calendars = @[];
  Napi::Array out = Napi::Array::New(env, calendars.count);
  for (NSUInteger i = 0; i < calendars.count; i++) {
    @autoreleasepool {
      out[i] = EkCalendarToJs(env, calendars[i]);
    }
  }
  return out;
}

Napi::Value FetchEventsInRange(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
    Napi::TypeError::New(env, "fetchEventsInRange expects (startMs, endMs)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }

  double startMs = info[0].As<Napi::Number>().DoubleValue();
  double endMs   = info[1].As<Napi::Number>().DoubleValue();

  // Optional calendar scope. An EMPTY array is a caller bug, not "every
  // calendar": EventKit reads `calendars:nil` as all of them, so silently
  // widening an empty scope would import another account's events under this
  // account. Omit the argument to mean every calendar.
  NSMutableArray<NSString*>* wanted = nil;
  if (info.Length() > 2 && !info[2].IsUndefined() && !info[2].IsNull()) {
    if (!info[2].IsArray()) {
      Napi::TypeError::New(env, "fetchEventsInRange calendarIdentifiers must be an array")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    Napi::Array ids = info[2].As<Napi::Array>();
    if (ids.Length() == 0) {
      Napi::TypeError::New(env, "fetchEventsInRange calendarIdentifiers must not be empty")
          .ThrowAsJavaScriptException();
      return env.Undefined();
    }
    wanted = [NSMutableArray arrayWithCapacity:ids.Length()];
    for (uint32_t i = 0; i < ids.Length(); i++) {
      Napi::Value v = ids[i];
      if (!v.IsString()) {
        Napi::TypeError::New(env, "fetchEventsInRange calendarIdentifiers must be strings")
            .ThrowAsJavaScriptException();
        return env.Undefined();
      }
      [wanted addObject:[NSString stringWithUTF8String:v.As<Napi::String>().Utf8Value().c_str()]];
    }
  }
  NSArray<NSString*>* calendarIds = wanted;

  auto deferred = Napi::Promise::Deferred::New(env);
  auto* holder = new Napi::Promise::Deferred(deferred);
  Napi::ThreadSafeFunction tsfn = Napi::ThreadSafeFunction::New(
      env,
      Napi::Function::New(env, [](const Napi::CallbackInfo&) {}),
      "fetchEvents",
      0,
      1);

  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    EKEventStore* store = [[EKEventStore alloc] init];
    NSDate* start = [NSDate dateWithTimeIntervalSince1970:startMs / 1000.0];
    NSDate* end   = [NSDate dateWithTimeIntervalSince1970:endMs / 1000.0];

    // nil means every calendar; a scoped run passes the identifiers its own
    // account owns, and an identifier the store no longer has is simply not
    // matched (the driver reports that calendar as unavailable).
    NSArray<EKCalendar*>* scope = nil;
    if (calendarIds != nil) {
      NSMutableArray<EKCalendar*>* found = [NSMutableArray array];
      for (NSString* id_ in calendarIds) {
        EKCalendar* c = [store calendarWithIdentifier:id_];
        if (c != nil) [found addObject:c];
      }
      scope = found;
    }
    // EKEvents from this predicate already have recurring rules
    // expanded to one EKEvent per occurrence in the window. Without full
    // access the list is empty, never an error, which is why the connector
    // checks getAuthStatus() first.
    NSArray<EKEvent*>* list = @[];
    if (scope == nil || scope.count > 0) {
      NSPredicate* predicate =
          [store predicateForEventsWithStartDate:start
                                         endDate:end
                                       calendars:scope];
      NSArray<EKEvent*>* matched = [store eventsMatchingPredicate:predicate];
      if (matched != nil) list = matched;
    }
    // Every requested calendar has gone: no predicate is built, because an
    // empty `calendars:` array is not a scope EventKit promises to honour.

    // The store travels with the events. An EKEvent holds its store weakly
    // and reads calendar, attendees and organizer through it, while title
    // and dates are cached on the event. BlockingCall only queues the
    // conversion, so a store released when this block returns left every
    // event with an empty calendar and no participants (real profile,
    // 2026-09-13: 52 events, all with calendarIdentifier '').
    NSArray* payload = @[ store, list ];
    CFArrayRef cfPayload = (__bridge_retained CFArrayRef)payload;
    tsfn.BlockingCall((void*)cfPayload, [holder](Napi::Env e, Napi::Function, void* data) {
      NSArray* p = (__bridge_transfer NSArray*)(CFArrayRef)data;
      EKEventStore* keepStore NS_VALID_UNTIL_END_OF_SCOPE = p[0];
      (void)keepStore;
      NSArray<EKEvent*>* arr = p[1];
      Napi::Array out = Napi::Array::New(e, arr.count);
      for (NSUInteger i = 0; i < arr.count; i++) {
        // Drain per event: a window of thousands of occurrences would
        // otherwise hold every autoreleased attendee and string until the
        // host's loop drains its outer pool.
        @autoreleasepool {
          out[i] = EkEventToJs(e, arr[i]);
        }
      }
      holder->Resolve(out);
      delete holder;
    });
    tsfn.Release();
  });

  return deferred.Promise();
}

Napi::Value SubscribeChanges(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsFunction()) {
    Napi::TypeError::New(env, "subscribeChanges requires a callback")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* tsfn = new Napi::ThreadSafeFunction;
  *tsfn = Napi::ThreadSafeFunction::New(
      env, info[0].As<Napi::Function>(), "calendarDidChange", 0, 1);

  // EKEventStoreChangedNotification fires when EventKit detects a change
  // in the user's calendars (own writes, iCloud sync, Calendar.app edit).
  // The notification carries no userInfo we care about — coarse signal,
  // re-fetch the window in the JS layer.
  __block id observerObj = [[NSNotificationCenter defaultCenter]
      addObserverForName:EKEventStoreChangedNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(NSNotification*) {
        tsfn->BlockingCall();
      }];
  CFTypeRef observerRef = (__bridge_retained CFTypeRef)observerObj;

  return Napi::Function::New(env, [tsfn, observerRef](const Napi::CallbackInfo& cb) {
    NSObject* obs = (__bridge_transfer NSObject*)observerRef;
    [[NSNotificationCenter defaultCenter] removeObserver:obs];
    tsfn->Release();
    delete tsfn;
    return cb.Env().Undefined();
  });
}

// ────────────────────────────────────────────────────────────────
// §5  Init
// ────────────────────────────────────────────────────────────────

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getAuthStatus", Napi::Function::New(env, GetAuthStatus));
  exports.Set("diagnostics", Napi::Function::New(env, Diagnostics));
  exports.Set("listCalendars", Napi::Function::New(env, ListCalendars));
  exports.Set("fetchEventsInRange", Napi::Function::New(env, FetchEventsInRange));
  exports.Set("subscribeChanges", Napi::Function::New(env, SubscribeChanges));
  return exports;
}

}  // namespace

NODE_API_MODULE(calendar, Init)
