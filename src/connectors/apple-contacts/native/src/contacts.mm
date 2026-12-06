// Contacts.framework binding for Brief.
//
// Surface (mirrored in src/connectors/apple-contacts/native/index.ts):
//
//   getAuthStatus()              → string
//   requestAccess()              → Promise<string>            // opens Privacy pane on Denied
//   fetchAllContacts()           → Promise<RawContact[]>
//   findContactsByName(name)     → Promise<RawContact[]>      // unified, predicate match
//   findContactByIdentifier(id)  → Promise<RawContact | null>
//   findContactsByEmail(email)   → Promise<RawContact[]>
//   findContactsByPhone(phone)   → Promise<RawContact[]>      // Inc 9
//   subscribeChanges(cb)         → unsubscribe()
//   getCurrentUserMe()           → RawContact | null
//
// File layout (read in order; ARC is on, no manual retain):
//
//   §1  utf8 + helpers
//   §2  field readers   (CNContact → JS) ── add new fields here
//   §3  field writers   (JS → CNMutableContact) ── reserved; see comment
//   §4  key descriptors  ── one place that lists every key we read
//   §5  predicate helpers (CNContact predicates → unified contact arrays)
//   §6  exported entry points
//   §7  Init
//
// Read-only by design. Write paths (add/update/delete) intentionally
// absent; CLAUDE.md core rule #1 keeps Brief read-only against user data.
// §3 below names the extension point for the day that changes.

#import <AppKit/AppKit.h>
#import <Contacts/Contacts.h>
#import <Foundation/Foundation.h>
#include <napi.h>
#include <atomic>
#include <cmath>
#include <memory>
#include <thread>

namespace {

// ────────────────────────────────────────────────────────────────
// §1  Helpers
// ────────────────────────────────────────────────────────────────

std::string utf8(NSString* s) {
  if (s == nil) return std::string();
  const char* c = [s UTF8String];
  return c ? std::string(c) : std::string();
}

const char* AuthStatusToString(CNAuthorizationStatus s) {
  switch (s) {
    case CNAuthorizationStatusNotDetermined: return "notDetermined";
    case CNAuthorizationStatusRestricted:    return "restricted";
    case CNAuthorizationStatusDenied:        return "denied";
    case CNAuthorizationStatusAuthorized:    return "authorized";
    default:                                 return "unknown";
  }
}

CNAuthorizationStatus AuthStatusNow() {
  return [CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts];
}

// ────────────────────────────────────────────────────────────────
// §2  Field readers — CNContact → JS
//
// One function per non-trivial field. New fields added here also need
// (a) an entry in AllReadableKeys() in §4, and (b) a Set in CnContactToJs().
// ────────────────────────────────────────────────────────────────

// A CNLabeledValue label as the user reads it: built-in labels such as
// "_$!<Mobile>!$_" go through localizedStringForLabel, a custom label comes
// back as typed, and no label is null.
Napi::Value LabelValue(Napi::Env env, NSString* label) {
  if (label == nil || label.length == 0) return env.Null();
  NSString* text = [CNLabeledValue localizedStringForLabel:label];
  if (text == nil || text.length == 0) return env.Null();
  return Napi::String::New(env, utf8(text));
}

Napi::Object LabeledString(Napi::Env env, NSString* label, NSString* value) {
  Napi::Object o = Napi::Object::New(env);
  o.Set("label", LabelValue(env, label));
  o.Set("value", utf8(value));
  return o;
}

// YYYY-MM-DD, with year 0000 when the card stores only month and day, or ""
// when month or day is missing. Shared by the birthday and labeled dates.
std::string DateComponentsString(NSDateComponents* dc) {
  if (dc == nil) return std::string();
  NSInteger y = dc.year;
  NSInteger m = dc.month;
  NSInteger d = dc.day;
  if (m == NSDateComponentUndefined || d == NSDateComponentUndefined) {
    return std::string();
  }
  if (y == NSDateComponentUndefined) y = 0;
  char buf[16];
  snprintf(buf, sizeof(buf), "%04ld-%02ld-%02ld", (long)y, (long)m, (long)d);
  return std::string(buf);
}

// Reading a property whose key was not fetched raises
// CNPropertyNotFetchedException and ends the whole fetch, so every reader
// below that touches a key added after Increment 6 checks isKeyAvailable first.
std::string OptionalString(CNContact* c, NSString* key, NSString* (^read)(void)) {
  if (![c isKeyAvailable:key]) return std::string();
  return utf8(read());
}

Napi::Array EmailAddressesArray(Napi::Env env, CNContact* c) {
  NSArray<CNLabeledValue<NSString*>*>* values = c.emailAddresses;
  Napi::Array out = Napi::Array::New(env, values.count);
  for (NSUInteger i = 0; i < values.count; i++) {
    out[i] = LabeledString(env, values[i].label, (NSString*)values[i].value);
  }
  return out;
}

Napi::Array PhoneNumbersArray(Napi::Env env, CNContact* c) {
  NSArray<CNLabeledValue<CNPhoneNumber*>*>* values = c.phoneNumbers;
  Napi::Array out = Napi::Array::New(env, values.count);
  for (NSUInteger i = 0; i < values.count; i++) {
    out[i] = LabeledString(env, values[i].label, values[i].value.stringValue);
  }
  return out;
}

Napi::Array SocialProfilesArray(Napi::Env env, CNContact* c) {
  if (![c isKeyAvailable:CNContactSocialProfilesKey]) return Napi::Array::New(env, 0);
  NSArray<CNLabeledValue<CNSocialProfile*>*>* values = c.socialProfiles;
  Napi::Array out = Napi::Array::New(env, values.count);
  for (NSUInteger i = 0; i < values.count; i++) {
    CNSocialProfile* p = values[i].value;
    Napi::Object o = Napi::Object::New(env);
    o.Set("label", LabelValue(env, values[i].label));
    o.Set("service", utf8(p.service ? [CNSocialProfile localizedStringForService:p.service] : nil));
    o.Set("username", utf8(p.username));
    o.Set("url", utf8(p.urlString));
    out[i] = o;
  }
  return out;
}

Napi::Array InstantMessageAddressesArray(Napi::Env env, CNContact* c) {
  if (![c isKeyAvailable:CNContactInstantMessageAddressesKey]) return Napi::Array::New(env, 0);
  NSArray<CNLabeledValue<CNInstantMessageAddress*>*>* values = c.instantMessageAddresses;
  Napi::Array out = Napi::Array::New(env, values.count);
  for (NSUInteger i = 0; i < values.count; i++) {
    CNInstantMessageAddress* a = values[i].value;
    Napi::Object o = Napi::Object::New(env);
    o.Set("label", LabelValue(env, values[i].label));
    o.Set("service", utf8(a.service ? [CNInstantMessageAddress localizedStringForService:a.service] : nil));
    o.Set("username", utf8(a.username));
    out[i] = o;
  }
  return out;
}

Napi::Array ContactRelationsArray(Napi::Env env, CNContact* c) {
  if (![c isKeyAvailable:CNContactRelationsKey]) return Napi::Array::New(env, 0);
  NSArray<CNLabeledValue<CNContactRelation*>*>* values = c.contactRelations;
  Napi::Array out = Napi::Array::New(env, values.count);
  for (NSUInteger i = 0; i < values.count; i++) {
    Napi::Object o = Napi::Object::New(env);
    o.Set("label", LabelValue(env, values[i].label));
    o.Set("name", utf8(values[i].value.name));
    out[i] = o;
  }
  return out;
}

Napi::Array DatesArray(Napi::Env env, CNContact* c) {
  if (![c isKeyAvailable:CNContactDatesKey]) return Napi::Array::New(env, 0);
  NSArray<CNLabeledValue<NSDateComponents*>*>* values = c.dates;
  Napi::Array out = Napi::Array::New(env, 0);
  uint32_t n = 0;
  for (NSUInteger i = 0; i < values.count; i++) {
    std::string date = DateComponentsString(values[i].value);
    if (date.empty()) continue;
    Napi::Object o = Napi::Object::New(env);
    o.Set("label", LabelValue(env, values[i].label));
    o.Set("date", date);
    out[n++] = o;
  }
  return out;
}

Napi::Array UrlAddressesArray(Napi::Env env, CNContact* c) {
  NSArray<CNLabeledValue<NSString*>*>* values = c.urlAddresses;
  Napi::Array out = Napi::Array::New(env, values.count);
  for (NSUInteger i = 0; i < values.count; i++) {
    out[i] = Napi::String::New(env, utf8((NSString*)values[i].value));
  }
  return out;
}

Napi::Array PostalAddressesArray(Napi::Env env, CNContact* c) {
  NSArray<CNLabeledValue<CNPostalAddress*>*>* values = c.postalAddresses;
  Napi::Array out = Napi::Array::New(env, values.count);
  CNPostalAddressFormatter* fmt = [[CNPostalAddressFormatter alloc] init];
  for (NSUInteger i = 0; i < values.count; i++) {
    NSString* s = [fmt stringFromPostalAddress:values[i].value];
    out[i] = Napi::String::New(env, utf8(s));
  }
  return out;
}

// Returns YYYY-MM-DD or null. CNContactBirthday is NSDateComponents with
// optional year (some users only set month/day). When the year is unset we
// substitute 0000 so the string still parses as a known shape.
Napi::Value BirthdayValue(Napi::Env env, CNContact* c) {
  std::string date = DateComponentsString(c.birthday);
  if (date.empty()) return env.Null();
  return Napi::String::New(env, date);
}

Napi::Value ImageDataValue(Napi::Env env, CNContact* c) {
  if (![c isKeyAvailable:CNContactImageDataKey]) return env.Null();
  if (!c.imageDataAvailable || c.imageData == nil) return env.Null();
  NSData* d = c.imageData;
  return Napi::Buffer<uint8_t>::Copy(env, (const uint8_t*)d.bytes, d.length);
}

Napi::Object CnContactToJs(Napi::Env env, CNContact* c, bool includeImage = true) {
  Napi::Object o = Napi::Object::New(env);
  o.Set("identifier", utf8(c.identifier));
  o.Set("givenName", utf8(c.givenName));
  o.Set("familyName", utf8(c.familyName));
  o.Set("middleName", utf8(c.middleName));
  o.Set("nickname", utf8(c.nickname));
  o.Set("namePrefix", OptionalString(c, CNContactNamePrefixKey, ^{ return c.namePrefix; }));
  o.Set("nameSuffix", OptionalString(c, CNContactNameSuffixKey, ^{ return c.nameSuffix; }));
  o.Set("organizationName", utf8(c.organizationName));
  o.Set("jobTitle", utf8(c.jobTitle));
  o.Set("departmentName", utf8(c.departmentName));
  o.Set("emailAddresses", EmailAddressesArray(env, c));
  o.Set("phoneNumbers", PhoneNumbersArray(env, c));
  o.Set("urlAddresses", UrlAddressesArray(env, c));
  o.Set("postalAddresses", PostalAddressesArray(env, c));
  o.Set("birthday", BirthdayValue(env, c));
  o.Set("socialProfiles", SocialProfilesArray(env, c));
  o.Set("instantMessageAddresses", InstantMessageAddressesArray(env, c));
  o.Set("contactRelations", ContactRelationsArray(env, c));
  o.Set("dates", DatesArray(env, c));
  o.Set("imageData", includeImage ? ImageDataValue(env, c) : env.Null());
  // CNContact does not expose modificationDate publicly; default 0.
  // Watch loop uses CNContactStoreDidChange instead.
  o.Set("modifiedAtMs", Napi::Number::New(env, 0));
  return o;
}

// ────────────────────────────────────────────────────────────────
// §3  Field writers — JS → CNMutableContact   (RESERVED)
//
// Brief is read-only against user data today (CLAUDE.md core rule #1).
// When a future increment adds add/update/delete, the symmetric pattern is:
//
//   - Add `static void Set<Field>(CNMutableContact* c, Napi::Object js)`
//     for each writable field, mirroring the readers in §2.
//   - Add `static CNMutableContact* JsToCnMutableContact(Napi::Object js)`
//     that calls every Set<Field> for keys present on the JS object.
//   - Add a `WritableKeys()` helper in §4 returning the CN*Key set the
//     mutation needs (matches what each Set<Field> reads from `js`).
//   - Add exported entry points `addNewContact`, `updateContact`,
//     `deleteContact` that build a CNSaveRequest and call
//     [store executeSaveRequest:request error:&err].
//
// Reference: codebytere/node-mac-contacts contacts.mm:407-485 has a
// working CreateCNMutableContact pattern. Don't copy the pre-ARC manual
// retain semantics — we run with -fobjc-arc.
//
// Do NOT add stub functions here today. They'd be dead code and bit-rot
// against the reader signatures.
// ────────────────────────────────────────────────────────────────

// ────────────────────────────────────────────────────────────────
// §4  Key descriptors — every CN*Key the readers in §2 touch.
//
// Single source of truth: AllReadableKeys() must include every key
// referenced by any reader in §2, and CnContactToJs() must Set a value
// for every field implied by those keys. CI-equivalent: the connector
// round-trip test in connector.test.ts asserts the JS object shape.
// ────────────────────────────────────────────────────────────────

NSArray<id<CNKeyDescriptor>>* AllReadableKeys() {
  return @[
    CNContactIdentifierKey,
    CNContactGivenNameKey,
    CNContactFamilyNameKey,
    CNContactMiddleNameKey,
    CNContactNicknameKey,
    CNContactNamePrefixKey,
    CNContactNameSuffixKey,
    CNContactOrganizationNameKey,
    CNContactJobTitleKey,
    CNContactDepartmentNameKey,
    CNContactEmailAddressesKey,
    CNContactPhoneNumbersKey,
    CNContactUrlAddressesKey,
    CNContactPostalAddressesKey,
    CNContactBirthdayKey,
    CNContactSocialProfilesKey,
    CNContactInstantMessageAddressesKey,
    CNContactRelationsKey,
    CNContactDatesKey,
    CNContactImageDataKey,
    CNContactImageDataAvailableKey
  ];
}

// The source-storage snapshot never acquires image bytes. The legacy reader
// keeps AllReadableKeys() for its existing callers.
NSArray<id<CNKeyDescriptor>>* SnapshotReadableKeys() {
  NSMutableArray<id<CNKeyDescriptor>>* keys = [AllReadableKeys() mutableCopy];
  [keys removeObject:CNContactImageDataKey];
  [keys removeObject:CNContactImageDataAvailableKey];
  return keys;
}

// ────────────────────────────────────────────────────────────────
// §5  Predicate helpers — synchronous CNContact unified-fetch wrappers.
//
// Predicate-based fetches are typically <50ms even for large address
// books because they hit Contacts.framework's in-memory index. We still
// dispatch them onto a background queue from the entry points in §6 so
// callers don't block the JS event loop.
// ────────────────────────────────────────────────────────────────

NSArray<CNContact*>* UnifiedContactsMatching(NSPredicate* predicate, NSError** outErr) {
  CNContactStore* store = [[CNContactStore alloc] init];
  return [store unifiedContactsMatchingPredicate:predicate
                                     keysToFetch:AllReadableKeys()
                                           error:outErr];
}

// ────────────────────────────────────────────────────────────────
// §6  Exported entry points
// ────────────────────────────────────────────────────────────────

Napi::Value GetAuthStatus(const Napi::CallbackInfo& info) {
  return Napi::String::New(info.Env(), AuthStatusToString(AuthStatusNow()));
}

// Opens the System Settings → Privacy & Security → Contacts pane.
// Best-effort; no-op on failure. Called inline when requestAccess is
// invoked on an already-Denied store so the user has a one-click fix.
void OpenContactsPrivacyPane() {
  NSURL* url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts"];
  if (url) {
    [[NSWorkspace sharedWorkspace] openURL:url];
  }
}

Napi::Value RequestAccess(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  auto deferred = Napi::Promise::Deferred::New(env);

  CNAuthorizationStatus before = AuthStatusNow();

  // Already-denied path: no OS prompt is fired (Apple won't re-prompt
  // once the user has denied). Open System Settings as a side effect so
  // the user has a path to recovery, then resolve immediately. This is
  // documented on the JS-side type: requestAccess may have side effects
  // when the current status is denied/restricted.
  if (before == CNAuthorizationStatusDenied || before == CNAuthorizationStatusRestricted) {
    OpenContactsPrivacyPane();
    deferred.Resolve(Napi::String::New(env, AuthStatusToString(before)));
    return deferred.Promise();
  }

  // Already-authorized path: nothing to do.
  if (before == CNAuthorizationStatusAuthorized) {
    deferred.Resolve(Napi::String::New(env, "authorized"));
    return deferred.Promise();
  }

  // notDetermined → fire the OS prompt and wait for the completion handler.
  auto* holder = new Napi::Promise::Deferred(deferred);
  Napi::ThreadSafeFunction tsfn = Napi::ThreadSafeFunction::New(
      env,
      Napi::Function::New(env, [](const Napi::CallbackInfo&) {}),
      "requestAccess",
      0,
      1);

  CNContactStore* store = [[CNContactStore alloc] init];
  [store requestAccessForEntityType:CNEntityTypeContacts
                  completionHandler:^(BOOL /*granted*/, NSError* /*err*/) {
    auto* outcome = new std::string(AuthStatusToString(AuthStatusNow()));
    tsfn.BlockingCall(outcome, [holder](Napi::Env e, Napi::Function, std::string* str) {
      holder->Resolve(Napi::String::New(e, *str));
      delete str;
      delete holder;
    });
    tsfn.Release();
  }];

  return deferred.Promise();
}

// Helper: dispatch_async + ThreadSafeFunction → resolve a Promise<RawContact[]>.
// Used by every async-fetch entry point so they share one error/cleanup path.
Napi::Value FetchUnified(Napi::Env env, NSPredicate* predicate) {
  auto deferred = Napi::Promise::Deferred::New(env);
  auto* holder = new Napi::Promise::Deferred(deferred);
  Napi::ThreadSafeFunction tsfn = Napi::ThreadSafeFunction::New(
      env,
      Napi::Function::New(env, [](const Napi::CallbackInfo&) {}),
      "contactsFetch",
      0,
      1);

  // Retain the predicate across the async boundary; ARC otherwise drops
  // it when the dispatch_async block captures by reference.
  __block NSPredicate* p = predicate;

  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSError* err = nil;
    NSArray<CNContact*>* list;
    if (p == nil) {
      // Unbounded enumeration — walks all unified contacts.
      CNContactStore* store = [[CNContactStore alloc] init];
      CNContactFetchRequest* req =
          [[CNContactFetchRequest alloc] initWithKeysToFetch:AllReadableKeys()];
      NSMutableArray<CNContact*>* collected = [NSMutableArray array];
      BOOL ok = [store enumerateContactsWithFetchRequest:req
                                                   error:&err
                                              usingBlock:^(CNContact* c, BOOL*) {
        [collected addObject:c];
      }];
      list = ok ? collected : nil;
    } else {
      list = UnifiedContactsMatching(p, &err);
    }

    if (list == nil) {
      auto* msg = new std::string(utf8(err.localizedDescription));
      tsfn.BlockingCall(msg, [holder](Napi::Env e, Napi::Function, std::string* m) {
        holder->Reject(Napi::Error::New(e, *m).Value());
        delete m;
        delete holder;
      });
      tsfn.Release();
      return;
    }

    CFArrayRef cfList = (__bridge_retained CFArrayRef)list;
    tsfn.BlockingCall((void*)cfList, [holder](Napi::Env e, Napi::Function, void* data) {
      NSArray<CNContact*>* arr = (__bridge_transfer NSArray<CNContact*>*)(CFArrayRef)data;
      Napi::Array out = Napi::Array::New(e, arr.count);
      for (NSUInteger i = 0; i < arr.count; i++) {
        out[i] = CnContactToJs(e, arr[i]);
      }
      holder->Resolve(out);
      delete holder;
    });
    tsfn.Release();
  });

  return deferred.Promise();
}

Napi::Value FetchAllContacts(const Napi::CallbackInfo& info) {
  return FetchUnified(info.Env(), nil);
}

struct SnapshotOutcome {
  CFArrayRef list = nullptr;
  CFArrayRef groups = nullptr;
  bool groupsComplete = false;
  std::string error;
  bool changed = false;
  bool limit = false;
  std::string authorization;
};

// Bounded, read-only unified-store snapshot for the SQLite source path.
// A change notification or authorization transition invalidates completion.
Napi::Value FetchBoundedSnapshot(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() != 2 || !info[0].IsNumber() || !info[1].IsNumber()) {
    Napi::TypeError::New(env, "fetchBoundedSnapshot expects (maxCards, maxBytes)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  double cardsArg = info[0].As<Napi::Number>().DoubleValue();
  double bytesArg = info[1].As<Napi::Number>().DoubleValue();
  if (!std::isfinite(cardsArg) || !std::isfinite(bytesArg) || cardsArg < 1 || cardsArg > 20000 ||
      bytesArg < 1 || bytesArg > 64 * 1024 * 1024 || floor(cardsArg) != cardsArg || floor(bytesArg) != bytesArg) {
    Napi::RangeError::New(env, "contacts-snapshot-limit-invalid").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const NSUInteger maxCards = (NSUInteger)cardsArg;
  const size_t maxBytes = (size_t)bytesArg;
  auto deferred = Napi::Promise::Deferred::New(env);
  auto* holder = new Napi::Promise::Deferred(deferred);
  auto tsfn = Napi::ThreadSafeFunction::New(env, Napi::Function::New(env, [](const Napi::CallbackInfo&) {}),
                                            "contactsBoundedSnapshot", 0, 1);
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    auto* result = new SnapshotOutcome();
    result->authorization = AuthStatusToString(AuthStatusNow());
    if (result->authorization == "authorized") {
      auto changed = std::make_shared<std::atomic_bool>(false);
      id observer = [[NSNotificationCenter defaultCenter]
        addObserverForName:CNContactStoreDidChangeNotification object:nil queue:nil
        usingBlock:^(NSNotification*) { changed->store(true); }];
      NSError* err = nil;
      NSMutableArray<CNContact*>* collected = [NSMutableArray array];
      CNContactStore* store = [[CNContactStore alloc] init];
      CNContactFetchRequest* request = [[CNContactFetchRequest alloc] initWithKeysToFetch:SnapshotReadableKeys()];
      BOOL ok = [store enumerateContactsWithFetchRequest:request error:&err usingBlock:^(CNContact* card, BOOL* stop) {
        if (changed->load()) { *stop = YES; return; }
        if (collected.count >= maxCards) { result->limit = true; *stop = YES; return; }
        [collected addObject:card];
      }];
      // Groups use the same read-only store and grant. Keep the change observer
      // active across both walks; a failed group read is never a complete empty set.
      if (ok && !result->limit && !changed->load()) {
        NSError* groupError = nil;
        NSArray<CNGroup*>* groups = [store groupsMatchingPredicate:nil error:&groupError];
        NSMutableArray<NSDictionary*>* groupFacts = [NSMutableArray array];
        bool complete = groups != nil && groupError == nil;
        size_t groupBytes = 0;
        __block size_t visited = 0;
        for (CNGroup* group in groups) {
          if (!complete || changed->load() || AuthStatusNow() != CNAuthorizationStatusAuthorized) {
            complete = false;
            break;
          }
          NSError* memberError = nil;
          NSData* header = [NSJSONSerialization dataWithJSONObject:
            @[group.identifier, group.name ?: @""] options:0 error:&memberError];
          if (header == nil || header.length + 64 > maxBytes - groupBytes) { complete = false; break; }
          NSMutableArray<NSString*>* ids = [NSMutableArray array];
          __block bool memberComplete = true;
          __block size_t memberBytes = header.length + 64;
          CNContactFetchRequest* memberRequest = [[CNContactFetchRequest alloc] initWithKeysToFetch:@[CNContactIdentifierKey]];
          memberRequest.predicate = [CNContact predicateForContactsInGroupWithIdentifier:group.identifier];
          BOOL membersOk = [store enumerateContactsWithFetchRequest:memberRequest error:&memberError
            usingBlock:^(CNContact* member, BOOL* stop) {
            if (changed->load() || ![member isKeyAvailable:CNContactIdentifierKey]) {
              memberComplete = false; *stop = YES; return;
            }
            NSData* encodedId = [NSJSONSerialization dataWithJSONObject:@[member.identifier] options:0 error:nil];
            if (encodedId == nil || encodedId.length > maxBytes - groupBytes - memberBytes) {
              memberComplete = false; *stop = YES; return;
            }
            memberBytes += encodedId.length;
            [ids addObject:member.identifier];
            if (++visited % 500 == 0) std::this_thread::yield();
          }];
          if (!membersOk || memberError != nil || !memberComplete) { complete = false; break; }
          NSDictionary* fact = @{ @"nativeId": group.identifier, @"name": group.name ?: @"",
                                 @"memberNativeIds": ids };
          NSData* encoded = [NSJSONSerialization dataWithJSONObject:fact options:0 error:&groupError];
          if (encoded == nil || groupError != nil || encoded.length > maxBytes - groupBytes) {
            complete = false;
            break;
          }
          groupBytes += encoded.length;
          [groupFacts addObject:fact];
          if (++visited % 500 == 0) std::this_thread::yield();
        }
        result->groupsComplete = complete;
        if (complete) result->groups = (__bridge_retained CFArrayRef)groupFacts;
      }
      [[NSNotificationCenter defaultCenter] removeObserver:observer];
      result->changed = changed->load();
      result->authorization = AuthStatusToString(AuthStatusNow());
      if (!ok) result->error = utf8(err.localizedDescription);
      if (ok && !result->limit) result->list = (__bridge_retained CFArrayRef)collected;
    }
    tsfn.BlockingCall(result, [holder, maxBytes](Napi::Env e, Napi::Function, SnapshotOutcome* result) {
      if (result->limit) {
        holder->Reject(Napi::Error::New(e, "contacts-snapshot-limit").Value());
      } else if (!result->error.empty()) {
        holder->Reject(Napi::Error::New(e, result->error).Value());
      } else {
        Napi::Object output = Napi::Object::New(e);
        Napi::Array cards = Napi::Array::New(e, result->list ? CFArrayGetCount(result->list) : 0);
        Napi::Object json = e.Global().Get("JSON").As<Napi::Object>();
        Napi::Function stringify = json.Get("stringify").As<Napi::Function>();
        size_t bytes = 0;
        if (result->list) {
          NSArray<CNContact*>* list = (__bridge_transfer NSArray<CNContact*>*)result->list;
          result->list = nullptr;
          for (NSUInteger i = 0; i < list.count; i++) {
            Napi::Object card = CnContactToJs(e, list[i], false);
            Napi::Value encoded = stringify.Call(json, {card});
            if (e.IsExceptionPending()) break;
            bytes += encoded.As<Napi::String>().Utf8Value().size();
            if (bytes > maxBytes) break;
            cards[i] = card;
          }
        }
        Napi::Array groups = Napi::Array::New(e, result->groups ? CFArrayGetCount(result->groups) : 0);
        if (result->groups && !e.IsExceptionPending() && bytes <= maxBytes) {
          NSArray<NSDictionary*>* facts = (__bridge_transfer NSArray<NSDictionary*>*)result->groups;
          result->groups = nullptr;
          for (NSUInteger i = 0; i < facts.count; i++) {
            NSDictionary* fact = facts[i];
            Napi::Object group = Napi::Object::New(e);
            group.Set("nativeId", utf8(fact[@"nativeId"]));
            group.Set("name", utf8(fact[@"name"]));
            NSArray<NSString*>* memberIds = fact[@"memberNativeIds"];
            Napi::Array members = Napi::Array::New(e, memberIds.count);
            for (NSUInteger j = 0; j < memberIds.count; j++) members[j] = Napi::String::New(e, utf8(memberIds[j]));
            group.Set("memberNativeIds", members);
            Napi::Value encoded = stringify.Call(json, {group});
            if (e.IsExceptionPending()) break;
            bytes += encoded.As<Napi::String>().Utf8Value().size();
            if (bytes > maxBytes) break;
            groups[i] = group;
          }
        }
        if (e.IsExceptionPending()) {
          holder->Reject(e.GetAndClearPendingException().Value());
        } else if (bytes > maxBytes) {
          holder->Reject(Napi::Error::New(e, "contacts-snapshot-limit").Value());
        } else {
          output.Set("cards", cards);
          output.Set("groups", groups);
          output.Set("groupsComplete", result->groupsComplete && result->authorization == "authorized" && !result->changed);
          output.Set("complete", result->authorization == "authorized" && !result->changed);
          output.Set("authorization", result->authorization);
          output.Set("changed", result->changed);
          holder->Resolve(output);
        }
      }
      if (result->list) CFRelease(result->list);
      if (result->groups) CFRelease(result->groups);
      delete result;
      delete holder;
    });
    tsfn.Release();
  });
  return deferred.Promise();
}

Napi::Value FindContactsByName(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsString()) {
    Napi::TypeError::New(env, "findContactsByName expects (name: string)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  NSString* name = [NSString stringWithUTF8String:info[0].As<Napi::String>().Utf8Value().c_str()];
  return FetchUnified(env, [CNContact predicateForContactsMatchingName:name]);
}

Napi::Value FindContactsByEmail(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsString()) {
    Napi::TypeError::New(env, "findContactsByEmail expects (email: string)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  NSString* email = [NSString stringWithUTF8String:info[0].As<Napi::String>().Utf8Value().c_str()];
  return FetchUnified(env, [CNContact predicateForContactsMatchingEmailAddress:email]);
}

// Inc 9: phone predicate. Wraps CNPhoneNumber → predicateForContactsMatchingPhoneNumber.
// Contacts.framework normalizes the supplied number against stored numbers
// using a fuzzier comparison than email — leading "+1", US area-code-only
// matches, etc. The JS layer still prefers passing E.164 for determinism.
Napi::Value FindContactsByPhone(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsString()) {
    Napi::TypeError::New(env, "findContactsByPhone expects (phone: string)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  NSString* raw = [NSString stringWithUTF8String:info[0].As<Napi::String>().Utf8Value().c_str()];
  CNPhoneNumber* phone = [CNPhoneNumber phoneNumberWithStringValue:raw];
  return FetchUnified(env, [CNContact predicateForContactsMatchingPhoneNumber:phone]);
}

// Returns the SINGLE matching contact (or null). CNContact identifiers
// are unique within a store, so the unified fetch returns at most one row.
Napi::Value FindContactByIdentifier(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsString()) {
    Napi::TypeError::New(env, "findContactByIdentifier expects (id: string)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto deferred = Napi::Promise::Deferred::New(env);
  auto* holder = new Napi::Promise::Deferred(deferred);
  Napi::ThreadSafeFunction tsfn = Napi::ThreadSafeFunction::New(
      env,
      Napi::Function::New(env, [](const Napi::CallbackInfo&) {}),
      "findById",
      0,
      1);

  std::string identStr = info[0].As<Napi::String>().Utf8Value();

  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSString* ident = [NSString stringWithUTF8String:identStr.c_str()];
    NSPredicate* predicate =
        [CNContact predicateForContactsWithIdentifiers:@[ident]];
    NSError* err = nil;
    NSArray<CNContact*>* list = UnifiedContactsMatching(predicate, &err);
    if (list == nil) {
      auto* msg = new std::string(utf8(err.localizedDescription));
      tsfn.BlockingCall(msg, [holder](Napi::Env e, Napi::Function, std::string* m) {
        holder->Reject(Napi::Error::New(e, *m).Value());
        delete m;
        delete holder;
      });
      tsfn.Release();
      return;
    }
    if (list.count == 0) {
      tsfn.BlockingCall([holder](Napi::Env e, Napi::Function) {
        holder->Resolve(e.Null());
        delete holder;
      });
      tsfn.Release();
      return;
    }
    CFTypeRef ref = (__bridge_retained CFTypeRef)list[0];
    tsfn.BlockingCall((void*)ref, [holder](Napi::Env e, Napi::Function, void* data) {
      CNContact* c = (__bridge_transfer CNContact*)(CFTypeRef)data;
      holder->Resolve(CnContactToJs(e, c));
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
      env, info[0].As<Napi::Function>(), "contactsDidChange", 0, 1);

  __block id observerObj = [[NSNotificationCenter defaultCenter]
      addObserverForName:CNContactStoreDidChangeNotification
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

Napi::Value GetCurrentUserMe(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  CNContactStore* store = [[CNContactStore alloc] init];
  NSError* err = nil;
  CNContact* me = [store unifiedMeContactWithKeysToFetch:AllReadableKeys() error:&err];
  if (me == nil) return env.Null();
  return CnContactToJs(env, me);
}

// ────────────────────────────────────────────────────────────────
// §7  Init
// ────────────────────────────────────────────────────────────────

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getAuthStatus", Napi::Function::New(env, GetAuthStatus));
  exports.Set("requestAccess", Napi::Function::New(env, RequestAccess));
  exports.Set("fetchAllContacts", Napi::Function::New(env, FetchAllContacts));
  exports.Set("fetchBoundedSnapshot", Napi::Function::New(env, FetchBoundedSnapshot));
  exports.Set("findContactsByName", Napi::Function::New(env, FindContactsByName));
  exports.Set("findContactByIdentifier", Napi::Function::New(env, FindContactByIdentifier));
  exports.Set("findContactsByEmail", Napi::Function::New(env, FindContactsByEmail));
  exports.Set("findContactsByPhone", Napi::Function::New(env, FindContactsByPhone));
  exports.Set("subscribeChanges", Napi::Function::New(env, SubscribeChanges));
  exports.Set("getCurrentUserMe", Napi::Function::New(env, GetCurrentUserMe));
  return exports;
}

}  // namespace

NODE_API_MODULE(contacts, Init)
